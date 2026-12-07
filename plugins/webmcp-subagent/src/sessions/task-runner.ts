import { randomUUID } from 'node:crypto';
import type { PluginRuntimeContext } from '@wmc/plugin-sdk';
import {
  type ProjectConfig,
  type SubagentConfig,
  type SubagentRunInput,
  type SubagentRunResult,
  type SubagentSession,
  type SubagentWindowMode,
  WmcError,
  isWmcError,
} from '@wmc/shared';
import type { DetectedBrowser, ManagedBrowserPool } from '../browser/index.js';
import type { WebProvider } from '../providers/index.js';
import { extractToolChangesFromLogs, formatSubagentResultSummary } from './helpers.js';
import { buildSessionTitle, buildSubagentPrompt } from './prompt-builder.js';

export interface ResolveOrCreateSessionParams {
  readonly ctx: PluginRuntimeContext;
  readonly input: SubagentRunInput;
  readonly config: SubagentConfig;
  readonly resolveProvider: (providerId: string) => WebProvider;
  readonly onSessionsChanged: () => Promise<void>;
}

/**
 * 解析已有 session_id 或创建全新持久化会话，强制校验项目绑定与关闭状态防止跨项目串台。
 */
export async function resolveOrCreateSession(
  params: ResolveOrCreateSessionParams,
): Promise<{ readonly session: SubagentSession; readonly provider: WebProvider }> {
  const { ctx, input, config } = params;

  if (input.sessionId !== undefined) {
    const existing = await ctx.sessions.get(input.sessionId);
    if (existing === null) {
      throw new WmcError('INVALID_ARGUMENT', `未找到会话 "${input.sessionId}"。`);
    }
    if (existing.status === 'closed') {
      throw new WmcError('INVALID_ARGUMENT', `会话 "${input.sessionId}" 已关闭，请新建会话。`);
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
    return {
      session: existing,
      provider: params.resolveProvider(existing.provider),
    };
  }

  const provider = params.resolveProvider(input.provider ?? config.defaultProvider);
  const nowIso = new Date().toISOString();
  const sessionId = `sess_${randomUUID().replace(/-/g, '').slice(0, 16)}`;

  const created = await ctx.sessions.create({
    sessionId,
    provider: provider.id,
    projectAlias: input.project,
    conversationUrl: null,
    title: buildSessionTitle(input.prompt),
    status: 'idle',
    turnCount: 0,
    createdAt: nowIso,
    lastActiveAt: nowIso,
    lastError: null,
  });
  await params.onSessionsChanged();

  return { session: created, provider };
}

export interface ExecuteSubagentTurnParams {
  readonly ctx: PluginRuntimeContext;
  readonly browserPool: ManagedBrowserPool;
  readonly sessionId: string;
  readonly provider: WebProvider;
  readonly profileDir: string;
  readonly project: ProjectConfig;
  readonly userPrompt: string;
  readonly windowMode: SubagentWindowMode;
  readonly browser: DetectedBrowser;
  readonly config: SubagentConfig;
  readonly onLoginStateObserved: (providerId: string, loggedIn: boolean, checkedAt: string) => void;
  readonly onSessionsChanged: () => Promise<void>;
}

/**
 * 执行单轮排队后的子代理对话：更新会话状态、驱动受控网页、按时间窗口归集本机 MCP 改动并写入活动日志。
 */
export async function executeSubagentTurn(
  params: ExecuteSubagentTurnParams,
): Promise<SubagentRunResult> {
  const { ctx, browserPool, sessionId, provider, project, windowMode, config } = params;

  const latestSession = await ctx.sessions.get(sessionId);
  if (latestSession === null || latestSession.status === 'closed') {
    throw new WmcError('INVALID_ARGUMENT', `会话 "${sessionId}" 已关闭或不存在。`);
  }

  const startPerf = performance.now();
  const taskStartIso = new Date().toISOString();

  await ctx.sessions.update(sessionId, {
    status: 'running',
    lastActiveAt: taskStartIso,
    lastError: null,
  });
  await params.onSessionsChanged();

  const isNewSession = latestSession.turnCount === 0 && latestSession.conversationUrl === null;
  const publicEndpoint = await ctx.getPublicMcpEndpoint();
  const fullPrompt = buildSubagentPrompt({
    project,
    userPrompt: params.userPrompt,
    isNewSession,
    publicMcpUrl: publicEndpoint.mcpUrl,
  });

  const argsJson = JSON.stringify({
    project: project.alias,
    provider: provider.id,
    sessionId,
    windowMode,
    isNewSession,
  });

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
        return await provider.sendPromptAndAwaitReply(page, {
          prompt: fullPrompt,
          autoConfirmToolDialog: config.autoConfirmToolDialog,
          timeoutMs: config.taskTimeoutMs,
        });
      },
    );

    const taskEndIso = new Date().toISOString();
    const durationMs = Math.max(0, Math.round(performance.now() - startPerf));
    const finalConversationUrl = replyResult.conversationUrl ?? latestSession.conversationUrl;

    params.onLoginStateObserved(provider.id, true, taskEndIso);

    const windowLogs = await ctx.queryActivityLogs({
      projectAlias: project.alias,
      source: 'remote-coding-mcp',
      since: taskStartIso,
      until: taskEndIso,
      limit: 500,
    });
    const toolChanges = extractToolChangesFromLogs(windowLogs);

    await ctx.sessions.update(sessionId, {
      conversationUrl: finalConversationUrl,
      status: 'idle',
      turnCount: latestSession.turnCount + 1,
      lastActiveAt: taskEndIso,
      lastError: null,
    });
    await params.onSessionsChanged();

    await ctx.recordActivityLog({
      timestamp: taskEndIso,
      source: 'subagent',
      projectAlias: project.alias,
      toolName: 'subagent_run',
      targetSummary: `${provider.id} · ${sessionId}`,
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
      reply: replyResult.reply,
      conversationUrl: finalConversationUrl,
      durationMs,
      toolChanges,
    };
  } catch (error: unknown) {
    const endIso = new Date().toISOString();
    const durationMs = Math.max(0, Math.round(performance.now() - startPerf));
    const errorMessage = error instanceof Error ? error.message : String(error);
    const errorCode = isWmcError(error) ? error.code : 'SUBAGENT_ERROR';

    if (isWmcError(error) && error.code === 'SUBAGENT_NOT_LOGGED_IN') {
      params.onLoginStateObserved(provider.id, false, endIso);
    }

    await ctx.sessions.update(sessionId, {
      status: 'error',
      lastActiveAt: endIso,
      lastError: errorMessage,
    });
    await params.onSessionsChanged();

    await ctx
      .recordActivityLog({
        timestamp: endIso,
        source: 'subagent',
        projectAlias: project.alias,
        toolName: 'subagent_run',
        targetSummary: `${provider.id} · ${sessionId}`,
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
