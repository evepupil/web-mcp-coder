import { X } from 'lucide-react';
import {
  type ReactNode,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

export type ToastTone = 'success' | 'error' | 'info';

export interface ToastContextValue {
  readonly showToast: (message: string, tone?: ToastTone) => void;
}

interface ToastItem {
  readonly id: string;
  readonly message: string;
  readonly tone: ToastTone;
}

const MAX_TOASTS = 4;
const DEFAULT_TOAST_DURATION_MS = 3_200;
const ERROR_TOAST_DURATION_MS = 4_800;

const TONE_DOT_CLASS: Record<ToastTone, string> = {
  success: 'bg-[var(--status-success)]',
  error: 'bg-[var(--status-danger)]',
  info: 'bg-[var(--accent-indigo)]',
};

const ToastContext = createContext<ToastContextValue | null>(null);

export interface ToastProviderProps {
  readonly children: ReactNode;
}

export function ToastProvider({ children }: ToastProviderProps) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const seqRef = useRef(0);
  const timersRef = useRef<Map<string, number>>(new Map());

  const dismissToast = useCallback((id: string) => {
    const timer = timersRef.current.get(id);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      timersRef.current.delete(id);
    }
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const showToast = useCallback(
    (message: string, tone: ToastTone = 'info') => {
      const trimmed = message.trim();
      if (trimmed.length === 0) {
        return;
      }

      seqRef.current += 1;
      const id = `toast-${seqRef.current}`;
      const duration = tone === 'error' ? ERROR_TOAST_DURATION_MS : DEFAULT_TOAST_DURATION_MS;

      setToasts((prev) => {
        const next = [...prev, { id, message: trimmed, tone }];
        if (next.length <= MAX_TOASTS) {
          return next;
        }
        const dropped = next.slice(0, next.length - MAX_TOASTS);
        for (const item of dropped) {
          const oldTimer = timersRef.current.get(item.id);
          if (oldTimer !== undefined) {
            window.clearTimeout(oldTimer);
            timersRef.current.delete(item.id);
          }
        }
        return next.slice(-MAX_TOASTS);
      });

      const timer = window.setTimeout(() => {
        dismissToast(id);
      }, duration);
      timersRef.current.set(id, timer);
    },
    [dismissToast],
  );

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      for (const timer of timers.values()) {
        window.clearTimeout(timer);
      }
      timers.clear();
    };
  }, []);

  const value = useMemo<ToastContextValue>(() => ({ showToast }), [showToast]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      {toasts.length > 0 ? (
        <div
          aria-live="polite"
          aria-atomic="false"
          className="pointer-events-none fixed right-5 bottom-5 z-[60] flex max-w-[360px] flex-col gap-2"
        >
          {toasts.map((item) => (
            <div
              key={item.id}
              role={item.tone === 'error' ? 'alert' : 'status'}
              className="wmc-toast-enter pointer-events-auto flex items-start gap-2.5 rounded-[var(--radius-md)] border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 py-2.5 shadow-[var(--shadow-popover)]"
            >
              <span
                aria-hidden="true"
                className={`mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full ${TONE_DOT_CLASS[item.tone]}`}
              />
              <span className="min-w-0 flex-1 break-words text-[12px] leading-[18px] text-[var(--text-primary)]">
                {item.message}
              </span>
              <button
                type="button"
                onClick={() => dismissToast(item.id)}
                aria-label="关闭通知"
                className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-[var(--radius-xs)] text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <X size={12} aria-hidden="true" />
              </button>
            </div>
          ))}
        </div>
      ) : null}
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (ctx === null) {
    throw new Error('useToast 必须在 ToastProvider 内部调用');
  }
  return ctx;
}
