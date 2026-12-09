import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { PluginRuntimeContext } from '@wmc/plugin-sdk';
import {
  type SubagentAttachInput,
  SubagentAttachInputSchema,
  type SubagentAttachResult,
  type SubagentConfig,
  type SubagentInspectInput,
  SubagentInspectInputSchema,
  type SubagentInspectResult,
  type SubagentSession,
  type SubagentSessionStatus,
  type SubagentWindowMode,
  WmcError,
  isWmcError,
} from '@wmc/shared';
import type { DetectedBrowser, ManagedBrowserPool } from '../browser/index.js';
import { PROFILES_DIR_NAME } from '../constants.js';
import {
  type ConversationInspectionSnapshot,
  DEFAULT_INSPECT_MAX_MESSAGES,
  type WebProvider,
  extractGeminiConversationId,
} from '../providers/index.js';
import { formatZodIssues } from './helpers.js';
import { buildSessionTitle } from './prompt-builder.js';
import type { SessionTaskQueue } from './session-pool.js';

const IMPORTED_TITLE_PREFIX = '接管会话 ';

export interface InspectSessionDeps {
  readonly ctx: PluginRuntimeContext;
  readonly browserPool: ManagedBrowserPool;
  readonly taskQueue: SessionTaskQueue;
  readonly config: SubagentConfig;
  readonly resolveProvider: (providerId: string) => WebProvider;
  readonly requireBrowser: (config: SubagentConfig) => Promise<DetectedBrowser>;
  readonly onLoginStateObserved: (providerId: string, loggedIn: boolean, checkedAt: string) => void;
  readonly onSessionsChanged: () => Promise<void>;
}

export interface InspectSessionInternalOptions {
  readonly preserveExplicitTitle?: boolean | undefined;
}

export function buildImportedSessionFallbackTitle(conversationUrl: string): string {
  const extractedId = extractGeminiConversationId(conversationUrl);
  if (extractedId !== null) {
    return `${IMPORTED_TITLE_PREFIX}${extractedId}`;
  }
  return `${IMPORTED_TITLE_PREFIX}${buildSessionTitle(conversationUrl, 40)}`;
}

export function normalizeUrlForMatching(provider: WebProvider, rawUrl: string): string {
  try {
    return provider.resolveConversationUrl(rawUrl);
  } catch {
    return rawUrl.trim().replace(/\/+$/u, '');
  }
}

export function findMatchingActiveSession(
  sessions: readonly SubagentSession[],
  provider: WebProvider,
  targetUrl: string,
): SubagentSession | null {
  const normalizedTarget = normalizeUrlForMatching(provider, targetUrl);
  for (const session of sessions) {
    if (session.status === 'closed' || session.conversationUrl === null) {
      continue;
    }
    if (normalizeUrlForMatching(provider, session.conversationUrl) === normalizedTarget) {
      return session;
    }
  }
  return null;
}

export function deriveSyncedSessionTitle(params: {
  readonly currentTitle: string;
  readonly snapshot: ConversationInspectionSnapshot;
  readonly preserveExplicitTitle: boolean;
}): string {
  const { currentTitle, snapshot, preserveExplicitTitle } = params;
  const trimmedCurrent = currentTitle.trim();

  if (preserveExplicitTitle && trimmedCurrent.length > 0) {
    return trimmedCurrent;
  }

  if (snapshot.title !== null && snapshot.title.trim().length > 0) {
    return buildSessionTitle(snapshot.title, 60);
  }

  const isFallbackTitle =
    trimmedCurrent.length === 0 || trimmedCurrent.startsWith(IMPORTED_TITLE_PREFIX);
  if (isFallbackTitle) {
    const firstUserMessage = snapshot.messages.find((item) => item.role === 'user');
    if (firstUserMessage !== undefined) {
      return buildSessionTitle(firstUserMessage.text, 60);
    }
  }

  return trimmedCurrent.length > 0
    ? trimmedCurrent
    : buildImportedSessionFallbackTitle(snapshot.conversationUrl);
}

export function deriveSyncedSessionStatus(
  currentStatus: SubagentSessionStatus,
  snapshot: Pick<ConversationInspectionSnapshot, 'isGenerating' | 'hasPendingConfirm'>,
): SubagentSessionStatus {
  if (currentStatus === 'closed') {
    return 'closed';
  }
  return snapshot.isGenerating || snapshot.hasPendingConfirm ? 'running' : 'idle';
}

export function deriveSyncedProgressText(
  snapshot: Pick<
    ConversationInspectionSnapshot,
    'isGenerating' | 'hasPendingConfirm' | 'progressText'
  >,
): string | null {
  if (snapshot.hasPendingConfirm) {
    return snapshot.progressText ?? '等待网页端权限或执行计划确认';
  }
  if (snapshot.isGenerating) {
    return snapshot.progressText ?? '网页子代理执行中…';
  }
  return null;
}

/**
 * 只读打开网页抓取会话的实时运行状态、步骤进度与历史问答记录；
 * 若指向已登记的本地 sessionId，则自动将最新状态回写本地数据库并广播更新事件。
 */
export async function inspectSubagentSession(
  deps: InspectSessionDeps,
  rawInput: SubagentInspectInput,
  internalOptions?: InspectSessionInternalOptions,
): Promise<SubagentInspectResult> {
  const parsed = SubagentInspectInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new WmcError(
      'INVALID_ARGUMENT',
      `查看会话参数无效: ${formatZodIssues(parsed.error.issues)}`,
    );
  }

  const input = parsed.data;
  const maxMessages = input.maxMessages ?? DEFAULT_INSPECT_MAX_MESSAGES;
  const autoConfirm = input.autoConfirm === true;
  const windowMode: SubagentWindowMode = input.windowMode ?? deps.config.windowMode;

  let existingSession: SubagentSession | null = null;
  if (input.sessionId !== undefined) {
    existingSession = await deps.ctx.sessions.get(input.sessionId);
    if (existingSession === null) {
      throw new WmcError('INVALID_ARGUMENT', `未找到会话 "${input.sessionId}"。`);
    }
  }

  const provider = deps.resolveProvider(
    existingSession?.provider ?? input.provider ?? deps.config.defaultProvider,
  );

  let targetUrl: string;
  if (existingSession !== null) {
    if (existingSession.conversationUrl === null || existingSession.conversationUrl.trim() === '') {
      throw new WmcError(
        'INVALID_ARGUMENT',
        `会话 "${existingSession.sessionId}" 尚未产生网页对话链接，无法从网页拉取历史。`,
      );
    }
    targetUrl = normalizeUrlForMatching(provider, existingSession.conversationUrl);
  } else {
    targetUrl = provider.resolveConversationUrl(input.conversation ?? '');
  }

  // 会话当前正由本机队列托管执行时，绝不抢占同一标签页导航，直接返回本机实时进度缓存
  if (existingSession !== null && deps.taskQueue.isSessionBusy(existingSession.sessionId)) {
    const nowIso = new Date().toISOString();
    return {
      sessionId: existingSession.sessionId,
      provider: existingSession.provider,
      project: existingSession.projectAlias,
      mode: existingSession.mode,
      model: existingSession.model,
      pure: existingSession.pure,
      status: existingSession.status,
      title: existingSession.title,
      conversationUrl: targetUrl,
      turnCount: existingSession.turnCount,
      isGenerating: existingSession.status === 'running',
      hasPendingConfirm: false,
      autoConfirmedCount: 0,
      progressText: existingSession.progressText,
      latestReply: existingSession.lastReply,
      messages: [],
      totalMessages: 0,
      truncated: false,
      liveSynced: false,
      syncedAt: nowIso,
      note: '会话正在本机托管执行中，已返回实时进度缓存；待本轮结束后可拉取完整网页历史。',
    };
  }

  const browser = await deps.requireBrowser(deps.config);

  try {
    const inspectTask = async (page: Parameters<WebProvider['openConversation']>[0]) => {
      // 检视前强制刷新对话页，防止复用旧标签页时未渲染最新待确认弹窗或云端回复
      await provider.openConversation(page, targetUrl, { forceReload: true });
      return await provider.inspectConversation(page, { maxMessages, autoConfirm });
    };

    const snapshot =
      existingSession !== null
        ? await deps.browserPool.withSessionPage(
            {
              providerId: provider.id,
              profileDir: getProviderProfileDir(deps.ctx.homeDir, provider.id),
              executablePath: browser.path,
              windowMode,
              sessionId: existingSession.sessionId,
            },
            inspectTask,
          )
        : await deps.browserPool.withTemporaryPage(
            {
              providerId: provider.id,
              profileDir: getProviderProfileDir(deps.ctx.homeDir, provider.id),
              executablePath: browser.path,
              windowMode,
            },
            inspectTask,
          );

    const syncedAt = new Date().toISOString();
    deps.onLoginStateObserved(provider.id, true, syncedAt);

    const resolvedUrl = normalizeUrlForMatching(provider, snapshot.conversationUrl || targetUrl);
    const derivedStatus = deriveSyncedSessionStatus(existingSession?.status ?? 'idle', snapshot);
    const derivedProgress = deriveSyncedProgressText(snapshot);
    const derivedTitle = deriveSyncedSessionTitle({
      currentTitle: existingSession?.title ?? '',
      snapshot,
      preserveExplicitTitle: internalOptions?.preserveExplicitTitle === true,
    });
    const nextTurnCount = Math.max(existingSession?.turnCount ?? 0, snapshot.turnCount);
    const nextReply = snapshot.latestReply ?? existingSession?.lastReply ?? null;

    if (existingSession !== null) {
      await deps.ctx.sessions.update(existingSession.sessionId, {
        conversationUrl: resolvedUrl,
        title: derivedTitle,
        status: derivedStatus,
        turnCount: nextTurnCount,
        progressText: derivedProgress,
        lastReply: nextReply,
        lastError: null,
        lastActiveAt: syncedAt,
      });
      await deps.onSessionsChanged();
    }

    return {
      sessionId: existingSession?.sessionId ?? null,
      provider: provider.id,
      project: existingSession?.projectAlias ?? null,
      mode: existingSession?.mode ?? null,
      model: existingSession?.model ?? null,
      pure: existingSession?.pure ?? null,
      status: derivedStatus,
      title: derivedTitle,
      conversationUrl: resolvedUrl,
      turnCount: nextTurnCount,
      isGenerating: snapshot.isGenerating,
      hasPendingConfirm: snapshot.hasPendingConfirm,
      autoConfirmedCount: snapshot.autoConfirmedCount,
      progressText: derivedProgress,
      latestReply: nextReply,
      messages: [...snapshot.messages],
      totalMessages: snapshot.totalMessages,
      truncated: snapshot.truncated,
      liveSynced: true,
      syncedAt,
      note: null,
    };
  } catch (error: unknown) {
    if (isWmcError(error) && error.code === 'SUBAGENT_NOT_LOGGED_IN') {
      deps.onLoginStateObserved(provider.id, false, new Date().toISOString());
    }
    throw error;
  }
}

/**
 * 将已有的网页对话编号或链接登记进本地会话列表，实现去重复用、跨项目冲突保护与默认实时同步。
 */
export async function attachExistingSession(
  deps: InspectSessionDeps,
  rawInput: SubagentAttachInput,
): Promise<SubagentAttachResult> {
  const parsed = SubagentAttachInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new WmcError(
      'INVALID_ARGUMENT',
      `接管会话参数无效: ${formatZodIssues(parsed.error.issues)}`,
    );
  }

  const input = parsed.data;
  const project = await deps.ctx.getProject(input.project);
  if (project === null) {
    throw new WmcError('PROJECT_NOT_FOUND', `项目 "${input.project}" 不存在。`);
  }
  if (!project.enabled) {
    throw new WmcError('PROJECT_DISABLED', `项目 "${input.project}" 已停用，无法接管会话。`);
  }

  const provider = deps.resolveProvider(input.provider ?? deps.config.defaultProvider);
  const targetUrl = provider.resolveConversationUrl(input.conversation);

  const existingList = await deps.ctx.sessions.list({ provider: provider.id });
  const matched = findMatchingActiveSession(existingList, provider, targetUrl);

  let session: SubagentSession;
  let alreadyExisted = false;
  const explicitTitle = input.title?.trim() ?? '';

  if (matched !== null) {
    if (matched.projectAlias !== project.alias) {
      throw new WmcError(
        'INVALID_ARGUMENT',
        `该网页对话已绑定到项目 "${matched.projectAlias}"（会话 ${matched.sessionId}），无法重复绑定到项目 "${project.alias}"。`,
      );
    }
    alreadyExisted = true;
    session = matched;
    const reusePatch: { title?: string; pure?: boolean } = {};
    if (explicitTitle.length > 0 && explicitTitle !== matched.title) {
      reusePatch.title = buildSessionTitle(explicitTitle, 60);
    }
    if (input.pure !== undefined && input.pure !== matched.pure) {
      reusePatch.pure = input.pure;
    }
    if (Object.keys(reusePatch).length > 0) {
      const updated = await deps.ctx.sessions.update(matched.sessionId, reusePatch);
      if (updated !== null) {
        session = updated;
        await deps.onSessionsChanged();
      }
    }
  } else {
    const nowIso = new Date().toISOString();
    const sessionId = `sess_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
    const initialTitle =
      explicitTitle.length > 0
        ? buildSessionTitle(explicitTitle, 60)
        : buildImportedSessionFallbackTitle(targetUrl);

    session = await deps.ctx.sessions.create({
      sessionId,
      provider: provider.id,
      projectAlias: project.alias,
      mode: input.mode ?? deps.config.defaultMode,
      model: input.model ?? deps.config.defaultModel,
      pure: input.pure ?? false,
      conversationUrl: targetUrl,
      title: initialTitle,
      status: 'idle',
      turnCount: 0,
      createdAt: nowIso,
      lastActiveAt: nowIso,
      lastError: null,
      progressText: null,
      lastReply: null,
    });
    await deps.onSessionsChanged();
  }

  const shouldSync = input.sync !== false;
  if (!shouldSync) {
    return {
      session,
      alreadyExisted,
      inspection: null,
    };
  }

  try {
    const inspection = await inspectSubagentSession(
      deps,
      {
        sessionId: session.sessionId,
        maxMessages: input.maxMessages,
        windowMode: input.windowMode,
        autoConfirm: false,
      },
      { preserveExplicitTitle: explicitTitle.length > 0 },
    );
    const refreshed = (await deps.ctx.sessions.get(session.sessionId)) ?? session;
    return {
      session: refreshed,
      alreadyExisted,
      inspection,
    };
  } catch (error: unknown) {
    // 首次接管且开启同步时若因未登录或浏览器错误失败，回滚新建的空白登记，避免留下残缺脏记录
    if (!alreadyExisted) {
      await deps.ctx.sessions.delete(session.sessionId).catch(() => undefined);
      await deps.onSessionsChanged();
    }
    throw error;
  }
}

function getProviderProfileDir(homeDir: string, providerId: string): string {
  return join(homeDir, PROFILES_DIR_NAME, providerId);
}
