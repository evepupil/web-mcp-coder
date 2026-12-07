export interface SegmentedOption<T extends string> {
  readonly value: T;
  readonly label: string;
  readonly count?: number | undefined;
}

export interface SegmentedControlProps<T extends string> {
  readonly options: readonly SegmentedOption<T>[];
  readonly value: T;
  readonly onChange: (value: T) => void;
  readonly disabled?: boolean | undefined;
  readonly size?: 'sm' | 'md' | undefined;
  readonly ariaLabel?: string | undefined;
  readonly className?: string | undefined;
}

export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  disabled = false,
  size = 'sm',
  ariaLabel,
  className = '',
}: SegmentedControlProps<T>) {
  const itemHeightClass = size === 'md' ? 'h-7 px-3 text-[12px]' : 'h-6 px-2.5 text-[12px]';

  return (
    <fieldset
      aria-label={ariaLabel}
      disabled={disabled}
      className={`m-0 inline-flex items-center border-0 p-[2px] rounded-[var(--radius-sm)] bg-[var(--bg-subtle)] select-none ${disabled ? 'opacity-50 pointer-events-none' : ''} ${className}`.trim()}
    >
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={active}
            disabled={disabled}
            onClick={() => {
              if (!disabled && option.value !== value) {
                onChange(option.value);
              }
            }}
            className={`inline-flex items-center justify-center gap-1 rounded-[4px] leading-[18px] whitespace-nowrap transition-[background-color,color,box-shadow] duration-[var(--duration-fast)] ease-[var(--ease-standard)] ${itemHeightClass} ${
              active
                ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] font-medium shadow-[var(--shadow-xs)]'
                : 'bg-transparent text-[var(--text-muted)] font-normal hover:text-[var(--text-primary)]'
            }`}
          >
            <span>{option.label}</span>
            {option.count !== undefined ? (
              <span
                className={`text-[11px] tabular-nums ${active ? 'text-[var(--text-muted)]' : 'text-[var(--text-faint)]'}`}
              >
                {option.count}
              </span>
            ) : null}
          </button>
        );
      })}
    </fieldset>
  );
}
