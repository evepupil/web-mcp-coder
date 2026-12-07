import { ChevronDown } from 'lucide-react';

export interface SelectOption {
  readonly value: string;
  readonly label: string;
}

export interface SelectProps {
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly options: readonly SelectOption[];
  readonly disabled?: boolean | undefined;
  readonly ariaLabel?: string | undefined;
  readonly className?: string | undefined;
}

export function Select({
  value,
  onChange,
  options,
  disabled = false,
  ariaLabel,
  className = '',
}: SelectProps) {
  return (
    <div className={`relative inline-flex items-center ${className}`.trim()}>
      <select
        value={value}
        disabled={disabled}
        aria-label={ariaLabel}
        onChange={(event) => onChange(event.target.value)}
        style={{
          appearance: 'none',
          WebkitAppearance: 'none',
          MozAppearance: 'none',
          backgroundImage: 'none',
        }}
        className="wmc-select h-7 w-full appearance-none rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-surface)] pl-2.5 pr-7 text-[12px] leading-[18px] text-[var(--text-secondary)] transition-[border-color,color,background-color] duration-[var(--duration-fast)] ease-[var(--ease-standard)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] focus:border-[var(--accent-indigo)] focus:outline-none disabled:bg-[var(--bg-subtle)] disabled:text-[var(--text-faint)] disabled:cursor-not-allowed"
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
      <ChevronDown
        size={13}
        aria-hidden="true"
        className="pointer-events-none absolute right-2 text-[var(--text-muted)]"
      />
    </div>
  );
}
