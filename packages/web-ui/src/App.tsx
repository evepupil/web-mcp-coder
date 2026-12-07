import {
  DEFAULT_INTERNAL_PORT,
  type DaemonWsEvent,
  type OverviewStats,
  type ProjectConfig,
} from '@wmc/shared';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ApiRequestError,
  type DaemonConnectionConfig,
  type HealthResponse,
  type NavPageId,
  type TunnelInfoResponse,
  WebUiApiClient,
  resolveDaemonConnection,
  useDaemonWs,
  useTheme,
} from './api';
import { AppShell } from './components/layout';
import { SkeletonBlock } from './components/ui';
import { ConnectDaemonCard } from './features/connection/ConnectDaemonCard';
import { LogsPage } from './features/logs/LogsPage';
import { OverviewPage } from './features/overview/OverviewPage';
import { PluginsPage } from './features/plugins/PluginsPage';
import { ProjectsPage } from './features/projects/ProjectsPage';
import { SettingsPage } from './features/settings/SettingsPage';
import { SubagentsPage } from './features/subagents/SubagentsPage';
import { TunnelPage } from './features/tunnel/TunnelPage';

interface RefreshCounters {
  readonly overview: number;
  readonly logs: number;
  readonly projects: number;
  readonly tunnel: number;
  readonly subagents: number;
  readonly plugins: number;
  readonly settings: number;
}

const INITIAL_COUNTERS: RefreshCounters = {
  overview: 0,
  logs: 0,
  projects: 0,
  tunnel: 0,
  subagents: 0,
  plugins: 0,
  settings: 0,
};

function parsePortFromUrl(baseUrl: string): number {
  try {
    const parsed = new URL(baseUrl);
    if (parsed.port.length > 0) {
      const port = Number.parseInt(parsed.port, 10);
      if (Number.isInteger(port) && port >= 1 && port <= 65535) {
        return port;
      }
    }
  } catch {
    // URL 非法时回退至默认控制端口
  }
  return DEFAULT_INTERNAL_PORT;
}

export function App() {
  const { theme, toggleTheme } = useTheme();
  const [resolving, setResolving] = useState(true);
  const [connection, setConnection] = useState<DaemonConnectionConfig | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);

  const [activePage, setActivePage] = useState<NavPageId>('overview');
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [daemonConnected, setDaemonConnected] = useState(true);
  const [tunnelInfo, setTunnelInfo] = useState<TunnelInfoResponse | null>(null);
  const [projects, setProjects] = useState<ProjectConfig[]>([]);
  const [overview24h, setOverview24h] = useState<OverviewStats | null>(null);
  const [counters, setCounters] = useState<RefreshCounters>(INITIAL_COUNTERS);

  const overviewThrottleTimerRef = useRef<number | null>(null);

  useEffect(() => {
    let active = true;
    void resolveDaemonConnection().then((resolved) => {
      if (!active) {
        return;
      }
      setConnection(resolved);
      setResolving(false);
    });
    return () => {
      active = false;
    };
  }, []);

  const api = useMemo(
    () => (connection !== null ? new WebUiApiClient(connection) : null),
    [connection],
  );

  const loadShellSummary = useCallback(async () => {
    if (api === null) {
      return;
    }
    try {
      const nextHealth = await api.getHealth();
      setHealth(nextHealth);
      setDaemonConnected(true);
    } catch {
      setDaemonConnected(false);
      return;
    }

    try {
      const [nextProjects, nextTunnel, nextOverview24h] = await Promise.all([
        api.listProjects(),
        api.getTunnel(),
        api.getOverview('24h'),
      ]);
      setProjects(nextProjects);
      setTunnelInfo(nextTunnel);
      setOverview24h(nextOverview24h);
      setDaemonConnected(true);
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 401) {
        setAuthError('daemon.token 已失效，请重新填写');
        setConnection(null);
      } else if (err instanceof ApiRequestError && err.status === 0) {
        setDaemonConnected(false);
      }
    }
  }, [api]);

  useEffect(() => {
    if (api === null) {
      return;
    }
    void loadShellSummary();
  }, [api, loadShellSummary]);

  const scheduleOverview24hRefresh = useCallback(() => {
    if (api === null || overviewThrottleTimerRef.current !== null) {
      return;
    }
    overviewThrottleTimerRef.current = window.setTimeout(() => {
      overviewThrottleTimerRef.current = null;
      void api
        .getOverview('24h')
        .then((next) => {
          setOverview24h(next);
        })
        .catch(() => {
          // 忽略静默刷新异常，由主通道探活统一处理
        });
    }, 600);
  }, [api]);

  useEffect(() => {
    return () => {
      if (overviewThrottleTimerRef.current !== null) {
        window.clearTimeout(overviewThrottleTimerRef.current);
      }
    };
  }, []);

  const handleWsEvent = useCallback(
    (event: DaemonWsEvent) => {
      setDaemonConnected(true);
      switch (event.type) {
        case 'activity_log':
          setCounters((prev) => ({
            ...prev,
            overview: prev.overview + 1,
            logs: prev.logs + 1,
          }));
          scheduleOverview24hRefresh();
          break;
        case 'tunnel_status':
          setTunnelInfo((prev) => (prev !== null ? { ...prev, status: event.data } : prev));
          setCounters((prev) => ({ ...prev, tunnel: prev.tunnel + 1 }));
          if (api !== null) {
            void api
              .getTunnel()
              .then((next) => setTunnelInfo(next))
              .catch(() => {
                // 忽略静默刷新异常，待下次手动或心跳恢复
              });
          }
          break;
        case 'projects_updated':
          setProjects(event.data.projects);
          setCounters((prev) => ({ ...prev, projects: prev.projects + 1 }));
          break;
        case 'sessions_updated':
          setCounters((prev) => ({ ...prev, subagents: prev.subagents + 1 }));
          break;
        case 'plugin_updated':
          setCounters((prev) => ({
            ...prev,
            subagents: prev.subagents + 1,
            plugins: prev.plugins + 1,
          }));
          break;
        case 'heartbeat':
          break;
      }
    },
    [api, scheduleOverview24hRefresh],
  );

  const { connected: wsConnected } = useDaemonWs(connection, handleWsEvent);

  const handleManualRefresh = useCallback(() => {
    void loadShellSummary();
    setCounters((prev) => ({
      overview: prev.overview + 1,
      logs: prev.logs + 1,
      projects: prev.projects + 1,
      tunnel: prev.tunnel + 1,
      subagents: prev.subagents + 1,
      plugins: prev.plugins + 1,
      settings: prev.settings + 1,
    }));
  }, [loadShellSummary]);

  const handleRetryConnect = useCallback(() => {
    void resolveDaemonConnection().then((resolved) => {
      if (resolved !== null) {
        setConnection(resolved);
      }
      void loadShellSummary();
    });
  }, [loadShellSummary]);

  const sparklineValues = useMemo<number[]>(() => {
    if (overview24h === null) {
      return [];
    }
    return overview24h.hourlyBuckets.map(
      (bucket) => bucket.successCount + bucket.execCount + bucket.errorOrDeniedCount,
    );
  }, [overview24h]);

  if (resolving) {
    return (
      <div className="flex h-full w-full items-center justify-center bg-[var(--bg-canvas)]">
        <div className="wmc-card flex w-[280px] flex-col gap-3 p-5">
          <SkeletonBlock className="h-4 w-32" />
          <SkeletonBlock className="h-8 w-full" />
        </div>
      </div>
    );
  }

  if (connection === null || api === null) {
    return (
      <ConnectDaemonCard
        theme={theme}
        onToggleTheme={toggleTheme}
        initialError={authError}
        onConnected={(nextConfig) => {
          setAuthError(null);
          setConnection(nextConfig);
          setDaemonConnected(true);
        }}
      />
    );
  }

  const internalPort = health?.internalPort ?? parsePortFromUrl(connection.baseUrl);

  return (
    <AppShell
      activePage={activePage}
      onNavigate={setActivePage}
      daemonConnected={daemonConnected}
      wsConnected={wsConnected}
      internalPort={internalPort}
      tunnelStatus={tunnelInfo?.status ?? null}
      tunnelMcpUrl={tunnelInfo?.endpoints.mcpUrl ?? null}
      sparklineValues={sparklineValues}
      totalCalls24h={overview24h?.totalCalls ?? 0}
      theme={theme}
      onToggleTheme={toggleTheme}
      onRefresh={handleManualRefresh}
      onRetryConnect={handleRetryConnect}
    >
      {activePage === 'overview' ? (
        <OverviewPage api={api} projects={projects} refreshSignal={counters.overview} />
      ) : null}
      {activePage === 'logs' ? (
        <LogsPage api={api} projects={projects} refreshSignal={counters.logs} />
      ) : null}
      {activePage === 'projects' ? (
        <ProjectsPage api={api} refreshSignal={counters.projects} onProjectsChanged={setProjects} />
      ) : null}
      {activePage === 'tunnel' ? (
        <TunnelPage
          api={api}
          health={health}
          refreshSignal={counters.tunnel}
          onTunnelChanged={setTunnelInfo}
        />
      ) : null}
      {activePage === 'subagents' ? (
        <SubagentsPage api={api} refreshSignal={counters.subagents} />
      ) : null}
      {activePage === 'plugins' ? <PluginsPage api={api} refreshSignal={counters.plugins} /> : null}
      {activePage === 'settings' ? (
        <SettingsPage
          api={api}
          health={health}
          refreshSignal={counters.settings}
          onDaemonShutdown={() => setDaemonConnected(false)}
        />
      ) : null}
    </AppShell>
  );
}

export default App;
