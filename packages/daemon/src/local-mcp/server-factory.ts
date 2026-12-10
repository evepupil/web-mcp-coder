import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import {
  BoardActorSchema,
  BoardMessageKindSchema,
  BoardStatusSchema,
  BoardTaskStatusSchema,
  BoardWorkflowKeySchema,
  ProjectAliasSchema,
  type ProjectConfig,
  type ProjectPermissions,
  isWmcError,
} from '@wmc/shared';
import { z } from 'zod';
import type { BoardService } from '../board/index.js';
import { DEFAULT_BOARD_MESSAGE_LIMIT, compactBoardMessages } from '../coding-mcp/tools/board.js';
import type { ToolAuditor } from '../logging/index.js';
import type { PluginHost } from '../plugins/index.js';
import type { ProjectService } from '../projects/index.js';

const LOCAL_MCP_SERVER_NAME = 'web-mcp-coder-local-control';
const LOCAL_MCP_SERVER_VERSION = '0.1.0';
const EMPTY_TOOL_SCHEMA: z.ZodRawShape = {};

export interface LocalMcpDeps {
  readonly pluginHost: PluginHost;
  readonly auditor: ToolAuditor;
  readonly projectService?: ProjectService | undefined;
  readonly boardService?: BoardService | undefined;
}

interface LocalProjectSummary {
  readonly alias: string;
  readonly description: string;
  readonly permissions: ProjectPermissions;
  readonly commandTimeoutMs: number;
}

function readOptionalStringArg(args: Record<string, unknown>, key: string): string | null {
  const value = args[key];
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function toSuccessToolResult(result: unknown): CallToolResult {
  const serialized = JSON.stringify(result, null, 2) ?? 'null';
  return {
    content: [{ type: 'text', text: serialized }],
  };
}

export function toErrorToolResult(err: unknown): CallToolResult {
  const code = isWmcError(err) ? err.code : 'INTERNAL_ERROR';
  const message = err instanceof Error ? err.message : String(err);
  const details = isWmcError(err) ? err.details : undefined;
  return {
    isError: true,
    content: [
      {
        type: 'text',
        text: JSON.stringify({
          error: code,
          message,
          ...(details !== undefined ? { details } : {}),
        }),
      },
    ],
  };
}

async function listEnabledProjects(deps: LocalMcpDeps): Promise<ProjectConfig[]> {
  if (deps.projectService !== undefined) {
    return deps.projectService.list(true);
  }
  const firstPlugin = deps.pluginHost.listSummaries()[0];
  if (firstPlugin === undefined) {
    return [];
  }
  const ctx = deps.pluginHost.getPluginContext(firstPlugin.id);
  const allProjects = await ctx.listProjects();
  return allProjects.filter((project) => project.enabled);
}

function registerDiagnosticProjectTool(server: McpServer, deps: LocalMcpDeps): void {
  server.registerTool(
    'wmc_list_enabled_projects',
    {
      description: '列出当前已启用的受管项目别名、简介与权限档位，供本机主 Agent 发现可用项目',
      inputSchema: EMPTY_TOOL_SCHEMA,
    },
    async (args: Record<string, unknown>): Promise<CallToolResult> => {
      try {
        const result = await deps.auditor.execute(
          {
            source: 'local-control-mcp',
            projectAlias: null,
            toolName: 'wmc_list_enabled_projects',
            targetSummary: 'enabled projects',
            args,
          },
          async () => {
            const enabled = await listEnabledProjects(deps);
            const projects: LocalProjectSummary[] = enabled.map((project) => ({
              alias: project.alias,
              description: project.description,
              permissions: project.permissions,
              commandTimeoutMs: project.commandTimeoutMs,
            }));
            return {
              value: { projects, count: projects.length },
              resultSummary: `返回 ${projects.length} 个已启用项目`,
            };
          },
        );
        return toSuccessToolResult(result);
      } catch (err: unknown) {
        return toErrorToolResult(err);
      }
    },
  );
}

function registerPluginLocalTools(server: McpServer, deps: LocalMcpDeps): void {
  for (const { pluginId, tool } of deps.pluginHost.getLocalMcpTools()) {
    if (tool.target !== 'local') {
      continue;
    }

    server.registerTool(
      tool.name,
      {
        description: tool.description,
        inputSchema: tool.inputSchema,
      },
      async (args: Record<string, unknown>): Promise<CallToolResult> => {
        try {
          const projectAlias = readOptionalStringArg(args, 'project');
          const sessionId = readOptionalStringArg(args, 'sessionId');
          const targetSummary =
            projectAlias ?? readOptionalStringArg(args, 'provider') ?? tool.name;

          const result = await deps.auditor.execute(
            {
              source: 'local-control-mcp',
              projectAlias,
              toolName: tool.name,
              targetSummary,
              args,
              sessionId,
            },
            async () => {
              const pluginCtx = deps.pluginHost.getPluginContext(pluginId);
              const value = await tool.handler(args, pluginCtx);
              return {
                value,
                resultSummary: `本地插件工具 ${tool.name} 执行成功`,
              };
            },
          );
          return toSuccessToolResult(result);
        } catch (err: unknown) {
          return toErrorToolResult(err);
        }
      },
    );
  }
}

/**
 * 装配内部控制端口上的本地主控 MCP Server：挂载内置项目发现工具及所有已启用插件的 local 工具。
 */
export function createLocalMcpServer(deps: LocalMcpDeps): McpServer {
  const server = new McpServer({
    name: LOCAL_MCP_SERVER_NAME,
    version: LOCAL_MCP_SERVER_VERSION,
  });

  registerDiagnosticProjectTool(server, deps);
  registerLocalBoardTools(server, deps);
  registerPluginLocalTools(server, deps);

  return server;
}

function registerLocalBoardTools(server: McpServer, deps: LocalMcpDeps): void {
  if (deps.boardService === undefined) {
    return;
  }
  const boardService = deps.boardService;

  const boardCreateSchema = {
    projectAlias: ProjectAliasSchema.describe('Target project alias'),
    title: z.string().trim().min(1).max(160).describe('Coordination board title'),
    goal: z.string().trim().max(2000).optional().describe('Overall coordination goal'),
    workflowKey: BoardWorkflowKeySchema.optional().describe(
      'Optional deduplication key preventing duplicate active boards for the same workflow',
    ),
    scopePaths: z
      .array(z.string().trim().min(1).max(260))
      .max(64)
      .optional()
      .describe('Optional relative directory scope paths within the project'),
    threads: z
      .array(z.string().trim().min(1).max(64))
      .max(16)
      .optional()
      .describe('Discussion and task thread names'),
  };
  server.registerTool(
    'board_create',
    {
      description:
        'Create a multi-agent coordination board for a project (up to 4 concurrent active boards per project)',
      inputSchema: boardCreateSchema,
    },
    async (rawArgs) => {
      try {
        const args = z.object(boardCreateSchema).parse(rawArgs);
        const result = await deps.auditor.execute(
          {
            source: 'local-control-mcp',
            projectAlias: args.projectAlias,
            toolName: 'board_create',
            targetSummary: args.title,
            args: rawArgs,
          },
          async () => {
            const board = boardService.createBoard(args);
            return { value: { board }, resultSummary: `Created board ${board.id}` };
          },
        );
        return toSuccessToolResult(result);
      } catch (err: unknown) {
        return toErrorToolResult(err);
      }
    },
  );

  const boardListSchema = {
    projectAlias: ProjectAliasSchema.optional().describe('Filter by project alias'),
    status: BoardStatusSchema.optional().describe('Filter by board status (active / archived)'),
    workflowKey: BoardWorkflowKeySchema.optional().describe('Filter by workflow deduplication key'),
  };
  server.registerTool(
    'board_list',
    {
      description: 'List multi-agent coordination boards',
      inputSchema: boardListSchema,
    },
    async (rawArgs) => {
      try {
        const args = z.object(boardListSchema).parse(rawArgs);
        const result = await deps.auditor.execute(
          {
            source: 'local-control-mcp',
            projectAlias: args.projectAlias ?? null,
            toolName: 'board_list',
            targetSummary: args.projectAlias ?? 'all',
            args: rawArgs,
          },
          async () => {
            const boards = boardService.listBoards(args);
            return {
              value: { boards, count: boards.length },
              resultSummary: `Returned ${boards.length} boards`,
            };
          },
        );
        return toSuccessToolResult(result);
      } catch (err: unknown) {
        return toErrorToolResult(err);
      }
    },
  );

  const boardIdOnlySchema = {
    boardId: z.string().trim().min(1).describe('Board ID'),
  };
  server.registerTool(
    'board_archive',
    {
      description: 'Archive a coordination board and release all its active path locks',
      inputSchema: boardIdOnlySchema,
    },
    async (rawArgs) => {
      try {
        const args = z.object(boardIdOnlySchema).parse(rawArgs);
        const result = await deps.auditor.execute(
          {
            source: 'local-control-mcp',
            projectAlias: null,
            toolName: 'board_archive',
            targetSummary: args.boardId,
            args: rawArgs,
          },
          async () => {
            const board = boardService.archiveBoard(args.boardId);
            return { value: { board }, resultSummary: `Archived board ${board.id}` };
          },
        );
        return toSuccessToolResult(result);
      } catch (err: unknown) {
        return toErrorToolResult(err);
      }
    },
  );

  const boardUpsertTaskSchema = {
    boardId: z.string().trim().min(1).describe('Board ID'),
    id: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .optional()
      .describe('Existing task ID to update, or omit to create a new task'),
    thread: z.string().trim().min(1).max(64).optional().describe('Workstream thread, default main'),
    title: z.string().trim().min(1).max(200).describe('Task title'),
    assignee: BoardActorSchema.nullable().optional().describe('Assignee actor handle'),
    status: BoardTaskStatusSchema.optional().describe('Task status'),
    exclusivePaths: z
      .array(z.string().trim().min(1).max(260))
      .max(64)
      .optional()
      .describe('Relative project paths exclusively locked by this task'),
    summary: z
      .string()
      .trim()
      .max(4000)
      .optional()
      .describe('Task description or progress summary'),
    reviewRounds: z
      .number()
      .int()
      .nonnegative()
      .optional()
      .describe('Review rejection count (>= 2 automatically trips circuit breaker to blocked)'),
  };
  server.registerTool(
    'board_upsert_task',
    {
      description:
        'Create or update a coordination board task while validating exclusivePaths for conflicts',
      inputSchema: boardUpsertTaskSchema,
    },
    async (rawArgs) => {
      try {
        const args = z.object(boardUpsertTaskSchema).parse(rawArgs);
        const { boardId, ...input } = args;
        const result = await deps.auditor.execute(
          {
            source: 'local-control-mcp',
            projectAlias: null,
            toolName: 'board_upsert_task',
            targetSummary: args.title,
            args: rawArgs,
          },
          async () => {
            const task = boardService.upsertTask(boardId, input);
            return { value: { task }, resultSummary: `Upserted task ${task.id} (${task.status})` };
          },
        );
        return toSuccessToolResult(result);
      } catch (err: unknown) {
        return toErrorToolResult(err);
      }
    },
  );

  const boardReadSchema = {
    boardId: z.string().trim().min(1).describe('Board ID'),
    sinceSeq: z
      .number()
      .int()
      .nonnegative()
      .optional()
      .describe('Only fetch incremental messages with seq > sinceSeq'),
    channel: z.string().trim().min(1).max(64).optional().describe('Filter by channel'),
    mentionsFor: BoardActorSchema.optional().describe('Filter by @mentioned actor'),
    limit: z
      .number()
      .int()
      .min(1)
      .max(200)
      .optional()
      .describe('Maximum number of messages to return (default 30)'),
    compact: z
      .boolean()
      .optional()
      .describe('Whether to truncate oversized message bodies (default true)'),
    maxBodyChars: z
      .number()
      .int()
      .min(100)
      .max(16_000)
      .optional()
      .describe('Maximum characters per message body in compact mode (default 600)'),
  };
  server.registerTool(
    'board_read',
    {
      description:
        'Read full board snapshot: metadata, tasks, active exclusive path locks, and incremental #seq messages',
      inputSchema: boardReadSchema,
    },
    async (rawArgs) => {
      try {
        const args = z.object(boardReadSchema).parse(rawArgs);
        const { boardId, compact, maxBodyChars, ...query } = args;
        const result = await deps.auditor.execute(
          {
            source: 'local-control-mcp',
            projectAlias: null,
            toolName: 'board_read',
            targetSummary: boardId,
            args: rawArgs,
          },
          async () => {
            const snapshot = boardService.getBoardSnapshot(boardId, {
              ...query,
              limit: query.limit ?? DEFAULT_BOARD_MESSAGE_LIMIT,
            });
            const compacted = {
              ...snapshot,
              messages: compactBoardMessages(snapshot.messages, { compact, maxBodyChars }),
            };
            return {
              value: compacted,
              resultSummary: `Read board ${boardId} (${snapshot.tasks.length} tasks, ${snapshot.messages.length} messages)`,
            };
          },
        );
        return toSuccessToolResult(result);
      } catch (err: unknown) {
        return toErrorToolResult(err);
      }
    },
  );

  const boardPostSchema = {
    boardId: z.string().trim().min(1).describe('Board ID'),
    from: BoardActorSchema.optional().describe('Sender handle, default coordinator'),
    channel: z.string().trim().min(1).max(64).optional().describe('Channel name, default main'),
    mentions: z.array(BoardActorSchema).max(32).optional().describe('Explicit @mentioned handles'),
    kind: BoardMessageKindSchema.optional().describe('Message kind'),
    body: z.string().trim().min(1).max(16000).describe('Message body (supports @actor mentions)'),
  };
  server.registerTool(
    'board_post',
    {
      description: 'Append a monotonic #seq coordination message to a board',
      inputSchema: boardPostSchema,
    },
    async (rawArgs) => {
      try {
        const args = z.object(boardPostSchema).parse(rawArgs);
        const result = await deps.auditor.execute(
          {
            source: 'local-control-mcp',
            projectAlias: null,
            toolName: 'board_post',
            targetSummary: args.boardId,
            args: rawArgs,
          },
          async () => {
            const message = boardService.postMessage(args.boardId, {
              from: args.from ?? 'coordinator',
              channel: args.channel,
              mentions: args.mentions,
              kind: args.kind,
              body: args.body,
            });
            return { value: { message }, resultSummary: `Posted message #${message.seq}` };
          },
        );
        return toSuccessToolResult(result);
      } catch (err: unknown) {
        return toErrorToolResult(err);
      }
    },
  );

  const boardStatusSchema = {
    boardId: z.string().trim().min(1).describe('Board ID'),
    thresholdSec: z
      .number()
      .int()
      .min(1)
      .max(86_400)
      .optional()
      .describe('Stall detection idle threshold in seconds (default 300)'),
  };
  server.registerTool(
    'board_status',
    {
      description:
        'Check a coordination board for stalls (idle tasks, unanswered @mentions, or all-waiting states)',
      inputSchema: boardStatusSchema,
    },
    async (rawArgs) => {
      try {
        const args = z.object(boardStatusSchema).parse(rawArgs);
        const result = await deps.auditor.execute(
          {
            source: 'local-control-mcp',
            projectAlias: null,
            toolName: 'board_status',
            targetSummary: args.boardId,
            args: rawArgs,
          },
          async () => {
            const report = boardService.detectStalls(args.boardId, args.thresholdSec);
            return {
              value: report,
              resultSummary: report.stalled ? 'Board stall detected' : 'Board progressing normally',
            };
          },
        );
        return toSuccessToolResult(result);
      } catch (err: unknown) {
        return toErrorToolResult(err);
      }
    },
  );
}

/**
 * 以无状态 Streamable HTTP 方式处理单次本地主控 MCP Web Standard Request。
 */
export async function handleLocalMcpWebRequest(
  req: Request,
  deps: LocalMcpDeps,
): Promise<Response> {
  const server = createLocalMcpServer(deps);
  const transport = new WebStandardStreamableHTTPServerTransport({});
  await server.connect(transport);
  return transport.handleRequest(req);
}
