import { basename } from 'node:path';
import type {
  PluginActionHandler,
  PluginPanelProvider,
  PluginSessionFilter,
} from '@wmc/plugin-sdk';
import {
  type PluginPanelMetric,
  type PluginPanelSnapshot,
  type PluginPanelTableCell,
  SubagentAttachInputSchema,
  SubagentInspectInputSchema,
  SubagentRunInputSchema,
  SubagentSessionStatusSchema,
  SubagentWaitManyInputSchema,
  type SubagentWindowMode,
  SubagentWindowModeSchema,
  WmcError,
} from '@wmc/shared';
import { WEBMCP_SUBAGENT_PLUGIN_ID } from '../constants.js';
import { formatZodIssues } from '../sessions/helpers.js';
import type { SubagentService } from '../sessions/subagent-service.js';

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readOptionalString(
  record: Record<string, unknown>,
  ...keys: string[]
): string | undefined {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string' && value.trim().length > 0) {
      return value.trim();
    }
  }
  return undefined;
}

function readOptionalBoolean(record: Record<string, unknown>, key: string): boolean | undefined {
  const value = record[key];
  return typeof value === 'boolean' ? value : undefined;
}

function readOptionalInt(record: Record<string, unknown>, ...keys: string[]): number | undefined {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'number' && Number.isInteger(value)) {
      return value;
    }
    if (typeof value === 'string' && /^\d+$/u.test(value.trim())) {
      return Number.parseInt(value.trim(), 10);
    }
  }
  return undefined;
}

/**
 * 构建供桌面工作台渲染的声明式插件面板快照。
 */
export function createSubagentPanelProvider(service: SubagentService): PluginPanelProvider {
  return async (): Promise<PluginPanelSnapshot> => {
    const [config, providerStatuses, sessions] = await Promise.all([
      service.getConfig(),
      service.getProviderStatuses(),
      service.listSessions(),
    ]);

    const primaryProvider =
      providerStatuses.find((item) => item.id === config.defaultProvider) ?? providerStatuses[0];
    const activeSessions = sessions.filter((item) => item.status !== 'closed');
    const runningCount = sessions.filter((item) => item.status === 'running').length;

    const browserPath = primaryProvider?.browserExecutable ?? null;
    const browserLabel = browserPath !== null ? basename(browserPath) : '未检测到';

    const loginMetric: PluginPanelMetric = {
      label: primaryProvider?.displayName ?? 'Provider 登录',
      value: primaryProvider?.loggedIn ? '已登录' : '未登录',
      tone: primaryProvider?.loggedIn ? 'success' : 'warning',
    };
    if (primaryProvider?.lastCheckedAt !== null && primaryProvider?.lastCheckedAt !== undefined) {
      loginMetric.subtext = primaryProvider.lastCheckedAt;
    }

    const sessionMetric: PluginPanelMetric = {
      label: '活跃会话',
      value: String(activeSessions.length),
      tone: runningCount > 0 ? 'success' : 'default',
    };
    if (runningCount > 0) {
      sessionMetric.subtext = `运行中 ${runningCount}`;
    }

    const modeMetric: PluginPanelMetric = {
      label: '窗口模式',
      value: config.windowMode === 'headless' ? '无头后台' : '有头可见',
      tone: 'default',
    };

    const browserMetric: PluginPanelMetric = {
      label: '本机浏览器',
      value: browserLabel,
      tone: browserPath !== null ? 'success' : 'danger',
    };

    const rows: Record<string, PluginPanelTableCell>[] = sessions.map((session) => ({
      sessionId: session.sessionId,
      projectAlias: session.projectAlias,
      provider: session.provider,
      mode: session.mode,
      title: session.title,
      status: session.status,
      turnCount: session.turnCount,
      lastActiveAt: session.lastActiveAt,
      conversationUrl: session.conversationUrl,
      progressText: session.progressText,
    }));

    return {
      pluginId: WEBMCP_SUBAGENT_PLUGIN_ID,
      metrics: [loginMetric, sessionMetric, modeMetric, browserMetric],
      controls: [
        {
          type: 'segmented',
          key: 'defaultMode',
          label: '默认执行模式',
          value: config.defaultMode,
          options: [
            { value: 'chat', label: '对话' },
            { value: 'task', label: '任务' },
          ],
        },
        {
          type: 'segmented',
          key: 'windowMode',
          label: '窗口模式',
          value: config.windowMode,
          options: [
            { value: 'headless', label: '无头后台' },
            { value: 'headed', label: '有头可见' },
          ],
        },
        {
          type: 'toggle',
          key: 'autoConfirmToolDialog',
          label: '自动确认工具与沙箱权限弹窗',
          value: config.autoConfirmToolDialog,
        },
        {
          type: 'text',
          key: 'browserExecutablePath',
          label: '浏览器可执行路径',
          value: config.browserExecutablePath,
          placeholder: '留空自动检测 Chrome / Edge',
        },
      ],
      actions: [
        {
          id: 'login',
          label: '登录初始化',
          variant: 'primary',
        },
        {
          id: 'provider_status',
          label: '检测登录态',
          variant: 'secondary',
        },
      ],
      table: {
        columns: [
          { key: 'sessionId', label: '会话 ID', mono: true },
          { key: 'projectAlias', label: '项目', mono: true },
          { key: 'provider', label: 'Provider', mono: true },
          { key: 'title', label: '标题' },
          { key: 'status', label: '状态' },
          { key: 'turnCount', label: '轮次', mono: true },
          { key: 'lastActiveAt', label: '最近活跃', mono: true },
        ],
        rows,
      },
    };
  };
}

/**
 * 统一分发桌面工作台面板按钮与 CLI 子命令触发的插件动作请求。
 */
export function createSubagentActionHandler(service: SubagentService): PluginActionHandler {
  return async (actionId, payload) => {
    switch (actionId) {
      case 'login': {
        const provider = readOptionalString(payload, 'provider');
        return await service.loginProvider(provider);
      }
      case 'run': {
        const normalized: Record<string, unknown> = {
          project: readOptionalString(payload, 'project', 'projectAlias'),
          prompt: readOptionalString(payload, 'prompt'),
        };
        const provider = readOptionalString(payload, 'provider');
        if (provider !== undefined) {
          normalized.provider = provider;
        }
        const sessionId = readOptionalString(payload, 'sessionId', 'session');
        if (sessionId !== undefined) {
          normalized.sessionId = sessionId;
        }
        const mode = readOptionalString(payload, 'mode');
        if (mode !== undefined) {
          normalized.mode = mode;
        }
        const model = readOptionalString(payload, 'model');
        if (model !== undefined) {
          normalized.model = model;
        }
        const pure = readOptionalBoolean(payload, 'pure');
        if (pure !== undefined) {
          normalized.pure = pure;
        }
        const asyncMode = readOptionalBoolean(payload, 'async');
        if (asyncMode !== undefined) {
          normalized.async = asyncMode;
        }
        const waitMode = readOptionalBoolean(payload, 'wait');
        if (waitMode !== undefined) {
          normalized.wait = waitMode;
        }
        const windowMode = readOptionalString(payload, 'windowMode', 'window-mode');
        if (windowMode !== undefined) {
          normalized.windowMode = windowMode;
        }

        const parsed = SubagentRunInputSchema.safeParse(normalized);
        if (!parsed.success) {
          throw new WmcError(
            'INVALID_ARGUMENT',
            `run 参数无效: ${formatZodIssues(parsed.error.issues)}`,
          );
        }
        return await service.runTask(parsed.data);
      }
      case 'poll_session': {
        const sessionId = readOptionalString(payload, 'sessionId', 'session');
        if (sessionId === undefined) {
          throw new WmcError('INVALID_ARGUMENT', '缺少必填参数 sessionId。');
        }
        const live = readOptionalBoolean(payload, 'live');
        const rawWindowMode = readOptionalString(payload, 'windowMode', 'window-mode');
        let windowMode: SubagentWindowMode | undefined;
        if (rawWindowMode !== undefined) {
          const parsedWindow = SubagentWindowModeSchema.safeParse(rawWindowMode);
          if (!parsedWindow.success) {
            throw new WmcError('INVALID_ARGUMENT', `无效的窗口模式: "${rawWindowMode}"。`);
          }
          windowMode = parsedWindow.data;
        }
        const maxReplyChars = readOptionalInt(payload, 'maxReplyChars', 'max-reply-chars');
        const pollResult = await service.pollSession(sessionId, { live, windowMode });
        if (maxReplyChars !== undefined) {
          return service.formatCompactPollResult(pollResult, { maxReplyChars });
        }
        return pollResult;
      }
      case 'wait_many': {
        const rawIds = payload.sessionIds;
        const sessionIds = Array.isArray(rawIds)
          ? rawIds.filter((item): item is string => typeof item === 'string')
          : [];
        const normalized: Record<string, unknown> = { sessionIds };
        const timeoutMs = readOptionalInt(payload, 'timeoutMs', 'timeout-ms');
        if (timeoutMs !== undefined) {
          normalized.timeoutMs = timeoutMs;
        }
        const pollIntervalMs = readOptionalInt(payload, 'pollIntervalMs', 'poll-interval-ms');
        if (pollIntervalMs !== undefined) {
          normalized.pollIntervalMs = pollIntervalMs;
        }
        const maxReplyChars = readOptionalInt(payload, 'maxReplyChars', 'max-reply-chars');
        if (maxReplyChars !== undefined) {
          normalized.maxReplyChars = maxReplyChars;
        }
        const parsed = SubagentWaitManyInputSchema.safeParse(normalized);
        if (!parsed.success) {
          throw new WmcError(
            'INVALID_ARGUMENT',
            `wait_many 参数无效: ${formatZodIssues(parsed.error.issues)}`,
          );
        }
        return await service.waitMany(parsed.data);
      }
      case 'attach_session': {
        const normalized: Record<string, unknown> = {
          project: readOptionalString(payload, 'project', 'projectAlias'),
          conversation: readOptionalString(payload, 'conversation', 'conversationUrl', 'url', 'id'),
        };
        const provider = readOptionalString(payload, 'provider');
        if (provider !== undefined) {
          normalized.provider = provider;
        }
        const mode = readOptionalString(payload, 'mode');
        if (mode !== undefined) {
          normalized.mode = mode;
        }
        const model = readOptionalString(payload, 'model');
        if (model !== undefined) {
          normalized.model = model;
        }
        const pure = readOptionalBoolean(payload, 'pure');
        if (pure !== undefined) {
          normalized.pure = pure;
        }
        const title = readOptionalString(payload, 'title');
        if (title !== undefined) {
          normalized.title = title;
        }
        const sync = readOptionalBoolean(payload, 'sync');
        if (sync !== undefined) {
          normalized.sync = sync;
        }
        const maxMessages = readOptionalInt(payload, 'maxMessages', 'max-messages');
        if (maxMessages !== undefined) {
          normalized.maxMessages = maxMessages;
        }
        const windowMode = readOptionalString(payload, 'windowMode', 'window-mode');
        if (windowMode !== undefined) {
          normalized.windowMode = windowMode;
        }

        const parsed = SubagentAttachInputSchema.safeParse(normalized);
        if (!parsed.success) {
          throw new WmcError(
            'INVALID_ARGUMENT',
            `attach_session 参数无效: ${formatZodIssues(parsed.error.issues)}`,
          );
        }
        return await service.attachSession(parsed.data);
      }
      case 'inspect_session': {
        const normalized: Record<string, unknown> = {};
        const sessionId = readOptionalString(payload, 'sessionId', 'session');
        if (sessionId !== undefined) {
          normalized.sessionId = sessionId;
        }
        const conversation = readOptionalString(payload, 'conversation', 'conversationUrl', 'url');
        if (conversation !== undefined) {
          normalized.conversation = conversation;
        }
        const provider = readOptionalString(payload, 'provider');
        if (provider !== undefined) {
          normalized.provider = provider;
        }
        const maxMessages = readOptionalInt(payload, 'maxMessages', 'max-messages');
        if (maxMessages !== undefined) {
          normalized.maxMessages = maxMessages;
        }
        const autoConfirm = readOptionalBoolean(payload, 'autoConfirm');
        if (autoConfirm !== undefined) {
          normalized.autoConfirm = autoConfirm;
        }
        const windowMode = readOptionalString(payload, 'windowMode', 'window-mode');
        if (windowMode !== undefined) {
          normalized.windowMode = windowMode;
        }

        const parsed = SubagentInspectInputSchema.safeParse(normalized);
        if (!parsed.success) {
          throw new WmcError(
            'INVALID_ARGUMENT',
            `inspect_session 参数无效: ${formatZodIssues(parsed.error.issues)}`,
          );
        }
        return await service.inspectSession(parsed.data);
      }
      case 'list_sessions': {
        const filter: PluginSessionFilter = {};
        const projectAlias = readOptionalString(payload, 'projectAlias', 'project');
        if (projectAlias !== undefined) {
          filter.projectAlias = projectAlias;
        }
        const provider = readOptionalString(payload, 'provider');
        if (provider !== undefined) {
          filter.provider = provider;
        }
        const rawStatus = readOptionalString(payload, 'status');
        if (rawStatus !== undefined) {
          const parsedStatus = SubagentSessionStatusSchema.safeParse(rawStatus);
          if (!parsedStatus.success) {
            throw new WmcError('INVALID_ARGUMENT', `无效的会话状态筛选值: "${rawStatus}"。`);
          }
          filter.status = parsedStatus.data;
        }
        const sessions = await service.listSessions(filter);
        const compact = readOptionalBoolean(payload, 'compact');
        const includeReply = readOptionalBoolean(payload, 'includeReply');
        const limit = readOptionalInt(payload, 'limit');
        const offset = readOptionalInt(payload, 'offset');
        if (
          compact !== undefined ||
          includeReply !== undefined ||
          limit !== undefined ||
          offset !== undefined
        ) {
          return service.formatCompactSessionListPage(sessions, {
            compact,
            includeReply,
            limit,
            offset,
          });
        }
        return { sessions };
      }
      case 'close_session': {
        const sessionId = readOptionalString(payload, 'sessionId', 'session');
        if (sessionId === undefined) {
          throw new WmcError('INVALID_ARGUMENT', '缺少必填参数 sessionId。');
        }
        const force = readOptionalBoolean(payload, 'force');
        const session = await service.closeSession(sessionId, { force });
        return { session };
      }
      case 'open_session_headed': {
        const sessionId = readOptionalString(payload, 'sessionId', 'session');
        if (sessionId === undefined) {
          throw new WmcError('INVALID_ARGUMENT', '缺少必填参数 sessionId。');
        }
        return await service.openSessionHeaded(sessionId);
      }
      case 'provider_status': {
        const verify = readOptionalBoolean(payload, 'verify');
        const providers = await service.getProviderStatuses({
          verifyLive: verify === true,
        });
        return { providers };
      }
      case 'update_settings': {
        const patch = isPlainRecord(payload.settings) ? payload.settings : payload;
        const settings = await service.updateSettings(patch);
        return { settings };
      }
      default:
        throw new WmcError('INVALID_ARGUMENT', `未知的子代理插件动作: "${actionId}"。`);
    }
  };
}
