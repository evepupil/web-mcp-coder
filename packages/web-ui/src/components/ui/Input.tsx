import type { InputHTMLAttributes } from 'react';

export interface InputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'size'> {
  readonly error?: string | undefined;
  readonly size?: 'sm' | 'md' | undefined;
  readonly loading?: boolean | undefined;
  readonly wrapperClassName?: string | undefined;
}

export function Input({
  error,
  size = 'sm',
  loading = false,
  wrapperClassName = '',
  className = '',
  disabled = false,
  ...rest
}: InputProps) {
  const heightClass = size === 'md' ? 'h-8 text-[13px]' : 'h-7 text-[12px]';
  const hasError = error !== undefined && error.length > 0;
  const borderClass = hasError
    ? 'border-[var(--status-danger)] focus:border-[var(--status-danger)] focus:ring-[var(--status-danger)]/15'
    : 'border-[var(--border-default)] hover:border-[var(--border-strong)] focus:border-[var(--accent-indigo)] focus:ring-[var(--accent-indigo)]/15';

  return (
    <div className={`flex flex-col min-w-0 ${wrapperClassName}`.trim()}>
      <div className="relative flex items-center">
        <input
          disabled={disabled}
          aria-invalid={hasError || undefined}
          className={`w-full rounded-[var(--radius-sm)] border bg-[var(--bg-surface)] px-2.5 text-[var(--text-primary)] placeholder:text-[var(--text-faint)] transition-[border-color,box-shadow,background-color] duration-[var(--duration-fast)] ease-[var(--ease-standard)] focus:outline-none focus:ring-2 disabled:bg-[var(--bg-subtle)] disabled:text-[var(--text-faint)] disabled:cursor-not-allowed ${heightClass} ${borderClass} ${loading ? 'pr-7' : ''} ${className}`.trim()}
          {...rest}
        />
        {loading ? (
          <svg
            className="pointer-events-none absolute right-2 h-3 w-3 text-[var(--text-muted)] wmc-spin"
            viewBox="0 0 16 16"
            fill="none"
            aria-hidden="true"
          >
            <circle cx="8" cy="8" r="6" stroke="currentColor" strokeOpacity="0.2" strokeWidth="2" />
            <path
              d="M14 8a6 6 0 0 0-6-6"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
            />
          </svg>
        ) : null}
      </div>
      {hasError ? (
        <span
          role="alert"
          className="mt-1 text-[11px] leading-4 text-[var(--status-danger)] truncate"
        >
          {error}
        </span>
      ) : null}
    </div>
  );
}
