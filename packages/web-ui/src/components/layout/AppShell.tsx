import type { TunnelRuntimeStatus } from '@wmc/shared';
import { AlertCircle } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useState } from 'react';
import type { NavPageId } from '../../api/types';
import { Button } from '../ui/Button';
import { Sidebar } from './Sidebar';
import { TopBar } from './TopBar';

export interface AppShellProps {
  readonly activePage: NavPageId;
  readonly onNavigate: (page: NavPageId) => void;
  readonly daemonConnected: boolean;
  readonly wsConnected: boolean;
  readonly internalPort: number;
  readonly tunnelStatus: TunnelRuntimeStatus | null;
  readonly tunnelMcpUrl: string | null;
  readonly sparklineValues: readonly number[];
  readonly totalCalls24h: number;
  readonly theme: 'light' | 'dark';
  readonly onToggleTheme: () => void;
  readonly onRefresh: () => void;
  readonly onRetryConnect: () => void;
  readonly children: ReactNode;
}

const COMPACT_MEDIA_QUERY = '(max-width: 959px)';

function readIsCompactViewport(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia(COMPACT_MEDIA_QUERY).matches;
}

export function AppShell({
  activePage,
  onNavigate,
  daemonConnected,
  wsConnected,
  internalPort,
  tunnelStatus,
  tunnelMcpUrl,
  sparklineValues,
  totalCalls24h,
  theme,
  onToggleTheme,
  onRefresh,
  onRetryConnect,
  children,
}: AppShellProps) {
  const [isCompactViewport, setIsCompactViewport] = useState<boolean>(readIsCompactViewport);
  const [desktopCollapsed, setDesktopCollapsed] = useState(false);
  const [compactOverlayOpen, setCompactOverlayOpen] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }
    const mediaQuery = window.matchMedia(COMPACT_MEDIA_QUERY);
    const handleChange = (event: MediaQueryListEvent) => {
      setIsCompactViewport(event.matches);
      if (!event.matches) {
        setCompactOverlayOpen(false);
      }
    };
    mediaQuery.addEventListener('change', handleChange);
    return () => {
      mediaQuery.removeEventListener('change', handleChange);
    };
  }, []);

  useEffect(() => {
    if (!compactOverlayOpen) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setCompactOverlayOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [compactOverlayOpen]);

  const handleToggleSidebar = useCallback(() => {
    if (isCompactViewport) {
      setCompactOverlayOpen((prev) => !prev);
    } else {
      setDesktopCollapsed((prev) => !prev);
    }
  }, [isCompactViewport]);

  const handleNavigate = useCallback(
    (page: NavPageId) => {
      onNavigate(page);
      if (isCompactViewport) {
        setCompactOverlayOpen(false);
      }
    },
    [isCompactViewport, onNavigate],
  );

  const railCollapsed = isCompactViewport ? true : desktopCollapsed;

  return (
    <div className="flex h-full w-full overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      {/* 固定侧栏（窄屏下自动收起为 52px 图标轨） */}
      <Sidebar
        activePage={activePage}
        onNavigate={handleNavigate}
        collapsed={railCollapsed}
        onToggleCollapse={handleToggleSidebar}
        daemonConnected={daemonConnected}
        wsConnected={wsConnected}
        internalPort={internalPort}
        tunnelStatus={tunnelStatus}
        tunnelMcpUrl={tunnelMcpUrl}
        sparklineValues={sparklineValues}
        totalCalls24h={totalCalls24h}
      />

      {/* 窄屏浮层展开侧栏 */}
      {isCompactViewport && compactOverlayOpen ? (
        <div className="fixed inset-0 z-40 flex">
          <div className="relative z-10 h-full shadow-[var(--shadow-popover)]">
            <Sidebar
              activePage={activePage}
              onNavigate={handleNavigate}
              collapsed={false}
              onToggleCollapse={() => setCompactOverlayOpen(false)}
              daemonConnected={daemonConnected}
              wsConnected={wsConnected}
              internalPort={internalPort}
              tunnelStatus={tunnelStatus}
              tunnelMcpUrl={tunnelMcpUrl}
              sparklineValues={sparklineValues}
              totalCalls24h={totalCalls24h}
            />
          </div>
          <button
            type="button"
            tabIndex={-1}
            aria-label="关闭导航菜单"
            onClick={() => setCompactOverlayOpen(false)}
            className="flex-1 border-0 bg-[var(--backdrop-overlay)] p-0"
          />
        </div>
      ) : null}

      {/* 右侧主工作区 */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <TopBar
          activePage={activePage}
          tunnelStatus={tunnelStatus}
          theme={theme}
          onNavigate={handleNavigate}
          onRefresh={onRefresh}
          onToggleTheme={onToggleTheme}
        />

        <main className="flex-1 overflow-y-auto">
          <div className="mx-auto max-w-[1120px] space-y-4 px-5 pt-2 pb-8 xl:px-8">
            {!daemonConnected ? (
              <div
                role="alert"
                className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-md)] border border-[var(--status-danger)] bg-[var(--status-danger-soft)] px-3.5 py-2 text-[12px] leading-[18px] text-[var(--status-danger)]"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <AlertCircle size={14} aria-hidden="true" className="shrink-0" />
                  <span className="truncate font-mono tabular-nums">
                    {`守护进程未连接 (127.0.0.1:${internalPort})`}
                  </span>
                </div>
                <Button variant="secondary" size="sm" onClick={onRetryConnect}>
                  重试连接
                </Button>
              </div>
            ) : null}

            {children}
          </div>
        </main>
      </div>
    </div>
  );
}
