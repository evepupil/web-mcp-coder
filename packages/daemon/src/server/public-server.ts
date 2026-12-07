import type { PluginMcpToolDefinition, PluginRuntimeContext } from '@wmc/plugin-sdk';
import { DEFAULT_BIND_HOST, DEFAULT_PUBLIC_PORT, isWmcError } from '@wmc/shared';
import { type Context, Hono } from 'hono';
import { type OAuthService, createOAuthRouter, verifyPublicRequestAuth } from '../auth/index.js';
import { type CodingToolContext, handleCodingMcpWebRequest } from '../coding-mcp/index.js';
import type { ConfigStore, OAuthStore } from '../storage/index.js';

export interface PublicServerDeps {
  readonly configStore: ConfigStore;
  readonly oauthStore: OAuthStore;
  readonly oauthService: OAuthService;
  readonly codingToolContext: CodingToolContext;
  readonly getTunnelPublicUrl: () => string | null;
  readonly getExtraRemoteTools?: (() => readonly PluginMcpToolDefinition[]) | undefined;
  readonly getPluginContext?: (() => PluginRuntimeContext) | undefined;
}

function readFirstHeaderValue(headers: Headers, name: string): string | null {
  const raw = headers.get(name);
  if (raw === null) {
    return null;
  }
  const first = raw.split(',')[0]?.trim();
  return first && first.length > 0 ? first : null;
}

function parseOriginFromUrl(
  reqUrl: string,
): { readonly origin: string; readonly proto: 'http' | 'https' } | null {
  try {
    const parsed = new URL(reqUrl);
    const proto = parsed.protocol === 'https:' ? 'https' : 'http';
    return {
      origin: parsed.origin.replace(/\/+$/, ''),
      proto,
    };
  } catch {
    return null;
  }
}

/**
 * 计算 OAuth 元数据与 WWW-Authenticate 使用的对外基准地址：
 * 优先取当前运行中隧道公网地址，其次读取代理转发头（x-forwarded-proto/host 或 host），最后回退请求 origin。
 */
export function resolveIssuerBaseUrl(
  reqUrl: string,
  headers: Headers,
  tunnelPublicUrl?: string | null,
): string {
  const normalizedTunnel = tunnelPublicUrl?.trim().replace(/\/+$/, '');
  if (normalizedTunnel && normalizedTunnel.length > 0) {
    return normalizedTunnel;
  }

  const parsedRequest = parseOriginFromUrl(reqUrl);
  const forwardedHost = readFirstHeaderValue(headers, 'x-forwarded-host');
  const hostHeader = forwardedHost ?? readFirstHeaderValue(headers, 'host');
  if (hostHeader !== null && !/\s/.test(hostHeader)) {
    const rawProto = readFirstHeaderValue(headers, 'x-forwarded-proto')?.toLowerCase();
    const proto =
      rawProto === 'https' || rawProto === 'http' ? rawProto : (parsedRequest?.proto ?? 'http');
    return `${proto}://${hostHeader}`.replace(/\/+$/, '');
  }

  if (parsedRequest !== null) {
    return parsedRequest.origin;
  }

  return `http://${DEFAULT_BIND_HOST}:${DEFAULT_PUBLIC_PORT}`;
}

/**
 * 构建物理隔离的远端编程公开服务（默认监听 127.0.0.1:17881，仅此端口接入 CF Tunnel）。
 * 严禁挂载任何内部管理接口、WebSocket 日志流或本地子代理 MCP 路由。
 */
export function createPublicServerApp(deps: PublicServerDeps): Hono {
  const app = new Hono();

  const getIssuerBaseUrl = (reqUrl: string, headers: Headers): string =>
    resolveIssuerBaseUrl(reqUrl, headers, deps.getTunnelPublicUrl());

  // 最小健康检查：零敏感信息，不包含端口、路径、版本或配置细节
  app.get('/health', (c) =>
    c.json({
      ok: true,
      service: 'web-mcp-coder-public',
    }),
  );

  // 挂载自托管 OAuth 2.1 发现、动态注册、授权页与令牌签发路由
  const oauthRouter = createOAuthRouter({
    oauthService: deps.oauthService,
    getIssuerBaseUrl,
  });
  app.route('/', oauthRouter);

  const handleMcpRequest = async (c: Context, urlToken: string | undefined): Promise<Response> => {
    const authResult = verifyPublicRequestAuth({
      config: deps.configStore.get().publicAuth,
      oauthStore: deps.oauthStore,
      urlToken,
      authHeader: c.req.header('authorization'),
    });

    if (!authResult.ok) {
      const issuer = getIssuerBaseUrl(c.req.url, c.req.raw.headers);
      c.header(
        'WWW-Authenticate',
        `Bearer resource_metadata="${issuer}/.well-known/oauth-protected-resource"`,
      );
      return c.json(
        {
          error: 'AUTH_UNAUTHORIZED',
          message: authResult.reason,
        },
        401,
      );
    }

    const extraRemoteTools = deps.getExtraRemoteTools?.();
    if (extraRemoteTools !== undefined && deps.getPluginContext !== undefined) {
      return handleCodingMcpWebRequest(
        c.req.raw,
        deps.codingToolContext,
        extraRemoteTools,
        deps.getPluginContext,
      );
    }
    if (extraRemoteTools !== undefined) {
      return handleCodingMcpWebRequest(c.req.raw, deps.codingToolContext, extraRemoteTools);
    }
    return handleCodingMcpWebRequest(c.req.raw, deps.codingToolContext);
  };

  app.all('/mcp', (c) => handleMcpRequest(c, undefined));
  app.all('/mcp/:secret', (c) => handleMcpRequest(c, c.req.param('secret')));

  app.notFound((c) =>
    c.json(
      {
        error: 'NOT_FOUND',
        message: '请求的公开端点不存在',
      },
      404,
    ),
  );

  app.onError((error) => {
    if (isWmcError(error)) {
      return new Response(
        JSON.stringify({
          error: error.code,
          message: error.message,
        }),
        {
          status: error.statusCode,
          headers: { 'content-type': 'application/json; charset=utf-8' },
        },
      );
    }
    // 公开端口严禁向公网回显内部错误堆栈或本机路径
    return new Response(
      JSON.stringify({
        error: 'INTERNAL_ERROR',
        message: '远端编程服务内部异常',
      }),
      {
        status: 500,
        headers: { 'content-type': 'application/json; charset=utf-8' },
      },
    );
  });

  return app;
}
