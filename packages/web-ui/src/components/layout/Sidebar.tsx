import type { TunnelRuntimeStatus } from '@wmc/shared';
import {
  BarChart3,
  Bot,
  FolderKanban,
  LayoutList,
  PanelLeftClose,
  PanelLeftOpen,
  Puzzle,
  Radio,
  ScrollText,
  Settings,
} from 'lucide-react';
import type { ReactNode } from 'react';
import type { NavPageId } from '../../api/types';
import { TunnelSparklineCard } from './TunnelSparklineCard';
import { NAV_GROUPS, describeTunnelStatus } from './nav-config';

export interface SidebarProps {
  readonly activePage: NavPageId;
  readonly onNavigate: (page: NavPageId) => void;
  readonly collapsed: boolean;
  readonly onToggleCollapse: () => void;
  readonly daemonConnected: boolean;
  readonly wsConnected: boolean;
  readonly internalPort: number;
  readonly tunnelStatus: TunnelRuntimeStatus | null;
  readonly tunnelMcpUrl: string | null;
  readonly sparklineValues: readonly number[];
  readonly totalCalls24h: number;
}

function renderNavIcon(pageId: NavPageId): ReactNode {
  const iconProps = { size: 15, 'aria-hidden': true as const, className: 'shrink-0' };
  switch (pageId) {
    case 'projects':
      return <FolderKanban {...iconProps} />;
    case 'tunnel':
      return <Radio {...iconProps} />;
    case 'overview':
      return <BarChart3 {...iconProps} />;
    case 'logs':
      return <ScrollText {...iconProps} />;
    case 'board':
      return <LayoutList {...iconProps} />;
    case 'subagents':
      return <Bot {...iconProps} />;
    case 'plugins':
      return <Puzzle {...iconProps} />;
    case 'settings':
      return <Settings {...iconProps} />;
  }
}

function BrandMark() {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 64 64"
      fill="none"
      aria-hidden="true"
      className="shrink-0"
    >
      <defs>
        <linearGradient
          id="wmc-sidebar-spark"
          x1="40"
          y1="10"
          x2="54"
          y2="24"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#A8C7FA" />
          <stop offset="50%" stopColor="#8E75FF" />
          <stop offset="100%" stopColor="#E86B92" />
        </linearGradient>
      </defs>
      <rect
        x="2"
        y="2"
        width="60"
        height="60"
        rx="6"
        fill="#0B0F1A"
        stroke="#2A344B"
        strokeWidth="3"
      />
      <rect x="12" y="12" width="10" height="10" rx="1.5" stroke="#252F47" strokeWidth="2.5" />
      <rect x="27" y="12" width="10" height="10" rx="1.5" stroke="#252F47" strokeWidth="2.5" />
      <rect x="12" y="27" width="10" height="10" rx="1.5" stroke="#252F47" strokeWidth="2.5" />
      <rect x="42" y="27" width="10" height="10" rx="1.5" stroke="#252F47" strokeWidth="2.5" />
      <rect x="42" y="42" width="10" height="10" rx="1.5" stroke="#252F47" strokeWidth="2.5" />
      <path d="M22 47H27M32 42V37" stroke="#F8FAFF" strokeWidth="3.8" />
      <path d="M36 28L42.5 21.5" stroke="#A8C7FA" strokeWidth="4" strokeLinecap="square" />
      <rect x="12" y="42" width="10" height="10" rx="1.5" fill="#24C1E0" />
      <rect x="27" y="42" width="10" height="10" rx="1.5" fill="#4285F4" />
      <rect x="27" y="27" width="10" height="10" rx="1.5" fill="#8E75FF" />
      <path
        d="M47 9.5C47.4 14 50 16.6 54.5 17C50 17.4 47.4 20 47 24.5C46.6 20 44 17.4 39.5 17C44 16.6 46.6 14 47 9.5Z"
        fill="url(#wmc-sidebar-spark)"
      />
      <rect x="45.5" y="15.5" width="3" height="3" rx="0.5" fill="#F8FAFF" />
    </svg>
  );
}

export function Sidebar({
  activePage,
  onNavigate,
  collapsed,
  onToggleCollapse,
  daemonConnected,
  wsConnected,
  internalPort,
  tunnelStatus,
  tunnelMcpUrl,
  sparklineValues,
  totalCalls24h,
}: SidebarProps) {
  const tunnelDisplay = describeTunnelStatus(tunnelStatus);
  const daemonTitle = daemonConnected
    ? `守护进程 127.0.0.1:${internalPort} (${wsConnected ? '实时推送已连接' : '轮询重连中'})`
    : `守护进程 127.0.0.1:${internalPort} 已断开`;

  return (
    <aside
      aria-label="主导航"
      className={`flex h-full shrink-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-canvas)] select-none transition-[width] duration-[var(--duration-fast)] ease-[var(--ease-standard)] ${
        collapsed ? 'w-[52px]' : 'w-[216px]'
      }`}
    >
      {/* 顶部栏：折叠切换 + 极简几何品牌标识 */}
      <div
        className={`flex h-[44px] shrink-0 items-center ${
          collapsed ? 'justify-center px-1.5' : 'gap-2 px-3'
        }`}
      >
        <button
          type="button"
          onClick={onToggleCollapse}
          aria-label={collapsed ? '展开侧栏' : '折叠侧栏'}
          title={collapsed ? '展开侧栏' : '折叠侧栏'}
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-[var(--radius-sm)] text-[var(--text-muted)] transition-colors duration-[var(--duration-fast)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          {collapsed ? (
            <PanelLeftOpen size={15} aria-hidden="true" />
          ) : (
            <PanelLeftClose size={15} aria-hidden="true" />
          )}
        </button>

        {!collapsed ? (
          <div className="flex min-w-0 items-center gap-1.5">
            <BrandMark />
            <span className="truncate text-[13px] leading-5 font-semibold tracking-[-0.01em] text-[var(--text-primary)]">
              web-mcp
            </span>
          </div>
        ) : null}
      </div>

      {/* 主分组导航 */}
      <nav className="flex-1 space-y-4 overflow-y-auto px-2 py-2" aria-label="工作台页面">
        {NAV_GROUPS.map((group, groupIndex) => (
          <div key={group.id}>
            {!collapsed ? (
              <div className="mb-1 px-2 text-[11px] leading-4 font-medium text-[var(--text-muted)]">
                {group.label}
              </div>
            ) : groupIndex > 0 ? (
              <div aria-hidden="true" className="mx-2 mb-1.5 h-px bg-[var(--border-subtle)]" />
            ) : null}

            <ul className="m-0 list-none space-y-0.5 p-0">
              {group.items.map((item) => {
                const active = activePage === item.id;
                return (
                  <li key={item.id}>
                    <button
                      type="button"
                      onClick={() => onNavigate(item.id)}
                      aria-current={active ? 'page' : undefined}
                      title={collapsed ? item.label : undefined}
                      aria-label={collapsed ? item.label : undefined}
                      className={`flex h-[30px] w-full items-center rounded-[var(--radius-sm)] text-[13px] leading-5 transition-colors duration-[var(--duration-fast)] ease-[var(--ease-standard)] ${
                        collapsed ? 'justify-center px-0' : 'gap-2 px-2'
                      } ${
                        active
                          ? 'bg-[var(--bg-active)] font-medium text-[var(--text-primary)]'
                          : 'font-normal text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      <span
                        className={
                          active ? 'text-[var(--text-primary)]' : 'text-[var(--text-muted)]'
                        }
                      >
                        {renderNavIcon(item.id)}
                      </span>
                      {!collapsed ? <span className="truncate">{item.label}</span> : null}
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </nav>

      {/* 底部常驻区：隧道微缩状态卡 + 设置 + 守护进程单行状态 */}
      <div className="shrink-0 space-y-1.5 px-2 pt-2 pb-2">
        {!collapsed ? (
          <TunnelSparklineCard
            tunnelStatus={tunnelStatus}
            tunnelMcpUrl={tunnelMcpUrl}
            sparklineValues={sparklineValues}
            totalCalls24h={totalCalls24h}
            onOpenTunnel={() => onNavigate('tunnel')}
          />
        ) : (
          <button
            type="button"
            onClick={() => onNavigate('tunnel')}
            title={`公网隧道：${tunnelDisplay.cardLabel}`}
            aria-label={`公网隧道：${tunnelDisplay.cardLabel}`}
            className="mx-auto flex h-8 w-8 items-center justify-center rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-muted)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
          >
            <Radio
              size={14}
              aria-hidden="true"
              className={
                tunnelDisplay.tone === 'success'
                  ? 'text-[var(--status-success)]'
                  : tunnelDisplay.tone === 'warning'
                    ? 'text-[var(--status-warning)]'
                    : tunnelDisplay.tone === 'danger'
                      ? 'text-[var(--status-danger)]'
                      : 'text-[var(--text-faint)]'
              }
            />
          </button>
        )}

        <button
          type="button"
          onClick={() => onNavigate('settings')}
          aria-current={activePage === 'settings' ? 'page' : undefined}
          title={collapsed ? '设置' : undefined}
          aria-label={collapsed ? '设置' : undefined}
          className={`flex h-[30px] w-full items-center rounded-[var(--radius-sm)] text-[13px] leading-5 transition-colors duration-[var(--duration-fast)] ease-[var(--ease-standard)] ${
            collapsed ? 'justify-center px-0' : 'gap-2 px-2'
          } ${
            activePage === 'settings'
              ? 'bg-[var(--bg-active)] font-medium text-[var(--text-primary)]'
              : 'font-normal text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
          }`}
        >
          <span
            className={
              activePage === 'settings' ? 'text-[var(--text-primary)]' : 'text-[var(--text-muted)]'
            }
          >
            {renderNavIcon('settings')}
          </span>
          {!collapsed ? <span className="truncate">设置</span> : null}
        </button>

        <div
          title={daemonTitle}
          className={`flex items-center pt-1 pb-0.5 ${
            collapsed ? 'justify-center px-0' : 'gap-1.5 px-2'
          }`}
        >
          <span
            aria-hidden="true"
            className={`h-1.5 w-1.5 shrink-0 rounded-full ${
              daemonConnected ? 'bg-[var(--status-success)]' : 'bg-[var(--status-danger)]'
            }`}
          />
          {!collapsed ? (
            <span className="truncate font-mono text-[11px] leading-4 text-[var(--text-muted)] tabular-nums">
              {`守护 127.0.0.1:${internalPort}`}
            </span>
          ) : null}
        </div>
      </div>
    </aside>
  );
}
