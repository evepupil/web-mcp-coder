import { X } from 'lucide-react';
import { type ReactNode, useEffect, useId } from 'react';
import { createPortal } from 'react-dom';

export interface DrawerProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly title: string;
  readonly subtitle?: string | undefined;
  readonly headerExtra?: ReactNode | undefined;
  readonly children: ReactNode;
}

export function Drawer({ open, onClose, title, subtitle, headerExtra, children }: DrawerProps) {
  const titleId = useId();

  useEffect(() => {
    if (!open) {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', handleKeyDown);

    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [open, onClose]);

  if (!open || typeof document === 'undefined') {
    return null;
  }

  return createPortal(
    <div className="fixed inset-0 z-50 flex justify-end">
      <button
        type="button"
        tabIndex={-1}
        aria-label="关闭抽屉"
        onClick={onClose}
        className="fixed inset-0 border-0 bg-[var(--backdrop-overlay)] p-0"
      />
      <dialog
        open
        aria-modal="true"
        aria-labelledby={titleId}
        className="wmc-drawer-enter relative z-10 m-0 flex h-full w-[520px] max-w-[85vw] flex-col border-0 border-l border-[var(--border-default)] bg-[var(--bg-surface)] p-0 text-inherit shadow-[var(--shadow-drawer)]"
      >
        <header className="flex items-start justify-between gap-3 border-b border-[var(--border-subtle)] px-5 py-3.5">
          <div className="min-w-0 flex-1">
            <h2
              id={titleId}
              className="m-0 truncate text-[15px] leading-[22px] font-semibold text-[var(--text-primary)]"
              title={title}
            >
              {title}
            </h2>
            {subtitle !== undefined && subtitle.length > 0 ? (
              <p
                className="m-0 mt-0.5 truncate font-mono text-[12px] leading-[18px] text-[var(--text-muted)]"
                title={subtitle}
              >
                {subtitle}
              </p>
            ) : null}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {headerExtra !== undefined ? headerExtra : null}
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭"
              title="关闭 (Esc)"
              className="inline-flex h-7 w-7 items-center justify-center rounded-[var(--radius-sm)] text-[var(--text-muted)] transition-colors duration-[var(--duration-fast)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <X size={15} aria-hidden="true" />
            </button>
          </div>
        </header>
        <div className="flex-1 overflow-y-auto px-5 py-4">{children}</div>
      </dialog>
    </div>,
    document.body,
  );
}
