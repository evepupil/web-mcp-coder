import { randomUUID } from 'node:crypto';
import type { PluginRuntimeContext } from '@wmc/plugin-sdk';
import {
  type ProjectConfig,
  type SubagentConfig,
  type SubagentExecutionMode,
  type SubagentModelPreference,
  type SubagentPriority,
  type SubagentRunInput,
  type SubagentRunResult,
  type SubagentSession,
  type SubagentToolChange,
  type SubagentWindowMode,
  WmcError,
  isWmcError,
} from '@wmc/shared';
import type { DetectedBrowser, ManagedBrowserPool } from '../browser/index.js';
import type { WebProvider } from '../providers/index.js';
import { extractToolChangesFromLogs, formatSubagentResultSummary } from './helpers.js';
import { buildSessionTitle, buildSubagentPrompt } from './prompt-builder.js';

const PROGRESS_FLUSH_INTERVAL_MS = 1_500;

export interface CompletedTurnMeta {
  readonly durationMs: number;
  readonly toolChanges: readonly SubagentToolChange[];
}

export interface ResolveOrCreateSessionParams {
  readonly ctx: PluginRuntimeContext;
  readonly input: SubagentRunInput;
  readonly config: SubagentConfig;
  readonly resolvedWeight?: number | undefined;
  readonly resolveProvider: (providerId: string) => WebProvider;
  readonly onSessionsChanged: () => Promise<void>;
}

/**
 * 解析已有 session_id 或创建全新持久化会话，强制校验项目绑定、模式一致性与关闭状态防止串台。
 */
export async function resolveOrCreateSession(params: ResolveOrCreateSessionParams): Promise<{
  readonly session: SubagentSession;
  readonly provider: WebProvider;
  readonly mode: SubagentExecutionMode;
  readonly model: SubagentModelPreference;
  readonly pure: boolean;
  readonly priority: SubagentPriority;
  readonly ephemeral: boolean;
}> {
  const { ctx, input, config } = params;

  if (input.sessionId !== undefined) {
    const existing = await ctx.sessions.get(input.sessionId);
    if (existing === null) {
      throw new WmcError('INVALID_ARGUMENT', `未找到会话 "${input.sessionId}"。`);
    }
    if (existing.status === 'closed') {
      throw new WmcError('INVALID_ARGUMENT', `会话 "${input.sessionId}" 已关闭，请新建会话。`);
    }
    if (existing.ephemeral === true) {
      throw new WmcError(
        'INVALID_ARGUMENT',
        `会话 "${input.sessionId}" 为一次性临时会话（ephemeral），不支持复用，请新建会话。`,
      );
    }
    if (existing.projectAlias !== input.project) {
      throw new WmcError(
        'INVALID_ARGUMENT',
        `会话 "${input.sessionId}" 绑定于项目 "${existing.projectAlias}"，不能跨项目复用至 "${input.project}"。`,
      );
    }
    if (input.provider !== undefined && existing.provider !== input.provider) {
      throw new WmcError(
        'INVALID_ARGUMENT',
        `会话 "${input.sessionId}" 绑定于 Provider "${existing.provider}"，与参数 "${input.provider}" 冲突。`,
      );
    }
    if (input.mode !== undefined && existing.mode !== input.mode) {
      throw new WmcError(
        'INVALID_ARGUMENT',
        `会话 "${input.sessionId}" 创建时为 "${existing.mode}" 模式，无法在既有会话中切换为 "${input.mode}" 模式，请新建会话。`,
      );
    }
    const model: SubagentModelPreference = input.model ?? existing.model;
    const pure = input.pure ?? existing.pure;
    const priority: SubagentPriority = input.priority ?? existing.priority ?? 'standard';
    const ephemeral = input.ephemeral ?? existing.ephemeral ?? false;

    let updatedExisting = existing;
    if (
      (input.priority !== undefined && existing.priority !== input.priority) ||
      (input.ephemeral !== undefined && existing.ephemeral !== input.ephemeral) ||
      (params.resolvedWeight !== undefined && existing.weight !== params.resolvedWeight)
    ) {
      updatedExisting =
        (await ctx.sessions.update(existing.sessionId, {
          ...(input.priority !== undefined ? { priority: input.priority } : {}),
          ...(input.ephemeral !== undefined ? { ephemeral: input.ephemeral } : {}),
          ...(params.resolvedWeight !== undefined ? { weight: params.resolvedWeight } : {}),
        })) ?? existing;
      await params.onSessionsChanged();
    }

    return {
      session: updatedExisting,
      provider: params.resolveProvider(existing.provider),
      mode: existing.mode,
      model,
      pure,
      priority,
      ephemeral,
    };
  }

  const provider = params.resolveProvider(input.provider ?? config.defaultProvider);
  const mode: SubagentExecutionMode = input.mode ?? config.defaultMode;
  const model: SubagentModelPreference = input.model ?? config.defaultModel;
  const pure = input.pure ?? false;
  const priority: SubagentPriority = input.priority ?? 'standard';
  const ephemeral = input.ephemeral ?? false;
  const nowIso = new Date().toISOString();
  const sessionId = `sess_${randomUUID().replace(/-/g, '').slice(0, 16)}`;

  const created = await ctx.sessions.create({
    sessionId,
    provider: provider.id,
    projectAlias: input.project,
    mode,
    model,
    pure,
    conversationUrl: null,
    title: buildSessionTitle(input.prompt),
    status: 'idle',
    turnCount: 0,
    createdAt: nowIso,
    lastActiveAt: nowIso,
    lastError: null,
    progressText: null,
    lastReply: null,
    ...(input.priority !== undefined ? { priority: input.priority } : {}),
    ...(input.ephemeral !== undefined ? { ephemeral: input.ephemeral } : {}),
    ...(params.resolvedWeight !== undefined ? { weight: params.resolvedWeight } : {}),
  });
  await params.onSessionsChanged();

  return { session: created, provider, mode, model, pure, priority, ephemeral };
}

export interface ExecuteSubagentTurnParams {
  readonly ctx: PluginRuntimeContext;
  readonly browserPool: ManagedBrowserPool;
  readonly sessionId: string;
  readonly provider: WebProvider;
  readonly profileDir: string;
  readonly project: ProjectConfig;
  readonly userPrompt: string;
  readonly mode: SubagentExecutionMode;
  readonly model: SubagentModelPreference;
  readonly pure: boolean;
  readonly priority?: SubagentPriority | undefined;
  readonly ephemeral?: boolean | undefined;
  readonly weight?: number | undefined;
  readonly windowMode: SubagentWindowMode;
  readonly browser: DetectedBrowser;
  readonly config: SubagentConfig;
  readonly onSubmitted?: ((info: { readonly conversationUrl: string | null }) => void) | undefined;
  readonly onTurnCompleted?: ((meta: CompletedTurnMeta) => void) | undefined;
  readonly onLoginStateObserved: (providerId: string, loggedIn: boolean, checkedAt: string) => void;
  readonly onSessionsChanged: () => Promise<void>;
}

/**
 * 执行单轮排队后的子代理对话/任务：更新会话状态、驱动受控网页、实时同步进度、按时间窗口归集本机 MCP 改动并写入活动日志。
 */
export async function executeSubagentTurn(
  params: ExecuteSubagentTurnParams,
): Promise<SubagentRunResult> {
  const { ctx, browserPool, sessionId, provider, project, mode, model, pure, windowMode, config } =
    params;

  const latestSession = await ctx.sessions.get(sessionId);
  if (latestSession === null || latestSession.status === 'closed') {
    throw new WmcError('INVALID_ARGUMENT', `会话 "${sessionId}" 已关闭或不存在。`);
  }

  const effectivePriority: SubagentPriority =
    params.priority ?? latestSession.priority ?? 'standard';
  const effectiveEphemeral = params.ephemeral ?? latestSession.ephemeral ?? false;

  const startPerf = performance.now();
  const taskStartIso = new Date().toISOString();
  const initialProgress = mode === 'task' ? '正在启动云端任务…' : '正在发送指令…';

  await ctx.sessions.update(sessionId, {
    mode,
    model,
    pure,
    priority: effectivePriority,
    ephemeral: effectiveEphemeral,
    ...(params.weight !== undefined ? { weight: params.weight } : {}),
    status: 'running',
    lastActiveAt: taskStartIso,
    lastError: null,
    progressText: initialProgress,
  });
  await params.onSessionsChanged();

  const isNewSession = latestSession.turnCount === 0 && latestSession.conversationUrl === null;
  const publicEndpoint = await ctx.getPublicMcpEndpoint();
  const fullPrompt = buildSubagentPrompt({
    project,
    userPrompt: params.userPrompt,
    isNewSession,
    publicMcpUrl: publicEndpoint.mcpUrl,
    mode,
    pure,
  });
  const timeoutMs = mode === 'task' ? config.workTaskTimeoutMs : config.taskTimeoutMs;

  const argsJson = JSON.stringify({
    project: project.alias,
    provider: provider.id,
    sessionId,
    mode,
    model,
    pure,
    priority: effectivePriority,
    ephemeral: effectiveEphemeral,
    weight: params.weight,
    windowMode,
    isNewSession,
  });

  let lastProgressFlushMs = 0;
  let lastFlushedUrl: string | null = latestSession.conversationUrl;
  let lastFlushedProgress: string | null = initialProgress;
  let progressChain: Promise<void> = Promise.resolve();

  const enqueueProgressUpdate = (
    nextUrl: string | null | undefined,
    nextProgress: string | null | undefined,
    force = false,
  ): void => {
    const now = Date.now();
    const resolvedUrl = nextUrl ?? lastFlushedUrl;
    const resolvedProgress = nextProgress !== undefined ? nextProgress : lastFlushedProgress;
    const urlChanged = resolvedUrl !== lastFlushedUrl;
    const progressChanged = resolvedProgress !== lastFlushedProgress;

    if (
      !force &&
      !urlChanged &&
      (!progressChanged || now - lastProgressFlushMs < PROGRESS_FLUSH_INTERVAL_MS)
    ) {
      return;
    }

    lastProgressFlushMs = now;
    lastFlushedUrl = resolvedUrl;
    lastFlushedProgress = resolvedProgress;

    progressChain = progressChain
      .then(async () => {
        await ctx.sessions.update(sessionId, {
          conversationUrl: resolvedUrl,
          progressText: resolvedProgress,
          lastActiveAt: new Date().toISOString(),
        });
        await params.onSessionsChanged();
      })
      .catch(() => undefined);
  };

  try {
    const replyResult = await browserPool.withSessionPage(
      {
        providerId: provider.id,
        profileDir: params.profileDir,
        executablePath: params.browser.path,
        windowMode,
        sessionId,
      },
      async (page) => {
        await provider.openConversation(page, latestSession.conversationUrl);
        const handle = await provider.submitPrompt(page, {
          prompt: fullPrompt,
          mode,
          model,
          isNewSession,
        });

        const submittedUrl = handle.conversationUrl ?? latestSession.conversationUrl;
        const submittedProgress = mode === 'task' ? '云端沙箱任务执行中…' : '等待网页子代理回复…';
        enqueueProgressUpdate(submittedUrl, submittedProgress, true);
        await progressChain;
        params.onSubmitted?.({ conversationUrl: submittedUrl });

        return await provider.awaitReply(page, handle, {
          autoConfirmToolDialog: config.autoConfirmToolDialog,
          timeoutMs,
          mode,
          onProgress: (update) => {
            enqueueProgressUpdate(update.conversationUrl, update.progressText, false);
          },
        });
      },
    );

    await progressChain;

    const taskEndIso = new Date().toISOString();
    const durationMs = Math.max(0, Math.round(performance.now() - startPerf));
    const finalConversationUrl = replyResult.conversationUrl ?? lastFlushedUrl;

    params.onLoginStateObserved(provider.id, true, taskEndIso);

    const windowLogs = await ctx.queryActivityLogs({
      projectAlias: project.alias,
      source: 'remote-coding-mcp',
      since: taskStartIso,
      until: taskEndIso,
      limit: 500,
    });
    const toolChanges = extractToolChangesFromLogs(windowLogs);

    const currentAfterTurn = await ctx.sessions.get(sessionId);
    if (currentAfterTurn?.status === 'closed') {
      return {
        sessionId,
        provider: provider.id,
        project: project.alias,
        mode,
        model,
        pure,
        status: 'closed',
        async: false,
        reply: replyResult.reply,
        progressText: null,
        conversationUrl: finalConversationUrl,
        durationMs,
        toolChanges,
        priority: effectivePriority,
        ephemeral: effectiveEphemeral,
        ...(params.weight !== undefined ? { weight: params.weight } : {}),
      };
    }

    await ctx.sessions.update(sessionId, {
      conversationUrl: finalConversationUrl,
      status: 'idle',
      turnCount: latestSession.turnCount + 1,
      lastActiveAt: taskEndIso,
      lastError: null,
      progressText: null,
      lastReply: replyResult.reply,
    });
    params.onTurnCompleted?.({ durationMs, toolChanges });
    await params.onSessionsChanged();

    await ctx.recordActivityLog({
      timestamp: taskEndIso,
      source: 'subagent',
      projectAlias: project.alias,
      toolName: 'subagent_run',
      targetSummary: `${provider.id} (${mode}) · ${sessionId}`,
      argsJson,
      resultSummary: formatSubagentResultSummary(
        replyResult.reply,
        toolChanges.length,
        replyResult.autoConfirmedCount,
      ),
      durationMs,
      status: 'success',
      sessionId,
    });

    return {
      sessionId,
      provider: provider.id,
      project: project.alias,
      mode,
      model,
      pure,
      status: 'idle',
      async: false,
      reply: replyResult.reply,
      progressText: null,
      conversationUrl: finalConversationUrl,
      durationMs,
      toolChanges,
      priority: effectivePriority,
      ephemeral: effectiveEphemeral,
      ...(params.weight !== undefined ? { weight: params.weight } : {}),
    };
  } catch (error: unknown) {
    await progressChain;

    const endIso = new Date().toISOString();
    const durationMs = Math.max(0, Math.round(performance.now() - startPerf));
    const errorMessage = error instanceof Error ? error.message : String(error);
    const errorCode = isWmcError(error) ? error.code : 'SUBAGENT_ERROR';

    if (isWmcError(error) && error.code === 'SUBAGENT_NOT_LOGGED_IN') {
      params.onLoginStateObserved(provider.id, false, endIso);
    }

    const currentOnError = await ctx.sessions.get(sessionId);
    if (currentOnError?.status !== 'closed') {
      await ctx.sessions.update(sessionId, {
        status: 'error',
        lastActiveAt: endIso,
        lastError: errorMessage,
        progressText: null,
      });
      await params.onSessionsChanged();
    }

    await ctx
      .recordActivityLog({
        timestamp: endIso,
        source: 'subagent',
        projectAlias: project.alias,
        toolName: 'subagent_run',
        targetSummary: `${provider.id} (${mode}) · ${sessionId}`,
        argsJson,
        resultSummary: errorMessage,
        durationMs,
        status: 'error',
        errorCode,
        sessionId,
      })
      .catch(() => undefined);

    throw error;
  }
}
