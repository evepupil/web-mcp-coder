import type { PluginMcpToolDefinition, PluginSessionFilter } from '@wmc/plugin-sdk';
import {
  ProjectAliasSchema,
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
  windowMode: SubagentWindowModeSchema.optional().describe(
    '覆盖本次任务的浏览器窗口模式（headless / headed）',
  ),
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
 * 声明挂载到本地主控 MCP（Internal 17880）的 4 个子代理调度工具，严禁暴露到公网远端编程端口。
 */
export function createSubagentMcpTools(service: SubagentService): PluginMcpToolDefinition[] {
  return [
    {
      name: 'subagent_run',
      description:
        '向网页 AI 子代理（如 Gemini Web）派发项目编程任务；不传 sessionId 时新建会话，传入已有 sessionId 则复用原对话上下文继续追问。',
      target: 'local',
      inputSchema: SUBAGENT_RUN_SHAPE,
      async handler(args) {
        const parsed = parseOrThrow(SubagentRunInputSchema, args, 'subagent_run');
        return await service.runTask(parsed);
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
