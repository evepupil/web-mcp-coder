import type { CSSProperties } from 'react';

export type KpiAccent = 'default' | 'emerald' | 'warning' | 'danger';

export interface KpiItem {
  readonly label: string;
  readonly value: string | number;
  readonly subtext?: string | undefined;
  readonly accent?: KpiAccent | undefined;
  readonly progressPercent?: number | undefined;
}

export interface KpiStripProps {
  readonly items: readonly KpiItem[];
  readonly className?: string | undefined;
}

const ACCENT_TEXT_CLASS: Record<KpiAccent, string> = {
  default: 'text-[var(--text-primary)]',
  emerald: 'text-[var(--accent-primary)]',
  warning: 'text-[var(--status-warning)]',
  danger: 'text-[var(--status-danger)]',
};

function clampPercent(value: number): number {
  if (Number.isNaN(value)) {
    return 0;
  }
  return Math.max(0, Math.min(100, value));
}

type KpiGridStyle = CSSProperties & Record<'--kpi-cols', string>;

export function KpiStrip({ items, className = '' }: KpiStripProps) {
  if (items.length === 0) {
    return null;
  }

  const gridStyle: KpiGridStyle = {
    '--kpi-cols': String(items.length),
  };

  return (
    <section className={`wmc-card overflow-hidden ${className}`.trim()} aria-label="核心指标">
      {/* 使用负外边距裁剪最右与最底 1px 细线，保证单行竖分与窄屏折行均无双线 */}
      <div className="wmc-kpi-grid -mr-px -mb-px" style={gridStyle}>
        {items.map((item) => {
          const accent = item.accent ?? 'default';
          const progress =
            item.progressPercent !== undefined ? clampPercent(item.progressPercent) : null;

          return (
            <div
              key={item.label}
              className="min-w-0 border-r border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3.5"
            >
              <div
                className="text-[11px] leading-[16px] font-medium text-[var(--text-muted)] truncate"
                title={item.label}
              >
                {item.label}
              </div>
              <div
                className={`mt-1 text-[22px] leading-[28px] font-semibold tracking-[-0.02em] tabular-nums truncate ${ACCENT_TEXT_CLASS[accent]}`}
                title={String(item.value)}
              >
                {item.value}
              </div>
              {progress !== null ? (
                <div className="mt-2 h-1 w-full overflow-hidden rounded-full bg-[var(--bg-subtle)]">
                  <div
                    className="h-full rounded-full bg-[var(--accent-primary)] transition-[width] duration-[var(--duration-fast)] ease-[var(--ease-standard)]"
                    style={{ width: `${progress}%` }}
                  />
                </div>
              ) : null}
              {item.subtext !== undefined && item.subtext.length > 0 ? (
                <div
                  className="mt-1 text-[11px] leading-[16px] text-[var(--text-muted)] tabular-nums truncate"
                  title={item.subtext}
                >
                  {item.subtext}
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
    </section>
  );
}
