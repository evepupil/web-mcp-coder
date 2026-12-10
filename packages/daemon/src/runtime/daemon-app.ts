import type { ServerType } from '@hono/node-server';
import type { WmcPlugin } from '@wmc/plugin-sdk';
import { createWebMcpSubagentPlugin } from '@wmc/plugin-webmcp-subagent';
import {
  DEFAULT_BIND_HOST,
  DEFAULT_INTERNAL_PORT,
  type DaemonRuntimeInfo,
  WmcError,
} from '@wmc/shared';
import { OAuthService } from '../auth/index.js';
import { BoardService } from '../board/index.js';
import { ToolAuditor } from '../logging/index.js';
import { PluginHost } from '../plugins/index.js';
import { ProjectService } from '../projects/index.js';
import { createInternalServerApp } from '../server/internal-server.js';
import { createPublicServerApp } from '../server/public-server.js';
import { DaemonWsHub } from '../server/ws-hub.js';
import {
  ActivityLogStore,
  BoardStore,
  ConfigStore,
  DaemonEventBus,
  OAuthStore,
  SessionStore,
  type WmcPaths,
  ensureWmcDirectories,
  openWmcDatabase,
  removeDaemonInfo,
  resolveWmcPaths,
  writeDaemonInfo,
} from '../storage/index.js';
import { TunnelManager } from '../tunnel/index.js';
import { bindRemotePluginTools, closeNodeServer, listenHonoServer } from './http-lifecycle.js';

const DAEMON_VERSION = '0.1.0';

export interface DaemonStartOptions {
  readonly homeDir?: string | undefined;
  readonly internalPort?: number | undefined;
  readonly publicPort?: number | undefined;
  readonly plugins?: readonly WmcPlugin[] | undefined;
  readonly webUiDistDir?: string | undefined;
}

export interface DaemonInstance {
  readonly paths: WmcPaths;
  readonly runtimeInfo: DaemonRuntimeInfo;
  readonly configStore: ConfigStore;
  readonly projectService: ProjectService;
  readonly boardService: BoardService;
  readonly activityLogStore: ActivityLogStore;
  readonly sessionStore: SessionStore;
  readonly tunnelManager: TunnelManager;
  readonly pluginHost: PluginHost;
  stop(): Promise<void>;
}

async function runIgnoringError(task: () => Promise<unknown> | unknown): Promise<void> {
  try {
    await task();
  } catch {
    // 停机或启动回滚阶段隔离单项清理异常，确保后续资源全部释放
  }
}

/**
 * 装配并启动完整的 Web MCP Coder 守护进程实例：
 * 负责存储初始化、核心服务与插件宿主装配、双端口物理隔离监听、WebSocket 挂载以及幂等优雅停机。
 */
export async function startDaemon(options?: DaemonStartOptions): Promise<DaemonInstance> {
  const paths = resolveWmcPaths(options?.homeDir);
  await ensureWmcDirectories(paths);

  const configStore = new ConfigStore(paths.configFile);
  const config = await configStore.load();

  const requestedPublicPort = options?.publicPort ?? config.publicPort;
  const requestedInternalPort = options?.internalPort ?? config.internalPort;
  if (requestedPublicPort !== 0 && requestedPublicPort === requestedInternalPort) {
    throw new WmcError('INVALID_ARGUMENT', '内部控制端口与公网编程端口不能相同');
  }

  const db = openWmcDatabase(paths.sqliteFile);
  const eventBus = new DaemonEventBus();
  const activityLogStore = new ActivityLogStore(db);
  const oauthStore = new OAuthStore(db);
  const sessionStore = new SessionStore(db);
  const boardStore = new BoardStore(db);
  const projectService = new ProjectService(configStore, eventBus);
  const boardService = new BoardService({ boardStore, projectService, eventBus });
  const oauthService = new OAuthService(configStore, oauthStore);
  const auditor = new ToolAuditor(activityLogStore, eventBus);
  const tunnelManager = new TunnelManager({
    configStore,
    eventBus,
    binDir: paths.binDir,
  });
  const pluginHost = new PluginHost({
    paths,
    configStore,
    projectService,
    activityLogStore,
    sessionStore,
    tunnelManager,
    eventBus,
  });

  let publicServer: ServerType | null = null;
  let internalServer: ServerType | null = null;
  let wsHub: DaemonWsHub | null = null;
  let stopPromise: Promise<void> | null = null;

  const stop = (): Promise<void> => {
    if (stopPromise !== null) {
      return stopPromise;
    }
    stopPromise = (async () => {
      // 先切断外部与内部网络入口并断开活跃连接，避免停机窗口内请求命中已清空的插件注册表
      if (wsHub !== null) {
        const hubToClose = wsHub;
        wsHub = null;
        await runIgnoringError(() => hubToClose.close());
      }
      if (internalServer !== null) {
        const serverToClose = internalServer;
        internalServer = null;
        await runIgnoringError(() => closeNodeServer(serverToClose));
      }
      if (publicServer !== null) {
        const serverToClose = publicServer;
        publicServer = null;
        await runIgnoringError(() => closeNodeServer(serverToClose));
      }
      await runIgnoringError(() => tunnelManager.stop());
      await runIgnoringError(() => pluginHost.disposeAll());
      eventBus.clear();
      await runIgnoringError(() => db.close());
      await runIgnoringError(() => removeDaemonInfo(paths.daemonInfoFile));
    })();
    return stopPromise;
  };

  try {
    await sessionStore.markStaleRunningAsError();
    activityLogStore.prune(config.logging.retentionDays, config.logging.maxRows);

    const pluginsToRegister = options?.plugins ?? [createWebMcpSubagentPlugin()];
    for (const plugin of pluginsToRegister) {
      await pluginHost.registerPlugin(plugin);
    }

    // 1. 启动仅绑定回环地址的公开远端编程端口（唯一允许被 CF Tunnel 转发的端口）
    const remoteToolsBinding = bindRemotePluginTools(pluginHost);
    const publicApp = createPublicServerApp({
      configStore,
      oauthStore,
      oauthService,
      codingToolContext: {
        projectService,
        auditor,
        source: 'remote-coding-mcp',
        boardService,
      },
      getTunnelPublicUrl: () => tunnelManager.getPublicUrl(),
      getExtraRemoteTools: remoteToolsBinding.getExtraRemoteTools,
      getPluginContext: remoteToolsBinding.getPluginContext,
    });
    const publicListening = await listenHonoServer(
      publicApp,
      DEFAULT_BIND_HOST,
      requestedPublicPort,
    );
    publicServer = publicListening.server;

    // 2. 启动仅绑定回环地址的内部控制端口，并在绑定成功后挂载 WebSocket 实时事件中心
    const runtimeInfoState: DaemonRuntimeInfo = {
      pid: process.pid,
      internalPort: requestedInternalPort > 0 ? requestedInternalPort : DEFAULT_INTERNAL_PORT,
      publicPort: publicListening.port,
      startedAt: new Date().toISOString(),
      version: DAEMON_VERSION,
    };

    const internalApp = createInternalServerApp({
      runtimeInfo: runtimeInfoState,
      paths,
      configStore,
      projectService,
      activityLogStore,
      sessionStore,
      oauthStore,
      tunnelManager,
      pluginHost,
      auditor,
      boardService,
      eventBus,
      onShutdown: stop,
      webUiDistDir: options?.webUiDistDir,
    });

    const internalListening = await listenHonoServer(
      internalApp,
      DEFAULT_BIND_HOST,
      requestedInternalPort,
    );
    internalServer = internalListening.server;
    runtimeInfoState.internalPort = internalListening.port;

    wsHub = new DaemonWsHub({
      eventBus,
    });
    wsHub.attach(internalServer);

    const runtimeInfo: DaemonRuntimeInfo = { ...runtimeInfoState };
    await writeDaemonInfo(paths.daemonInfoFile, runtimeInfo);

    // 非阻塞探测 cloudflared 二进制，让控制面首次拉取隧道状态即可展示本机可用版本
    void tunnelManager.detectBinary().catch(() => undefined);

    if (config.tunnel.autoStart) {
      void tunnelManager.start().catch(() => undefined);
    }

    return {
      paths,
      runtimeInfo,
      configStore,
      projectService,
      boardService,
      activityLogStore,
      sessionStore,
      tunnelManager,
      pluginHost,
      stop,
    };
  } catch (error: unknown) {
    await stop();
    throw error;
  }
}
