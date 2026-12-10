import { randomUUID } from 'node:crypto';
import type { PluginRuntimeContext } from '@wmc/plugin-sdk';
import {
  DEFAULT_RUNNING_LEASE_TIMEOUT_MS,
  MAX_CONCURRENT_TABS_HARD_CAP,
  MIN_RESERVED_PRIORITY_TABS,
  type SubagentCapacitySnapshot,
  type SubagentConfig,
  type SubagentExecutionMode,
  type SubagentPriority,
  type SubagentProjectCapacityItem,
  WmcError,
} from '@wmc/shared';

export type CapacityRejectionReason =
  | 'STANDARD_WEIGHT_POOL_EXCEEDED'
  | 'STANDARD_TAB_LIMIT_EXCEEDED'
  | 'RESERVED_WEIGHT_POOL_EXCEEDED'
  | 'RESERVED_TAB_LIMIT_EXCEEDED';

export interface AcquireCapacityLeaseRequest {
  readonly projectAlias: string;
  readonly provider: string;
  readonly priority: SubagentPriority;
  readonly mode: SubagentExecutionMode;
  readonly weight?: number | undefined;
  readonly existingSessionId?: string | undefined;
}

export interface AcquiredCapacityLease {
  readonly leaseKey: string;
  readonly weight: number;
  bindSessionId(sessionId: string): void;
  release(): void;
}

interface MutableActiveLease {
  readonly leaseKey: string;
  sessionId: string | null;
  readonly provider: string;
  readonly projectAlias: string;
  readonly priority: SubagentPriority;
  readonly mode: SubagentExecutionMode;
  readonly weight: number;
  readonly acquiredAtMs: number;
}

interface EffectiveRunningItem {
  readonly key: string;
  readonly projectAlias: string;
  readonly priority: SubagentPriority;
  readonly weight: number;
}

export interface CapacityGateOptions {
  readonly ctx: PluginRuntimeContext;
  readonly getConfig: () => Promise<SubagentConfig>;
  readonly onCloseStalePage?:
    | ((providerId: string, sessionId: string) => Promise<void>)
    | undefined;
  readonly onSessionsChanged?: (() => Promise<void>) | undefined;
  readonly now?: (() => number) | undefined;
}

export function resolveSessionWeight(
  mode: SubagentExecutionMode,
  requestedWeight: number | undefined,
  config: SubagentConfig,
): number {
  if (requestedWeight !== undefined) {
    if (
      !Number.isInteger(requestedWeight) ||
      requestedWeight < 1 ||
      requestedWeight > config.maxTotalWeight
    ) {
      throw new WmcError(
        'INVALID_ARGUMENT',
        `weight must be an integer between 1 and ${config.maxTotalWeight}, received ${String(requestedWeight)}`,
      );
    }
    return requestedWeight;
  }
  return mode === 'task' ? config.taskWeight : config.chatWeight;
}

/**
 * Dual-tier concurrency weight and physical browser tab lease gate:
 * - Standard pool (default 40 weight, active tab limit `maxConcurrentTabs - reservedPriorityTabs`) serves default workloads;
 * - Reserved pool (default 10 weight, guaranteed `reservedPriorityTabs` physical tab slots) prevents high-priority verification or recovery workloads from starving under heavy load;
 * - Automatically reclaims stale running leases exceeding `runningLeaseTimeoutMs` (default 35 minutes) on admission and capacity queries.
 */
export class CapacityGate {
  private readonly ctx: PluginRuntimeContext;
  private readonly getConfig: () => Promise<SubagentConfig>;
  private readonly onCloseStalePage?:
    | ((providerId: string, sessionId: string) => Promise<void>)
    | undefined;
  private readonly onSessionsChanged?: (() => Promise<void>) | undefined;
  private readonly now: () => number;
  private readonly activeLeases = new Map<string, MutableActiveLease>();
  private gateChain: Promise<void> = Promise.resolve();

  public constructor(options: CapacityGateOptions) {
    this.ctx = options.ctx;
    this.getConfig = options.getConfig;
    this.onCloseStalePage = options.onCloseStalePage;
    this.onSessionsChanged = options.onSessionsChanged;
    this.now = options.now ?? (() => Date.now());
  }

  public releaseSessionLease(sessionId: string): void {
    for (const [key, entry] of this.activeLeases) {
      if (entry.sessionId === sessionId) {
        this.activeLeases.delete(key);
      }
    }
  }

  public getActiveSessionWeight(sessionId: string): number | undefined {
    const found = this.findLeaseBySessionId(sessionId);
    return found?.weight;
  }

  public async reclaimStaleLeases(options?: {
    readonly nowMs?: number | undefined;
  }): Promise<{ readonly reclaimedSessionIds: string[] }> {
    return await this.withGateLock(async () => {
      const config = await this.getConfig();
      const nowMs = options?.nowMs ?? this.now();
      return await this.reclaimExpiredLeasesUnlocked(config, nowMs);
    });
  }

  public async getSnapshot(options?: {
    readonly sweep?: boolean | undefined;
    readonly nowMs?: number | undefined;
  }): Promise<SubagentCapacitySnapshot> {
    return await this.withGateLock(async () => {
      const config = await this.getConfig();
      const nowMs = options?.nowMs ?? this.now();
      if (options?.sweep !== false) {
        await this.reclaimExpiredLeasesUnlocked(config, nowMs);
      }
      return await this.computeSnapshotUnlocked(config);
    });
  }

  public async acquireLease(request: AcquireCapacityLeaseRequest): Promise<AcquiredCapacityLease> {
    return await this.withGateLock(async () => {
      const config = await this.getConfig();
      const nowMs = this.now();
      await this.reclaimExpiredLeasesUnlocked(config, nowMs);

      const weight = resolveSessionWeight(request.mode, request.weight, config);
      const snapshot = await this.computeSnapshotUnlocked(config);

      const alreadyActiveForSameSession =
        request.existingSessionId !== undefined &&
        (await this.isSessionCurrentlyActiveUnlocked(request.existingSessionId));

      let rejectionReason: CapacityRejectionReason | null = null;
      if (request.priority === 'reserved') {
        if (weight > snapshot.reservedPool.availableWeight) {
          rejectionReason = 'RESERVED_WEIGHT_POOL_EXCEEDED';
        } else if (!alreadyActiveForSameSession && snapshot.tabs.availableReservedTabs < 1) {
          rejectionReason = 'RESERVED_TAB_LIMIT_EXCEEDED';
        }
      } else {
        if (weight > snapshot.standardPool.availableWeight) {
          rejectionReason = 'STANDARD_WEIGHT_POOL_EXCEEDED';
        } else if (!alreadyActiveForSameSession && snapshot.tabs.availableStandardTabs < 1) {
          rejectionReason = 'STANDARD_TAB_LIMIT_EXCEEDED';
        }
      }

      if (rejectionReason !== null) {
        const poolLabel = request.priority === 'reserved' ? 'reserved pool' : 'standard pool';
        const poolSnap =
          request.priority === 'reserved' ? snapshot.reservedPool : snapshot.standardPool;
        const availTabs =
          request.priority === 'reserved'
            ? snapshot.tabs.availableReservedTabs
            : snapshot.tabs.availableStandardTabs;
        throw new WmcError(
          'SUBAGENT_CAPACITY_EXCEEDED',
          `Subagent ${poolLabel} capacity exceeded (reason: ${rejectionReason}, requested weight ${weight}, available weight ${poolSnap.availableWeight}/${poolSnap.maxWeight}, available tabs ${availTabs}). Wait for active sessions to finish before dispatching.`,
          {
            details: {
              ...snapshot,
              capacity: snapshot,
              reason: rejectionReason,
              requestedPriority: request.priority,
              requestedMode: request.mode,
              requestedWeight: weight,
            },
          },
        );
      }

      const leaseKey = `lease_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
      const entry: MutableActiveLease = {
        leaseKey,
        sessionId: request.existingSessionId ?? null,
        provider: request.provider,
        projectAlias: request.projectAlias,
        priority: request.priority,
        mode: request.mode,
        weight,
        acquiredAtMs: nowMs,
      };
      this.activeLeases.set(leaseKey, entry);

      return {
        leaseKey,
        weight,
        bindSessionId: (sessionId: string) => {
          const current = this.activeLeases.get(leaseKey);
          if (current !== undefined) {
            current.sessionId = sessionId;
          }
        },
        release: () => {
          this.activeLeases.delete(leaseKey);
        },
      };
    });
  }

  private findLeaseBySessionId(sessionId: string): MutableActiveLease | null {
    for (const entry of this.activeLeases.values()) {
      if (entry.sessionId === sessionId) {
        return entry;
      }
    }
    return null;
  }

  private async isSessionCurrentlyActiveUnlocked(sessionId: string): Promise<boolean> {
    if (this.findLeaseBySessionId(sessionId) !== null) {
      return true;
    }
    const existing = await this.ctx.sessions.get(sessionId);
    return existing?.status === 'running';
  }

  private async reclaimExpiredLeasesUnlocked(
    config: SubagentConfig,
    nowMs: number,
  ): Promise<{ readonly reclaimedSessionIds: string[] }> {
    const leaseTimeoutMs = config.runningLeaseTimeoutMs ?? DEFAULT_RUNNING_LEASE_TIMEOUT_MS;
    const runningSessions = await this.ctx.sessions.list({ status: 'running' });
    const reclaimedSessionIds: string[] = [];

    for (const session of runningSessions) {
      const activeLease = this.findLeaseBySessionId(session.sessionId);
      const parsedLastActive = Date.parse(session.lastActiveAt);
      const parsedCreated = Date.parse(session.createdAt);
      const dbAnchorMs = Number.isFinite(parsedLastActive)
        ? parsedLastActive
        : Number.isFinite(parsedCreated)
          ? parsedCreated
          : nowMs;

      const expiredByDb = nowMs - dbAnchorMs >= leaseTimeoutMs;
      const expiredByMemory =
        activeLease !== null && nowMs - activeLease.acquiredAtMs >= leaseTimeoutMs;

      if (expiredByDb || expiredByMemory) {
        this.releaseSessionLease(session.sessionId);
        await this.onCloseStalePage?.(session.provider, session.sessionId).catch(() => undefined);
        await this.ctx.sessions.update(session.sessionId, {
          status: 'error',
          progressText: null,
          lastError: `Running lease timed out after ${Math.max(1, Math.round(leaseTimeoutMs / 60_000))} minutes and was automatically reclaimed`,
          lastActiveAt: new Date(nowMs).toISOString(),
        });
        reclaimedSessionIds.push(session.sessionId);
      }
    }

    for (const [key, entry] of this.activeLeases) {
      if (nowMs - entry.acquiredAtMs >= leaseTimeoutMs) {
        this.activeLeases.delete(key);
        if (entry.sessionId !== null) {
          await this.onCloseStalePage?.(entry.provider, entry.sessionId).catch(() => undefined);
        }
      }
    }

    if (reclaimedSessionIds.length > 0) {
      await this.onSessionsChanged?.();
    }

    return { reclaimedSessionIds };
  }

  private async computeSnapshotUnlocked(config: SubagentConfig): Promise<SubagentCapacitySnapshot> {
    const runningSessions = await this.ctx.sessions.list({ status: 'running' });
    const activeItems: EffectiveRunningItem[] = [];
    const seenSessionIds = new Set<string>();

    for (const session of runningSessions) {
      seenSessionIds.add(session.sessionId);
      const activeLease = this.findLeaseBySessionId(session.sessionId);
      const priority: SubagentPriority = activeLease?.priority ?? session.priority ?? 'standard';
      const defaultWeight = session.mode === 'task' ? config.taskWeight : config.chatWeight;
      const weight = activeLease?.weight ?? session.weight ?? defaultWeight;
      activeItems.push({
        key: `session:${session.sessionId}`,
        projectAlias: session.projectAlias,
        priority,
        weight,
      });
    }

    for (const lease of this.activeLeases.values()) {
      if (lease.sessionId !== null && seenSessionIds.has(lease.sessionId)) {
        continue;
      }
      if (lease.sessionId !== null) {
        seenSessionIds.add(lease.sessionId);
      }
      activeItems.push({
        key: `lease:${lease.leaseKey}`,
        projectAlias: lease.projectAlias,
        priority: lease.priority,
        weight: lease.weight,
      });
    }

    const maxTotalWeight = config.maxTotalWeight;
    const standardMaxWeight = config.standardPoolMaxWeight;
    const reservedMaxWeight = config.reservedPoolMaxWeight;
    const maxConcurrentTabs = Math.min(config.maxConcurrentTabs, MAX_CONCURRENT_TABS_HARD_CAP);
    const reservedPriorityTabs = Math.min(
      Math.max(config.reservedPriorityTabs, MIN_RESERVED_PRIORITY_TABS),
      Math.max(1, maxConcurrentTabs - 1),
    );
    const standardMaxTabs = Math.max(0, maxConcurrentTabs - reservedPriorityTabs);

    let standardUsedWeight = 0;
    let reservedUsedWeight = 0;
    let standardActiveTabs = 0;
    let reservedActiveTabs = 0;
    const byProjectMap = new Map<
      string,
      {
        projectAlias: string;
        priority: SubagentPriority;
        sessions: number;
        usedWeight: number;
      }
    >();

    for (const item of activeItems) {
      if (item.priority === 'reserved') {
        reservedUsedWeight += item.weight;
        reservedActiveTabs += 1;
      } else {
        standardUsedWeight += item.weight;
        standardActiveTabs += 1;
      }

      const groupKey = `${item.projectAlias}::${item.priority}`;
      const existingGroup = byProjectMap.get(groupKey);
      if (existingGroup !== undefined) {
        existingGroup.sessions += 1;
        existingGroup.usedWeight += item.weight;
      } else {
        byProjectMap.set(groupKey, {
          projectAlias: item.projectAlias,
          priority: item.priority,
          sessions: 1,
          usedWeight: item.weight,
        });
      }
    }

    const totalUsedWeight = standardUsedWeight + reservedUsedWeight;
    const remainingTotalWeight = Math.max(0, maxTotalWeight - totalUsedWeight);
    const activeTabs = standardActiveTabs + reservedActiveTabs;
    const remainingTotalTabs = Math.max(0, maxConcurrentTabs - activeTabs);

    const byProject: SubagentProjectCapacityItem[] = [...byProjectMap.values()].sort((a, b) => {
      const projCmp = a.projectAlias.localeCompare(b.projectAlias);
      if (projCmp !== 0) {
        return projCmp;
      }
      return a.priority.localeCompare(b.priority);
    });

    return {
      maxTotalWeight,
      standardPool: {
        maxWeight: standardMaxWeight,
        usedWeight: standardUsedWeight,
        availableWeight: Math.max(
          0,
          Math.min(standardMaxWeight - standardUsedWeight, remainingTotalWeight),
        ),
      },
      reservedPool: {
        maxWeight: reservedMaxWeight,
        usedWeight: reservedUsedWeight,
        availableWeight: Math.max(
          0,
          Math.min(reservedMaxWeight - reservedUsedWeight, remainingTotalWeight),
        ),
      },
      tabs: {
        maxConcurrentTabs,
        reservedPriorityTabs,
        activeTabs,
        standardActiveTabs,
        reservedActiveTabs,
        availableStandardTabs: Math.max(
          0,
          Math.min(standardMaxTabs - standardActiveTabs, remainingTotalTabs),
        ),
        availableReservedTabs: remainingTotalTabs,
      },
      byProject,
      activeRunningSessions: activeItems.length,
    };
  }

  private withGateLock<T>(operation: () => Promise<T>): Promise<T> {
    const prev = this.gateChain;
    const result = prev.then(() => operation());
    const next = result.then(
      () => undefined,
      () => undefined,
    );
    this.gateChain = next;
    return result;
  }
}
