import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BrowserContext, Page, Route } from 'playwright-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  HEADLESS_INSTANT_MOTION_CSS,
  HEADLESS_TELEMETRY_BLOCK_PATTERN,
  ManagedBrowserSession,
  applyHeadlessContextOptimizations,
  buildCleanUserAgentOverride,
  patchHeadlessProfilePreferences,
} from '../browser-session.js';
import { ManagedBrowserPool } from '../playwright-pool.js';

const tempDirs: string[] = [];

async function makeTempProfileDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'wmc-headless-pref-'));
  tempDirs.push(dir);
  return dir;
}

interface FakePageRecord {
  readonly page: Page;
  url: string;
  closed: boolean;
  readonly gotoCalls: string[];
}

function createFakeBrowserContext(): {
  readonly context: BrowserContext;
  readonly createdPages: FakePageRecord[];
  isContextClosed: () => boolean;
} {
  const createdPages: FakePageRecord[] = [];
  let contextClosed = false;
  const closeListeners: Array<() => void> = [];

  const spawnFakePage = (initialUrl = 'about:blank'): FakePageRecord => {
    const pageCloseListeners: Array<() => void> = [];
    const rec: FakePageRecord = {
      url: initialUrl,
      closed: false,
      gotoCalls: [],
      page: null as unknown as Page,
    };

    const fakePage = {
      url: () => rec.url,
      isClosed: () => rec.closed,
      goto: vi.fn(async (targetUrl: string) => {
        rec.url = targetUrl;
        rec.gotoCalls.push(targetUrl);
        return null;
      }),
      bringToFront: vi.fn(async () => undefined),
      on: vi.fn((event: string, cb: () => void) => {
        if (event === 'close') {
          pageCloseListeners.push(cb);
        }
        return fakePage;
      }),
      close: vi.fn(async () => {
        if (!rec.closed) {
          rec.closed = true;
          for (const cb of pageCloseListeners) {
            cb();
          }
        }
      }),
    } as unknown as Page;

    (rec as { page: Page }).page = fakePage;
    createdPages.push(rec);
    return rec;
  };

  // Persistent context starts with one initial about:blank tab
  spawnFakePage('about:blank');

  const context = {
    pages: () => createdPages.filter((p) => !p.closed).map((p) => p.page),
    newPage: vi.fn(async () => spawnFakePage('about:blank').page),
    newCDPSession: vi.fn(async () => {
      throw new Error('mock context without CDP');
    }),
    on: vi.fn((event: string, cb: () => void) => {
      if (event === 'close') {
        closeListeners.push(cb);
      }
      return context;
    }),
    close: vi.fn(async () => {
      if (!contextClosed) {
        contextClosed = true;
        for (const p of createdPages) {
          p.closed = true;
        }
        for (const cb of closeListeners) {
          cb();
        }
      }
    }),
  } as unknown as BrowserContext;

  return {
    context,
    createdPages,
    isContextClosed: () => contextClosed,
  };
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0, tempDirs.length).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

describe('无头模式 Profile Preferences 合入与 Context 四层去冗余', () => {
  it('patchHeadlessProfilePreferences 在空目录自动创建 Default/Preferences 并写入四项禁冗余开关', async () => {
    const profileDir = await makeTempProfileDir();
    await patchHeadlessProfilePreferences(profileDir);

    const raw = await readFile(join(profileDir, 'Default', 'Preferences'), 'utf8');
    const parsed = JSON.parse(raw) as Record<string, Record<string, unknown>>;

    expect(parsed.translate?.enabled).toBe(false);
    expect(parsed.browser?.enable_spellchecking).toBe(false);
    expect(parsed.autofill?.profile_enabled).toBe(false);
    expect(parsed.autofill?.credit_card_enabled).toBe(false);
  });

  it('patchHeadlessProfilePreferences 完整保留既有登录态与同级自定义字段', async () => {
    const profileDir = await makeTempProfileDir();
    const defaultDir = join(profileDir, 'Default');
    await mkdir(defaultDir, { recursive: true });

    const existingPrefs = {
      account_info: [{ email: 'commander@example.com', gaia: '123456' }],
      signin: { allowed: true },
      translate: { enabled: true, recent_target: 'zh-CN' },
      browser: { enable_spellchecking: true, window_placement: { maximized: true } },
      autofill: {
        profile_enabled: true,
        credit_card_enabled: true,
        orphan_rows_removed: true,
      },
    };
    await writeFile(
      join(defaultDir, 'Preferences'),
      `\uFEFF${JSON.stringify(existingPrefs)}`,
      'utf8',
    );

    await patchHeadlessProfilePreferences(profileDir);

    const merged = JSON.parse(await readFile(join(defaultDir, 'Preferences'), 'utf8')) as {
      account_info: unknown[];
      signin: { allowed: boolean };
      translate: { enabled: boolean; recent_target: string };
      browser: { enable_spellchecking: boolean; window_placement: { maximized: boolean } };
      autofill: {
        profile_enabled: boolean;
        credit_card_enabled: boolean;
        orphan_rows_removed: boolean;
      };
    };

    expect(merged.account_info).toEqual(existingPrefs.account_info);
    expect(merged.signin).toEqual({ allowed: true });
    expect(merged.translate).toEqual({ enabled: false, recent_target: 'zh-CN' });
    expect(merged.browser).toEqual({
      enable_spellchecking: false,
      window_placement: { maximized: true },
    });
    expect(merged.autofill).toEqual({
      profile_enabled: false,
      credit_card_enabled: false,
      orphan_rows_removed: true,
    });
  });

  it('patchHeadlessProfilePreferences 对损坏 JSON 容错且不抛异常', async () => {
    const profileDir = await makeTempProfileDir();
    const defaultDir = join(profileDir, 'Default');
    await mkdir(defaultDir, { recursive: true });
    await writeFile(join(defaultDir, 'Preferences'), '{broken-json', 'utf8');

    await expect(patchHeadlessProfilePreferences(profileDir)).resolves.toBeUndefined();
    const repaired = JSON.parse(await readFile(join(defaultDir, 'Preferences'), 'utf8')) as Record<
      string,
      Record<string, unknown>
    >;
    expect(repaired.translate?.enabled).toBe(false);
    expect(repaired.autofill?.credit_card_enabled).toBe(false);
  });

  it('applyHeadlessContextOptimizations 注入 0.001ms CSS 且仅窄拦截遥测域名（绝不注册 **/*）', async () => {
    const addInitScript = vi.fn(async () => undefined);
    const registeredRoutes: Array<{
      pattern: unknown;
      handler: (route: Route) => unknown;
    }> = [];
    const route = vi.fn(async (pattern: unknown, handler: (r: Route) => unknown) => {
      registeredRoutes.push({ pattern, handler });
    });

    const mockContext = {
      addInitScript,
      route,
    } as unknown as BrowserContext;

    await applyHeadlessContextOptimizations(mockContext);

    expect(addInitScript).toHaveBeenCalledTimes(1);
    expect(addInitScript).toHaveBeenCalledWith(expect.any(Function), HEADLESS_INSTANT_MOTION_CSS);
    expect(HEADLESS_INSTANT_MOTION_CSS).toContain('transition-duration: 0.001ms !important;');
    expect(HEADLESS_INSTANT_MOTION_CSS).toContain('animation-duration: 0.001ms !important;');
    expect(HEADLESS_INSTANT_MOTION_CSS).toContain('scroll-behavior: auto !important;');

    expect(registeredRoutes).toHaveLength(1);
    expect(registeredRoutes[0]?.pattern).toBe(HEADLESS_TELEMETRY_BLOCK_PATTERN);
    expect(registeredRoutes[0]?.pattern).not.toBe('**/*');

    const abort = vi.fn(async () => undefined);
    await registeredRoutes[0]?.handler({ abort } as unknown as Route);
    expect(abort).toHaveBeenCalledTimes(1);

    // 验证遥测命中而字体/图片/主站均放行
    expect(
      HEADLESS_TELEMETRY_BLOCK_PATTERN.test('https://www.googletagmanager.com/gtm.js?id=1'),
    ).toBe(true);
    expect(HEADLESS_TELEMETRY_BLOCK_PATTERN.test('https://stats.g.doubleclick.net/j/collect')).toBe(
      true,
    );
    expect(
      HEADLESS_TELEMETRY_BLOCK_PATTERN.test('https://www.gstatic.com/lamda/images/a.png'),
    ).toBe(false);
    expect(
      HEADLESS_TELEMETRY_BLOCK_PATTERN.test('https://gemini.google.com/u/0/_/BardChatUi'),
    ).toBe(false);
  });
});

describe('ManagedBrowserPool 预热池补充与空闲 Tab 超时回收闭环', () => {
  it('withSessionPage 透传 warmTargetUrl 后自动补齐 2 个预热页，新会话可直接消费预热 Tab', async () => {
    const fake = createFakeBrowserContext();
    let launchedSession: ManagedBrowserSession | null = null;
    const pool = new ManagedBrowserPool({
      idleTimeoutMs: 900_000,
      tabIdleReleaseMs: 180_000,
      checkIntervalMs: 60_000,
      launchSession: async (opts) => {
        launchedSession = new ManagedBrowserSession(opts, fake.context);
        return launchedSession;
      },
    });

    try {
      const warmUrl = 'https://gemini.google.com/app';
      await pool.withSessionPage(
        {
          providerId: 'gemini-web',
          profileDir: '/tmp/fake-profile',
          executablePath: '/usr/bin/chromium',
          windowMode: 'headless',
          sessionId: 'session-alpha',
          warmTargetUrl: warmUrl,
        },
        async (page) => {
          // 首个会话复用初始空白页，并在后台触发 2 页预热池异步填充
          expect(page.url()).toBe('about:blank');
        },
      );

      // 等待后台 scheduleWarmRefill 完成
      await vi.waitFor(() => {
        expect(launchedSession?.getWarmPageCount()).toBe(2);
      });
      const warmRecords = fake.createdPages.filter((p) => p.url === warmUrl && !p.closed);
      expect(warmRecords).toHaveLength(2);

      // 第二个新会话应当直接拿到已预热至 warmUrl 的页面，而非新开 about:blank
      let secondInitialUrl = '';
      await pool.withSessionPage(
        {
          providerId: 'gemini-web',
          profileDir: '/tmp/fake-profile',
          executablePath: '/usr/bin/chromium',
          windowMode: 'headless',
          sessionId: 'session-beta',
          warmTargetUrl: warmUrl,
        },
        async (page) => {
          secondInitialUrl = page.url();
        },
      );
      expect(secondInitialUrl).toBe(warmUrl);

      await vi.waitFor(() => {
        expect(launchedSession?.getWarmPageCount()).toBe(2);
      });
    } finally {
      await pool.dispose();
    }
  });

  it('超过 tabIdleReleaseMs 自动关闭空闲会话 Tab，且绝不误关正在执行任务的 busy Tab', async () => {
    const fake = createFakeBrowserContext();
    let currentNow = 1_000_000;
    let launchedSession: ManagedBrowserSession | null = null;
    const pool = new ManagedBrowserPool({
      idleTimeoutMs: 900_000,
      tabIdleReleaseMs: 180_000,
      checkIntervalMs: 60_000,
      now: () => currentNow,
      launchSession: async (opts) => {
        launchedSession = new ManagedBrowserSession(opts, fake.context);
        return launchedSession;
      },
    });

    try {
      let idlePageRef: Page | null = null;
      await pool.withSessionPage(
        {
          providerId: 'gemini-web',
          profileDir: '/tmp/fake-profile',
          executablePath: '/usr/bin/chromium',
          windowMode: 'headless',
          sessionId: 'session-idle',
        },
        async (page) => {
          idlePageRef = page;
        },
      );
      expect(launchedSession?.hasSessionPage('session-idle')).toBe(true);

      // 启动一个持续运行中的 busy 会话，并在运行期间推进时钟超过 tabIdleReleaseMs (180s)
      let releaseBusyTask!: () => void;
      const busyHold = new Promise<void>((resolve) => {
        releaseBusyTask = resolve;
      });
      let enteredBusyPage!: () => void;
      const busyEntered = new Promise<void>((resolve) => {
        enteredBusyPage = resolve;
      });

      const busyRunPromise = pool.withSessionPage(
        {
          providerId: 'gemini-web',
          profileDir: '/tmp/fake-profile',
          executablePath: '/usr/bin/chromium',
          windowMode: 'headless',
          sessionId: 'session-busy',
        },
        async () => {
          enteredBusyPage();
          await busyHold;
        },
      );

      await busyEntered;
      expect(launchedSession?.isSessionPageBusy('session-busy')).toBe(true);

      // 推进 100s（未达 180s 阈值）：两个 Tab 均不应被回收
      currentNow += 100_000;
      await pool.runIdleSweep(currentNow);
      expect(launchedSession?.hasSessionPage('session-idle')).toBe(true);
      expect(launchedSession?.hasSessionPage('session-busy')).toBe(true);

      // 再推进 90s（累计 190s >= 180s）：session-idle 被自动关闭，session-busy 仍受保护且整实例不关闭
      currentNow += 90_000;
      await pool.runIdleSweep(currentNow);
      expect(launchedSession?.hasSessionPage('session-idle')).toBe(false);
      expect(idlePageRef?.isClosed()).toBe(true);
      expect(launchedSession?.hasSessionPage('session-busy')).toBe(true);
      expect(fake.isContextClosed()).toBe(false);

      releaseBusyTask();
      await busyRunPromise;

      // busy 会话刚结束时立即扫一次不应被回收；再满 180s 后被正常释放
      await pool.runIdleSweep(currentNow);
      expect(launchedSession?.hasSessionPage('session-busy')).toBe(true);

      currentNow += 180_000;
      await pool.runIdleSweep(currentNow);
      expect(launchedSession?.hasSessionPage('session-busy')).toBe(false);
    } finally {
      await pool.dispose();
    }
  });

  it('applyCleanUserAgent sanitizes User-Agent and Sec-CH-UA userAgentMetadata via Emulation.setUserAgentOverride', async () => {
    const rawHeadlessUa =
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/131.0.6778.86 Safari/537.36';

    const overridePayload = buildCleanUserAgentOverride(rawHeadlessUa, 'win32', 'x64');
    expect(overridePayload.userAgent).not.toContain('HeadlessChrome');
    expect(overridePayload.userAgent).toContain('Chrome/131.0.6778.86');
    expect(overridePayload.platform).toBe('Win32');
    expect(overridePayload.userAgentMetadata.platform).toBe('Windows');
    expect(overridePayload.userAgentMetadata.architecture).toBe('x86');
    expect(overridePayload.userAgentMetadata.mobile).toBe(false);
    expect(overridePayload.userAgentMetadata.brands).toEqual([
      { brand: 'Not(A:Brand', version: '99' },
      { brand: 'Google Chrome', version: '131' },
      { brand: 'Chromium', version: '131' },
    ]);
    expect(overridePayload.userAgentMetadata.fullVersionList).toEqual([
      { brand: 'Not(A:Brand', version: '99.0.0.0' },
      { brand: 'Google Chrome', version: '131.0.6778.86' },
      { brand: 'Chromium', version: '131.0.6778.86' },
    ]);
    expect(JSON.stringify(overridePayload)).not.toContain('HeadlessChrome');

    const edgeOverride = buildCleanUserAgentOverride(
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 HeadlessChrome/132.0.0.0 Safari/537.36 HeadlessEdg/132.0.2957.115',
      'darwin',
      'arm64',
    );
    expect(JSON.stringify(edgeOverride)).not.toContain('Headless');
    expect(edgeOverride.platform).toBe('MacIntel');
    expect(edgeOverride.userAgentMetadata.platform).toBe('macOS');
    expect(edgeOverride.userAgentMetadata.architecture).toBe('arm');
    expect(edgeOverride.userAgentMetadata.brands).toContainEqual({
      brand: 'Microsoft Edge',
      version: '132',
    });

    const fake = createFakeBrowserContext();
    const cdpCalls: Array<{ method: string; params: unknown }> = [];
    const detach = vi.fn(async () => undefined);
    (fake.context as unknown as { newCDPSession: unknown }).newCDPSession = vi.fn(async () => ({
      send: vi.fn(async (method: string, params?: unknown) => {
        cdpCalls.push({ method, params });
        if (method === 'Browser.getVersion') {
          return { userAgent: rawHeadlessUa };
        }
        return {};
      }),
      detach,
    }));

    const session = new ManagedBrowserSession(
      {
        providerId: 'gemini-web',
        profileDir: '/tmp/fake-profile',
        executablePath: '/usr/bin/chromium',
        windowMode: 'headless',
      },
      fake.context,
    );

    try {
      await session.acquirePage('session-ua-check');
      const setUaCall = cdpCalls.find((call) => call.method === 'Emulation.setUserAgentOverride');
      expect(setUaCall).toBeDefined();
      expect(JSON.stringify(setUaCall?.params)).not.toContain('HeadlessChrome');
      expect(setUaCall?.params).toMatchObject({
        userAgent: expect.stringContaining('Chrome/131.0.6778.86'),
        platform: 'Win32',
        userAgentMetadata: {
          platform: 'Windows',
          architecture: 'x86',
          mobile: false,
          brands: expect.arrayContaining([{ brand: 'Google Chrome', version: '131' }]),
          fullVersionList: expect.arrayContaining([
            { brand: 'Google Chrome', version: '131.0.6778.86' },
          ]),
        },
      });
      expect(detach).toHaveBeenCalledTimes(1);
    } finally {
      await session.close();
    }
  });
});
