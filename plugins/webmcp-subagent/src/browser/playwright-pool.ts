import { DEFAULT_SESSION_IDLE_TIMEOUT_MS, WmcError } from '@wmc/shared';
import type { Page } from 'playwright-core';
import { DEFAULT_NAVIGATION_TIMEOUT_MS, DEFAULT_TAB_IDLE_RELEASE_MS } from '../constants.js';
import { IdleEvictionTracker } from '../sessions/session-pool.js';
import {
  type LaunchBrowserSessionOptions,
  ManagedBrowserSession,
  evictIdleSessionPages,
} from './browser-session.js';

export {
  HEADLESS_INSTANT_MOTION_CSS,
  HEADLESS_TELEMETRY_BLOCK_PATTERN,
  type LaunchBrowserSessionOptions,
  ManagedBrowserSession,
  SAFE_HEADLESS_CHROME_ARGS,
  applyHeadlessContextOptimizations,
  buildBrowserLaunchArgs,
  evictIdleSessionPages,
  patchHeadlessProfilePreferences,
  sanitizeHeadlessUserAgent,
} from './browser-session.js';

export interface AcquireSessionPageParams extends LaunchBrowserSessionOptions {
  readonly sessionId: string;
  readonly warmTargetUrl?: string | undefined;
}

export interface OpenHeadedUrlParams {
  readonly providerId: string;
  readonly profileDir: string;
  readonly executablePath: string;
  readonly url: string;
  readonly sessionId?: string | undefined;
}

export interface ManagedBrowserPoolOptions {
  readonly idleTimeoutMs?: number | undefined;
  readonly tabIdleReleaseMs?: number | undefined;
  readonly checkIntervalMs?: number | undefined;
  readonly now?: (() => number) | undefined;
  readonly launchSession?:
    | ((options: LaunchBrowserSessionOptions) => Promise<ManagedBrowserSession>)
    | undefined;
}

/**
 * 统一管理各 Provider 的 Playwright 持久化浏览器实例池：
 * - 同一 Provider 在任意时刻最多持有一个浏览器进程，避免 Chrome 锁定 userDataDir 冲突；
 * - 切换 headless / headed 时自动先关闭空闲实例再以新模式重启；
 * - 支持单会话标签页空闲超时释放（默认 3 分钟）与整浏览器空闲超时回收（默认 15 分钟），保留持久化登录目录与数据库中的对话 URL。
 */
export class ManagedBrowserPool {
  private readonly sessions = new Map<string, ManagedBrowserSession>();
  private readonly transitionChains = new Map<string, Promise<void>>();
  private readonly idleTracker: IdleEvictionTracker;
  private readonly now: () => number;
  private readonly launchSession: (
    options: LaunchBrowserSessionOptions,
  ) => Promise<ManagedBrowserSession>;
  private tabIdleReleaseMs: number;

  public constructor(options?: ManagedBrowserPoolOptions) {
    this.now = options?.now ?? (() => Date.now());
    this.launchSession = options?.launchSession ?? ((opts) => ManagedBrowserSession.launch(opts));
    this.tabIdleReleaseMs = Math.max(1, options?.tabIdleReleaseMs ?? DEFAULT_TAB_IDLE_RELEASE_MS);
    this.idleTracker = new IdleEvictionTracker({
      idleTimeoutMs: options?.idleTimeoutMs ?? DEFAULT_SESSION_IDLE_TIMEOUT_MS,
      checkIntervalMs: options?.checkIntervalMs,
      now: this.now,
      onSweepIdlePages: async (referenceNowMs) => {
        await this.evictIdleSessionPages(this.tabIdleReleaseMs, referenceNowMs);
      },
      onEvict: async (providerId) => {
        await this.evictProviderIfIdle(providerId);
      },
    });
    this.idleTracker.start();
  }

  public setIdleTimeoutMs(timeoutMs: number): void {
    this.idleTracker.setIdleTimeoutMs(timeoutMs);
  }

  public setTabIdleReleaseMs(timeoutMs: number): void {
    this.tabIdleReleaseMs = Math.max(1, timeoutMs);
  }

  public async evictIdleSessionPages(
    idleThresholdMs = this.tabIdleReleaseMs,
    referenceNowMs = this.now(),
  ): Promise<string[]> {
    const evictedAll: string[] = [];
    for (const browserSession of this.sessions.values()) {
      if (browserSession.isClosed()) {
        continue;
      }
      const evicted = await evictIdleSessionPages(browserSession, idleThresholdMs, referenceNowMs);
      evictedAll.push(...evicted);
    }
    return evictedAll;
  }

  public async runIdleSweep(referenceNowMs = this.now()): Promise<string[]> {
    return await this.idleTracker.sweep(referenceNowMs);
  }

  public async withSessionPage<T>(
    params: AcquireSessionPageParams,
    task: (page: Page) => Promise<T>,
  ): Promise<T> {
    const browserSession = await this.acquireForTask(params);
    browserSession.beginSessionTask(params.sessionId);
    try {
      const page = await browserSession.acquirePage(params.sessionId, params.warmTargetUrl);
      return await task(page);
    } finally {
      browserSession.endSessionTask(params.sessionId, this.now());
      browserSession.endTask();
      this.idleTracker.markIdle(params.providerId);
    }
  }

  public async withTemporaryPage<T>(
    params: LaunchBrowserSessionOptions,
    task: (page: Page) => Promise<T>,
  ): Promise<T> {
    const browserSession = await this.acquireForTask(params);
    let page: Page | null = null;
    try {
      page = await browserSession.openTemporaryPage();
      return await task(page);
    } finally {
      if (page !== null && !page.isClosed()) {
        await page.close().catch(() => undefined);
      }
      browserSession.endTask();
      this.idleTracker.markIdle(params.providerId);
    }
  }

  public async openUrlInHeadedMode(params: OpenHeadedUrlParams): Promise<void> {
    const browserSession = await this.acquireForTask({
      providerId: params.providerId,
      profileDir: params.profileDir,
      executablePath: params.executablePath,
      windowMode: 'headed',
    });

    if (params.sessionId !== undefined) {
      browserSession.beginSessionTask(params.sessionId);
    }
    try {
      const page =
        params.sessionId !== undefined
          ? await browserSession.acquirePage(params.sessionId)
          : await browserSession.openTemporaryPage();

      if (page.url() !== params.url) {
        await page.goto(params.url, {
          waitUntil: 'domcontentloaded',
          timeout: DEFAULT_NAVIGATION_TIMEOUT_MS,
        });
      }
      await page.bringToFront().catch(() => undefined);
    } finally {
      if (params.sessionId !== undefined) {
        browserSession.endSessionTask(params.sessionId, this.now());
      }
      browserSession.endTask();
      this.idleTracker.markIdle(params.providerId);
    }
  }

  public async closeSessionPage(providerId: string, sessionId: string): Promise<void> {
    const existing = this.sessions.get(providerId);
    if (existing === undefined || existing.isClosed()) {
      return;
    }
    await existing.closeSessionPage(sessionId);
  }

  public async closeProviderIfIdle(providerId: string): Promise<void> {
    await this.runProviderTransition(providerId, async () => {
      const existing = this.sessions.get(providerId);
      if (existing === undefined) {
        return;
      }
      if (existing.isClosed()) {
        this.sessions.delete(providerId);
        this.idleTracker.unregister(providerId);
        return;
      }
      if (existing.isBusy()) {
        throw new WmcError(
          'SUBAGENT_BUSY',
          `Provider "${providerId}" 存在运行中的子代理任务，请等待完成后再执行此操作。`,
        );
      }
      await existing.close();
      this.sessions.delete(providerId);
      this.idleTracker.unregister(providerId);
    });
  }

  public async closeProvider(providerId: string): Promise<void> {
    await this.runProviderTransition(providerId, async () => {
      const existing = this.sessions.get(providerId);
      if (existing === undefined) {
        return;
      }
      await existing.close();
      this.sessions.delete(providerId);
      this.idleTracker.unregister(providerId);
    });
  }

  public async dispose(): Promise<void> {
    this.idleTracker.stop();
    const providerIds = [...this.sessions.keys()];
    await Promise.all(providerIds.map((providerId) => this.closeProvider(providerId)));
  }

  private async acquireForTask(
    options: LaunchBrowserSessionOptions,
  ): Promise<ManagedBrowserSession> {
    return await this.runProviderTransition(options.providerId, async () => {
      const existing = this.sessions.get(options.providerId);

      if (existing !== undefined && !existing.isClosed()) {
        const modeMatches = existing.windowMode === options.windowMode;
        const executableMatches = existing.executablePath === options.executablePath;
        const profileMatches = existing.profileDir === options.profileDir;

        if (modeMatches && executableMatches && profileMatches) {
          existing.beginTask();
          this.idleTracker.markBusy(options.providerId);
          return existing;
        }

        if (existing.isBusy()) {
          throw new WmcError(
            'SUBAGENT_BUSY',
            `Provider "${options.providerId}" 正在 ${existing.windowMode} 模式下执行任务，无法立即切换至 ${options.windowMode} 模式。`,
          );
        }

        // Chrome 会锁定 userDataDir，切换窗口模式前必须先优雅关闭旧实例
        await existing.close();
        this.sessions.delete(options.providerId);
        this.idleTracker.unregister(options.providerId);
      } else if (existing !== undefined) {
        this.sessions.delete(options.providerId);
        this.idleTracker.unregister(options.providerId);
      }

      const launched = await this.launchSession(options);
      this.sessions.set(options.providerId, launched);
      launched.beginTask();
      this.idleTracker.markBusy(options.providerId);
      return launched;
    });
  }

  private async evictProviderIfIdle(providerId: string): Promise<void> {
    await this.runProviderTransition(providerId, async () => {
      const existing = this.sessions.get(providerId);
      if (existing === undefined || existing.isBusy()) {
        return;
      }
      await existing.close();
      this.sessions.delete(providerId);
    });
  }

  private runProviderTransition<T>(providerId: string, operation: () => Promise<T>): Promise<T> {
    const prev = this.transitionChains.get(providerId) ?? Promise.resolve();
    const result = prev.then(() => operation());
    const next = result.then(
      () => undefined,
      () => undefined,
    );
    this.transitionChains.set(providerId, next);
    void next.finally(() => {
      if (this.transitionChains.get(providerId) === next) {
        this.transitionChains.delete(providerId);
      }
    });
    return result;
  }
}
