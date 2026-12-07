import type { TunnelMode, TunnelState } from '@wmc/shared';
import { Eye, EyeOff, Play, Square } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import type { TunnelInfoResponse } from '../../api';
import {
  Button,
  CopyButton,
  Input,
  SegmentedControl,
  StatusDot,
  type StatusDotTone,
  Switch,
} from '../../components/ui';
import { formatUptime } from '../shared/format';

export interface TunnelConfigCardProps {
  readonly info: TunnelInfoResponse;
  readonly saving: boolean;
  readonly toggling: boolean;
  readonly actionError: string | null;
  readonly onSave: (patch: {
    readonly mode: TunnelMode;
    readonly namedToken: string;
    readonly publicHostname: string;
    readonly autoStart: boolean;
  }) => void;
  readonly onStart: (mode: TunnelMode) => void;
  readonly onStop: () => void;
}

const MODE_OPTIONS = [
  { value: 'quick', label: '临时域名 (Quick)' },
  { value: 'named', label: '固定域名 (Token)' },
] as const;

export function getTunnelStateMeta(state: TunnelState): {
  readonly label: string;
  readonly tone: StatusDotTone;
  readonly pulse: boolean;
} {
  switch (state) {
    case 'running':
      return { label: '已连接', tone: 'success', pulse: false };
    case 'starting':
      return { label: '启动中', tone: 'warning', pulse: true };
    case 'reconnecting':
      return { label: '重连中', tone: 'warning', pulse: true };
    case 'error':
      return { label: '异常', tone: 'danger', pulse: false };
    case 'stopped':
      return { label: '未启动', tone: 'neutral', pulse: false };
  }
}

export function TunnelConfigCard({
  info,
  saving,
  toggling,
  actionError,
  onSave,
  onStart,
  onStop,
}: TunnelConfigCardProps) {
  const tokenInputId = useId();
  const hostnameInputId = useId();

  const [mode, setMode] = useState<TunnelMode>(info.config.mode);
  const [namedToken, setNamedToken] = useState(info.config.namedToken);
  const [publicHostname, setPublicHostname] = useState(info.config.publicHostname);
  const [autoStart, setAutoStart] = useState(info.config.autoStart);
  const [showToken, setShowToken] = useState(false);

  useEffect(() => {
    setMode(info.config.mode);
    setNamedToken(info.config.namedToken);
    setPublicHostname(info.config.publicHostname);
    setAutoStart(info.config.autoStart);
  }, [info.config.mode, info.config.namedToken, info.config.publicHostname, info.config.autoStart]);

  const isRunningOrStarting =
    info.status.state === 'running' ||
    info.status.state === 'starting' ||
    info.status.state === 'reconnecting';
  const stateMeta = getTunnelStateMeta(info.status.state);
  const displayError = actionError ?? info.status.lastError;

  const isDirty =
    mode !== info.config.mode ||
    namedToken !== info.config.namedToken ||
    publicHostname !== info.config.publicHostname ||
    autoStart !== info.config.autoStart;

  return (
    <section className="wmc-card overflow-hidden" aria-label="Cloudflare Tunnel 配置">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-4 py-2.5">
        <div className="flex items-center gap-3">
          <span className="text-[13px] font-semibold text-[var(--text-primary)]">
            Cloudflare Tunnel
          </span>
          <StatusDot tone={stateMeta.tone} label={stateMeta.label} pulse={stateMeta.pulse} />
          {info.status.state === 'running' && info.status.startedAt !== null ? (
            <span className="font-mono text-[11px] text-[var(--text-muted)] tabular-nums">
              已运行 {formatUptime(info.status.startedAt)}
            </span>
          ) : null}
        </div>

        <div className="flex items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            loading={saving}
            disabled={!isDirty}
            onClick={() =>
              onSave({
                mode,
                namedToken: namedToken.trim(),
                publicHostname: publicHostname.trim(),
                autoStart,
              })
            }
          >
            保存配置
          </Button>
          {isRunningOrStarting ? (
            <Button
              variant="danger"
              size="sm"
              loading={toggling}
              icon={<Square size={12} aria-hidden="true" />}
              onClick={onStop}
            >
              停止隧道
            </Button>
          ) : (
            <Button
              variant="primary"
              size="sm"
              loading={toggling}
              icon={<Play size={12} aria-hidden="true" />}
              onClick={() => onStart(mode)}
            >
              启动隧道
            </Button>
          )}
        </div>
      </div>

      <div className="flex flex-col gap-3.5 p-4">
        {displayError !== null && displayError.length > 0 ? (
          <div
            role="alert"
            className="rounded-[var(--radius-sm)] border border-[var(--status-danger)] bg-[var(--status-danger-soft)] px-3 py-2 text-[12px] leading-[18px] text-[var(--status-danger)] break-words"
          >
            {displayError}
          </div>
        ) : null}

        <div className="flex flex-wrap items-center justify-between gap-3">
          <SegmentedControl
            options={MODE_OPTIONS}
            value={mode}
            onChange={setMode}
            ariaLabel="隧道模式"
          />

          <div className="flex items-center gap-2 text-[12px] text-[var(--text-secondary)]">
            <span>守护启动时自动开启隧道</span>
            <Switch
              checked={autoStart}
              onChange={setAutoStart}
              ariaLabel="守护启动时自动开启隧道"
            />
          </div>
        </div>

        {mode === 'named' ? (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1">
              <label
                htmlFor={tokenInputId}
                className="text-[12px] font-medium text-[var(--text-secondary)]"
              >
                Tunnel Token
              </label>
              <div className="flex items-center gap-1.5">
                <Input
                  id={tokenInputId}
                  size="md"
                  type={showToken ? 'text' : 'password'}
                  value={namedToken}
                  onChange={(event) => setNamedToken(event.target.value)}
                  placeholder="eyJhIjoi..."
                  wrapperClassName="flex-1"
                  className="font-mono"
                />
                <Button
                  variant="secondary"
                  size="md"
                  aria-label={showToken ? '隐藏 Tunnel Token' : '显示 Tunnel Token'}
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

            <div className="flex flex-col gap-1">
              <label
                htmlFor={hostnameInputId}
                className="text-[12px] font-medium text-[var(--text-secondary)]"
              >
                固定域名
              </label>
              <Input
                id={hostnameInputId}
                size="md"
                value={publicHostname}
                onChange={(event) => setPublicHostname(event.target.value)}
                placeholder="https://mcp.example.com"
                className="font-mono"
              />
            </div>
          </div>
        ) : null}

        <div className="rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 py-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-[var(--text-muted)]">
              公网 HTTPS MCP 接入地址
            </span>
            {info.endpoints.mcpUrl !== null ? (
              <CopyButton text={info.endpoints.mcpUrl} label="复制地址" />
            ) : null}
          </div>
          <div
            className={`mt-1 truncate font-mono text-[13px] ${
              info.endpoints.mcpUrl !== null
                ? 'font-medium text-[var(--accent-primary)]'
                : 'text-[var(--text-faint)]'
            }`}
            title={info.endpoints.mcpUrl ?? ''}
          >
            {info.endpoints.mcpUrl ?? '隧道未启动'}
          </div>
          {info.status.cloudflaredPath !== null ? (
            <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-[var(--text-muted)] font-mono">
              <span className="truncate" title={info.status.cloudflaredPath}>
                cloudflared: {info.status.cloudflaredPath}
              </span>
              {info.status.cloudflaredVersion !== null ? (
                <span>{info.status.cloudflaredVersion}</span>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
    </section>
  );
}
