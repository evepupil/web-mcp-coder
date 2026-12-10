import type { PluginMcpToolDefinition, PluginSessionFilter } from '@wmc/plugin-sdk';
import {
  ProjectAliasSchema,
  SubagentAttachInputSchema,
  SubagentExecutionModeSchema,
  SubagentInspectInputSchema,
  SubagentModelPreferenceSchema,
  SubagentPrioritySchema,
  SubagentRunInputSchema,
  SubagentSessionStatusSchema,
  SubagentWindowModeSchema,
  WmcError,
} from '@wmc/shared';
import { z } from 'zod';
import { formatZodIssues } from '../sessions/helpers.js';
import type { SubagentService } from '../sessions/subagent-service.js';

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
  priority: SubagentPrioritySchema.optional().describe(
    '容量池优先级：standard（默认标准池 40 权重）或 reserved（高优预留池 10 权重与保底物理标签页槽位）',
  ),
  ephemeral: z
    .boolean()
    .optional()
    .describe(
      '单轮临时会话（默认 false）：本轮完成后自动关闭浏览器标签页并释放并发槽位，保留回复供查询',
    ),
  weight: z
    .number()
    .int()
    .min(1)
    .max(500)
    .optional()
    .describe('显式覆盖本轮并发权重消耗（默认 chat=1, task=4）'),
  async: z
    .boolean()
    .optional()
    .describe(
      '是否异步非阻塞派发（默认 chat 为 false，task 为 true）；异步返回后用 subagent_poll 查进度与结果',
    ),
  windowMode: SubagentWindowModeSchema.optional().describe(
    '覆盖本次任务的浏览器窗口模式（headless / headed）',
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
  priority: SubagentPrioritySchema.optional().describe('按容量池优先级筛选（standard / reserved）'),
} satisfies z.ZodRawShape;

const SUBAGENT_CLOSE_SESSION_SHAPE = {
  sessionId: z.string().min(1).describe('待关闭的子代理会话 ID'),
} satisfies z.ZodRawShape;

const SUBAGENT_PROVIDER_STATUS_SHAPE = {
  verify: z.boolean().optional().describe('是否拉起受控浏览器实时验证网页登录状态，默认 false'),
} satisfies z.ZodRawShape;

const SUBAGENT_CAPACITY_SHAPE = {
  sweep: z.boolean().optional().describe('查询前是否先执行一次 35 分钟僵死运行租约回收，默认 true'),
} satisfies z.ZodRawShape;

const PollSessionArgsSchema = z.object(SUBAGENT_POLL_SHAPE);
const ListSessionsArgsSchema = z.object(SUBAGENT_LIST_SESSIONS_SHAPE);
const CloseSessionArgsSchema = z.object(SUBAGENT_CLOSE_SESSION_SHAPE);
const ProviderStatusArgsSchema = z.object(SUBAGENT_PROVIDER_STATUS_SHAPE);
const CapacityArgsSchema = z.object(SUBAGENT_CAPACITY_SHAPE);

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
 * 声明挂载到本地主控 MCP（Internal 17880）的 7 个子代理调度与接管工具，严禁暴露到公网远端编程端口。
 */
export function createSubagentMcpTools(service: SubagentService): PluginMcpToolDefinition[] {
  return [
    {
      name: 'subagent_run',
      description:
        '向网页 AI 子代理（如 Gemini Web）派发项目编程任务；支持 chat（对话）与 task（自带云端沙箱虚拟机的长耗时任务，默认异步派发）双模式，传入已有 sessionId 可复用原对话上下文。',
      target: 'local',
      inputSchema: SUBAGENT_RUN_SHAPE,
      async handler(args) {
        const parsed = parseOrThrow(SubagentRunInputSchema, args, 'subagent_run');
        return await service.runTask(parsed);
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
        '查询指定 sessionId 子代理任务的实时执行进度（running 时的步骤提示）或已完成后的完整回复与本机工具改动摘要；传入 live=true 可主动只读打开网页拉取外部运行中任务的最新进度。',
      target: 'local',
      inputSchema: SUBAGENT_POLL_SHAPE,
      async handler(args) {
        const parsed = parseOrThrow(PollSessionArgsSchema, args, 'subagent_poll');
        return await service.pollSession(parsed.sessionId, {
          live: parsed.live,
          windowMode: parsed.windowMode,
        });
      },
    },
    {
      name: 'subagent_list_sessions',
      description: '列出已保存的网页子代理会话（支持按项目、Provider 或状态筛选）。',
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
        if (parsed.priority !== undefined) {
          filter.priority = parsed.priority;
        }
        const sessions = await service.listSessions(filter);
        return { sessions };
      },
    },
    {
      name: 'subagent_close_session',
      description: '关闭指定 sessionId 的网页子代理标签页并将该会话标记为已关闭。',
      target: 'local',
      inputSchema: SUBAGENT_CLOSE_SESSION_SHAPE,
      async handler(args) {
        const parsed = parseOrThrow(CloseSessionArgsSchema, args, 'subagent_close_session');
        const session = await service.closeSession(parsed.sessionId);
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
    {
      name: 'subagent_capacity',
      description:
        '查询子代理并发权重双池（standard 40 + reserved 10 = 50）、物理活跃标签页租约余量（默认上限 5、高优预留 2）与按项目在途占用快照。',
      target: 'local',
      inputSchema: SUBAGENT_CAPACITY_SHAPE,
      async handler(args) {
        const parsed = parseOrThrow(CapacityArgsSchema, args, 'subagent_capacity');
        return await service.getCapacitySnapshot({
          sweep: parsed.sweep !== false,
        });
      },
    },
  ];
}
