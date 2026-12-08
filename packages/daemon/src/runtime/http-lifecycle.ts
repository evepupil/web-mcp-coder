import { Server as HttpServer } from 'node:http';
import { type ServerType, serve } from '@hono/node-server';
import type { PluginMcpToolDefinition, PluginRuntimeContext } from '@wmc/plugin-sdk';
import { WmcError } from '@wmc/shared';
import type { Hono } from 'hono';
import type { PluginHost } from '../plugins/index.js';

export interface ListeningServerHandle {
  readonly server: ServerType;
  readonly port: number;
}

/**
 * 启动 Hono Node HTTP 服务并等待端口绑定完成，支持 port=0 场景返回系统实际分配端口。
 */
export function listenHonoServer(
  app: Hono,
  hostname: string,
  port: number,
): Promise<ListeningServerHandle> {
  return new Promise<ListeningServerHandle>((resolve, reject) => {
    let settled = false;

    const server = serve(
      {
        fetch: app.fetch,
        hostname,
        port,
      },
      (info) => {
        if (settled) {
          return;
        }
        settled = true;
        resolve({ server, port: info.port });
      },
    );

    // 取消 Node 默认 5 分钟请求超时，避免长耗时网页子代理（默认 10 分钟上限）在半途被控制面提前掐断
    if (server instanceof HttpServer) {
      server.requestTimeout = 0;
    }

    server.once('error', (error: Error) => {
      if (settled) {
        return;
      }
      settled = true;
      reject(error);
    });
  });
}

/**
 * 优雅关闭 HTTP 服务并主动断开活跃 Keep-Alive 连接，避免停机过程被浏览器长连接挂起进入半死状态。
 */
export function closeNodeServer(server: ServerType): Promise<void> {
  return new Promise<void>((resolve) => {
    let settled = false;
    const done = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(fallbackTimer);
      resolve();
    };

    const fallbackTimer = setTimeout(done, 2_000);
    fallbackTimer.unref?.();

    server.close(() => {
      done();
    });
    if (server instanceof HttpServer) {
      server.closeIdleConnections();
      server.closeAllConnections();
    }
  });
}

/**
 * 将插件宿主中已启用的远端 MCP 工具绑定到各自所属插件的运行时上下文，供 PublicServer 挂载。
 */
export function bindRemotePluginTools(pluginHost: PluginHost): {
  readonly getExtraRemoteTools: () => readonly PluginMcpToolDefinition[];
  readonly getPluginContext: () => PluginRuntimeContext;
} {
  return {
    getExtraRemoteTools: () =>
      pluginHost.getRemoteMcpTools().map(({ pluginId, tool }) => ({
        ...tool,
        handler: (args) => tool.handler(args, pluginHost.getPluginContext(pluginId)),
      })),
    getPluginContext: () => {
      const firstRemote = pluginHost.getRemoteMcpTools()[0];
      if (firstRemote !== undefined) {
        return pluginHost.getPluginContext(firstRemote.pluginId);
      }
      const firstSummary = pluginHost.listSummaries()[0];
      if (firstSummary !== undefined) {
        return pluginHost.getPluginContext(firstSummary.id);
      }
      throw new WmcError('PLUGIN_ERROR', '当前没有可用的已注册插件上下文');
    },
  };
}
