import type { PublicAuthConfig } from '@wmc/shared';
import { Eye, EyeOff, RotateCw } from 'lucide-react';
import { useState } from 'react';
import type { AuthInfoResponse } from '../../api';
import { Button, CopyButton, Switch } from '../../components/ui';
import { maskSecret } from '../shared/format';

export interface PublicAuthCardProps {
  readonly authInfo: AuthInfoResponse;
  readonly updatingField: string | null;
  readonly rotating: boolean;
  readonly onUpdateAuth: (patch: Partial<PublicAuthConfig>, fieldKey: string) => void;
  readonly onRotateSecrets: () => void;
}

export function PublicAuthCard({
  authInfo,
  updatingField,
  rotating,
  onUpdateAuth,
  onRotateSecrets,
}: PublicAuthCardProps) {
  const [showBearer, setShowBearer] = useState(false);
  const [showPasscode, setShowPasscode] = useState(false);
  const [confirmRotate, setConfirmRotate] = useState(false);

  const { publicAuth, endpoints } = authInfo;

  return (
    <section className="wmc-card overflow-hidden" aria-label="官方远程 MCP 鉴权">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-4 py-2.5">
        <span className="text-[13px] font-semibold text-[var(--text-primary)]">
          官方远程 MCP 鉴权
        </span>

        {confirmRotate ? (
          <div className="flex items-center gap-1.5">
            <Button
              variant="danger"
              size="sm"
              loading={rotating}
              onClick={() => {
                setConfirmRotate(false);
                onRotateSecrets();
              }}
            >
              确认轮换
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={rotating}
              onClick={() => setConfirmRotate(false)}
            >
              取消
            </Button>
          </div>
        ) : (
          <Button
            variant="secondary"
            size="sm"
            loading={rotating}
            icon={<RotateCw size={12} aria-hidden="true" />}
            onClick={() => setConfirmRotate(true)}
          >
            轮换全部密钥
          </Button>
        )}
      </div>

      <div className="flex flex-col gap-3.5 p-4">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
          <div className="flex items-center gap-2.5 text-[12px] text-[var(--text-secondary)]">
            <span>要求公网鉴权</span>
            <Switch
              checked={publicAuth.requireAuth}
              loading={updatingField === 'requireAuth'}
              onChange={(checked) => onUpdateAuth({ requireAuth: checked }, 'requireAuth')}
              ariaLabel="要求公网鉴权"
            />
          </div>
          <div className="flex items-center gap-2.5 text-[12px] text-[var(--text-secondary)]">
            <span>启用 OAuth 2.1</span>
            <Switch
              checked={publicAuth.oauthEnabled}
              loading={updatingField === 'oauthEnabled'}
              onChange={(checked) => onUpdateAuth({ oauthEnabled: checked }, 'oauthEnabled')}
              ariaLabel="启用 OAuth 2.1"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
          <div className="rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-medium text-[var(--text-muted)]">
                Streamable HTTP 地址
              </span>
              {endpoints.mcpUrl !== null ? (
                <CopyButton text={endpoints.mcpUrl} title="复制 /mcp 地址" />
              ) : null}
            </div>
            <div
              className="mt-1 truncate font-mono text-[12px] text-[var(--text-primary)]"
              title={endpoints.mcpUrl ?? endpoints.localMcpUrl}
            >
              {endpoints.mcpUrl ?? endpoints.localMcpUrl}
            </div>
          </div>

          <div className="rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-medium text-[var(--text-muted)]">
                专属密钥地址 (/mcp/&lt;secret&gt;)
              </span>
              {endpoints.secretMcpUrl !== null ? (
                <CopyButton text={endpoints.secretMcpUrl} title="复制密钥地址" />
              ) : null}
            </div>
            <div
              className="mt-1 truncate font-mono text-[12px] text-[var(--text-primary)]"
              title={endpoints.secretMcpUrl ?? ''}
            >
              {endpoints.secretMcpUrl ?? '隧道启动后生成'}
            </div>
          </div>

          <div className="rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-medium text-[var(--text-muted)]">Bearer Token</span>
              <div className="flex items-center gap-0.5">
                <button
                  type="button"
                  onClick={() => setShowBearer((prev) => !prev)}
                  aria-label={showBearer ? '隐藏 Bearer Token' : '显示 Bearer Token'}
                  title={showBearer ? '隐藏' : '显示'}
                  className="inline-flex h-6 w-6 items-center justify-center rounded-[var(--radius-xs)] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  {showBearer ? (
                    <EyeOff size={13} aria-hidden="true" />
                  ) : (
                    <Eye size={13} aria-hidden="true" />
                  )}
                </button>
                {publicAuth.bearerToken.length > 0 ? (
                  <CopyButton text={publicAuth.bearerToken} title="复制 Bearer Token" />
                ) : null}
              </div>
            </div>
            <div
              className="mt-1 truncate font-mono text-[12px] text-[var(--text-primary)]"
              title={showBearer ? publicAuth.bearerToken : undefined}
            >
              {showBearer ? publicAuth.bearerToken || '未配置' : maskSecret(publicAuth.bearerToken)}
            </div>
          </div>

          <div className="rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-medium text-[var(--text-muted)]">
                OAuth 2.1 授权口令
              </span>
              <div className="flex items-center gap-0.5">
                <button
                  type="button"
                  onClick={() => setShowPasscode((prev) => !prev)}
                  aria-label={showPasscode ? '隐藏 OAuth 口令' : '显示 OAuth 口令'}
                  title={showPasscode ? '隐藏' : '显示'}
                  className="inline-flex h-6 w-6 items-center justify-center rounded-[var(--radius-xs)] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  {showPasscode ? (
                    <EyeOff size={13} aria-hidden="true" />
                  ) : (
                    <Eye size={13} aria-hidden="true" />
                  )}
                </button>
                {publicAuth.oauthPasscode.length > 0 ? (
                  <CopyButton text={publicAuth.oauthPasscode} title="复制 OAuth 口令" />
                ) : null}
              </div>
            </div>
            <div
              className="mt-1 truncate font-mono text-[12px] text-[var(--text-primary)]"
              title={showPasscode ? publicAuth.oauthPasscode : undefined}
            >
              {showPasscode
                ? publicAuth.oauthPasscode || '未配置'
                : maskSecret(publicAuth.oauthPasscode)}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
