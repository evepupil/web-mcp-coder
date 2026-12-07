import { mkdir } from 'node:fs/promises';
import { type SubagentWindowMode, WmcError } from '@wmc/shared';
import { type BrowserContext, type Page, chromium } from 'playwright-core';
import { DEFAULT_VIEWPORT } from '../constants.js';

export interface LaunchBrowserSessionOptions {
  readonly providerId: string;
  readonly profileDir: string;
  readonly executablePath: string;
  readonly windowMode: SubagentWindowMode;
}

/**
 * 封装单个 Provider 在指定窗口模式（headless / headed）下的 Playwright 持久化上下文，
 * 在单浏览器实例内以独立标签页隔离多个 session_id。
 */
export class ManagedBrowserSession {
  public readonly providerId: string;
  public readonly profileDir: string;
  public readonly windowMode: SubagentWindowMode;
  public readonly executablePath: string;

  private readonly context: BrowserContext;
  private readonly sessionPages = new Map<string, Page>();
  private closed = false;
  private activeTaskCount = 0;
  private lastActivityMs = Date.now();

  public constructor(options: LaunchBrowserSessionOptions, context: BrowserContext) {
    this.providerId = options.providerId;
    this.profileDir = options.profileDir;
    this.windowMode = options.windowMode;
    this.executablePath = options.executablePath;
    this.context = context;

    this.context.on('close', () => {
      this.closed = true;
      this.sessionPages.clear();
    });
  }

  public static async launch(options: LaunchBrowserSessionOptions): Promise<ManagedBrowserSession> {
    await mkdir(options.profileDir, { recursive: true });

    const headless = options.windowMode === 'headless';
    const args = headless
      ? ['--headless=new', '--disable-blink-features=AutomationControlled']
      : ['--disable-blink-features=AutomationControlled'];

    try {
      const context = await chromium.launchPersistentContext(options.profileDir, {
        executablePath: options.executablePath,
        headless,
        args,
        ignoreDefaultArgs: ['--enable-automation'],
        viewport: {
          width: DEFAULT_VIEWPORT.width,
          height: DEFAULT_VIEWPORT.height,
        },
      });
      return new ManagedBrowserSession(options, context);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      throw new WmcError(
        'SUBAGENT_ERROR',
        `启动受控浏览器失败（请确认该 Provider 的手动登录窗口已关闭）: ${message}`,
        {
          cause: error,
          details: {
            providerId: options.providerId,
            profileDir: options.profileDir,
            windowMode: options.windowMode,
          },
        },
      );
    }
  }

  public isClosed(): boolean {
    return this.closed;
  }

  public isBusy(): boolean {
    return this.activeTaskCount > 0;
  }

  public getLastActivityMs(): number {
    return this.lastActivityMs;
  }

  public touch(): void {
    this.lastActivityMs = Date.now();
  }

  public beginTask(): void {
    this.activeTaskCount += 1;
    this.lastActivityMs = Date.now();
  }

  public endTask(): void {
    this.activeTaskCount = Math.max(0, this.activeTaskCount - 1);
    this.lastActivityMs = Date.now();
  }

  public async acquirePage(sessionId: string): Promise<Page> {
    this.touch();
    const existing = this.sessionPages.get(sessionId);
    if (existing !== undefined && !existing.isClosed()) {
      if (this.windowMode === 'headed') {
        await existing.bringToFront().catch(() => undefined);
      }
      return existing;
    }

    const reusableBlank = this.findUnusedBlankPage();
    const page = reusableBlank ?? (await this.context.newPage());

    page.on('close', () => {
      if (this.sessionPages.get(sessionId) === page) {
        this.sessionPages.delete(sessionId);
      }
    });

    this.sessionPages.set(sessionId, page);
    if (this.windowMode === 'headed') {
      await page.bringToFront().catch(() => undefined);
    }
    return page;
  }

  public async openTemporaryPage(): Promise<Page> {
    this.touch();
    return await this.context.newPage();
  }

  public async closeSessionPage(sessionId: string): Promise<void> {
    const page = this.sessionPages.get(sessionId);
    this.sessionPages.delete(sessionId);
    if (page !== undefined && !page.isClosed()) {
      await page.close().catch(() => undefined);
    }
    this.touch();
  }

  public async close(): Promise<void> {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.sessionPages.clear();
    await this.context.close().catch(() => undefined);
  }

  private findUnusedBlankPage(): Page | null {
    if (this.sessionPages.size > 0) {
      return null;
    }
    const openPages = this.context.pages();
    if (openPages.length !== 1) {
      return null;
    }
    const candidate = openPages[0];
    if (candidate === undefined || candidate.isClosed()) {
      return null;
    }
    const currentUrl = candidate.url();
    if (currentUrl === '' || currentUrl === 'about:blank') {
      return candidate;
    }
    return null;
  }
}
