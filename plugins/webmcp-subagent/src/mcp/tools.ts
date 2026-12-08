import type { PluginMcpToolDefinition, PluginSessionFilter } from '@wmc/plugin-sdk';
import {
  ProjectAliasSchema,
  SubagentExecutionModeSchema,
  SubagentModelPreferenceSchema,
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
} satisfies z.ZodRawShape;

const SUBAGENT_LIST_SESSIONS_SHAPE = {
  project: z.string().min(1).optional().describe('按目标项目别名筛选'),
  provider: z.string().min(1).optional().describe('按 Provider ID 筛选'),
  status: SubagentSessionStatusSchema.optional().describe(
    '按会话状态筛选（idle / running / closed / error）',
  ),
} satisfies z.ZodRawShape;

const SUBAGENT_CLOSE_SESSION_SHAPE = {
  sessionId: z.string().min(1).describe('待关闭的子代理会话 ID'),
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
 * 声明挂载到本地主控 MCP（Internal 17880）的 5 个子代理调度工具，严禁暴露到公网远端编程端口。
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
      name: 'subagent_poll',
      description:
        '查询指定 sessionId 子代理任务的实时执行进度（running 时的步骤提示）或已完成后的完整回复与本机工具改动摘要，适合配合 task 异步模式轮询收结果。',
      target: 'local',
      inputSchema: SUBAGENT_POLL_SHAPE,
      async handler(args) {
        const parsed = parseOrThrow(PollSessionArgsSchema, args, 'subagent_poll');
        return await service.pollSession(parsed.sessionId);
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
  ];
}
