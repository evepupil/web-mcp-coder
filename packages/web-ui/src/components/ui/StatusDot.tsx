export type StatusDotTone = 'success' | 'warning' | 'danger' | 'neutral';

export interface StatusDotProps {
  readonly tone: StatusDotTone;
  readonly label: string;
  readonly pulse?: boolean | undefined;
  readonly className?: string | undefined;
}

const DOT_CLASSES: Record<StatusDotTone, string> = {
  success: 'bg-[var(--status-success)]',
  warning: 'bg-[var(--status-warning)]',
  danger: 'bg-[var(--status-danger)]',
  neutral: 'bg-[var(--text-faint)]',
};

const TEXT_CLASSES: Record<StatusDotTone, string> = {
  success: 'text-[var(--status-success)]',
  warning: 'text-[var(--status-warning)]',
  danger: 'text-[var(--status-danger)]',
  neutral: 'text-[var(--text-muted)]',
};

export function StatusDot({ tone, label, pulse = false, className = '' }: StatusDotProps) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 whitespace-nowrap text-[12px] leading-[18px] font-medium ${TEXT_CLASSES[tone]} ${className}`.trim()}
    >
      <span
        aria-hidden="true"
        className={`h-1.5 w-1.5 shrink-0 rounded-full ${DOT_CLASSES[tone]} ${pulse ? 'wmc-pulse-dot' : ''}`.trim()}
      />
      <span>{label}</span>
    </span>
  );
}
