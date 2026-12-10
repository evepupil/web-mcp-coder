import type { PluginMcpToolDefinition, PluginSessionFilter } from '@wmc/plugin-sdk';
import {
  DEFAULT_SUBAGENT_WAIT_MANY_TIMEOUT_MS,
  DEFAULT_SUBAGENT_WAIT_MAX_REPLY_CHARS,
  DEFAULT_SUBAGENT_WAIT_POLL_INTERVAL_MS,
  MAX_SUBAGENT_WAIT_TIMEOUT_MS,
  ProjectAliasSchema,
  SubagentAttachInputSchema,
  SubagentExecutionModeSchema,
  SubagentInspectInputSchema,
  SubagentModelPreferenceSchema,
  SubagentRunInputSchema,
  SubagentSessionStatusSchema,
  SubagentWaitManyInputSchema,
  SubagentWindowModeSchema,
  WmcError,
} from '@wmc/shared';
import { z } from 'zod';
import { formatZodIssues } from '../sessions/helpers.js';
import {
  DEFAULT_LIST_SESSIONS_LIMIT,
  DEFAULT_POLL_MAX_REPLY_CHARS,
  MAX_LIST_SESSIONS_LIMIT,
  type SubagentService,
} from '../sessions/subagent-service.js';

const SUBAGENT_RUN_SHAPE = {
  project: ProjectAliasSchema.describe('目标项目别名（需已在 Web MCP Coder 中注册并启用）'),
  prompt: z.string().min(1).describe('派发给网页子代理的任务指令或续接追问内容'),
  provider: z.string().min(1).optional().describe('网页子代理 Provider ID，默认 gemini-web'),
  sessionId: z
    .string()
    .min(1)
    .optional()
    .describe('已有会话 ID；传入则续接该对话上下文，留空则创建新会话'),
  mode: SubagentExecutionModeSchema.optional().describe(
    '执行模式：chat（轻快对话，默认同步返回）或 task（自带云端虚拟机的长链路任务模式，默认异步返回 sessionId 并配合 subagent_poll 收结果）',
  ),
  model: SubagentModelPreferenceSchema.optional().describe(
    '网页端可选模型档位（default / auto / hydrogen / neon / carbon），默认沿用页面当前选择',
  ),
  pure: z
    .boolean()
    .optional()
    .describe(
      '纯净模式（默认 false）：设为 true 时原样发送 prompt 正文，不注入任何远程编程 MCP 或本机项目权限约束指令头，适合纯云端沙箱/Google Drive/竞赛等无需改本机代码的任务（同会话后续续聊也会自动沿用）',
    ),
  async: z
    .boolean()
    .optional()
    .describe(
      '是否异步非阻塞派发（默认 chat 为 false，task 为 true）；异步返回后用 subagent_poll 查进度与结果',
    ),
  wait: z
    .boolean()
    .optional()
    .describe('显式设为 true 时阻塞等待至任务完成返回（上限 600000ms），不传保持默认 async 行为'),
  windowMode: SubagentWindowModeSchema.optional().describe(
    '覆盖本次任务的浏览器窗口模式（headless / headed）',
  ),
} satisfies z.ZodRawShape;

const SUBAGENT_WAIT_MANY_SHAPE = {
  sessionIds: z
    .array(z.string().trim().min(1))
    .min(1)
    .describe('待并发等待脱离 running 状态的子代理会话 ID 列表'),
  timeoutMs: z
    .number()
    .int()
    .min(1)
    .max(MAX_SUBAGENT_WAIT_TIMEOUT_MS)
    .optional()
    .describe(
      `最大等待毫秒数（默认 ${DEFAULT_SUBAGENT_WAIT_MANY_TIMEOUT_MS}，上限 ${MAX_SUBAGENT_WAIT_TIMEOUT_MS}）`,
    ),
  pollIntervalMs: z
    .number()
    .int()
    .min(1)
    .max(60_000)
    .optional()
    .describe(`本地静默轮询间隔毫秒数（默认 ${DEFAULT_SUBAGENT_WAIT_POLL_INTERVAL_MS}）`),
  maxReplyChars: z
    .number()
    .int()
    .min(0)
    .max(200_000)
    .optional()
    .describe(
      `单会话返回 reply 截断上限字符数（默认 ${DEFAULT_SUBAGENT_WAIT_MAX_REPLY_CHARS}，传 0 不截断）`,
    ),
} satisfies z.ZodRawShape;

const SUBAGENT_POLL_SHAPE = {
  sessionId: z.string().min(1).describe('待查询进度与结果的子代理会话 ID'),
  live: z
    .boolean()
    .optional()
    .describe(
      '是否主动只读打开网页同步最新运行状态与结果（默认 false 读本地缓存；追踪接管进来的网页运行中任务时建议设为 true）',
    ),
  maxReplyChars: z
    .number()
    .int()
    .min(0)
    .max(200_000)
    .optional()
    .describe(`返回 reply 最大字符数（默认 ${DEFAULT_POLL_MAX_REPLY_CHARS}，传 0 不截断）`),
  windowMode: SubagentWindowModeSchema.optional().describe(
    '当 live=true 时覆盖本次探测的浏览器窗口模式（headless / headed）',
  ),
} satisfies z.ZodRawShape;

const SUBAGENT_ATTACH_SESSION_SHAPE = {
  project: ProjectAliasSchema.describe('要绑定到的本地受管项目别名（需已注册并启用）'),
  conversation: z
    .string()
    .min(1)
    .describe(
      '已有网页对话的原始编号（如 976752fdcf02a9c1）或完整对话网址（如 https://gemini.google.com/app/976752fdcf02a9c1）',
    ),
  provider: z.string().min(1).optional().describe('网页 Provider ID，默认 gemini-web'),
  mode: SubagentExecutionModeSchema.optional().describe(
    '原对话对应的执行模式（chat 或 task），默认沿用插件默认模式',
  ),
  model: SubagentModelPreferenceSchema.optional().describe(
    '可选模型档位（default / auto / hydrogen / neon / carbon），默认 default',
  ),
  pure: z
    .boolean()
    .optional()
    .describe(
      '纯净模式（默认 false）：设为 true 时标记该接管会话后续续聊也不注入 MCP / 项目包装指令头',
    ),
  title: z.string().optional().describe('自定义会话标题；留空时同步阶段自动从网页提取'),
  sync: z
    .boolean()
    .optional()
    .describe('登记后是否立即只读打开网页同步标题、实时状态与历史记录（默认 true）'),
  maxMessages: z
    .number()
    .int()
    .min(1)
    .max(100)
    .optional()
    .describe('同步返回的历史问答条数上限（默认 20，最大 100）'),
  windowMode: SubagentWindowModeSchema.optional().describe(
    '覆盖本次同步的浏览器窗口模式（headless / headed）',
  ),
} satisfies z.ZodRawShape;

const SUBAGENT_INSPECT_SESSION_SHAPE = {
  sessionId: z
    .string()
    .min(1)
    .optional()
    .describe('已登记的本地子代理会话 ID（与 conversation 至少二选一）'),
  conversation: z
    .string()
    .min(1)
    .optional()
    .describe('直接按网页对话编号或网址只读查看（不入库，与 sessionId 至少二选一）'),
  provider: z.string().min(1).optional().describe('网页 Provider ID，默认 gemini-web'),
  maxMessages: z
    .number()
    .int()
    .min(1)
    .max(100)
    .optional()
    .describe('返回最近的历史问答条数上限（默认 20，最大 100）'),
  autoConfirm: z
    .boolean()
    .optional()
    .describe('是否顺手点击页面上挂起的权限/计划确认按钮（默认 false 严格只读）'),
  windowMode: SubagentWindowModeSchema.optional().describe(
    '覆盖本次探测的浏览器窗口模式（headless / headed）',
  ),
} satisfies z.ZodRawShape;

const SUBAGENT_LIST_SESSIONS_SHAPE = {
  project: z.string().min(1).optional().describe('按目标项目别名筛选'),
  provider: z.string().min(1).optional().describe('按 Provider ID 筛选'),
  status: SubagentSessionStatusSchema.optional().describe(
    '按会话状态筛选（idle / running / closed / error）',
  ),
  compact: z
    .boolean()
    .optional()
    .describe(
      '紧凑模式（默认 true）：仅返回 <=200 字预览、长度与换页建议；设为 false 返回完整 lastReply',
    ),
  includeReply: z
    .boolean()
    .optional()
    .describe('是否返回完整 lastReply（默认 false，等价于 compact=false）'),
  limit: z
    .number()
    .int()
    .min(0)
    .max(MAX_LIST_SESSIONS_LIMIT)
    .optional()
    .describe(
      `分页条数上限（默认 ${DEFAULT_LIST_SESSIONS_LIMIT}，传 0 返回全部上限 ${MAX_LIST_SESSIONS_LIMIT}）`,
    ),
  offset: z.number().int().min(0).optional().describe('分页起始偏移（默认 0）'),
} satisfies z.ZodRawShape;

const SUBAGENT_CLOSE_SESSION_SHAPE = {
  sessionId: z.string().min(1).describe('待关闭的子代理会话 ID'),
  force: z.boolean().optional().describe('是否强制关闭仍在运行中的卡滞会话，默认 false'),
} satisfies z.ZodRawShape;

const SUBAGENT_PROVIDER_STATUS_SHAPE = {
  verify: z.boolean().optional().describe('是否拉起受控浏览器实时验证网页登录状态，默认 false'),
} satisfies z.ZodRawShape;

const PollSessionArgsSchema = z.object(SUBAGENT_POLL_SHAPE);
const ListSessionsArgsSchema = z.object(SUBAGENT_LIST_SESSIONS_SHAPE);
const CloseSessionArgsSchema = z.object(SUBAGENT_CLOSE_SESSION_SHAPE);
const ProviderStatusArgsSchema = z.object(SUBAGENT_PROVIDER_STATUS_SHAPE);

function parseOrThrow<T>(schema: z.ZodType<T>, raw: Record<string, unknown>, label: string): T {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new WmcError(
      'INVALID_ARGUMENT',
      `${label} 参数无效: ${formatZodIssues(parsed.error.issues)}`,
    );
  }
  return parsed.data;
}

/**
 * 声明挂载到本地主控 MCP（Internal 17880）的 8 个子代理调度与接管工具，严禁暴露到公网远端编程端口。
 */
export function createSubagentMcpTools(service: SubagentService): PluginMcpToolDefinition[] {
  return [
    {
      name: 'subagent_run',
      description:
        '向网页 AI 子代理（如 Gemini Web）派发项目编程任务；支持 chat（对话）与 task（自带云端沙箱虚拟机的长耗时任务，默认异步派发，可设 wait=true 阻塞等待）双模式，传入已有 sessionId 可复用原对话上下文。',
      target: 'local',
      inputSchema: SUBAGENT_RUN_SHAPE,
      async handler(args) {
        const parsed = parseOrThrow(SubagentRunInputSchema, args, 'subagent_run');
        return await service.runTask(parsed);
      },
    },
    {
      name: 'subagent_wait_many',
      description:
        '在服务端静默并发轮询多个子代理 sessionId 直至全部脱离 running 状态后一次性返回紧凑汇总结果（默认单会话截断 1500 字，最大等待 600 秒）。',
      target: 'local',
      inputSchema: SUBAGENT_WAIT_MANY_SHAPE,
      async handler(args) {
        const parsed = parseOrThrow(SubagentWaitManyInputSchema, args, 'subagent_wait_many');
        return await service.waitMany(parsed);
      },
    },
    {
      name: 'subagent_attach_session',
      description:
        '把网页端已有的 Gemini 对话（传原始对话编号或完整网址）接管登记进本地会话列表并绑定项目，默认立即只读同步标题、实时状态与历史问答记录；拿到返回的 sessionId 后即可用 subagent_run 续聊接管。',
      target: 'local',
      inputSchema: SUBAGENT_ATTACH_SESSION_SHAPE,
      async handler(args) {
        const parsed = parseOrThrow(SubagentAttachInputSchema, args, 'subagent_attach_session');
        return await service.attachSession(parsed);
      },
    },
    {
      name: 'subagent_inspect_session',
      description:
        '只读打开网页抓取会话的实时运行状态、进度步骤、待确认弹窗标记与历史问答记录；支持传入已登记的 sessionId（同步回写本地记录）或直接传原始网页对话编号/链接（纯只读不入库）。',
      target: 'local',
      inputSchema: SUBAGENT_INSPECT_SESSION_SHAPE,
      async handler(args) {
        const parsed = parseOrThrow(SubagentInspectInputSchema, args, 'subagent_inspect_session');
        return await service.inspectSession(parsed);
      },
    },
    {
      name: 'subagent_poll',
      description:
        '查询指定 sessionId 子代理任务的实时执行进度（running 时的步骤提示）或已完成后的回复（默认 16KB 上限截断）与本机工具改动摘要；传入 live=true 可主动只读打开网页拉取外部运行中任务的最新进度。',
      target: 'local',
      inputSchema: SUBAGENT_POLL_SHAPE,
      async handler(args) {
        const parsed = parseOrThrow(PollSessionArgsSchema, args, 'subagent_poll');
        const pollResult = await service.pollSession(parsed.sessionId, {
          live: parsed.live,
          windowMode: parsed.windowMode,
        });
        return service.formatCompactPollResult(pollResult, {
          maxReplyChars: parsed.maxReplyChars,
        });
      },
    },
    {
      name: 'subagent_list_sessions',
      description:
        '分页列出已保存的网页子代理会话（支持按项目、Provider 或状态筛选，默认返回 <=200 字回复预览与会话换页建议）。',
      target: 'local',
      inputSchema: SUBAGENT_LIST_SESSIONS_SHAPE,
      async handler(args) {
        const parsed = parseOrThrow(ListSessionsArgsSchema, args, 'subagent_list_sessions');
        const filter: PluginSessionFilter = {};
        if (parsed.project !== undefined) {
          filter.projectAlias = parsed.project;
        }
        if (parsed.provider !== undefined) {
          filter.provider = parsed.provider;
        }
        if (parsed.status !== undefined) {
          filter.status = parsed.status;
        }
        const sessions = await service.listSessions(filter);
        return service.formatCompactSessionListPage(sessions, {
          compact: parsed.compact,
          includeReply: parsed.includeReply,
          limit: parsed.limit,
          offset: parsed.offset,
        });
      },
    },
    {
      name: 'subagent_close_session',
      description:
        '关闭指定 sessionId 的网页子代理标签页并将该会话标记为已关闭（支持 force=true 强制恢复卡滞会话）。',
      target: 'local',
      inputSchema: SUBAGENT_CLOSE_SESSION_SHAPE,
      async handler(args) {
        const parsed = parseOrThrow(CloseSessionArgsSchema, args, 'subagent_close_session');
        const session = await service.closeSession(parsed.sessionId, { force: parsed.force });
        return { session };
      },
    },
    {
      name: 'subagent_provider_status',
      description: '查看各网页 AI Provider 的登录状态、持久化配置目录与本机浏览器探测结果。',
      target: 'local',
      inputSchema: SUBAGENT_PROVIDER_STATUS_SHAPE,
      async handler(args) {
        const parsed = parseOrThrow(ProviderStatusArgsSchema, args, 'subagent_provider_status');
        const providers = await service.getProviderStatuses({
          verifyLive: parsed.verify === true,
        });
        return { providers };
      },
    },
  ];
}
