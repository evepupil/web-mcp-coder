import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { type SubagentWindowMode, WmcError } from '@wmc/shared';
import { type BrowserContext, type Page, chromium } from 'playwright-core';
import {
  DEFAULT_NAVIGATION_TIMEOUT_MS,
  DEFAULT_TAB_IDLE_RELEASE_MS,
  DEFAULT_VIEWPORT,
  DEFAULT_WARM_POOL_SIZE,
  MAX_WARM_POOL_TOTAL_PAGES,
} from '../constants.js';

export interface LaunchBrowserSessionOptions {
  readonly providerId: string;
  readonly profileDir: string;
  readonly executablePath: string;
  readonly windowMode: SubagentWindowMode;
}

export interface UserAgentBrandVersion {
  readonly brand: string;
  readonly version: string;
}

export interface SanitizedUserAgentMetadata {
  readonly brands: readonly UserAgentBrandVersion[];
  readonly fullVersionList: readonly UserAgentBrandVersion[];
  readonly platform: string;
  readonly platformVersion: string;
  readonly architecture: string;
  readonly model: string;
  readonly mobile: boolean;
  readonly bitness: string;
  readonly wow64: boolean;
}

export interface CleanUserAgentOverridePayload {
  readonly userAgent: string;
  readonly platform: string;
  readonly userAgentMetadata: SanitizedUserAgentMetadata;
}

/**
 * 无头模式下经验证的安全降耗启动参数白名单（严禁使用 --single-process / --disable-gpu / --disable-web-security / --blink-settings=imagesEnabled=false 等高危参数）。
 */
export const SAFE_HEADLESS_CHROME_ARGS: readonly string[] = [
  '--disable-dev-shm-usage',
  '--disable-extensions',
  '--disable-background-networking',
  '--disable-default-apps',
  '--mute-audio',
  '--no-first-run',
  '--disable-features=Translate,TranslateUI,OptimizationHints,MediaRouter,DialMediaRouteProvider,CalculateNativeWinOcclusion',
  '--disable-background-timer-throttling',
  '--disable-backgrounding-occluded-windows',
  '--disable-renderer-backgrounding',
  '--wm-window-animations-disabled',
  '--animation-duration-scale=0',
  '--disable-smooth-scrolling',
  '--disable-hang-monitor',
  '--disable-ipc-flooding-protection',
  '--disable-component-update',
  '--no-default-browser-check',
];

/**
 * 无头瞬时过渡 CSS：务必使用 0.001ms 而非 0s，确保 Angular CDK Overlay / 菜单的 transitionend 正常触发。
 */
export const HEADLESS_INSTANT_MOTION_CSS =
  '*, *::before, *::after { transition-duration: 0.001ms !important; animation-duration: 0.001ms !important; scroll-behavior: auto !important; }';

/**
 * 无头模式纯遥测域名窄拦截正则（严禁拦截字体、CSS、图片或全局 **\/*）。
 */
export const HEADLESS_TELEMETRY_BLOCK_PATTERN =
  /google-analytics\.com|googletagmanager\.com|doubleclick\.net|play\.google\.com\/log/i;

function toPlainObject(value: unknown): Record<string, unknown> {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    return { ...(value as Record<string, unknown>) };
  }
  return {};
}

/**
 * 无头启动前安全合入 `<profileDir>/Default/Preferences`：
 * 保留既有账号登录态与全部自定义键，仅关闭自动翻译、拼写检查与表单自动填充（JSON 容错不抛错）。
 */
export async function patchHeadlessProfilePreferences(profileDir: string): Promise<void> {
  const defaultDir = join(profileDir, 'Default');
  const prefPath = join(defaultDir, 'Preferences');
  try {
    await mkdir(defaultDir, { recursive: true });
    let root: Record<string, unknown> = {};
    try {
      const raw = await readFile(prefPath, 'utf8');
      const cleaned = raw.replace(/^\uFEFF/u, '').trim();
      if (cleaned.length > 0) {
        root = toPlainObject(JSON.parse(cleaned) as unknown);
      }
    } catch {
      root = {};
    }

    const patched: Record<string, unknown> = {
      ...root,
      translate: {
        ...toPlainObject(root.translate),
        enabled: false,
      },
      browser: {
        ...toPlainObject(root.browser),
        enable_spellchecking: false,
      },
      autofill: {
        ...toPlainObject(root.autofill),
        profile_enabled: false,
        credit_card_enabled: false,
      },
    };
    await writeFile(prefPath, JSON.stringify(patched), 'utf8');
  } catch {
    // 只读目录或异常占用下静默降级，绝不中断浏览器启动
  }
}

/**
 * 为无头 BrowserContext 注入 0.001ms 零动效 CSS（textContent 兼容 Google Trusted Types）并注册窄遥测拦截。
 */
export async function applyHeadlessContextOptimizations(context: BrowserContext): Promise<void> {
  await context.addInitScript((cssText: string) => {
    const mountStyle = (): void => {
      const doc = globalThis.document;
      if (!doc || doc.getElementById('__wmc_headless_motion__')) {
        return;
      }
      const style = doc.createElement('style');
      style.id = '__wmc_headless_motion__';
      style.textContent = cssText;
      (doc.head ?? doc.documentElement)?.appendChild(style);
    };
    if (globalThis.document?.head || globalThis.document?.documentElement) {
      mountStyle();
    } else {
      globalThis.addEventListener?.('DOMContentLoaded', mountStyle, { once: true });
    }
  }, HEADLESS_INSTANT_MOTION_CSS);

  await context.route(HEADLESS_TELEMETRY_BLOCK_PATTERN, (route) => route.abort());
}

/**
 * 构建受控浏览器启动参数列表。
 */
export function buildBrowserLaunchArgs(headless: boolean): string[] {
  return headless
    ? [
        '--headless=new',
        '--disable-blink-features=AutomationControlled',
        ...SAFE_HEADLESS_CHROME_ARGS,
      ]
    : ['--disable-blink-features=AutomationControlled'];
}

function normalizeFourPartVersion(rawVersion: string | undefined, fallbackMajor = '131'): string {
  const parts = (rawVersion ?? '')
    .trim()
    .split('.')
    .filter((s) => /^\d+$/u.test(s))
    .slice(0, 4);
  if (parts.length === 0) return `${fallbackMajor}.0.0.0`;
  while (parts.length < 4) parts.push('0');
  return parts.join('.');
}

/**
 * 将 headless 模式下默认暴露的 HeadlessChrome / HeadlessEdg UA 替换为标准浏览器标识，避免触发风控降级。
 */
export function sanitizeHeadlessUserAgent(userAgent: string): string {
  return userAgent
    .replace(/HeadlessChrome\//gi, 'Chrome/')
    .replace(/HeadlessEdg\//gi, 'Edg/')
    .replace(/HeadlessChrome/gi, 'Chrome');
}

/**
 * 基于原始 UA 构造同步脱敏后的 User-Agent 与 Sec-CH-UA userAgentMetadata 覆盖载荷。
 */
export function buildCleanUserAgentOverride(
  rawUserAgent: string,
  hostPlatform: NodeJS.Platform = process.platform,
  hostArch: string = process.arch,
): CleanUserAgentOverridePayload {
  const cleanUa = sanitizeHeadlessUserAgent(rawUserAgent);
  const fullChrome = normalizeFourPartVersion(/Chrome\/(\d+(?:\.\d+){0,3})/i.exec(cleanUa)?.[1]);
  const chromeMajor = fullChrome.split('.')[0] ?? '131';
  const edgeRaw = /Edg\/(\d+(?:\.\d+){0,3})/i.exec(cleanUa)?.[1];
  const fullEdge = edgeRaw !== undefined ? normalizeFourPartVersion(edgeRaw, chromeMajor) : null;
  const edgeMajor = fullEdge !== null ? (fullEdge.split('.')[0] ?? chromeMajor) : null;
  const brand = edgeMajor !== null ? 'Microsoft Edge' : 'Google Chrome';

  const [metaPlatform, platform, platformVersion] =
    /Windows/i.test(cleanUa) || (cleanUa.length === 0 && hostPlatform === 'win32')
      ? ['Windows', 'Win32', '15.0.0']
      : /Macintosh|Mac OS X/i.test(cleanUa) || (cleanUa.length === 0 && hostPlatform === 'darwin')
        ? ['macOS', 'MacIntel', '14.0.0']
        : ['Linux', 'Linux x86_64', '6.5.0'];

  const isArm = /arm64|aarch64/i.test(cleanUa) || hostArch === 'arm64' || hostArch === 'arm';
  return {
    userAgent: cleanUa,
    platform,
    userAgentMetadata: {
      brands: [
        { brand: 'Not(A:Brand', version: '99' },
        { brand, version: edgeMajor ?? chromeMajor },
        { brand: 'Chromium', version: chromeMajor },
      ],
      fullVersionList: [
        { brand: 'Not(A:Brand', version: '99.0.0.0' },
        { brand, version: fullEdge ?? fullChrome },
        { brand: 'Chromium', version: fullChrome },
      ],
      platform: metaPlatform,
      platformVersion,
      architecture: isArm ? 'arm' : 'x86',
      model: '',
      mobile: false,
      bitness: hostArch === 'ia32' ? '32' : '64',
      wow64: false,
    },
  };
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
  private readonly activeSessionTasks = new Map<string, number>();
  private readonly sessionIdleSinceMs = new Map<string, number>();
  private readonly warmPages: Page[] = [];
  private readonly uaAppliedPages = new WeakSet<Page>();
  private cleanUaOverride: CleanUserAgentOverridePayload | null = null;
  private warmTargetUrl: string | null = null;
  private warmTargetCount = DEFAULT_WARM_POOL_SIZE;
  private warmFillInFlight: Promise<void> | null = null;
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
      this.activeSessionTasks.clear();
      this.sessionIdleSinceMs.clear();
    });
  }

  public static async launch(options: LaunchBrowserSessionOptions): Promise<ManagedBrowserSession> {
    await mkdir(options.profileDir, { recursive: true });

    const headless = options.windowMode === 'headless';
    if (headless) {
      await patchHeadlessProfilePreferences(options.profileDir);
    }
    const args = buildBrowserLaunchArgs(headless);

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
        ...(headless
          ? {
              reducedMotion: 'reduce' as const,
              serviceWorkers: 'allow' as const,
            }
          : {}),
      });
      if (headless) {
        await applyHeadlessContextOptimizations(context);
      }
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

  public beginSessionTask(sessionId: string): void {
    const nextCount = (this.activeSessionTasks.get(sessionId) ?? 0) + 1;
    this.activeSessionTasks.set(sessionId, nextCount);
    this.sessionIdleSinceMs.delete(sessionId);
    this.lastActivityMs = Date.now();
  }

  public endSessionTask(sessionId: string, nowMs = Date.now()): void {
    const current = this.activeSessionTasks.get(sessionId) ?? 0;
    if (current <= 1) {
      this.activeSessionTasks.delete(sessionId);
      if (this.sessionPages.has(sessionId)) {
        this.sessionIdleSinceMs.set(sessionId, nowMs);
      }
    } else {
      this.activeSessionTasks.set(sessionId, current - 1);
    }
    this.lastActivityMs = nowMs;
  }

  public isSessionPageBusy(sessionId: string): boolean {
    return (this.activeSessionTasks.get(sessionId) ?? 0) > 0;
  }

  public hasSessionPage(sessionId: string): boolean {
    const page = this.sessionPages.get(sessionId);
    return page !== undefined && !page.isClosed();
  }

  public getSessionPageCount(): number {
    let count = 0;
    for (const page of this.sessionPages.values()) {
      if (!page.isClosed()) {
        count += 1;
      }
    }
    return count;
  }

  public getWarmPageCount(): number {
    return this.warmPages.filter((page) => !page.isClosed()).length;
  }

  public async prewarmPages(
    targetUrl: string,
    targetCount = DEFAULT_WARM_POOL_SIZE,
  ): Promise<number> {
    if (this.closed) {
      return 0;
    }
    this.warmTargetUrl = targetUrl;
    this.warmTargetCount = Math.max(0, targetCount);

    for (let i = this.warmPages.length - 1; i >= 0; i -= 1) {
      if (this.warmPages[i]?.isClosed()) {
        this.warmPages.splice(i, 1);
      }
    }

    const totalBudget = Math.max(0, MAX_WARM_POOL_TOTAL_PAGES - this.sessionPages.size);
    const desired = Math.min(this.warmTargetCount, totalBudget);
    while (this.warmPages.length < desired && !this.closed) {
      const page = await this.context.newPage();
      await this.applyCleanUserAgent(page);
      if (targetUrl.trim().length > 0 && targetUrl !== 'about:blank') {
        await page
          .goto(targetUrl, {
            waitUntil: 'domcontentloaded',
            timeout: DEFAULT_NAVIGATION_TIMEOUT_MS,
          })
          .catch(() => undefined);
      }
      if (this.closed || page.isClosed()) {
        await page.close().catch(() => undefined);
        break;
      }
      page.on('close', () => {
        const idx = this.warmPages.indexOf(page);
        if (idx >= 0) {
          this.warmPages.splice(idx, 1);
        }
      });
      this.warmPages.push(page);
    }
    return this.warmPages.length;
  }

  public scheduleWarmRefill(targetUrl?: string): void {
    const resolvedUrl = targetUrl ?? this.warmTargetUrl;
    if (resolvedUrl === null || this.closed || this.warmFillInFlight !== null) {
      return;
    }
    this.warmFillInFlight = this.prewarmPages(resolvedUrl, this.warmTargetCount)
      .then(() => undefined)
      .catch(() => undefined)
      .finally(() => {
        this.warmFillInFlight = null;
      });
  }

  private takeWarmPage(): Page | null {
    while (this.warmPages.length > 0) {
      const candidate = this.warmPages.shift();
      if (candidate !== undefined && !candidate.isClosed()) {
        return candidate;
      }
    }
    return null;
  }

  public async acquirePage(sessionId: string, warmTargetUrl?: string): Promise<Page> {
    this.touch();
    if (warmTargetUrl !== undefined && warmTargetUrl.trim().length > 0) {
      this.warmTargetUrl = warmTargetUrl;
    }
    const existing = this.sessionPages.get(sessionId);
    if (existing !== undefined && !existing.isClosed()) {
      if (!this.isSessionPageBusy(sessionId)) {
        this.sessionIdleSinceMs.set(sessionId, Date.now());
      }
      await this.applyCleanUserAgent(existing);
      if (this.windowMode === 'headed') {
        await existing.bringToFront().catch(() => undefined);
      }
      return existing;
    }

    const warmPage = this.takeWarmPage();
    const reusableBlank = warmPage === null ? this.findUnusedBlankPage() : null;
    const page = warmPage ?? reusableBlank ?? (await this.context.newPage());
    await this.applyCleanUserAgent(page);

    page.on('close', () => {
      if (this.sessionPages.get(sessionId) === page) {
        this.sessionPages.delete(sessionId);
        this.sessionIdleSinceMs.delete(sessionId);
      }
    });

    this.sessionPages.set(sessionId, page);
    if (!this.isSessionPageBusy(sessionId)) {
      this.sessionIdleSinceMs.set(sessionId, Date.now());
    }
    if (this.warmTargetUrl !== null) {
      this.scheduleWarmRefill(this.warmTargetUrl);
    }
    if (this.windowMode === 'headed') {
      await page.bringToFront().catch(() => undefined);
    }
    return page;
  }

  public async openTemporaryPage(): Promise<Page> {
    this.touch();
    const page = await this.context.newPage();
    await this.applyCleanUserAgent(page);
    return page;
  }

  private async applyCleanUserAgent(page: Page): Promise<void> {
    if (this.windowMode !== 'headless' || this.uaAppliedPages.has(page)) {
      return;
    }
    this.uaAppliedPages.add(page);
    try {
      const cdp = await this.context.newCDPSession(page);
      try {
        if (this.cleanUaOverride === null) {
          const versionInfo = (await cdp.send('Browser.getVersion')) as { userAgent?: unknown };
          const rawUa = typeof versionInfo.userAgent === 'string' ? versionInfo.userAgent : '';
          if (rawUa.trim().length > 0) {
            this.cleanUaOverride = buildCleanUserAgentOverride(rawUa);
          }
        }
        if (this.cleanUaOverride !== null && this.cleanUaOverride.userAgent.length > 0) {
          const { userAgent, platform, userAgentMetadata } = this.cleanUaOverride;
          await cdp.send('Emulation.setUserAgentOverride', {
            userAgent,
            platform,
            userAgentMetadata: {
              ...userAgentMetadata,
              brands: userAgentMetadata.brands.map((item) => ({ ...item })),
              fullVersionList: userAgentMetadata.fullVersionList.map((item) => ({ ...item })),
            },
          });
        }
      } finally {
        await cdp.detach().catch(() => undefined);
      }
    } catch {
      // 非 CDP 环境或 mock Page 下静默跳过，保持向后兼容
    }
  }

  public async closeSessionPage(sessionId: string): Promise<void> {
    const page = this.sessionPages.get(sessionId);
    this.sessionPages.delete(sessionId);
    this.activeSessionTasks.delete(sessionId);
    this.sessionIdleSinceMs.delete(sessionId);
    if (page !== undefined && !page.isClosed()) {
      await page.close().catch(() => undefined);
    }
    this.touch();
  }

  /**
   * 仅关闭脱离 running 满 idleThresholdMs（默认 3 分钟）的空闲会话标签页以释放 Chromium 物理槽位，
   * 绝不触碰仍在运行中的会话页，且保留 SQLite 中的 conversationUrl 供后续透明续接。
   */
  public async evictIdleSessionPages(
    idleThresholdMs = DEFAULT_TAB_IDLE_RELEASE_MS,
    referenceNowMs = Date.now(),
  ): Promise<string[]> {
    if (this.closed) {
      return [];
    }
    const threshold = Math.max(1, idleThresholdMs);
    const evicted: string[] = [];

    for (const [sessionId, page] of [...this.sessionPages.entries()]) {
      if (page.isClosed()) {
        this.sessionPages.delete(sessionId);
        this.sessionIdleSinceMs.delete(sessionId);
        continue;
      }
      if (this.isSessionPageBusy(sessionId)) {
        continue;
      }
      const idleSince = this.sessionIdleSinceMs.get(sessionId);
      if (idleSince === undefined) {
        this.sessionIdleSinceMs.set(sessionId, referenceNowMs);
        continue;
      }
      if (referenceNowMs - idleSince >= threshold) {
        this.sessionPages.delete(sessionId);
        this.sessionIdleSinceMs.delete(sessionId);
        await page.close().catch(() => undefined);
        evicted.push(sessionId);
      }
    }

    return evicted;
  }

  public async close(): Promise<void> {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.sessionPages.clear();
    this.activeSessionTasks.clear();
    this.sessionIdleSinceMs.clear();
    while (this.warmPages.length > 0) {
      const warm = this.warmPages.pop();
      if (warm !== undefined && !warm.isClosed()) {
        await warm.close().catch(() => undefined);
      }
    }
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

export async function evictIdleSessionPages(
  browserSession: ManagedBrowserSession,
  idleThresholdMs = DEFAULT_TAB_IDLE_RELEASE_MS,
  referenceNowMs = Date.now(),
): Promise<string[]> {
  return await browserSession.evictIdleSessionPages(idleThresholdMs, referenceNowMs);
}
