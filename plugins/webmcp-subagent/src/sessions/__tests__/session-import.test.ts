import type { PluginRuntimeContext } from '@wmc/plugin-sdk';
import {
  DEFAULT_SUBAGENT_CONFIG,
  type ProjectConfig,
  type SubagentSession,
  WmcError,
} from '@wmc/shared';
import type { Page } from 'playwright-core';
import { describe, expect, it, vi } from 'vitest';
import type { ManagedBrowserPool } from '../../browser/index.js';
import {
  type ConversationInspectionSnapshot,
  GeminiWebProvider,
  type WebProvider,
  cleanGeminiPageTitle,
  extractGeminiConversationId,
  resolveGeminiConversationUrl,
  sliceConversationMessages,
} from '../../providers/index.js';
import {
  type InspectSessionDeps,
  attachExistingSession,
  inspectSubagentSession,
} from '../session-import.js';
import { SessionTaskQueue } from '../session-pool.js';

function createProject(alias: string, enabled = true): ProjectConfig {
  const now = '2026-12-08T10:00:00.000Z';
  return {
    alias,
    rootPath: `/workspace/${alias}`,
    description: '',
    enabled,
    permissions: {
      read: true,
      write: true,
      deleteMove: false,
      exec: false,
    },
    commandTimeoutMs: 30_000,
    createdAt: now,
    updatedAt: now,
  };
}

function createInMemoryRuntimeContext(projects: readonly ProjectConfig[]) {
  const projectMap = new Map(projects.map((item) => [item.alias, item]));
  const sessionMap = new Map<string, SubagentSession>();
  const emittedEvents: unknown[] = [];

  const ctx: PluginRuntimeContext = {
    homeDir: '/tmp/wmc-test',
    async getSettings<T = Record<string, unknown>>(): Promise<T> {
      return { ...DEFAULT_SUBAGENT_CONFIG } as unknown as T;
    },
    async updateSettings(patch) {
      return patch;
    },
    async getProject(alias) {
      return projectMap.get(alias) ?? null;
    },
    async listProjects() {
      return [...projectMap.values()];
    },
    async getPublicMcpEndpoint() {
      return { publicUrl: null, mcpUrl: null, localPort: 17881, tunnelRunning: false };
    },
    async queryActivityLogs() {
      return [];
    },
    async recordActivityLog(input) {
      return {
        id: 'log-1',
        timestamp: input.timestamp ?? new Date().toISOString(),
        source: input.source,
        projectAlias: input.projectAlias ?? null,
        toolName: input.toolName,
        targetSummary: input.targetSummary ?? '',
        argsJson: input.argsJson ?? '{}',
        resultSummary: input.resultSummary ?? '',
        durationMs: input.durationMs,
        status: input.status,
        errorCode: input.errorCode ?? null,
        sessionId: input.sessionId ?? null,
      };
    },
    sessions: {
      async list(filter) {
        return [...sessionMap.values()].filter((item) => {
          if (filter?.provider !== undefined && item.provider !== filter.provider) {
            return false;
          }
          if (filter?.projectAlias !== undefined && item.projectAlias !== filter.projectAlias) {
            return false;
          }
          if (filter?.status !== undefined && item.status !== filter.status) {
            return false;
          }
          return true;
        });
      },
      async get(sessionId) {
        return sessionMap.get(sessionId) ?? null;
      },
      async create(session) {
        sessionMap.set(session.sessionId, { ...session });
        return { ...session };
      },
      async update(sessionId, patch) {
        const current = sessionMap.get(sessionId);
        if (current === undefined) {
          return null;
        }
        const next: SubagentSession = {
          ...current,
          ...(patch.mode !== undefined ? { mode: patch.mode } : {}),
          ...(patch.model !== undefined ? { model: patch.model } : {}),
          ...(patch.pure !== undefined ? { pure: patch.pure } : {}),
          ...(patch.conversationUrl !== undefined
            ? { conversationUrl: patch.conversationUrl }
            : {}),
          ...(patch.title !== undefined ? { title: patch.title } : {}),
          ...(patch.status !== undefined ? { status: patch.status } : {}),
          ...(patch.turnCount !== undefined ? { turnCount: patch.turnCount } : {}),
          ...(patch.lastActiveAt !== undefined ? { lastActiveAt: patch.lastActiveAt } : {}),
          ...(patch.lastError !== undefined ? { lastError: patch.lastError } : {}),
          ...(patch.progressText !== undefined ? { progressText: patch.progressText } : {}),
          ...(patch.lastReply !== undefined ? { lastReply: patch.lastReply } : {}),
        };
        sessionMap.set(sessionId, next);
        return { ...next };
      },
      async delete(sessionId) {
        return sessionMap.delete(sessionId);
      },
    },
    emitEvent(event) {
      emittedEvents.push(event);
    },
  };

  return { ctx, sessionMap, emittedEvents };
}

function createMockDeps(options: {
  readonly projects: readonly ProjectConfig[];
  readonly snapshot?: ConversationInspectionSnapshot | undefined;
  readonly inspectError?: Error | undefined;
}) {
  const { ctx, sessionMap } = createInMemoryRuntimeContext(options.projects);
  const taskQueue = new SessionTaskQueue();
  const loginObservations: { providerId: string; loggedIn: boolean }[] = [];
  const sessionsChangedSpy = vi.fn(async () => undefined);
  const openConversationSpy = vi.fn(async () => undefined);

  const defaultSnapshot: ConversationInspectionSnapshot = options.snapshot ?? {
    conversationUrl: 'https://gemini.google.com/app/976752fdcf02a9c1',
    title: '排查本地隧道卡顿',
    isGenerating: false,
    hasPendingConfirm: false,
    autoConfirmedCount: 0,
    progressText: null,
    messages: [
      { index: 0, role: 'user', text: '帮我分析隧道为什么一直卡在启动中' },
      { index: 1, role: 'assistant', text: '已定位原因是默认走 QUIC UDP，改用 HTTP/2 即可。' },
    ],
    totalMessages: 2,
    truncated: false,
    turnCount: 1,
    latestReply: '已定位原因是默认走 QUIC UDP，改用 HTTP/2 即可。',
  };

  const mockProvider: WebProvider = {
    id: 'gemini-web',
    displayName: 'Gemini Web',
    baseUrl: 'https://gemini.google.com/app',
    resolveConversationUrl: resolveGeminiConversationUrl,
    checkLoggedIn: async () => true,
    openConversation: openConversationSpy,
    inspectConversation: async () => {
      if (options.inspectError !== undefined) {
        throw options.inspectError;
      }
      return defaultSnapshot;
    },
    submitPrompt: async () => {
      throw new Error('not used');
    },
    awaitReply: async () => {
      throw new Error('not used');
    },
    sendPromptAndAwaitReply: async () => {
      throw new Error('not used');
    },
  };

  const fakePage = {} as Page;
  const withSessionPage = vi.fn(
    async (_params: unknown, task: (page: Page) => Promise<unknown>) => await task(fakePage),
  );
  const withTemporaryPage = vi.fn(
    async (_params: unknown, task: (page: Page) => Promise<unknown>) => await task(fakePage),
  );

  const browserPool = {
    withSessionPage,
    withTemporaryPage,
  } as unknown as ManagedBrowserPool;

  const deps: InspectSessionDeps = {
    ctx,
    browserPool,
    taskQueue,
    config: { ...DEFAULT_SUBAGENT_CONFIG },
    resolveProvider: (providerId) => {
      if (providerId !== mockProvider.id) {
        throw new WmcError('INVALID_ARGUMENT', `未注册 Provider: ${providerId}`);
      }
      return mockProvider;
    },
    requireBrowser: async () => ({
      path: '/usr/bin/google-chrome',
      channel: 'chrome',
      name: 'Google Chrome',
    }),
    onLoginStateObserved: (providerId, loggedIn) => {
      loginObservations.push({ providerId, loggedIn });
    },
    onSessionsChanged: sessionsChangedSpy,
  };

  return {
    deps,
    sessionMap,
    taskQueue,
    loginObservations,
    sessionsChangedSpy,
    openConversationSpy,
    withSessionPage,
    withTemporaryPage,
  };
}

describe('resolveGeminiConversationUrl & extractGeminiConversationId', () => {
  it('规范化原始编号、标准链接、多账号链接与相对路径', () => {
    expect(resolveGeminiConversationUrl('976752fdcf02a9c1')).toBe(
      'https://gemini.google.com/app/976752fdcf02a9c1',
    );
    expect(
      resolveGeminiConversationUrl(
        'https://gemini.google.com/app/976752fdcf02a9c1/?hl=zh-CN#latest',
      ),
    ).toBe('https://gemini.google.com/app/976752fdcf02a9c1');
    expect(resolveGeminiConversationUrl('https://gemini.google.com/u/0/app/976752fdcf02a9c1')).toBe(
      'https://gemini.google.com/app/976752fdcf02a9c1',
    );
    expect(resolveGeminiConversationUrl('https://gemini.google.com/u/2/app/976752fdcf02a9c1')).toBe(
      'https://gemini.google.com/u/2/app/976752fdcf02a9c1',
    );
    expect(resolveGeminiConversationUrl('/app/976752fdcf02a9c1')).toBe(
      'https://gemini.google.com/app/976752fdcf02a9c1',
    );

    expect(extractGeminiConversationId('https://gemini.google.com/app/976752fdcf02a9c1')).toBe(
      '976752fdcf02a9c1',
    );
    expect(extractGeminiConversationId('https://gemini.google.com/u/1/app/976752fdcf02a9c1')).toBe(
      '976752fdcf02a9c1',
    );
    expect(extractGeminiConversationId('https://gemini.google.com/app')).toBeNull();
  });

  it('拒绝空值、非 Gemini 域名、空主页路径与非法协议', () => {
    expect(() => resolveGeminiConversationUrl('')).toThrow(WmcError);
    expect(() => resolveGeminiConversationUrl('https://gemini.google.com/app')).toThrow(WmcError);
    expect(() => resolveGeminiConversationUrl('https://example.com/app/976752fdcf02a9c1')).toThrow(
      WmcError,
    );
    expect(() => resolveGeminiConversationUrl('javascript:alert(1)')).toThrow(WmcError);
    expect(() => resolveGeminiConversationUrl('bad id with spaces')).toThrow(WmcError);
  });
});

describe('cleanGeminiPageTitle & sliceConversationMessages', () => {
  it('清理站点前后缀并过滤泛称标题', () => {
    expect(cleanGeminiPageTitle('代码审查报告 - Google Gemini')).toBe('代码审查报告');
    expect(cleanGeminiPageTitle('Gemini · 架构讨论')).toBe('架构讨论');
    expect(cleanGeminiPageTitle('Google Gemini')).toBeNull();
    expect(cleanGeminiPageTitle('   ')).toBeNull();
  });

  it('按上限保留尾部历史并保留原始索引、轮次和最新助手回复', () => {
    const sliced = sliceConversationMessages(
      [
        { role: 'user', text: '问题一' },
        { role: 'assistant', text: '回答一' },
        { role: 'user', text: '   ' },
        { role: 'user', text: '问题二' },
        { role: 'assistant', text: '回答二' },
        { role: 'user', text: '问题三' },
        { role: 'assistant', text: '回答三' },
      ],
      2,
    );

    expect(sliced.totalMessages).toBe(6);
    expect(sliced.truncated).toBe(true);
    expect(sliced.turnCount).toBe(3);
    expect(sliced.latestReply).toBe('回答三');
    expect(sliced.messages).toEqual([
      { index: 4, role: 'user', text: '问题三' },
      { index: 5, role: 'assistant', text: '回答三' },
    ]);
  });
});

describe('attachExistingSession & inspectSubagentSession', () => {
  it('接管原始对话编号时登记会话、同步网页历史并在同项目重复接管时幂等复用', async () => {
    const harness = createMockDeps({
      projects: [createProject('web-mcp-coder'), createProject('other-repo')],
    });

    const first = await attachExistingSession(harness.deps, {
      project: 'web-mcp-coder',
      conversation: '976752fdcf02a9c1',
    });

    expect(first.alreadyExisted).toBe(false);
    expect(first.session.projectAlias).toBe('web-mcp-coder');
    expect(first.session.conversationUrl).toBe('https://gemini.google.com/app/976752fdcf02a9c1');
    expect(first.session.title).toBe('排查本地隧道卡顿');
    expect(first.session.turnCount).toBe(1);
    expect(first.session.status).toBe('idle');
    expect(first.inspection?.messages).toHaveLength(2);
    expect(harness.sessionMap.size).toBe(1);

    // 再次以完整链接接管到同一项目，应复用既有 sessionId 而不重复创建
    const second = await attachExistingSession(harness.deps, {
      project: 'web-mcp-coder',
      conversation: 'https://gemini.google.com/u/0/app/976752fdcf02a9c1',
      sync: false,
    });

    expect(second.alreadyExisted).toBe(true);
    expect(second.session.sessionId).toBe(first.session.sessionId);
    expect(second.inspection).toBeNull();
    expect(harness.sessionMap.size).toBe(1);

    // 同一网页对话不允许跨项目重复绑定
    await expect(
      attachExistingSession(harness.deps, {
        project: 'other-repo',
        conversation: '976752fdcf02a9c1',
        sync: false,
      }),
    ).rejects.toThrow(WmcError);
  });

  it('首次接管同步因未登录失败时自动回滚空白会话登记', async () => {
    const harness = createMockDeps({
      projects: [createProject('web-mcp-coder')],
      inspectError: new WmcError('SUBAGENT_NOT_LOGGED_IN', '登录态已失效'),
    });

    await expect(
      attachExistingSession(harness.deps, {
        project: 'web-mcp-coder',
        conversation: '976752fdcf02a9c1',
        sync: true,
      }),
    ).rejects.toThrow('登录态已失效');

    expect(harness.sessionMap.size).toBe(0);
    expect(harness.loginObservations).toContainEqual({
      providerId: 'gemini-web',
      loggedIn: false,
    });
  });

  it('支持直接按对话编号纯只读查看（不入库）并准确识别待确认弹窗状态', async () => {
    const harness = createMockDeps({
      projects: [createProject('web-mcp-coder')],
      snapshot: {
        conversationUrl: 'https://gemini.google.com/app/976752fdcf02a9c1',
        title: null,
        isGenerating: false,
        hasPendingConfirm: true,
        autoConfirmedCount: 0,
        progressText: null,
        messages: [{ index: 0, role: 'user', text: '重构隧道模块并跑测试' }],
        totalMessages: 1,
        truncated: false,
        turnCount: 1,
        latestReply: null,
      },
    });

    const result = await inspectSubagentSession(harness.deps, {
      conversation: '976752fdcf02a9c1',
    });

    expect(result.sessionId).toBeNull();
    expect(result.project).toBeNull();
    expect(result.status).toBe('running');
    expect(result.hasPendingConfirm).toBe(true);
    expect(result.progressText).toContain('确认');
    expect(result.title).toBe('重构隧道模块并跑测试');
    expect(harness.sessionMap.size).toBe(0);
    expect(harness.withTemporaryPage).toHaveBeenCalledTimes(1);
    expect(harness.openConversationSpy).toHaveBeenCalledWith(
      expect.anything(),
      'https://gemini.google.com/app/976752fdcf02a9c1',
      { forceReload: true },
    );
  });

  it('复用同对话标签页时，仅在 forceReload=true（检视场景）强制刷新页面以拉取最新待确认弹窗', async () => {
    const provider = new GeminiWebProvider();
    const targetUrl = 'https://gemini.google.com/app/976752fdcf02a9c1';
    const gotoSpy = vi.fn(async () => null);
    const reloadSpy = vi.fn(async () => null);

    const mockPage = {
      url: () => targetUrl,
      goto: gotoSpy,
      reload: reloadSpy,
      waitForTimeout: vi.fn(async () => undefined),
      evaluate: vi.fn(async () => 1),
      locator: () => ({
        first: () => ({
          isVisible: async () => true,
        }),
        count: async () => 1,
        nth: () => ({
          innerText: async () => 'ok',
          textContent: async () => 'ok',
        }),
      }),
    } as unknown as Page;

    await provider.openConversation(mockPage, targetUrl);
    expect(gotoSpy).not.toHaveBeenCalled();
    expect(reloadSpy).not.toHaveBeenCalled();

    await provider.openConversation(mockPage, targetUrl, { forceReload: true });
    expect(gotoSpy).not.toHaveBeenCalled();
    expect(reloadSpy).toHaveBeenCalledTimes(1);
  });

  it('会话正在本机队列执行任务时返回缓存进度而不抢占浏览器标签页', async () => {
    const harness = createMockDeps({
      projects: [createProject('web-mcp-coder')],
    });

    const attached = await attachExistingSession(harness.deps, {
      project: 'web-mcp-coder',
      conversation: '976752fdcf02a9c1',
      sync: false,
    });
    await harness.deps.ctx.sessions.update(attached.session.sessionId, {
      status: 'running',
      progressText: '正在运行云端沙箱测试',
    });

    let releaseTask: () => void = () => undefined;
    const blockingTask = harness.taskQueue.enqueue(attached.session.sessionId, async () => {
      await new Promise<void>((resolve) => {
        releaseTask = resolve;
      });
    });

    const inspected = await inspectSubagentSession(harness.deps, {
      sessionId: attached.session.sessionId,
    });

    expect(inspected.liveSynced).toBe(false);
    expect(inspected.status).toBe('running');
    expect(inspected.progressText).toBe('正在运行云端沙箱测试');
    expect(harness.withSessionPage).not.toHaveBeenCalled();

    releaseTask();
    await blockingTask;
  });
});
