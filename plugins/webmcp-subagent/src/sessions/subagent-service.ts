import { join } from 'node:path';
import type { PluginRuntimeContext, PluginSessionFilter } from '@wmc/plugin-sdk';
import {
  DEFAULT_SUBAGENT_CONFIG,
  DEFAULT_SUBAGENT_WAIT_MANY_TIMEOUT_MS,
  DEFAULT_SUBAGENT_WAIT_MAX_REPLY_CHARS,
  DEFAULT_SUBAGENT_WAIT_POLL_INTERVAL_MS,
  MAX_SUBAGENT_WAIT_TIMEOUT_MS,
  type SubagentAttachInput,
  type SubagentAttachResult,
  type SubagentConfig,
  SubagentConfigSchema,
  type SubagentInspectInput,
  type SubagentInspectResult,
  type SubagentPollResult,
  type SubagentProviderStatus,
  type SubagentRunInput,
  SubagentRunInputSchema,
  type SubagentRunResult,
  type SubagentSession,
  type SubagentWaitManyInput,
  SubagentWaitManyInputSchema,
  type SubagentWaitManyItem,
  type SubagentWaitManyResult,
  type SubagentWindowMode,
  WmcError,
} from '@wmc/shared';
import {
  type DetectedBrowser,
  ManagedBrowserPool,
  launchCleanLoginBrowser,
  locateRealBrowser,
} from '../browser/index.js';
import { PROFILES_DIR_NAME, WEBMCP_SUBAGENT_PLUGIN_ID } from '../constants.js';
import type { ProviderRegistry, WebProvider } from '../providers/index.js';
import { formatZodIssues, hasPersistedBrowserProfile } from './helpers.js';
import { attachExistingSession, inspectSubagentSession } from './session-import.js';
import { SessionTaskQueue } from './session-pool.js';
import {
  type CompletedTurnMeta,
  executeSubagentTurn,
  resolveOrCreateSession,
} from './task-runner.js';

export const ROLLOVER_TURN_THRESHOLD = 30;
export const ROLLOVER_CUMULATIVE_CHARS_THRESHOLD = 300_000;
export const DEFAULT_POLL_MAX_REPLY_CHARS = 16_384;
export const LIST_REPLY_PREVIEW_MAX_CHARS = 200;
export const DEFAULT_LIST_SESSIONS_LIMIT = 10;
export const MAX_LIST_SESSIONS_LIMIT = 200;

export function truncateWaitReply(
  reply: string | null,
  maxReplyChars: number,
): {
  readonly reply: string | null;
  readonly replyTruncated: boolean;
  readonly replyChars: number;
} {
  if (reply === null) {
    return { reply: null, replyTruncated: false, replyChars: 0 };
  }
  const replyChars = reply.length;
  if (maxReplyChars <= 0 || replyChars <= maxReplyChars) {
    return { reply, replyTruncated: false, replyChars };
  }
  if (maxReplyChars === 1) {
    return { reply: '…', replyTruncated: true, replyChars };
  }
  return {
    reply: `${reply.slice(0, maxReplyChars - 1)}…`,
    replyTruncated: true,
    replyChars,
  };
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface CompactSubagentSessionListResponse {
  readonly sessions: CompactSubagentSessionItem[];
  readonly totalCount: number;
  readonly limit: number;
  readonly offset: number;
  readonly hasMore: boolean;
}

export interface CompactSubagentSessionItem extends SubagentSession {
  readonly lastReplyPreview: string | null;
  readonly replyChars: number;
  readonly cumulativeReplyChars: number;
  readonly rolloverRecommended: boolean;
}

export interface CompactSubagentPollResult extends SubagentPollResult {
  readonly replyTruncated: boolean;
  readonly replyChars: number;
  readonly cumulativeReplyChars: number;
  readonly rolloverRecommended: boolean;
}

export interface SubagentServiceOptions {
  readonly ctx: PluginRuntimeContext;
  readonly providers: ProviderRegistry;
  readonly browserPool?: ManagedBrowserPool | undefined;
  readonly taskQueue?: SessionTaskQueue | undefined;
}

export interface LoginProviderResult {
  readonly provider: string;
  readonly profileDir: string;
  readonly pid: number | null;
  readonly startUrl: string;
}

export interface OpenSessionHeadedResult {
  readonly sessionId: string;
  readonly provider: string;
  readonly url: string;
}

interface ProviderLoginCacheEntry {
  readonly loggedIn: boolean;
  readonly lastCheckedAt: string;
}

/**
 * 网页子代理核心编排服务：串联 Provider 注册表、受控浏览器池、会话串行队列与本机活动日志归集。
 */
export class SubagentService {
  private readonly ctx: PluginRuntimeContext;
  private readonly providers: ProviderRegistry;
  private readonly browserPool: ManagedBrowserPool;
  private readonly taskQueue: SessionTaskQueue;
  private readonly loginStatusCache = new Map<string, ProviderLoginCacheEntry>();
  private readonly completedTurnMeta = new Map<string, CompletedTurnMeta>();
  private readonly runningTurnStartMs = new Map<string, number>();
  private readonly cumulativeReplyChars = new Map<string, number>();

  public constructor(options: SubagentServiceOptions) {
    this.ctx = options.ctx;
    this.providers = options.providers;
    this.browserPool = options.browserPool ?? new ManagedBrowserPool();
    this.taskQueue = options.taskQueue ?? new SessionTaskQueue();
  }

  public async getConfig(): Promise<SubagentConfig> {
    const raw = await this.ctx.getSettings();
    const parsed = SubagentConfigSchema.safeParse(raw ?? {});
    const config = parsed.success ? parsed.data : { ...DEFAULT_SUBAGENT_CONFIG };
    this.browserPool.setIdleTimeoutMs(config.idleTimeoutMs);
    return config;
  }

  public async updateSettings(patch: Record<string, unknown>): Promise<SubagentConfig> {
    const current = await this.getConfig();
    const parsed = SubagentConfigSchema.safeParse({ ...current, ...patch });
    if (!parsed.success) {
      throw new WmcError(
        'INVALID_ARGUMENT',
        `子代理插件配置无效: ${formatZodIssues(parsed.error.issues)}`,
      );
    }
    const nextConfig = parsed.data;
    await this.ctx.updateSettings({ ...nextConfig });
    this.browserPool.setIdleTimeoutMs(nextConfig.idleTimeoutMs);
    this.emitPluginUpdated();
    return nextConfig;
  }

  public async getProviderStatuses(options?: {
    readonly verifyLive?: boolean | undefined;
  }): Promise<SubagentProviderStatus[]> {
    const config = await this.getConfig();
    const detectedBrowser = await locateRealBrowser(config.browserExecutablePath || undefined);
    const statuses: SubagentProviderStatus[] = [];

    for (const provider of this.providers.list()) {
      const profileDir = this.getProfileDir(provider.id);
      const hasProfile = await hasPersistedBrowserProfile(profileDir);
      let cached = this.loginStatusCache.get(provider.id);

      if (options?.verifyLive === true && detectedBrowser !== null && hasProfile) {
        const verified = await this.verifyProviderLoginLive(
          provider,
          profileDir,
          detectedBrowser.path,
          config.windowMode,
        );
        cached = {
          loggedIn: verified,
          lastCheckedAt: new Date().toISOString(),
        };
        this.loginStatusCache.set(provider.id, cached);
      }

      statuses.push({
        id: provider.id,
        displayName: provider.displayName,
        loggedIn: cached !== undefined ? cached.loggedIn : hasProfile,
        profileDir,
        lastCheckedAt: cached?.lastCheckedAt ?? null,
        browserExecutable: detectedBrowser?.path ?? null,
      });
    }

    return statuses;
  }

  public async loginProvider(providerId?: string): Promise<LoginProviderResult> {
    const config = await this.getConfig();
    const provider = this.resolveProvider(providerId ?? config.defaultProvider);
    const browser = await this.requireBrowser(config);
    const profileDir = this.getProfileDir(provider.id);

    // 释放同一 Provider 的空闲受控实例，避免 Chrome 锁定 userDataDir 导致登录窗口启动失败
    await this.browserPool.closeProviderIfIdle(provider.id);
    this.loginStatusCache.delete(provider.id);

    const launchResult = await launchCleanLoginBrowser({
      executablePath: browser.path,
      profileDir,
      startUrl: provider.baseUrl,
    });
    this.emitPluginUpdated();

    return {
      provider: provider.id,
      profileDir: launchResult.profileDir,
      pid: launchResult.pid,
      startUrl: launchResult.startUrl,
    };
  }

  public async runTask(
    rawInput: SubagentRunInput,
    options?: { readonly waitTimeoutMs?: number | undefined },
  ): Promise<SubagentRunResult> {
    const parsed = SubagentRunInputSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new WmcError(
        'INVALID_ARGUMENT',
        `子代理任务参数无效: ${formatZodIssues(parsed.error.issues)}`,
      );
    }

    const input = parsed.data;
    const project = await this.ctx.getProject(input.project);
    if (project === null) {
      throw new WmcError('PROJECT_NOT_FOUND', `项目 "${input.project}" 不存在。`);
    }
    if (!project.enabled) {
      throw new WmcError('PROJECT_DISABLED', `项目 "${input.project}" 已停用，无法调度子代理。`);
    }

    const config = await this.getConfig();
    const browser = await this.requireBrowser(config);
    const windowMode: SubagentWindowMode = input.windowMode ?? config.windowMode;
    const waitRequested = input.wait === true;
    const { session, provider, mode, model, pure } = await resolveOrCreateSession({
      ctx: this.ctx,
      input,
      config,
      resolveProvider: (providerId) => this.resolveProvider(providerId),
      onSessionsChanged: () => this.broadcastSessions(),
    });

    // task（Work 沙箱）模式默认走异步派发防超时阻塞；chat 模式默认同步等待，均可由 input.async 显式覆盖；
    // 显式 wait=true 时阻塞等至完成返回（上限 600_000ms）。
    const asyncMode = waitRequested ? true : (input.async ?? mode === 'task');

    if (!asyncMode) {
      this.runningTurnStartMs.set(session.sessionId, performance.now());
      try {
        return await this.taskQueue.enqueue(session.sessionId, async () => {
          const result = await executeSubagentTurn({
            ctx: this.ctx,
            browserPool: this.browserPool,
            sessionId: session.sessionId,
            provider,
            profileDir: this.getProfileDir(provider.id),
            project,
            userPrompt: input.prompt,
            mode,
            model,
            pure,
            windowMode,
            browser,
            config,
            onTurnCompleted: (meta) => {
              this.completedTurnMeta.set(session.sessionId, meta);
            },
            onLoginStateObserved: (id, loggedIn, lastCheckedAt) => {
              this.loginStatusCache.set(id, { loggedIn, lastCheckedAt });
            },
            onSessionsChanged: () => this.broadcastSessions(),
          });
          this.addCumulativeReplyChars(session.sessionId, result.reply.length);
          return result;
        });
      } finally {
        this.runningTurnStartMs.delete(session.sessionId);
      }
    }

    if (!waitRequested && this.taskQueue.isSessionBusy(session.sessionId)) {
      throw new WmcError(
        'SUBAGENT_BUSY',
        `会话 "${session.sessionId}" 正在执行任务，请先调用 subagent_poll 等待完成或新建会话。`,
      );
    }

    const dispatchStart = performance.now();
    this.runningTurnStartMs.set(session.sessionId, dispatchStart);

    let resolveSubmitted: ((info: { readonly conversationUrl: string | null }) => void) | null =
      null;
    let rejectSubmitted: ((error: unknown) => void) | null = null;
    let settledSubmitted = false;

    const submittedPromise = new Promise<{ readonly conversationUrl: string | null }>(
      (resolve, reject) => {
        resolveSubmitted = resolve;
        rejectSubmitted = reject;
      },
    );

    const backgroundExecution = this.taskQueue.enqueue(session.sessionId, async () => {
      try {
        return await executeSubagentTurn({
          ctx: this.ctx,
          browserPool: this.browserPool,
          sessionId: session.sessionId,
          provider,
          profileDir: this.getProfileDir(provider.id),
          project,
          userPrompt: input.prompt,
          mode,
          model,
          pure,
          windowMode,
          browser,
          config,
          onSubmitted: (info) => {
            if (!settledSubmitted) {
              settledSubmitted = true;
              resolveSubmitted?.(info);
            }
          },
          onTurnCompleted: (meta) => {
            this.completedTurnMeta.set(session.sessionId, meta);
          },
          onLoginStateObserved: (id, loggedIn, lastCheckedAt) => {
            this.loginStatusCache.set(id, { loggedIn, lastCheckedAt });
          },
          onSessionsChanged: () => this.broadcastSessions(),
        });
      } finally {
        this.runningTurnStartMs.delete(session.sessionId);
      }
    });

    backgroundExecution.then(
      (completed) => {
        this.addCumulativeReplyChars(session.sessionId, completed.reply.length);
        if (!settledSubmitted) {
          settledSubmitted = true;
          resolveSubmitted?.({ conversationUrl: completed.conversationUrl });
        }
      },
      (error: unknown) => {
        if (!settledSubmitted) {
          settledSubmitted = true;
          rejectSubmitted?.(error);
        }
      },
    );

    if (waitRequested) {
      submittedPromise.catch(() => undefined);
      const waitCapMs = Math.min(
        Math.max(1, options?.waitTimeoutMs ?? MAX_SUBAGENT_WAIT_TIMEOUT_MS),
        MAX_SUBAGENT_WAIT_TIMEOUT_MS,
      );
      let timerId: ReturnType<typeof setTimeout> | undefined;
      const outcome = await Promise.race([
        backgroundExecution.then((completed) => ({ kind: 'done' as const, completed })),
        new Promise<{ readonly kind: 'timeout' }>((resolve) => {
          timerId = setTimeout(() => resolve({ kind: 'timeout' }), waitCapMs);
        }),
      ]).finally(() => {
        if (timerId !== undefined) {
          clearTimeout(timerId);
        }
      });

      if (outcome.kind === 'done') {
        return {
          ...outcome.completed,
          async: false,
        };
      }

      backgroundExecution.catch(() => undefined);
      const latest = await this.ctx.sessions.get(session.sessionId);
      return {
        sessionId: session.sessionId,
        provider: provider.id,
        project: project.alias,
        mode,
        model,
        pure,
        status: latest?.status ?? 'running',
        async: true,
        reply: latest?.lastReply ?? '',
        progressText: latest?.progressText ?? '已达单次阻塞等待上限（600s），任务仍在后台继续运行…',
        conversationUrl: latest?.conversationUrl ?? null,
        durationMs: Math.max(0, Math.round(performance.now() - dispatchStart)),
        toolChanges: [],
      };
    }

    const submitted = await submittedPromise;
    return {
      sessionId: session.sessionId,
      provider: provider.id,
      project: project.alias,
      mode,
      model,
      pure,
      status: 'running',
      async: true,
      reply: '',
      progressText: mode === 'task' ? '云端沙箱任务执行中…' : '子代理正在生成回复…',
      conversationUrl: submitted.conversationUrl,
      durationMs: Math.max(0, Math.round(performance.now() - dispatchStart)),
      toolChanges: [],
    };
  }

  public async waitManySessions(
    rawInput: SubagentWaitManyInput,
    options?: { readonly sleepFn?: ((ms: number) => Promise<void>) | undefined },
  ): Promise<SubagentWaitManyResult> {
    return await this.waitMany(rawInput, options);
  }

  public async waitMany(
    rawInput: SubagentWaitManyInput,
    options?: { readonly sleepFn?: ((ms: number) => Promise<void>) | undefined },
  ): Promise<SubagentWaitManyResult> {
    const clampedInput =
      typeof rawInput.timeoutMs === 'number' && rawInput.timeoutMs > MAX_SUBAGENT_WAIT_TIMEOUT_MS
        ? { ...rawInput, timeoutMs: MAX_SUBAGENT_WAIT_TIMEOUT_MS }
        : rawInput;
    const parsed = SubagentWaitManyInputSchema.safeParse(clampedInput);
    if (!parsed.success) {
      throw new WmcError(
        'INVALID_ARGUMENT',
        `subagent_wait_many 参数无效: ${formatZodIssues(parsed.error.issues)}`,
      );
    }

    const input = parsed.data;
    const uniqueIds = [
      ...new Set(input.sessionIds.map((id) => id.trim()).filter((id) => id.length > 0)),
    ];
    if (uniqueIds.length === 0) {
      throw new WmcError('INVALID_ARGUMENT', 'sessionIds 不能为空。');
    }

    const timeoutMs = Math.min(
      Math.max(1, input.timeoutMs ?? DEFAULT_SUBAGENT_WAIT_MANY_TIMEOUT_MS),
      MAX_SUBAGENT_WAIT_TIMEOUT_MS,
    );
    const pollIntervalMs = Math.max(
      1,
      input.pollIntervalMs ?? DEFAULT_SUBAGENT_WAIT_POLL_INTERVAL_MS,
    );
    const maxReplyChars = input.maxReplyChars ?? DEFAULT_SUBAGENT_WAIT_MAX_REPLY_CHARS;
    const sleepFn = options?.sleepFn ?? defaultSleep;

    const startPerf = performance.now();
    const deadlinePerf = startPerf + timeoutMs;
    const snapshots = new Map<string, SubagentPollResult>();

    while (true) {
      const pendingIds = uniqueIds.filter((id) => {
        const snap = snapshots.get(id);
        return snap === undefined || snap.status === 'running';
      });
      if (pendingIds.length > 0) {
        const results = await Promise.all(pendingIds.map((id) => this.pollSession(id)));
        for (const res of results) {
          snapshots.set(res.sessionId, res);
        }
      }

      const stillRunning = uniqueIds.some((id) => snapshots.get(id)?.status === 'running');
      if (!stillRunning) {
        break;
      }

      const remainingMs = deadlinePerf - performance.now();
      if (remainingMs <= 0) {
        break;
      }
      await sleepFn(Math.min(pollIntervalMs, Math.ceil(remainingMs)));
    }

    const items: SubagentWaitManyItem[] = uniqueIds.map((id) => {
      const snap = snapshots.get(id);
      if (snap === undefined) {
        throw new WmcError('INTERNAL_ERROR', `未能读取会话 "${id}" 的轮询快照。`);
      }
      const truncated = truncateWaitReply(snap.reply, maxReplyChars);
      const tracked = this.cumulativeReplyChars.get(snap.sessionId) ?? 0;
      const cumulativeChars = Math.max(tracked, truncated.replyChars);
      const rolloverRecommended =
        snap.turnCount >= ROLLOVER_TURN_THRESHOLD ||
        cumulativeChars >= ROLLOVER_CUMULATIVE_CHARS_THRESHOLD;
      return {
        sessionId: snap.sessionId,
        provider: snap.provider,
        project: snap.project,
        mode: snap.mode,
        model: snap.model,
        ...(snap.pure !== undefined ? { pure: snap.pure } : {}),
        status: snap.status,
        turnCount: snap.turnCount,
        durationMs: snap.durationMs,
        conversationUrl: snap.conversationUrl,
        progressText: snap.progressText,
        reply: truncated.reply,
        replyTruncated: truncated.replyTruncated,
        replyChars: truncated.replyChars,
        toolChangeCount: snap.toolChanges.length,
        lastError: snap.lastError,
        rolloverRecommended,
      };
    });

    let completedCount = 0;
    let runningCount = 0;
    let errorCount = 0;
    for (const item of items) {
      if (item.status === 'running') {
        runningCount += 1;
      } else {
        completedCount += 1;
      }
      if (item.status === 'error') {
        errorCount += 1;
      }
    }

    const allCompleted = runningCount === 0;
    return {
      allCompleted,
      timedOut: !allCompleted,
      elapsedMs: Math.max(0, Math.round(performance.now() - startPerf)),
      total: items.length,
      completedCount,
      runningCount,
      errorCount,
      sessions: items,
    };
  }

  public async pollSession(
    sessionId: string,
    options?: {
      readonly live?: boolean | undefined;
      readonly windowMode?: SubagentWindowMode | undefined;
    },
  ): Promise<SubagentPollResult> {
    const trimmedId = sessionId.trim();
    if (trimmedId.length === 0) {
      throw new WmcError('INVALID_ARGUMENT', 'sessionId 不能为空。');
    }

    let session = await this.ctx.sessions.get(trimmedId);
    if (session === null) {
      throw new WmcError('INVALID_ARGUMENT', `未找到会话 "${trimmedId}"。`);
    }

    if (
      options?.live === true &&
      !this.taskQueue.isSessionBusy(trimmedId) &&
      session.conversationUrl !== null &&
      session.conversationUrl.trim().length > 0
    ) {
      await this.inspectSession({
        sessionId: trimmedId,
        windowMode: options.windowMode,
      });
      session = (await this.ctx.sessions.get(trimmedId)) ?? session;
    }

    const completedMeta = this.completedTurnMeta.get(trimmedId);
    const runningStart = this.runningTurnStartMs.get(trimmedId);
    const durationMs =
      session.status === 'running' && runningStart !== undefined
        ? Math.max(0, Math.round(performance.now() - runningStart))
        : (completedMeta?.durationMs ?? null);

    return {
      sessionId: session.sessionId,
      provider: session.provider,
      project: session.projectAlias,
      mode: session.mode,
      model: session.model,
      pure: session.pure,
      status: session.status,
      turnCount: session.turnCount,
      title: session.title,
      conversationUrl: session.conversationUrl,
      progressText: session.progressText,
      reply: session.lastReply,
      lastError: session.lastError,
      durationMs,
      toolChanges: completedMeta !== undefined ? [...completedMeta.toolChanges] : [],
      lastActiveAt: session.lastActiveAt,
    };
  }

  public async attachSession(rawInput: SubagentAttachInput): Promise<SubagentAttachResult> {
    const config = await this.getConfig();
    return await attachExistingSession(this.createInspectDeps(config), rawInput);
  }

  public async inspectSession(rawInput: SubagentInspectInput): Promise<SubagentInspectResult> {
    const config = await this.getConfig();
    return await inspectSubagentSession(this.createInspectDeps(config), rawInput);
  }

  public getRolloverMeta(session: Pick<SubagentSession, 'sessionId' | 'turnCount' | 'lastReply'>): {
    readonly cumulativeReplyChars: number;
    readonly rolloverRecommended: boolean;
  } {
    const tracked = this.cumulativeReplyChars.get(session.sessionId) ?? 0;
    const baseline = Math.max(tracked, session.lastReply?.length ?? 0);
    const rolloverRecommended =
      session.turnCount >= ROLLOVER_TURN_THRESHOLD ||
      baseline >= ROLLOVER_CUMULATIVE_CHARS_THRESHOLD;
    return {
      cumulativeReplyChars: baseline,
      rolloverRecommended,
    };
  }

  public formatCompactSessionList(
    sessions: readonly SubagentSession[],
    options?: {
      readonly compact?: boolean | undefined;
      readonly includeReply?: boolean | undefined;
    },
  ): CompactSubagentSessionItem[] {
    const includeFullReply = options?.includeReply === true || options?.compact === false;
    return sessions.map((session) => {
      const rawReply = session.lastReply;
      const replyChars = rawReply?.length ?? 0;
      const preview =
        rawReply === null
          ? null
          : rawReply.length <= LIST_REPLY_PREVIEW_MAX_CHARS
            ? rawReply
            : `${rawReply.slice(0, LIST_REPLY_PREVIEW_MAX_CHARS - 1)}…`;
      const meta = this.getRolloverMeta(session);
      return {
        ...session,
        lastReply: includeFullReply ? rawReply : null,
        lastReplyPreview: preview,
        replyChars,
        cumulativeReplyChars: meta.cumulativeReplyChars,
        rolloverRecommended: meta.rolloverRecommended,
      };
    });
  }

  public formatCompactSessionListPage(
    sessions: readonly SubagentSession[],
    options?: {
      readonly compact?: boolean | undefined;
      readonly includeReply?: boolean | undefined;
      readonly limit?: number | undefined;
      readonly offset?: number | undefined;
    },
  ): CompactSubagentSessionListResponse {
    const rawLimit = options?.limit ?? DEFAULT_LIST_SESSIONS_LIMIT;
    const effectiveLimit =
      rawLimit <= 0 ? MAX_LIST_SESSIONS_LIMIT : Math.min(rawLimit, MAX_LIST_SESSIONS_LIMIT);
    const offset = Math.max(0, options?.offset ?? 0);
    const totalCount = sessions.length;
    const sliced = sessions.slice(offset, offset + effectiveLimit);
    return {
      sessions: this.formatCompactSessionList(sliced, {
        compact: options?.compact,
        includeReply: options?.includeReply,
      }),
      totalCount,
      limit: effectiveLimit,
      offset,
      hasMore: offset + sliced.length < totalCount,
    };
  }

  public formatCompactPollResult(
    pollResult: SubagentPollResult,
    options?: { readonly maxReplyChars?: number | undefined },
  ): CompactSubagentPollResult {
    const maxReplyChars = options?.maxReplyChars ?? DEFAULT_POLL_MAX_REPLY_CHARS;
    const rawReply = pollResult.reply;
    const replyChars = rawReply?.length ?? 0;
    const tracked = this.cumulativeReplyChars.get(pollResult.sessionId) ?? 0;
    const cumulativeReplyChars = Math.max(tracked, replyChars);
    const rolloverRecommended =
      pollResult.turnCount >= ROLLOVER_TURN_THRESHOLD ||
      cumulativeReplyChars >= ROLLOVER_CUMULATIVE_CHARS_THRESHOLD;

    if (rawReply === null || maxReplyChars <= 0 || rawReply.length <= maxReplyChars) {
      return {
        ...pollResult,
        replyTruncated: false,
        replyChars,
        cumulativeReplyChars,
        rolloverRecommended,
      };
    }

    const clipped = `${rawReply.slice(0, maxReplyChars)}\n...[已按 ${maxReplyChars} 字符上限截断，原文共 ${replyChars} 字符]`;
    return {
      ...pollResult,
      reply: clipped,
      replyTruncated: true,
      replyChars,
      cumulativeReplyChars,
      rolloverRecommended,
    };
  }

  private addCumulativeReplyChars(sessionId: string, delta: number): void {
    if (delta <= 0) {
      return;
    }
    this.cumulativeReplyChars.set(
      sessionId,
      (this.cumulativeReplyChars.get(sessionId) ?? 0) + delta,
    );
  }

  public async listSessions(filter?: PluginSessionFilter): Promise<SubagentSession[]> {
    return await this.ctx.sessions.list(filter);
  }

  public async closeSession(
    sessionId: string,
    options?: { readonly force?: boolean | undefined },
  ): Promise<SubagentSession> {
    const trimmedId = sessionId.trim();
    if (trimmedId.length === 0) {
      throw new WmcError('INVALID_ARGUMENT', 'sessionId 不能为空。');
    }

    const existing = await this.ctx.sessions.get(trimmedId);
    if (existing === null) {
      throw new WmcError('INVALID_ARGUMENT', `未找到会话 "${trimmedId}"。`);
    }
    if (this.taskQueue.isSessionBusy(trimmedId) && options?.force !== true) {
      throw new WmcError('SUBAGENT_BUSY', `会话 "${trimmedId}" 正在执行任务，无法关闭。`);
    }

    await this.browserPool.closeSessionPage(existing.provider, trimmedId);
    this.completedTurnMeta.delete(trimmedId);
    this.cumulativeReplyChars.delete(trimmedId);
    this.runningTurnStartMs.delete(trimmedId);
    const updated = await this.ctx.sessions.update(trimmedId, {
      status: 'closed',
      progressText: null,
      lastActiveAt: new Date().toISOString(),
    });
    await this.broadcastSessions();
    return updated ?? { ...existing, status: 'closed' };
  }

  public async openSessionHeaded(sessionId: string): Promise<OpenSessionHeadedResult> {
    const trimmedId = sessionId.trim();
    if (trimmedId.length === 0) {
      throw new WmcError('INVALID_ARGUMENT', 'sessionId 不能为空。');
    }

    const existing = await this.ctx.sessions.get(trimmedId);
    if (existing === null) {
      throw new WmcError('INVALID_ARGUMENT', `未找到会话 "${trimmedId}"。`);
    }

    const config = await this.getConfig();
    const provider = this.resolveProvider(existing.provider);
    const browser = await this.requireBrowser(config);
    const targetUrl = existing.conversationUrl ?? provider.baseUrl;

    await this.browserPool.openUrlInHeadedMode({
      providerId: provider.id,
      profileDir: this.getProfileDir(provider.id),
      executablePath: browser.path,
      url: targetUrl,
      sessionId: existing.sessionId,
    });

    return {
      sessionId: existing.sessionId,
      provider: provider.id,
      url: targetUrl,
    };
  }

  public async dispose(): Promise<void> {
    await this.browserPool.dispose();
  }

  private createInspectDeps(config: SubagentConfig) {
    return {
      ctx: this.ctx,
      browserPool: this.browserPool,
      taskQueue: this.taskQueue,
      config,
      resolveProvider: (providerId: string) => this.resolveProvider(providerId),
      requireBrowser: (cfg: SubagentConfig) => this.requireBrowser(cfg),
      onLoginStateObserved: (providerId: string, loggedIn: boolean, checkedAt: string) => {
        this.loginStatusCache.set(providerId, { loggedIn, lastCheckedAt: checkedAt });
      },
      onSessionsChanged: () => this.broadcastSessions(),
    };
  }

  private getProfileDir(providerId: string): string {
    return join(this.ctx.homeDir, PROFILES_DIR_NAME, providerId);
  }

  private resolveProvider(providerId: string): WebProvider {
    const provider = this.providers.get(providerId);
    if (provider === null) {
      throw new WmcError('INVALID_ARGUMENT', `未注册的网页子代理 Provider: "${providerId}"。`);
    }
    return provider;
  }

  private async requireBrowser(config: SubagentConfig): Promise<DetectedBrowser> {
    const browser = await locateRealBrowser(config.browserExecutablePath || undefined);
    if (browser === null) {
      throw new WmcError(
        'SUBAGENT_ERROR',
        '未在本机检测到可用的 Chrome 或 Edge 浏览器，请在插件设置中指定可执行文件路径。',
      );
    }
    return browser;
  }

  private async verifyProviderLoginLive(
    provider: WebProvider,
    profileDir: string,
    executablePath: string,
    windowMode: SubagentWindowMode,
  ): Promise<boolean> {
    try {
      return await this.browserPool.withTemporaryPage(
        {
          providerId: provider.id,
          profileDir,
          executablePath,
          windowMode,
        },
        async (page) => await provider.checkLoggedIn(page),
      );
    } catch {
      return false;
    }
  }

  private async broadcastSessions(): Promise<void> {
    const sessions = await this.ctx.sessions.list();
    this.ctx.emitEvent({
      type: 'sessions_updated',
      timestamp: new Date().toISOString(),
      data: { sessions },
    });
  }

  private emitPluginUpdated(): void {
    this.ctx.emitEvent({
      type: 'plugin_updated',
      timestamp: new Date().toISOString(),
      data: { pluginId: WEBMCP_SUBAGENT_PLUGIN_ID },
    });
  }
}
