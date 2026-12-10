import type { DaemonRuntimeInfo } from '@wmc/shared';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import type { BoardService } from '../board/index.js';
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
  createBoardRouter,
  createHealthRouter,
  createLogsRouter,
  createOverviewRouter,
  createPluginsRouter,
  createProjectsRouter,
  createSessionsRouter,
  createSettingsRouter,
  createSkillRouter,
  createStaticWebUiMiddleware,
  createTunnelRouter,
  handleRouteError,
  isAllowedLocalOrigin,
} from './routes/index.js';

export interface InternalServerDeps {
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
  readonly boardService?: BoardService | undefined;
  readonly onShutdown: () => Promise<void> | void;
  readonly eventBus?: DaemonEventBus | undefined;
  readonly webUiDistDir?: string | undefined;
}

/**
 * 构建仅绑定 127.0.0.1 的内部控制端口应用：
 * 承载管理 REST API、本地主控 MCP（/local-mcp）及静态前端，严禁通过公网隧道暴露。
 */
export function createInternalServerApp(deps: InternalServerDeps): Hono {
  const app = new Hono();

  app.use(
    '*',
    cors({
      origin: (origin) => (isAllowedLocalOrigin(origin) ? origin : null),
      allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowHeaders: ['Authorization', 'Content-Type', 'Accept', 'Mcp-Session-Id'],
      exposeHeaders: ['Mcp-Session-Id'],
      maxAge: 600,
    }),
  );

  app.route('/api', createHealthRouter({ runtimeInfo: deps.runtimeInfo }));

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
  app.route('/api', createSkillRouter({ pluginHost: deps.pluginHost }));
  if (deps.boardService !== undefined) {
    app.route('/api', createBoardRouter({ boardService: deps.boardService }));
  }

  app.all('/local-mcp', (c) =>
    handleLocalMcpWebRequest(c.req.raw, {
      pluginHost: deps.pluginHost,
      auditor: deps.auditor,
      projectService: deps.projectService,
      boardService: deps.boardService,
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
