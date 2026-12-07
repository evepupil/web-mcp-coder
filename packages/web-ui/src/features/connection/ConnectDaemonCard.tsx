import { DEFAULT_BIND_HOST, DEFAULT_INTERNAL_PORT } from '@wmc/shared';
import { Eye, EyeOff, Link2, Moon, Sun } from 'lucide-react';
import { type FormEvent, useCallback, useId, useState } from 'react';
import {
  type DaemonConnectionConfig,
  type ThemeMode,
  WebUiApiClient,
  saveManualDaemonConnection,
} from '../../api';
import { Button, Input } from '../../components/ui';
import { extractErrorMessage } from '../shared/format';

export interface ConnectDaemonCardProps {
  readonly theme: ThemeMode;
  readonly onToggleTheme: () => void;
  readonly onConnected: (config: DaemonConnectionConfig) => void;
  readonly initialError?: string | null | undefined;
}

function getDefaultConnectionUrl(): string {
  if (typeof window !== 'undefined' && window.location.origin.startsWith('http')) {
    return window.location.origin;
  }
  return `http://${DEFAULT_BIND_HOST}:${DEFAULT_INTERNAL_PORT}`;
}

export function ConnectDaemonCard({
  theme,
  onToggleTheme,
  onConnected,
  initialError = null,
}: ConnectDaemonCardProps) {
  const baseUrlId = useId();
  const tokenId = useId();

  const [baseUrl, setBaseUrl] = useState<string>(getDefaultConnectionUrl);
  const [token, setToken] = useState<string>('');
  const [showToken, setShowToken] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState<string | null>(initialError);

  const handleSubmit = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      const trimmedUrl = baseUrl.trim();
      const trimmedToken = token.trim();
      if (trimmedUrl.length === 0) {
        setError('请填写守护进程控制面地址');
        return;
      }
      if (trimmedToken.length === 0) {
        setError('请填写本机 daemon.token');
        return;
      }

      setConnecting(true);
      setError(null);
      try {
        const candidate = saveManualDaemonConnection(trimmedUrl, trimmedToken);
        const client = new WebUiApiClient(candidate);
        await client.getHealth();
        await client.listProjects();
        onConnected(candidate);
      } catch (err) {
        setError(extractErrorMessage(err, '连接守护进程失败，请确认地址与 Token 正确'));
      } finally {
        setConnecting(false);
      }
    },
    [baseUrl, token, onConnected],
  );

  return (
    <div className="flex min-h-full w-full flex-col items-center justify-center bg-[var(--bg-canvas)] px-4 py-10">
      <div className="fixed top-3 right-4">
        <button
          type="button"
          onClick={onToggleTheme}
          aria-label={theme === 'light' ? '切换深色主题' : '切换浅色主题'}
          className="inline-flex h-7 w-7 items-center justify-center rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-muted)] transition-colors hover:text-[var(--text-primary)]"
        >
          {theme === 'light' ? (
            <Moon size={14} aria-hidden="true" />
          ) : (
            <Sun size={14} aria-hidden="true" />
          )}
        </button>
      </div>

      <section
        aria-label="连接本机守护进程"
        className="wmc-card w-full max-w-[400px] overflow-hidden"
      >
        <div className="flex items-center gap-2 border-b border-[var(--border-subtle)] px-5 py-3.5">
          <Link2 size={15} aria-hidden="true" className="text-[var(--accent-primary)]" />
          <h1 className="m-0 text-[14px] leading-[20px] font-semibold text-[var(--text-primary)]">
            连接本机守护进程
          </h1>
        </div>

        <form
          onSubmit={(event) => {
            void handleSubmit(event);
          }}
          className="flex flex-col gap-3.5 p-5"
        >
          {error !== null && error.length > 0 ? (
            <div
              role="alert"
              className="rounded-[var(--radius-sm)] border border-[var(--status-danger)] bg-[var(--status-danger-soft)] px-3 py-2 text-[12px] leading-[18px] text-[var(--status-danger)] break-words"
            >
              {error}
            </div>
          ) : null}

          <div className="flex flex-col gap-1">
            <label
              htmlFor={baseUrlId}
              className="text-[12px] font-medium text-[var(--text-secondary)]"
            >
              控制面地址
            </label>
            <Input
              id={baseUrlId}
              size="md"
              value={baseUrl}
              onChange={(event) => setBaseUrl(event.target.value)}
              placeholder={`http://${DEFAULT_BIND_HOST}:${DEFAULT_INTERNAL_PORT}`}
              className="font-mono"
            />
          </div>

          <div className="flex flex-col gap-1">
            <label
              htmlFor={tokenId}
              className="text-[12px] font-medium text-[var(--text-secondary)]"
            >
              daemon.token
            </label>
            <div className="flex items-center gap-1.5">
              <Input
                id={tokenId}
                size="md"
                type={showToken ? 'text' : 'password'}
                value={token}
                onChange={(event) => setToken(event.target.value)}
                placeholder="~/.web-mcp-coder/daemon.token"
                wrapperClassName="flex-1"
                className="font-mono"
              />
              <Button
                variant="secondary"
                size="md"
                aria-label={showToken ? '隐藏 Token' : '显示 Token'}
                onClick={() => setShowToken((prev) => !prev)}
                icon={
                  showToken ? (
                    <EyeOff size={14} aria-hidden="true" />
                  ) : (
                    <Eye size={14} aria-hidden="true" />
                  )
                }
              />
            </div>
          </div>

          <Button
            variant="primary"
            size="md"
            type="submit"
            loading={connecting}
            className="mt-1 w-full"
          >
            连接工作台
          </Button>
        </form>
      </section>
    </div>
  );
}
