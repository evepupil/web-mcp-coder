export interface SkeletonBlockProps {
  readonly className?: string | undefined;
}

export function SkeletonBlock({ className = '' }: SkeletonBlockProps) {
  return (
    <div
      aria-hidden="true"
      className={`wmc-skeleton rounded-[var(--radius-xs)] ${className}`.trim()}
    />
  );
}

export interface TableSkeletonProps {
  readonly rows?: number | undefined;
  readonly cols?: number | undefined;
  readonly className?: string | undefined;
}

const COLUMN_WIDTHS = ['w-20', 'w-28', 'w-32', 'w-44', 'w-16', 'w-20'] as const;

export function TableSkeleton({ rows = 6, cols = 5, className = '' }: TableSkeletonProps) {
  const rowIds = Array.from({ length: Math.max(1, rows) }, (_, n) => `skeleton-row-${n + 1}`);
  const colIds = Array.from({ length: Math.max(1, cols) }, (_, n) => ({
    id: `skeleton-col-${n + 1}`,
    widthClass: COLUMN_WIDTHS[n % COLUMN_WIDTHS.length] ?? 'w-24',
  }));

  return (
    <div aria-hidden="true" className={`wmc-card overflow-hidden ${className}`.trim()}>
      <div className="flex items-center gap-4 border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)]/55 px-4 py-2.5">
        {colIds.map((col) => (
          <SkeletonBlock key={col.id} className={`h-3 ${col.widthClass}`} />
        ))}
      </div>
      <div className="divide-y divide-[var(--border-subtle)]">
        {rowIds.map((rowId) => (
          <div key={rowId} className="flex h-[38px] items-center gap-4 px-4">
            {colIds.map((col) => (
              <SkeletonBlock key={`${rowId}-${col.id}`} className={`h-3.5 ${col.widthClass}`} />
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
