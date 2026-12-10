import type { TunnelMode, TunnelProtocol, TunnelState } from '@wmc/shared';
import { Eye, EyeOff, Play, Square } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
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

export interface TunnelConfigPatchPayload {
  readonly mode: TunnelMode;
  readonly protocol: TunnelProtocol;
  readonly namedToken: string;
  readonly publicHostname: string;
  readonly autoStart: boolean;
}

export interface TunnelConfigCardProps {
  readonly info: TunnelInfoResponse;
  readonly appliedProtocol?: TunnelProtocol | null | undefined;
  readonly saving: boolean;
  readonly toggling: boolean;
  readonly actionError: string | null;
  readonly onSave: (patch: TunnelConfigPatchPayload) => void;
  readonly onStart: (mode: TunnelMode, pendingPatch?: TunnelConfigPatchPayload) => void;
  readonly onStop: () => void;
}

const MODE_OPTIONS = [
  { value: 'quick', label: '临时域名 (Quick)' },
  { value: 'named', label: '固定域名 (Token)' },
] as const;

const PROTOCOL_OPTIONS = [
  { value: 'http2', label: 'HTTP/2 (默认)' },
  { value: 'quic', label: 'QUIC (UDP)' },
  { value: 'auto', label: '自动' },
] as const;

export function isTunnelActiveState(state: TunnelState): boolean {
  return state === 'running' || state === 'starting' || state === 'reconnecting';
}

export function getTunnelProtocolLabel(protocol: TunnelProtocol): string {
  switch (protocol) {
    case 'http2':
      return 'HTTP/2';
    case 'quic':
      return 'QUIC';
    case 'auto':
      return '自动';
  }
}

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
  appliedProtocol,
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
  const [protocol, setProtocol] = useState<TunnelProtocol>(info.config.protocol);
  const [namedToken, setNamedToken] = useState(info.config.namedToken);
  const [publicHostname, setPublicHostname] = useState(info.config.publicHostname);
  const [autoStart, setAutoStart] = useState(info.config.autoStart);
  const [showToken, setShowToken] = useState(false);

  const [internalAppliedProtocol, setInternalAppliedProtocol] = useState<TunnelProtocol | null>(
    () => (isTunnelActiveState(info.status.state) ? info.config.protocol : null),
  );
  const wasActiveRef = useRef<boolean>(isTunnelActiveState(info.status.state));
  const activeStartedAtRef = useRef<string | null>(info.status.startedAt);

  useEffect(() => {
    setMode(info.config.mode);
    setProtocol(info.config.protocol);
    setNamedToken(info.config.namedToken);
    setPublicHostname(info.config.publicHostname);
    setAutoStart(info.config.autoStart);
  }, [
    info.config.mode,
    info.config.protocol,
    info.config.namedToken,
    info.config.publicHostname,
    info.config.autoStart,
  ]);

  useEffect(() => {
    const activeNow = isTunnelActiveState(info.status.state);
    if (!activeNow) {
      wasActiveRef.current = false;
      activeStartedAtRef.current = null;
      setInternalAppliedProtocol(null);
      return;
    }

    const startedAtChanged =
      activeStartedAtRef.current !== null &&
      info.status.startedAt !== null &&
      info.status.startedAt !== activeStartedAtRef.current;

    if (!wasActiveRef.current || startedAtChanged) {
      setInternalAppliedProtocol(info.config.protocol);
    }

    wasActiveRef.current = true;
    if (info.status.startedAt !== null) {
      activeStartedAtRef.current = info.status.startedAt;
    }
  }, [info.status.state, info.status.startedAt, info.config.protocol]);

  const isRunningOrStarting = isTunnelActiveState(info.status.state);
  const effectiveAppliedProtocol =
    appliedProtocol !== undefined ? appliedProtocol : internalAppliedProtocol;
  const isBusy = saving || toggling;
  const stateMeta = getTunnelStateMeta(info.status.state);
  const displayError = actionError ?? info.status.lastError;

  const isDirty =
    mode !== info.config.mode ||
    protocol !== info.config.protocol ||
    namedToken !== info.config.namedToken ||
    publicHostname !== info.config.publicHostname ||
    autoStart !== info.config.autoStart;

  const hasSavedPendingProtocolRestart =
    isRunningOrStarting &&
    effectiveAppliedProtocol !== null &&
    info.config.protocol !== effectiveAppliedProtocol &&
    protocol === info.config.protocol;

  const hasUnsavedRunningProtocolChange =
    isRunningOrStarting &&
    protocol !== info.config.protocol &&
    protocol !== effectiveAppliedProtocol;

  const isRevertingToAppliedProtocol =
    isRunningOrStarting &&
    effectiveAppliedProtocol !== null &&
    info.config.protocol !== effectiveAppliedProtocol &&
    protocol === effectiveAppliedProtocol;

  const buildPatch = (): TunnelConfigPatchPayload => ({
    mode,
    protocol,
    namedToken: namedToken.trim(),
    publicHostname: publicHostname.trim(),
    autoStart,
  });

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
            disabled={!isDirty || toggling}
            onClick={() => onSave(buildPatch())}
          >
            保存配置
          </Button>
          {isRunningOrStarting ? (
            <Button
              variant="danger"
              size="sm"
              loading={toggling}
              disabled={saving}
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
              disabled={saving}
              icon={<Play size={12} aria-hidden="true" />}
              onClick={() => onStart(mode, isDirty ? buildPatch() : undefined)}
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
          <div className="flex flex-wrap items-center gap-4">
            <div className="flex items-center gap-2.5">
              <span className="text-[12px] font-medium text-[var(--text-secondary)]">隧道模式</span>
              <SegmentedControl<TunnelMode>
                options={MODE_OPTIONS}
                value={mode}
                disabled={isBusy}
                onChange={setMode}
                ariaLabel="隧道模式"
              />
            </div>

            <div className="flex items-center gap-2.5">
              <span className="text-[12px] font-medium text-[var(--text-secondary)]">传输协议</span>
              <SegmentedControl<TunnelProtocol>
                options={PROTOCOL_OPTIONS}
                value={protocol}
                disabled={isBusy}
                onChange={setProtocol}
                ariaLabel="传输协议"
              />
            </div>
          </div>

          <div className="flex items-center gap-2 text-[12px] text-[var(--text-secondary)]">
            <span>守护启动时自动开启隧道</span>
            <Switch
              checked={autoStart}
              disabled={isBusy}
              onChange={setAutoStart}
              ariaLabel="守护启动时自动开启隧道"
            />
          </div>
        </div>

        {hasSavedPendingProtocolRestart && effectiveAppliedProtocol !== null ? (
          <output
            aria-live="polite"
            className="block rounded-[var(--radius-sm)] border border-[var(--status-warning)]/35 bg-[var(--status-warning-soft)] px-3 py-2 text-[12px] leading-[18px] text-[var(--status-warning)] break-words"
          >
            新传输协议已保存（当前运行：{getTunnelProtocolLabel(effectiveAppliedProtocol)} →
            待生效：
            {getTunnelProtocolLabel(info.config.protocol)}
            ），请停止并重新启动隧道使其生效。
          </output>
        ) : hasUnsavedRunningProtocolChange ? (
          <p className="m-0 text-[11px] leading-[16px] text-[var(--text-muted)]">
            隧道当前正在运行
            {effectiveAppliedProtocol !== null
              ? `（生效协议：${getTunnelProtocolLabel(effectiveAppliedProtocol)}）`
              : ''}
            ，保存新的传输协议后需停止并重新启动隧道方可生效。
          </p>
        ) : isRevertingToAppliedProtocol && effectiveAppliedProtocol !== null ? (
          <p className="m-0 text-[11px] leading-[16px] text-[var(--text-muted)]">
            当前运行协议为 {getTunnelProtocolLabel(effectiveAppliedProtocol)}
            ，点击「保存配置」即可恢复为当前已生效协议（无需重启隧道）。
          </p>
        ) : null}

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
                  disabled={isBusy}
                  onChange={(event) => setNamedToken(event.target.value)}
                  placeholder="eyJhIjoi..."
                  wrapperClassName="flex-1"
                  className="font-mono"
                />
                <Button
                  variant="secondary"
                  size="md"
                  disabled={isBusy}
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
                disabled={isBusy}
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
