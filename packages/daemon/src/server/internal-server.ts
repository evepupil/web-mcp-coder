import type { DaemonRuntimeInfo } from '@wmc/shared';
import { type Context, Hono, type MiddlewareHandler } from 'hono';
import { cors } from 'hono/cors';
import { timingSafeEqualString } from '../auth/index.js';
import { handleLocalMcpWebRequest } from '../local-mcp/index.js';
import type { ToolAuditor } from '../logging/index.js';
import type { PluginHost } from '../plugins/index.js';
import type { ProjectService } from '../projects/index.js';
import type {
  ActivityLogStore,
  ConfigStore,
  DaemonEventBus,
  OAuthStore,
  SessionStore,
  WmcPaths,
} from '../storage/index.js';
import type { TunnelManager } from '../tunnel/index.js';
import {
  createAuthRouter,
  createHealthRouter,
  createLogsRouter,
  createOverviewRouter,
  createPluginsRouter,
  createProjectsRouter,
  createSessionsRouter,
  createSettingsRouter,
  createStaticWebUiMiddleware,
  createTunnelRouter,
  handleRouteError,
  isAllowedLocalOrigin,
  isLocalHostHeader,
} from './routes/index.js';

const BEARER_HEADER_REGEX = /^Bearer\s+(\S+)$/i;

export interface InternalServerDeps {
  readonly daemonToken: string;
  readonly runtimeInfo: DaemonRuntimeInfo;
  readonly paths: WmcPaths;
  readonly configStore: ConfigStore;
  readonly projectService: ProjectService;
  readonly activityLogStore: ActivityLogStore;
  readonly sessionStore: SessionStore;
  readonly oauthStore: OAuthStore;
  readonly tunnelManager: TunnelManager;
  readonly pluginHost: PluginHost;
  readonly auditor: ToolAuditor;
  readonly onShutdown: () => Promise<void> | void;
  readonly eventBus?: DaemonEventBus | undefined;
  readonly webUiDistDir?: string | undefined;
  readonly exposeTokenToLocalUi?: boolean | undefined;
}

function extractRequestToken(c: Context): string | null {
  const headerToken = c.req.header('x-wmc-token')?.trim();
  if (headerToken !== undefined && headerToken.length > 0) {
    return headerToken;
  }

  const authHeader = c.req.header('authorization')?.trim();
  if (authHeader !== undefined && authHeader.length > 0) {
    const match = BEARER_HEADER_REGEX.exec(authHeader);
    const bearer = match?.[1];
    if (bearer !== undefined && bearer.length > 0) {
      return bearer;
    }
  }

  return null;
}

function createLocalTokenMiddleware(daemonToken: string): MiddlewareHandler {
  return async (c, next) => {
    if (c.req.method === 'OPTIONS') {
      await next();
      return;
    }
    if (c.req.method === 'GET' && c.req.path === '/api/health') {
      await next();
      return;
    }

    const candidate = extractRequestToken(c);
    if (
      candidate === null ||
      daemonToken.length === 0 ||
      !timingSafeEqualString(candidate, daemonToken)
    ) {
      return c.json(
        {
          error: 'AUTH_UNAUTHORIZED',
          message: '缺少或无效的本机守护进程控制凭证',
        },
        401,
      );
    }

    await next();
    return;
  };
}

/**
 * 构建仅绑定 127.0.0.1 的内部控制端口应用：
 * 承载管理 REST API、本地主控 MCP（/local-mcp）及可选静态前端，严禁通过公网隧道暴露。
 */
export function createInternalServerApp(deps: InternalServerDeps): Hono {
  const app = new Hono();

  app.use(
    '*',
    cors({
      origin: (origin) => (isAllowedLocalOrigin(origin) ? origin : null),
      allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowHeaders: ['X-Wmc-Token', 'Authorization', 'Content-Type', 'Accept', 'Mcp-Session-Id'],
      exposeHeaders: ['Mcp-Session-Id'],
      maxAge: 600,
    }),
  );

  // 免鉴权存活探活端点必须在鉴权中间件之前挂载
  app.route('/api', createHealthRouter({ runtimeInfo: deps.runtimeInfo }));

  // 开发预览模式显式开启时，仅向本机回环 Host 提供前端引导配置
  const allowLocalUiBootstrap =
    deps.exposeTokenToLocalUi ?? process.env.WMC_LOCAL_UI_BOOTSTRAP === '1';
  if (allowLocalUiBootstrap) {
    app.get('/ui-config.json', (c) => {
      const host = c.req.header('host');
      const origin = c.req.header('origin');
      if (!isLocalHostHeader(host)) {
        return c.json({ error: 'AUTH_UNAUTHORIZED', message: '仅允许本机回环访问引导配置' }, 403);
      }
      if (origin !== undefined && !isAllowedLocalOrigin(origin)) {
        return c.json({ error: 'AUTH_UNAUTHORIZED', message: '来源未被允许' }, 403);
      }
      c.header('Cache-Control', 'no-store');
      return c.json({
        token: deps.daemonToken,
        internalPort: deps.runtimeInfo.internalPort,
        publicPort: deps.runtimeInfo.publicPort,
        version: deps.runtimeInfo.version,
      });
    });
  }

  const localTokenAuth = createLocalTokenMiddleware(deps.daemonToken);
  app.use('/api/*', localTokenAuth);
  app.use('/local-mcp', localTokenAuth);
  app.use('/local-mcp/*', localTokenAuth);

  app.route('/api', createOverviewRouter({ activityLogStore: deps.activityLogStore }));
  app.route('/api', createProjectsRouter({ projectService: deps.projectService }));
  app.route(
    '/api',
    createTunnelRouter({
      configStore: deps.configStore,
      tunnelManager: deps.tunnelManager,
    }),
  );
  app.route(
    '/api',
    createAuthRouter({
      configStore: deps.configStore,
      oauthStore: deps.oauthStore,
      tunnelManager: deps.tunnelManager,
    }),
  );
  app.route('/api', createLogsRouter({ activityLogStore: deps.activityLogStore }));
  app.route('/api', createPluginsRouter({ pluginHost: deps.pluginHost }));
  app.route(
    '/api',
    createSessionsRouter({
      sessionStore: deps.sessionStore,
      eventBus: deps.eventBus,
    }),
  );
  app.route(
    '/api',
    createSettingsRouter({
      configStore: deps.configStore,
      paths: deps.paths,
      runtimeInfo: deps.runtimeInfo,
      activityLogStore: deps.activityLogStore,
      onShutdown: deps.onShutdown,
    }),
  );

  app.all('/local-mcp', (c) =>
    handleLocalMcpWebRequest(c.req.raw, {
      pluginHost: deps.pluginHost,
      auditor: deps.auditor,
      projectService: deps.projectService,
    }),
  );

  const staticUiMiddleware = createStaticWebUiMiddleware(deps.webUiDistDir);
  if (staticUiMiddleware !== null) {
    app.use('*', staticUiMiddleware);
  }

  app.notFound((c) =>
    c.json(
      {
        error: 'NOT_FOUND',
        message: '请求的内部控制端点不存在',
      },
      404,
    ),
  );

  app.onError((error, c) => handleRouteError(c, error));

  return app;
}
