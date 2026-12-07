import type { TunnelRuntimeStatus } from '@wmc/shared';
import { Moon, RefreshCw, Sun } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { NavPageId } from '../../api/types';
import { PAGE_BREADCRUMBS, describeTunnelStatus } from './nav-config';

export interface TopBarProps {
  readonly activePage: NavPageId;
  readonly tunnelStatus: TunnelRuntimeStatus | null;
  readonly theme: 'light' | 'dark';
  readonly onNavigate: (page: NavPageId) => void;
  readonly onRefresh: () => void;
  readonly onToggleTheme: () => void;
}

const CAPSULE_CLASSES: Record<'success' | 'warning' | 'danger' | 'neutral', string> = {
  success:
    'bg-[var(--accent-primary-soft)] border-[var(--accent-primary)]/25 text-[var(--status-success)]',
  warning:
    'bg-[var(--status-warning-soft)] border-[var(--status-warning)]/25 text-[var(--status-warning)]',
  danger:
    'bg-[var(--status-danger-soft)] border-[var(--status-danger)]/25 text-[var(--status-danger)]',
  neutral:
    'bg-[var(--bg-surface)] border-[var(--border-default)] text-[var(--text-muted)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]',
};

const CAPSULE_DOT_CLASSES: Record<'success' | 'warning' | 'danger' | 'neutral', string> = {
  success: 'bg-[var(--status-success)]',
  warning: 'bg-[var(--status-warning)]',
  danger: 'bg-[var(--status-danger)]',
  neutral: 'bg-[var(--text-faint)]',
};

export function TopBar({
  activePage,
  tunnelStatus,
  theme,
  onNavigate,
  onRefresh,
  onToggleTheme,
}: TopBarProps) {
  const [spinning, setSpinning] = useState(false);
  const spinTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (spinTimerRef.current !== null) {
        window.clearTimeout(spinTimerRef.current);
      }
    };
  }, []);

  const breadcrumb = PAGE_BREADCRUMBS[activePage];
  const tunnelDisplay = describeTunnelStatus(tunnelStatus);

  const handleRefresh = (): void => {
    setSpinning(true);
    if (spinTimerRef.current !== null) {
      window.clearTimeout(spinTimerRef.current);
    }
    spinTimerRef.current = window.setTimeout(() => {
      setSpinning(false);
      spinTimerRef.current = null;
    }, 380);
    onRefresh();
  };

  return (
    <header className="flex h-[44px] shrink-0 items-center justify-between gap-3 bg-[var(--bg-canvas)] px-5">
      <nav aria-label="当前位置" className="flex min-w-0 items-center text-[13px] leading-5">
        {breadcrumb.group !== null ? (
          <>
            <span className="truncate text-[var(--text-muted)]">{breadcrumb.group}</span>
            <span aria-hidden="true" className="mx-1.5 text-[var(--text-faint)]">
              /
            </span>
          </>
        ) : null}
        <span className="truncate font-semibold text-[var(--text-primary)]">
          {breadcrumb.label}
        </span>
      </nav>

      <div className="flex shrink-0 items-center gap-1.5">
        <button
          type="button"
          onClick={() => onNavigate('tunnel')}
          title="查看隧道与接入状态"
          className={`inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-[12px] leading-[18px] font-medium transition-colors duration-[var(--duration-fast)] ${CAPSULE_CLASSES[tunnelDisplay.tone]}`}
        >
          <span
            aria-hidden="true"
            className={`h-1.5 w-1.5 shrink-0 rounded-full ${CAPSULE_DOT_CLASSES[tunnelDisplay.tone]} ${tunnelDisplay.pulse ? 'wmc-pulse-dot' : ''}`.trim()}
          />
          <span>{tunnelDisplay.capsuleLabel}</span>
        </button>

        <button
          type="button"
          onClick={handleRefresh}
          aria-label="刷新数据"
          title="刷新数据"
          className="inline-flex h-7 w-7 items-center justify-center rounded-[var(--radius-sm)] text-[var(--text-muted)] transition-colors duration-[var(--duration-fast)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:bg-[var(--bg-active)]"
        >
          <RefreshCw size={14} aria-hidden="true" className={spinning ? 'wmc-spin-once' : ''} />
        </button>

        <button
          type="button"
          onClick={onToggleTheme}
          aria-label={theme === 'light' ? '切换深色主题' : '切换浅色主题'}
          title={theme === 'light' ? '切换深色主题' : '切换浅色主题'}
          className="inline-flex h-7 w-7 items-center justify-center rounded-[var(--radius-sm)] text-[var(--text-muted)] transition-colors duration-[var(--duration-fast)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:bg-[var(--bg-active)]"
        >
          {theme === 'light' ? (
            <Moon size={14} aria-hidden="true" />
          ) : (
            <Sun size={14} aria-hidden="true" />
          )}
        </button>
      </div>
    </header>
  );
}
