import type { PluginRuntimeContext, PluginSessionFilter } from '@wmc/plugin-sdk';
import {
  DEFAULT_MAX_CONCURRENT_TABS,
  DEFAULT_MAX_TOTAL_WEIGHT,
  DEFAULT_RESERVED_POOL_MAX_WEIGHT,
  DEFAULT_RESERVED_PRIORITY_TABS,
  DEFAULT_RUNNING_LEASE_TIMEOUT_MS,
  DEFAULT_STANDARD_POOL_MAX_WEIGHT,
  DEFAULT_SUBAGENT_CONFIG,
  type ProjectConfig,
  SubagentCapacitySnapshotSchema,
  type SubagentConfig,
  type SubagentSession,
  WmcError,
} from '@wmc/shared';
import type { Page } from 'playwright-core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ManagedBrowserPool } from '../../browser/index.js';
import { createSubagentMcpTools } from '../../mcp/tools.js';
import { ProviderRegistry, type WebProvider } from '../../providers/index.js';
import { createSubagentActionHandler } from '../../ui/panel.js';
import { SubagentService } from '../subagent-service.js';

vi.mock('../../browser/executable-locator.js', () => ({
  locateRealBrowser: vi.fn(async () => ({
    channel: 'chrome',
    path: '/usr/bin/google-chrome',
  })),
}));

const SAMPLE_PROJECT: ProjectConfig = {
  alias: 'demo-workspace',
  rootPath: '/workspace/demo-workspace',
  description: 'Sample workspace for concurrency lease gate tests',
  enabled: true,
  permissions: { read: true, write: true, deleteMove: true, exec: true },
  commandTimeoutMs: 180_000,
  createdAt: '2026-12-10T00:00:00.000Z',
  updatedAt: '2026-12-10T00:00:00.000Z',
};

interface DeferredReply {
  readonly sessionUrl: string;
  resolve(reply?: string): void;
  reject(err: unknown): void;
}

function createGateHarness(options?: {
  readonly configOverrides?: Partial<SubagentConfig> | undefined;
  readonly initialNowMs?: number | undefined;
}) {
  let nowMs = options?.initialNowMs ?? Date.parse('2026-12-10T05:30:00.000Z');
  let settings: Record<string, unknown> = {
    ...DEFAULT_SUBAGENT_CONFIG,
    ...(options?.configOverrides ?? {}),
  };
  const store = new Map<string, SubagentSession>();
  const closedPageSessionIds: string[] = [];
  const pendingReplies: DeferredReply[] = [];
  const submittedPrompts: string[] = [];

  const mockProvider: WebProvider = {
    id: 'gemini-web',
    displayName: 'Gemini Web',
    baseUrl: 'https://gemini.google.com/app',
    resolveConversationUrl: (s) => s,
    checkLoggedIn: async () => true,
    openConversation: async () => undefined,
    inspectConversation: async () => ({
      conversationUrl: 'https://gemini.google.com/app/c',
      title: 'Sample',
      isGenerating: false,
      hasPendingConfirm: false,
      autoConfirmedCount: 0,
      progressText: null,
      messages: [],
      totalMessages: 0,
      truncated: false,
      turnCount: 1,
      latestReply: 'ok',
    }),
    submitPrompt: async (_page, params) => {
      submittedPrompts.push(params.prompt);
      const convUrl = `https://gemini.google.com/app/conv-${submittedPrompts.length}`;
      return {
        conversationUrl: convUrl,
        baselineCount: 0,
        baselineText: '',
        isNewSession: params.isNewSession,
      };
    },
    awaitReply: async (_page, handle) => {
      const convUrl = handle.conversationUrl ?? 'https://gemini.google.com/app/conv';
      const replyText = await new Promise<string>((resolve, reject) => {
        pendingReplies.push({
          sessionUrl: convUrl,
          resolve: (text = 'STATUS: PASS') => resolve(text),
          reject,
        });
      });
      return {
        reply: replyText,
        conversationUrl: convUrl,
        autoConfirmedCount: 0,
      };
    },
    sendPromptAndAwaitReply: async () => ({
      reply: 'STATUS: PASS',
      conversationUrl: 'https://gemini.google.com/app/conv',
      autoConfirmedCount: 0,
    }),
  };

  const matchesFilter = (item: SubagentSession, filter?: PluginSessionFilter): boolean => {
    if (filter?.provider !== undefined && item.provider !== filter.provider) {
      return false;
    }
    if (filter?.projectAlias !== undefined && item.projectAlias !== filter.projectAlias) {
      return false;
    }
    if (filter?.status !== undefined && item.status !== filter.status) {
      return false;
    }
    if (filter?.priority !== undefined && (item.priority ?? 'standard') !== filter.priority) {
      return false;
    }
    return true;
  };

  const ctx = {
    homeDir: '/tmp/wmc-gate-test',
    getSettings: async () => settings,
    updateSettings: async (patch: Record<string, unknown>) => {
      settings = { ...settings, ...patch };
      return settings;
    },
    getProject: async (alias: string) => (alias === SAMPLE_PROJECT.alias ? SAMPLE_PROJECT : null),
    listProjects: async () => [SAMPLE_PROJECT],
    queryActivityLogs: async () => [],
    recordActivityLog: async () => undefined,
    emitEvent: () => undefined,
    getPublicMcpEndpoint: async () => ({
      publicUrl: 'https://mcp.example.com',
      mcpUrl: 'https://mcp.example.com/mcp',
      localPort: 17881,
      tunnelRunning: true,
    }),
    sessions: {
      get: async (id: string) => store.get(id) ?? null,
      list: async (filter?: PluginSessionFilter) =>
        [...store.values()].filter((item) => matchesFilter(item, filter)),
      create: async (session: SubagentSession) => {
        store.set(session.sessionId, { ...session });
        return { ...session };
      },
      update: async (id: string, patch: Partial<SubagentSession>) => {
        const current = store.get(id);
        if (!current) {
          return null;
        }
        const updated: SubagentSession = { ...current, ...patch };
        store.set(id, updated);
        return { ...updated };
      },
      delete: async (id: string) => store.delete(id),
    },
  } as unknown as PluginRuntimeContext;

  const browserPool = {
    setIdleTimeoutMs: () => undefined,
    withSessionPage: async (_params: unknown, fn: (page: Page) => Promise<unknown>) =>
      await fn({ url: () => 'https://gemini.google.com/app/conv' } as unknown as Page),
    closeSessionPage: async (_providerId: string, sessionId: string) => {
      closedPageSessionIds.push(sessionId);
    },
    dispose: async () => undefined,
  } as unknown as ManagedBrowserPool;

  const providers = new ProviderRegistry();
  providers.register(mockProvider);

  const service = new SubagentService({
    ctx,
    providers,
    browserPool,
    now: () => nowMs,
  });

  return {
    service,
    store,
    pendingReplies,
    submittedPrompts,
    closedPageSessionIds,
    advanceTimeMs: (deltaMs: number) => {
      nowMs += deltaMs;
      return nowMs;
    },
    getNowMs: () => nowMs,
  };
}

describe('CapacityGate: dual weight pools (40+10), physical tab leases (5/2), ephemeral lifecycle, and stale lease reclamation', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('rejects 11th standard task session with 429 when standardPoolMaxWeight (40) is saturated while allowing reserved priority without starvation', async () => {
    const harness = createGateHarness({
      configOverrides: {
        maxTotalWeight: DEFAULT_MAX_TOTAL_WEIGHT, // 50
        standardPoolMaxWeight: DEFAULT_STANDARD_POOL_MAX_WEIGHT, // 40
        reservedPoolMaxWeight: DEFAULT_RESERVED_POOL_MAX_WEIGHT, // 10
        maxConcurrentTabs: 12, // 12 - 2 = 10 standard tab slots matching 10 * 4 = 40 weight
        reservedPriorityTabs: DEFAULT_RESERVED_PRIORITY_TABS, // 2
      },
    });

    const standardRuns = await Promise.all(
      Array.from({ length: 10 }, (_, idx) =>
        harness.service.runTask({
          project: 'demo-workspace',
          mode: 'task',
          priority: 'standard',
          prompt: `Run task worker #${idx + 1}`,
        }),
      ),
    );
    expect(standardRuns).toHaveLength(10);

    const fullSnap = await harness.service.getCapacitySnapshot();
    expect(fullSnap.standardPool).toEqual({
      maxWeight: 40,
      usedWeight: 40,
      availableWeight: 0,
    });
    expect(fullSnap.reservedPool).toEqual({
      maxWeight: 10,
      usedWeight: 0,
      availableWeight: 10,
    });
    expect(fullSnap.tabs).toEqual({
      maxConcurrentTabs: 12,
      reservedPriorityTabs: 2,
      activeTabs: 10,
      standardActiveTabs: 10,
      reservedActiveTabs: 0,
      availableStandardTabs: 0,
      availableReservedTabs: 2,
    });
    expect(fullSnap.activeRunningSessions).toBe(10);
    expect(fullSnap.byProject).toEqual([
      {
        projectAlias: 'demo-workspace',
        priority: 'standard',
        sessions: 10,
        usedWeight: 40,
      },
    ]);

    let caughtError: unknown = null;
    try {
      await harness.service.runTask({
        project: 'demo-workspace',
        mode: 'task',
        priority: 'standard',
        prompt: 'Overflow standard task #11',
      });
    } catch (err) {
      caughtError = err;
    }

    expect(caughtError).toBeInstanceOf(WmcError);
    const wmcErr = caughtError as WmcError;
    expect(wmcErr.code).toBe('SUBAGENT_CAPACITY_EXCEEDED');
    expect(wmcErr.statusCode).toBe(429);
    const parsedDetails = SubagentCapacitySnapshotSchema.safeParse(wmcErr.details);
    expect(parsedDetails.success).toBe(true);
    if (parsedDetails.success) {
      expect(parsedDetails.data.standardPool.usedWeight).toBe(40);
      expect(parsedDetails.data.standardPool.availableWeight).toBe(0);
      expect(parsedDetails.data.reservedPool.availableWeight).toBe(10);
      expect(parsedDetails.data.tabs.availableReservedTabs).toBe(2);
    }
    expect(harness.store.size).toBe(10);

    // Reserved priority session still dispatches cleanly from reserved pool (10 weight / 2 tabs)
    const reservedRun = await harness.service.runTask({
      project: 'demo-workspace',
      mode: 'task',
      priority: 'reserved',
      ephemeral: true,
      pure: true,
      prompt: 'Run high-priority verification',
    });
    expect(reservedRun.status).toBe('running');
    expect(reservedRun.priority).toBe('reserved');
    expect(reservedRun.ephemeral).toBe(true);
    expect(reservedRun.pure).toBe(true);

    const duringReservedSnap = await harness.service.getCapacitySnapshot();
    expect(duringReservedSnap.reservedPool.usedWeight).toBe(4);
    expect(duringReservedSnap.reservedPool.availableWeight).toBe(6);
    expect(duringReservedSnap.tabs.reservedActiveTabs).toBe(1);
    expect(duringReservedSnap.tabs.availableReservedTabs).toBe(1);

    for (const pending of harness.pendingReplies) {
      pending.resolve('STATUS: PASS');
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  });

  it('enforces default maxConcurrentTabs=5 and reservedPriorityTabs=2 (max 3 concurrent standard tabs)', async () => {
    const harness = createGateHarness();
    expect(DEFAULT_MAX_CONCURRENT_TABS).toBe(5);
    expect(DEFAULT_RESERVED_PRIORITY_TABS).toBe(2);

    const threeStandard = await Promise.all(
      Array.from({ length: 3 }, (_, idx) =>
        harness.service.runTask({
          project: 'demo-workspace',
          mode: 'task',
          prompt: `Standard tab #${idx + 1}`,
        }),
      ),
    );
    expect(threeStandard).toHaveLength(3);

    // Weight used is only 12/40, but standard tabs are 3/3 (5 - 2), so 4th standard session fails closed with 429
    await expect(
      harness.service.runTask({
        project: 'demo-workspace',
        mode: 'chat',
        async: true,
        prompt: '4th standard session exceeding standard tab cap',
      }),
    ).rejects.toMatchObject({
      code: 'SUBAGENT_CAPACITY_EXCEEDED',
      statusCode: 429,
    });

    // Two reserved priority sessions can still occupy the 2 reserved tab slots up to 5 total tabs
    const twoReserved = await Promise.all([
      harness.service.runTask({
        project: 'demo-workspace',
        mode: 'chat',
        priority: 'reserved',
        async: true,
        prompt: 'Reserved tab #1',
      }),
      harness.service.runTask({
        project: 'demo-workspace',
        mode: 'chat',
        priority: 'reserved',
        async: true,
        prompt: 'Reserved tab #2',
      }),
    ]);
    expect(twoReserved).toHaveLength(2);

    for (const pending of harness.pendingReplies) {
      pending.resolve('STATUS: PASS');
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  });

  it('ephemeral=true closes tab and releases capacity on turn end while preserving reply and blocking reuse', async () => {
    const harness = createGateHarness();
    const tools = createSubagentMcpTools(harness.service);
    const capacityTool = tools.find((t) => t.name === 'subagent_capacity');
    expect(capacityTool).toBeDefined();
    const actionHandler = createSubagentActionHandler(harness.service);

    const runPromise = harness.service.runTask({
      project: 'demo-workspace',
      mode: 'chat',
      priority: 'reserved',
      ephemeral: true,
      weight: 3,
      prompt: 'Execute single-turn review check',
    });

    while (harness.pendingReplies.length === 0) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }

    const midSnap = SubagentCapacitySnapshotSchema.parse(await actionHandler('capacity', {}));
    expect(midSnap.reservedPool.usedWeight).toBe(3);
    expect(midSnap.tabs.reservedActiveTabs).toBe(1);

    const expectedReply = 'REVIEW: PASS';
    harness.pendingReplies[0]?.resolve(expectedReply);

    const finished = await runPromise;
    expect(finished.status).toBe('closed');
    expect(finished.ephemeral).toBe(true);
    expect(finished.weight).toBe(3);
    expect(finished.reply).toBe(expectedReply);
    expect(harness.closedPageSessionIds).toContain(finished.sessionId);

    const afterSnap = SubagentCapacitySnapshotSchema.parse(await capacityTool?.handler({}));
    expect(afterSnap.reservedPool.usedWeight).toBe(0);
    expect(afterSnap.reservedPool.availableWeight).toBe(DEFAULT_RESERVED_POOL_MAX_WEIGHT);
    expect(afterSnap.tabs.reservedActiveTabs).toBe(0);
    expect(afterSnap.activeRunningSessions).toBe(0);

    const polled = await harness.service.pollSession(finished.sessionId);
    expect(polled.status).toBe('closed');
    expect(polled.reply).toBe(expectedReply);

    await expect(
      harness.service.runTask({
        project: 'demo-workspace',
        sessionId: finished.sessionId,
        prompt: 'Attempt to reuse closed ephemeral session',
      }),
    ).rejects.toMatchObject({
      code: 'INVALID_ARGUMENT',
    });
  });

  it('reclaims stale running leases after 35 minutes and closes abandoned browser tab', async () => {
    const harness = createGateHarness();
    const staleStartIso = new Date(harness.getNowMs()).toISOString();

    harness.store.set('session-stale', {
      sessionId: 'session-stale',
      provider: 'gemini-web',
      projectAlias: 'demo-workspace',
      mode: 'task',
      model: 'carbon',
      pure: false,
      priority: 'standard',
      ephemeral: false,
      weight: 4,
      conversationUrl: 'https://gemini.google.com/app/stale-conv',
      title: 'Stale Session',
      status: 'running',
      turnCount: 1,
      createdAt: staleStartIso,
      lastActiveAt: staleStartIso,
      lastError: null,
      progressText: 'Waiting for response…',
      lastReply: null,
    });

    // At 34 minutes: still active (4 weight + 1 tab)
    harness.advanceTimeMs(34 * 60_000);
    const beforeExpire = await harness.service.getCapacitySnapshot();
    expect(beforeExpire.standardPool.usedWeight).toBe(4);
    expect(beforeExpire.activeRunningSessions).toBe(1);

    // At 36 minutes (>= DEFAULT_RUNNING_LEASE_TIMEOUT_MS = 35 minutes): automatically reclaimed
    harness.advanceTimeMs(2 * 60_000);
    expect(36 * 60_000).toBeGreaterThan(DEFAULT_RUNNING_LEASE_TIMEOUT_MS);
    const afterExpire = await harness.service.getCapacitySnapshot();
    expect(afterExpire.standardPool.usedWeight).toBe(0);
    expect(afterExpire.activeRunningSessions).toBe(0);
    expect(harness.closedPageSessionIds).toContain('session-stale');

    const reclaimed = harness.store.get('session-stale');
    expect(reclaimed?.status).toBe('error');
    expect(reclaimed?.lastError).toContain('timed out');
    expect(reclaimed?.conversationUrl).toBe('https://gemini.google.com/app/stale-conv');
  });
});
