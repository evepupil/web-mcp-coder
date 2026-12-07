import type { ReactNode } from 'react';

export interface EmptyStateProps {
  readonly icon?: ReactNode | undefined;
  readonly message: string;
  readonly action?: ReactNode | undefined;
  readonly className?: string | undefined;
}

export function EmptyState({ icon, message, action, className = '' }: EmptyStateProps) {
  return (
    <div
      className={`flex min-h-[180px] flex-col items-center justify-center gap-2.5 px-6 py-8 text-center ${className}`.trim()}
    >
      {icon !== undefined ? (
        <div aria-hidden="true" className="text-[var(--text-faint)]">
          {icon}
        </div>
      ) : null}
      <p className="m-0 text-[13px] leading-[20px] text-[var(--text-muted)]">{message}</p>
      {action !== undefined ? <div className="mt-1">{action}</div> : null}
    </div>
  );
}
