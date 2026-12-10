import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { PluginMcpToolDefinition, PluginRuntimeContext } from '@wmc/plugin-sdk';
import { WmcError, isWmcError } from '@wmc/shared';
import { readOptionalStringArg } from './helpers/args.js';
import { createCodingBoardTools } from './tools/board.js';
import { CODING_MCP_TOOLS } from './tools/index.js';
import { type CodingToolContext, resolveToolSource } from './types.js';

const CODING_MCP_SERVER_NAME = 'web-mcp-coder-coding';
const CODING_MCP_SERVER_VERSION = '0.1.0';

function toSuccessToolResult(result: unknown): CallToolResult {
  const serialized = JSON.stringify(result, null, 2) ?? 'null';
  return {
    content: [{ type: 'text', text: serialized }],
  };
}

function toErrorToolResult(err: unknown): CallToolResult {
  const code = isWmcError(err) ? err.code : 'INTERNAL_ERROR';
  const message = isWmcError(err) ? err.message : err instanceof Error ? err.message : String(err);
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

function registerPluginRemoteTools(
  server: McpServer,
  ctx: CodingToolContext,
  extraRemoteTools: readonly PluginMcpToolDefinition[],
  pluginCtxResolver?: () => PluginRuntimeContext,
): void {
  for (const pluginTool of extraRemoteTools) {
    if (pluginTool.target !== 'remote') {
      continue;
    }

    server.registerTool(
      pluginTool.name,
      {
        description: pluginTool.description,
        inputSchema: pluginTool.inputSchema,
      },
      async (args: Record<string, unknown>): Promise<CallToolResult> => {
        try {
          const result = await ctx.auditor.execute(
            {
              source: resolveToolSource(ctx),
              projectAlias: readOptionalStringArg(args, 'project'),
              toolName: pluginTool.name,
              targetSummary: readOptionalStringArg(args, 'path') ?? pluginTool.name,
              args,
            },
            async () => {
              if (pluginCtxResolver === undefined) {
                throw new WmcError('PLUGIN_ERROR', `插件工具 ${pluginTool.name} 缺少运行时上下文`);
              }
              const value = await pluginTool.handler(args, pluginCtxResolver());
              return {
                value,
                resultSummary: `插件工具 ${pluginTool.name} 执行成功`,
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
 * 装配远端编程 MCP Server 实例，挂载内置 10 个项目工具以及可选的插件远端扩展工具。
 */
export function createCodingMcpServer(
  ctx: CodingToolContext,
  extraRemoteTools?: readonly PluginMcpToolDefinition[],
  pluginCtxResolver?: () => PluginRuntimeContext,
): McpServer {
  const server = new McpServer({
    name: CODING_MCP_SERVER_NAME,
    version: CODING_MCP_SERVER_VERSION,
  });

  for (const tool of CODING_MCP_TOOLS) {
    server.registerTool(
      tool.name,
      {
        description: tool.description,
        inputSchema: tool.inputSchema,
      },
      async (args: Record<string, unknown>): Promise<CallToolResult> => {
        try {
          const result = await tool.execute(args, ctx);
          return toSuccessToolResult(result);
        } catch (err: unknown) {
          return toErrorToolResult(err);
        }
      },
    );
  }

  if (ctx.boardService !== undefined) {
    for (const boardTool of createCodingBoardTools()) {
      server.registerTool(
        boardTool.name,
        {
          description: boardTool.description,
          inputSchema: boardTool.inputSchema,
        },
        async (args: Record<string, unknown>): Promise<CallToolResult> => {
          try {
            const result = await boardTool.execute(args, ctx);
            return toSuccessToolResult(result);
          } catch (err: unknown) {
            return toErrorToolResult(err);
          }
        },
      );
    }
  }

  if (extraRemoteTools !== undefined && extraRemoteTools.length > 0) {
    registerPluginRemoteTools(server, ctx, extraRemoteTools, pluginCtxResolver);
  }

  return server;
}

/**
 * 以无状态 Streamable HTTP 方式处理单次 Web Standard Request，直接返回标准 Response。
 */
export async function handleCodingMcpWebRequest(
  req: Request,
  ctx: CodingToolContext,
  extraRemoteTools?: readonly PluginMcpToolDefinition[],
  pluginCtxResolver?: () => PluginRuntimeContext,
): Promise<Response> {
  const server = createCodingMcpServer(ctx, extraRemoteTools, pluginCtxResolver);
  const transport = new WebStandardStreamableHTTPServerTransport({});
  await server.connect(transport);
  return transport.handleRequest(req);
}
