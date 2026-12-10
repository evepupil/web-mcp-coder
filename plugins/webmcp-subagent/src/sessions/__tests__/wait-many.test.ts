import type { PluginRuntimeContext } from '@wmc/plugin-sdk';
import type { ActivityLogEntry, ProjectConfig, SubagentSession } from '@wmc/shared';
import type { Page } from 'playwright-core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ManagedBrowserPool } from '../../browser/index.js';
import { createSubagentMcpTools } from '../../mcp/tools.js';
import {
  ProviderRegistry,
  type SubmitPromptParams,
  type WebProvider,
} from '../../providers/index.js';
import {
  type CompactSubagentPollResult,
  type CompactSubagentSessionListResponse,
  DEFAULT_POLL_MAX_REPLY_CHARS,
  LIST_REPLY_PREVIEW_MAX_CHARS,
  ROLLOVER_CUMULATIVE_CHARS_THRESHOLD,
  ROLLOVER_TURN_THRESHOLD,
  SubagentService,
} from '../subagent-service.js';

vi.mock('../../browser/executable-locator.js', () => ({
  locateRealBrowser: vi.fn(async () => ({
    channel: 'chrome',
    path: '/usr/bin/google-chrome',
  })),
}));

const SAMPLE_PROJECT: ProjectConfig = {
  alias: 'demo-workspace',
  rootPath: '/workspace/demo-workspace',
  description: 'Sample workspace for subagent tests',
  enabled: true,
  permissions: { read: true, write: true, deleteMove: true, exec: true },
  commandTimeoutMs: 180_000,
  createdAt: '2026-12-10T00:00:00.000Z',
  updatedAt: '2026-12-10T00:00:00.000Z',
};

function createMockProvider(overrides: Partial<WebProvider> = {}): {
  readonly provider: WebProvider;
  readonly submittedParams: SubmitPromptParams[];
} {
  const submittedParams: SubmitPromptParams[] = [];
  const provider: WebProvider = {
    id: 'gemini-web',
    displayName: 'Gemini Web',
    baseUrl: 'https://gemini.google.com/app',
    resolveConversationUrl: (s) => s,
    checkLoggedIn: async () => true,
    openConversation: async () => undefined,
    inspectConversation: async () => ({
      conversationUrl: 'https://gemini.google.com/app/conv-1',
      title: 'Sample Conversation',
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
      submittedParams.push(params);
      return {
        conversationUrl: 'https://gemini.google.com/app/conv-1',
        baselineCount: 0,
        baselineText: '',
        isNewSession: params.isNewSession,
      };
    },
    awaitReply: async () => ({
      reply: 'ok',
      conversationUrl: 'https://gemini.google.com/app/conv-1',
      autoConfirmedCount: 0,
    }),
    sendPromptAndAwaitReply: async () => ({
      reply: 'ok',
      conversationUrl: 'https://gemini.google.com/app/conv-1',
      autoConfirmedCount: 0,
    }),
    ...overrides,
  };
  return { provider, submittedParams };
}

function createInMemoryHarness(provider: WebProvider, initialLogs: ActivityLogEntry[] = []) {
  const store = new Map<string, SubagentSession>();
  const activityLogs: ActivityLogEntry[] = [...initialLogs];
  const closedSessionPages: string[] = [];

  const ctx = {
    homeDir: '/tmp/wmc-test-home',
    getSettings: async () => ({}),
    updateSettings: async () => undefined,
    getProject: async (alias: string) => (alias === SAMPLE_PROJECT.alias ? SAMPLE_PROJECT : null),
    listProjects: async () => [SAMPLE_PROJECT],
    queryActivityLogs: async () => activityLogs,
    recordActivityLog: async () => undefined,
    emitEvent: () => undefined,
    getPublicMcpEndpoint: async () => ({
      mcpUrl: 'https://mcp.example.com/mcp',
      secretMcpUrl: null,
    }),
    sessions: {
      get: async (id: string) => store.get(id) ?? null,
      list: async (filter?: {
        projectAlias?: string;
        provider?: string;
        status?: SubagentSession['status'];
      }) =>
        [...store.values()].filter((item) => {
          if (filter?.projectAlias !== undefined && item.projectAlias !== filter.projectAlias) {
            return false;
          }
          if (filter?.provider !== undefined && item.provider !== filter.provider) {
            return false;
          }
          if (filter?.status !== undefined && item.status !== filter.status) {
            return false;
          }
          return true;
        }),
      create: async (session: SubagentSession) => {
        store.set(session.sessionId, session);
        return session;
      },
      update: async (id: string, patch: Partial<SubagentSession>) => {
        const current = store.get(id);
        if (!current) {
          return null;
        }
        const updated: SubagentSession = { ...current, ...patch };
        store.set(id, updated);
        return updated;
      },
    },
  } as unknown as PluginRuntimeContext;

  const browserPool = {
    setIdleTimeoutMs: () => undefined,
    withSessionPage: async (_params: unknown, fn: (page: Page) => Promise<unknown>) =>
      await fn({ url: () => 'https://gemini.google.com/app/conv-1' } as unknown as Page),
    closeSessionPage: async (_providerId: string, sessionId: string) => {
      closedSessionPages.push(sessionId);
    },
    dispose: async () => undefined,
  } as unknown as ManagedBrowserPool;

  const providers = new ProviderRegistry();
  providers.register(provider);

  const service = new SubagentService({
    ctx,
    providers,
    browserPool,
  });

  return { store, activityLogs, closedSessionPages, service };
}

describe('subagent_wait_many, run(wait), pagination, poll truncation & force close', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('subagent_wait_many polls running sessions until settled, truncates replies at 1500 chars, and preserves pure flag', async () => {
    const { provider, submittedParams } = createMockProvider();
    const { store, service } = createInMemoryHarness(provider);
    const now = '2026-12-10T04:20:00.000Z';

    store.set('session-alpha', {
      sessionId: 'session-alpha',
      provider: 'gemini-web',
      projectAlias: 'demo-workspace',
      mode: 'task',
      model: 'carbon',
      pure: false,
      conversationUrl: 'https://gemini.google.com/app/conv-a',
      title: 'Alpha Task',
      status: 'running',
      turnCount: 0,
      createdAt: now,
      lastActiveAt: now,
      lastError: null,
      progressText: 'Running task…',
      lastReply: null,
    });
    store.set('session-beta', {
      sessionId: 'session-beta',
      provider: 'gemini-web',
      projectAlias: 'demo-workspace',
      mode: 'task',
      model: 'carbon',
      pure: true,
      conversationUrl: 'https://gemini.google.com/app/conv-b',
      title: 'Beta Pure Task',
      status: 'idle',
      turnCount: 1,
      createdAt: now,
      lastActiveAt: now,
      lastError: null,
      progressText: null,
      lastReply: 'B'.repeat(2_100),
    });

    const tools = createSubagentMcpTools(service);
    const waitTool = tools.find((t) => t.name === 'subagent_wait_many');
    expect(waitTool).toBeDefined();

    let sleepCalls = 0;
    const summary = await service.waitMany(
      {
        sessionIds: ['session-alpha', 'session-beta'],
        timeoutMs: 5_000,
        pollIntervalMs: 25,
      },
      {
        sleepFn: async () => {
          sleepCalls += 1;
          const alpha = store.get('session-alpha');
          if (alpha) {
            store.set('session-alpha', {
              ...alpha,
              status: 'idle',
              turnCount: 1,
              progressText: null,
              lastReply: 'STATUS: PASS\nSUMMARY: Alpha finished cleanly',
            });
          }
        },
      },
    );

    expect(sleepCalls).toBe(1);
    expect(summary.allCompleted).toBe(true);
    expect(summary.timedOut).toBe(false);
    expect(summary.total).toBe(2);
    expect(summary.completedCount).toBe(2);
    expect(summary.runningCount).toBe(0);
    expect(summary.sessions[0]?.pure).toBe(false);
    expect(summary.sessions[0]?.reply).toContain('STATUS: PASS');
    expect(summary.sessions[0]?.replyTruncated).toBe(false);

    expect(summary.sessions[1]?.pure).toBe(true);
    expect(summary.sessions[1]?.replyTruncated).toBe(true);
    expect(summary.sessions[1]?.replyChars).toBe(2_100);
    expect(summary.sessions[1]?.reply?.length).toBeLessThanOrEqual(1_500);
    expect(submittedParams).toHaveLength(0);
  });

  it('subagent_wait_many returns timedOut=true when running session exceeds timeoutMs', async () => {
    const { provider } = createMockProvider();
    const { store, service } = createInMemoryHarness(provider);
    const now = '2026-12-10T04:20:00.000Z';

    store.set('session-slow', {
      sessionId: 'session-slow',
      provider: 'gemini-web',
      projectAlias: 'demo-workspace',
      mode: 'task',
      model: 'default',
      pure: false,
      conversationUrl: 'https://gemini.google.com/app/conv-slow',
      title: 'Long Running',
      status: 'running',
      turnCount: 0,
      createdAt: now,
      lastActiveAt: now,
      lastError: null,
      progressText: 'Still executing…',
      lastReply: null,
    });

    const summary = await service.waitMany({
      sessionIds: ['session-slow'],
      timeoutMs: 30,
      pollIntervalMs: 10,
    });

    expect(summary.allCompleted).toBe(false);
    expect(summary.timedOut).toBe(true);
    expect(summary.runningCount).toBe(1);
    expect(summary.completedCount).toBe(0);
  });

  it('subagent_run supports blocking wait=true in task mode while preserving default async=true', async () => {
    let finishReply: (() => void) | null = null;
    const { provider } = createMockProvider({
      submitPrompt: async (_page, params) => ({
        conversationUrl: 'https://gemini.google.com/app/task-wait',
        baselineCount: 0,
        baselineText: '',
        isNewSession: params.isNewSession,
      }),
      awaitReply: async () => {
        await new Promise<void>((resolve) => {
          finishReply = resolve;
        });
        return {
          reply: 'STATUS: PASS',
          conversationUrl: 'https://gemini.google.com/app/task-wait',
          autoConfirmedCount: 1,
        };
      },
    });

    const { service } = createInMemoryHarness(provider);

    // 1) Default task mode without wait -> returns immediately with async: true
    const asyncRun = await service.runTask({
      project: 'demo-workspace',
      mode: 'task',
      pure: true,
      prompt: 'Run background analysis',
    });
    expect(asyncRun.async).toBe(true);
    expect(asyncRun.status).toBe('running');
    expect(asyncRun.pure).toBe(true);
    finishReply?.();

    // 2) Explicit wait: true -> blocks until completion and returns async: false
    setTimeout(() => {
      finishReply?.();
    }, 15);
    const waitedRun = await service.runTask({
      project: 'demo-workspace',
      mode: 'task',
      pure: false,
      wait: true,
      prompt: 'Run blocking verification',
    });
    expect(waitedRun.async).toBe(false);
    expect(waitedRun.status).toBe('idle');
    expect(waitedRun.reply).toBe('STATUS: PASS');

    // 3) wait: true reaching waitTimeoutMs cap returns running snapshot without throwing
    const timedOutWait = await service.runTask(
      {
        project: 'demo-workspace',
        mode: 'task',
        wait: true,
        prompt: 'Long running task hitting cap',
      },
      { waitTimeoutMs: 20 },
    );
    expect(timedOutWait.async).toBe(true);
    expect(timedOutWait.status).toBe('running');
    finishReply?.();
  });

  it('subagent_list_sessions paginates with limit/offset and builds <=200-char compact previews', async () => {
    const { provider } = createMockProvider();
    const { store, service } = createInMemoryHarness(provider);
    const now = '2026-12-10T05:00:00.000Z';

    for (let idx = 1; idx <= 3; idx += 1) {
      store.set(`session-page-${idx}`, {
        sessionId: `session-page-${idx}`,
        provider: 'gemini-web',
        projectAlias: 'demo-workspace',
        mode: 'chat',
        model: 'default',
        pure: idx === 2,
        conversationUrl: `https://gemini.google.com/app/p-${idx}`,
        title: `Session ${idx}`,
        status: 'idle',
        turnCount: idx === 3 ? ROLLOVER_TURN_THRESHOLD : idx,
        createdAt: now,
        lastActiveAt: now,
        lastError: null,
        progressText: null,
        lastReply: `Reply-${idx}: ${'X'.repeat(260)}`,
      });
    }

    const tools = createSubagentMcpTools(service);
    const listTool = tools.find((t) => t.name === 'subagent_list_sessions');
    expect(listTool).toBeDefined();

    const page1 = (await listTool?.handler({
      limit: 2,
      offset: 0,
      compact: true,
    })) as CompactSubagentSessionListResponse;

    expect(page1.totalCount).toBe(3);
    expect(page1.limit).toBe(2);
    expect(page1.offset).toBe(0);
    expect(page1.hasMore).toBe(true);
    expect(page1.sessions).toHaveLength(2);
    expect(page1.sessions[0]?.lastReply).toBeNull();
    expect(page1.sessions[0]?.lastReplyPreview?.length).toBe(LIST_REPLY_PREVIEW_MAX_CHARS);
    expect(page1.sessions[1]?.pure).toBe(true);

    const page2 = (await listTool?.handler({
      limit: 2,
      offset: 2,
      compact: false,
    })) as CompactSubagentSessionListResponse;

    expect(page2.hasMore).toBe(false);
    expect(page2.sessions).toHaveLength(1);
    expect(page2.sessions[0]?.lastReply).toContain('Reply-3:');
    expect(page2.sessions[0]?.rolloverRecommended).toBe(true);
  });

  it('subagent_poll truncates >16KB replies and recommends rollover at 30 turns or 300KB cumulative output', async () => {
    let replyPayload = 'A'.repeat(20_000);
    const { provider } = createMockProvider({
      awaitReply: async () => ({
        reply: replyPayload,
        conversationUrl: 'https://gemini.google.com/app/conv-large',
        autoConfirmedCount: 0,
      }),
    });
    const { service } = createInMemoryHarness(provider);
    const tools = createSubagentMcpTools(service);
    const pollTool = tools.find((t) => t.name === 'subagent_poll');
    expect(pollTool).toBeDefined();

    const turn1 = await service.runTask({
      project: 'demo-workspace',
      mode: 'chat',
      prompt: 'Generate large output',
    });

    const polled1 = (await pollTool?.handler({
      sessionId: turn1.sessionId,
    })) as CompactSubagentPollResult;
    expect(polled1.replyTruncated).toBe(true);
    expect(polled1.replyChars).toBe(20_000);
    expect(polled1.reply).toContain(String(DEFAULT_POLL_MAX_REPLY_CHARS));
    expect(polled1.rolloverRecommended).toBe(false);

    // Second turn pushes cumulative reply characters past 300KB rollover threshold
    replyPayload = 'B'.repeat(ROLLOVER_CUMULATIVE_CHARS_THRESHOLD);
    await service.runTask({
      project: 'demo-workspace',
      sessionId: turn1.sessionId,
      mode: 'chat',
      prompt: 'Generate cumulative large output',
    });

    const polled2 = (await pollTool?.handler({
      sessionId: turn1.sessionId,
      maxReplyChars: 0,
    })) as CompactSubagentPollResult;
    expect(polled2.replyTruncated).toBe(false);
    expect(polled2.reply?.length).toBe(ROLLOVER_CUMULATIVE_CHARS_THRESHOLD);
    expect(polled2.cumulativeReplyChars).toBeGreaterThanOrEqual(
      ROLLOVER_CUMULATIVE_CHARS_THRESHOLD,
    );
    expect(polled2.rolloverRecommended).toBe(true);
  });

  it('subagent_close_session rejects busy sessions without force and recovers stuck sessions with force=true', async () => {
    let releaseReply: (() => void) | null = null;
    const { provider } = createMockProvider({
      awaitReply: async () => {
        await new Promise<void>((resolve) => {
          releaseReply = resolve;
        });
        return {
          reply: 'late completion after force close',
          conversationUrl: 'https://gemini.google.com/app/conv-stuck',
          autoConfirmedCount: 0,
        };
      },
    });

    const { store, closedSessionPages, service } = createInMemoryHarness(provider);
    const started = await service.runTask({
      project: 'demo-workspace',
      mode: 'task',
      prompt: 'Simulate stuck remote browser turn',
    });
    expect(started.status).toBe('running');

    await expect(service.closeSession(started.sessionId)).rejects.toMatchObject({
      code: 'SUBAGENT_BUSY',
    });

    const forced = await service.closeSession(started.sessionId, { force: true });
    expect(forced.status).toBe('closed');
    expect(closedSessionPages).toContain(started.sessionId);

    // Let background turn finish and verify it does NOT overwrite 'closed' back to 'idle'
    releaseReply?.();
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(store.get(started.sessionId)?.status).toBe('closed');
  });
});
