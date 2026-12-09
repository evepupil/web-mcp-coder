import { join } from 'node:path';
import type { PluginRuntimeContext, PluginSessionFilter } from '@wmc/plugin-sdk';
import {
  DEFAULT_SUBAGENT_CONFIG,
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

  public async runTask(rawInput: SubagentRunInput): Promise<SubagentRunResult> {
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
    const { session, provider, mode, model, pure } = await resolveOrCreateSession({
      ctx: this.ctx,
      input,
      config,
      resolveProvider: (providerId) => this.resolveProvider(providerId),
      onSessionsChanged: () => this.broadcastSessions(),
    });

    // task（Work 沙箱）模式默认走异步派发防超时阻塞；chat 模式默认同步等待，均可由 input.async 显式覆盖
    const asyncMode = input.async ?? mode === 'task';

    if (!asyncMode) {
      this.runningTurnStartMs.set(session.sessionId, performance.now());
      try {
        return await this.taskQueue.enqueue(session.sessionId, async () => {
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
            onTurnCompleted: (meta) => {
              this.completedTurnMeta.set(session.sessionId, meta);
            },
            onLoginStateObserved: (id, loggedIn, lastCheckedAt) => {
              this.loginStatusCache.set(id, { loggedIn, lastCheckedAt });
            },
            onSessionsChanged: () => this.broadcastSessions(),
          });
        });
      } finally {
        this.runningTurnStartMs.delete(session.sessionId);
      }
    }

    if (this.taskQueue.isSessionBusy(session.sessionId)) {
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

  public async listSessions(filter?: PluginSessionFilter): Promise<SubagentSession[]> {
    return await this.ctx.sessions.list(filter);
  }

  public async closeSession(sessionId: string): Promise<SubagentSession> {
    const trimmedId = sessionId.trim();
    if (trimmedId.length === 0) {
      throw new WmcError('INVALID_ARGUMENT', 'sessionId 不能为空。');
    }

    const existing = await this.ctx.sessions.get(trimmedId);
    if (existing === null) {
      throw new WmcError('INVALID_ARGUMENT', `未找到会话 "${trimmedId}"。`);
    }
    if (this.taskQueue.isSessionBusy(trimmedId)) {
      throw new WmcError('SUBAGENT_BUSY', `会话 "${trimmedId}" 正在执行任务，无法关闭。`);
    }

    await this.browserPool.closeSessionPage(existing.provider, trimmedId);
    this.completedTurnMeta.delete(trimmedId);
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
