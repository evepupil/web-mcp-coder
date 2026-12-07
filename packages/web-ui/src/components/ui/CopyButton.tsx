import { Check, Copy } from 'lucide-react';
import { type MouseEvent, useCallback, useEffect, useRef, useState } from 'react';

const COPIED_RESET_MS = 1_200;

export interface CopyButtonProps {
  readonly text: string;
  readonly label?: string | undefined;
  readonly title?: string | undefined;
  readonly className?: string | undefined;
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard !== undefined) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // 回退至隐藏文本域复制，兼容受限浏览器上下文
    }
  }

  if (typeof document === 'undefined') {
    return false;
  }

  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  textarea.style.pointerEvents = 'none';
  document.body.appendChild(textarea);
  textarea.select();

  let copied = false;
  try {
    copied = document.execCommand('copy');
  } catch {
    copied = false;
  } finally {
    document.body.removeChild(textarea);
  }
  return copied;
}

export function CopyButton({ text, label, title, className = '' }: CopyButtonProps) {
  const [copied, setCopied] = useState(false);
  const resetTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (resetTimerRef.current !== null) {
        window.clearTimeout(resetTimerRef.current);
      }
    };
  }, []);

  const handleClick = useCallback(
    async (event: MouseEvent<HTMLButtonElement>) => {
      event.stopPropagation();
      const ok = await copyTextToClipboard(text);
      if (!ok) {
        return;
      }

      setCopied(true);
      if (resetTimerRef.current !== null) {
        window.clearTimeout(resetTimerRef.current);
      }
      resetTimerRef.current = window.setTimeout(() => {
        setCopied(false);
        resetTimerRef.current = null;
      }, COPIED_RESET_MS);
    },
    [text],
  );

  const tooltip = copied ? '已复制' : (title ?? (label !== undefined ? label : '复制'));

  if (label !== undefined && label.length > 0) {
    return (
      <button
        type="button"
        onClick={(event) => {
          void handleClick(event);
        }}
        title={tooltip}
        aria-label={tooltip}
        className={`inline-flex h-7 items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[12px] leading-[18px] font-medium text-[var(--text-secondary)] whitespace-nowrap transition-[background-color,border-color,color] duration-[var(--duration-fast)] ease-[var(--ease-standard)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:bg-[var(--bg-active)] ${className}`.trim()}
      >
        {copied ? (
          <Check size={13} aria-hidden="true" className="shrink-0 text-[var(--status-success)]" />
        ) : (
          <Copy size={13} aria-hidden="true" className="shrink-0 text-[var(--text-muted)]" />
        )}
        <span>{copied ? '已复制' : label}</span>
      </button>
    );
  }

  return (
    <button
      type="button"
      onClick={(event) => {
        void handleClick(event);
      }}
      title={tooltip}
      aria-label={tooltip}
      className={`inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-[var(--radius-xs)] text-[var(--text-muted)] transition-[background-color,color] duration-[var(--duration-fast)] ease-[var(--ease-standard)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:bg-[var(--bg-active)] ${className}`.trim()}
    >
      {copied ? (
        <Check size={13} aria-hidden="true" className="text-[var(--status-success)]" />
      ) : (
        <Copy size={13} aria-hidden="true" />
      )}
    </button>
  );
}
