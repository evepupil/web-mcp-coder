import type { ButtonHTMLAttributes, ReactNode } from 'react';

export type ButtonVariant = 'primary' | 'secondary' | 'danger' | 'ghost';
export type ButtonSize = 'sm' | 'md';

export interface ButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
  readonly variant?: ButtonVariant | undefined;
  readonly size?: ButtonSize | undefined;
  readonly loading?: boolean | undefined;
  readonly icon?: ReactNode | undefined;
  readonly children?: ReactNode | undefined;
}

const SIZE_CLASSES: Record<ButtonSize, string> = {
  sm: 'h-7 px-2.5 text-[12px] leading-[18px]',
  md: 'h-8 px-3 text-[13px] leading-[20px]',
};

const VARIANT_CLASSES: Record<ButtonVariant, string> = {
  primary:
    'bg-[var(--accent-primary)] text-white border border-transparent hover:bg-[var(--accent-primary-hover)] active:bg-[var(--accent-primary-active)] active:scale-[0.99] disabled:opacity-45 disabled:hover:bg-[var(--accent-primary)]',
  secondary:
    'bg-[var(--bg-surface)] text-[var(--text-secondary)] border border-[var(--border-default)] hover:bg-[var(--bg-hover)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] active:bg-[var(--bg-active)] disabled:bg-[var(--bg-subtle)] disabled:text-[var(--text-faint)] disabled:border-[var(--border-default)]',
  danger:
    'bg-[var(--status-danger)] text-white border border-transparent hover:bg-[var(--status-danger-hover)] active:scale-[0.99] disabled:opacity-45 disabled:hover:bg-[var(--status-danger)]',
  ghost:
    'bg-transparent text-[var(--text-secondary)] border border-transparent hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:bg-[var(--bg-active)] disabled:opacity-45 disabled:hover:bg-transparent',
};

function SpinnerIcon() {
  return (
    <svg className="w-3 h-3 shrink-0 wmc-spin" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="8" cy="8" r="6" stroke="currentColor" strokeOpacity="0.25" strokeWidth="2" />
      <path d="M14 8a6 6 0 0 0-6-6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

export function Button({
  variant = 'secondary',
  size = 'sm',
  loading = false,
  icon,
  disabled = false,
  type = 'button',
  className = '',
  children,
  ...rest
}: ButtonProps) {
  const isDisabled = disabled || loading;
  const leadingElement = loading ? (
    <SpinnerIcon />
  ) : icon !== undefined ? (
    <span className="inline-flex shrink-0">{icon}</span>
  ) : null;

  return (
    <button
      type={type}
      disabled={isDisabled}
      aria-busy={loading || undefined}
      className={`inline-flex items-center justify-center gap-1.5 rounded-[var(--radius-sm)] font-medium whitespace-nowrap select-none transition-[background-color,border-color,color,transform,opacity] duration-[var(--duration-fast)] ease-[var(--ease-standard)] disabled:cursor-not-allowed ${SIZE_CLASSES[size]} ${VARIANT_CLASSES[variant]} ${className}`.trim()}
      {...rest}
    >
      {leadingElement}
      {children !== undefined && children !== null ? <span>{children}</span> : null}
    </button>
  );
}
