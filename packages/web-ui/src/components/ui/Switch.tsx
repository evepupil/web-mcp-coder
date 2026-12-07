export interface SwitchProps {
  readonly checked: boolean;
  readonly onChange: (checked: boolean) => void;
  readonly disabled?: boolean | undefined;
  readonly loading?: boolean | undefined;
  readonly tone?: 'primary' | 'warning' | undefined;
  readonly ariaLabel: string;
  readonly className?: string | undefined;
}

export function Switch({
  checked,
  onChange,
  disabled = false,
  loading = false,
  tone = 'primary',
  ariaLabel,
  className = '',
}: SwitchProps) {
  const isDisabled = disabled || loading;
  const activeTrackClass =
    tone === 'warning' ? 'bg-[var(--status-warning)]' : 'bg-[var(--accent-primary)]';

  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      aria-busy={loading || undefined}
      disabled={isDisabled}
      onClick={() => {
        if (!isDisabled) {
          onChange(!checked);
        }
      }}
      className={`group relative inline-flex h-[18px] w-8 shrink-0 items-center rounded-full transition-[background-color,filter,opacity] duration-[var(--duration-fast)] ease-[var(--ease-standard)] hover:brightness-[0.96] disabled:opacity-40 disabled:cursor-not-allowed ${
        checked ? activeTrackClass : 'bg-[var(--switch-off-bg)]'
      } ${className}`.trim()}
    >
      <span
        className={`inline-flex h-[14px] w-[14px] items-center justify-center rounded-full bg-white shadow-[0_1px_2px_rgba(0,0,0,0.16)] transition-[transform,width] duration-[var(--duration-fast)] ease-[var(--ease-standard)] ${
          checked ? 'translate-x-[16px]' : 'translate-x-[2px]'
        } ${!isDisabled ? 'group-active:w-[16px]' : ''}`}
      >
        {loading ? (
          <svg
            className="h-2.5 w-2.5 text-[var(--text-muted)] wmc-spin"
            viewBox="0 0 16 16"
            fill="none"
            aria-hidden="true"
          >
            <circle
              cx="8"
              cy="8"
              r="5.5"
              stroke="currentColor"
              strokeOpacity="0.2"
              strokeWidth="2"
            />
            <path
              d="M13.5 8A5.5 5.5 0 0 0 8 2.5"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
            />
          </svg>
        ) : null}
      </span>
    </button>
  );
}
