import {
  DEFAULT_BIND_HOST,
  DEFAULT_INTERNAL_PORT,
  DEFAULT_PUBLIC_PORT,
  type PublicAuthConfig,
  type SkillStatusResponse,
  type SkillTargetId,
  type TunnelMode,
  type TunnelProtocol,
} from '@wmc/shared';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AuthInfoResponse,
  HealthResponse,
  TunnelInfoResponse,
  WebUiApiClient,
} from '../../api';
import {
  Button,
  CopyButton,
  type KpiItem,
  KpiStrip,
  SkeletonBlock,
  useToast,
} from '../../components/ui';
import { extractErrorMessage } from '../shared/format';
import { AgentSkillCard } from './AgentSkillCard';
import { PublicAuthCard } from './PublicAuthCard';
import {
  TunnelConfigCard,
  type TunnelConfigPatchPayload,
  getTunnelProtocolLabel,
  getTunnelStateMeta,
  isTunnelActiveState,
} from './TunnelConfigCard';

export interface TunnelPageProps {
  readonly api: WebUiApiClient;
  readonly health: HealthResponse | null;
  readonly refreshSignal: number;
  readonly onTunnelChanged?: ((info: TunnelInfoResponse) => void) | undefined;
}

const LOCAL_AGENT_MCP_SNIPPET = JSON.stringify(
  {
    mcpServers: {
      'web-mcp-coder': {
        command: 'wmc',
        args: ['mcp-local'],
      },
    },
  },
  null,
  2,
);

export function TunnelPage({ api, health, refreshSignal, onTunnelChanged }: TunnelPageProps) {
  const { showToast } = useToast();
  const [tunnelInfo, setTunnelInfo] = useState<TunnelInfoResponse | null>(null);
  const [authInfo, setAuthInfo] = useState<AuthInfoResponse | null>(null);
  const [skillStatus, setSkillStatus] = useState<SkillStatusResponse | null>(null);
  const [initialLoading, setInitialLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tunnelActionError, setTunnelActionError] = useState<string | null>(null);
  const [skillActionError, setSkillActionError] = useState<string | null>(null);
  const [savingTunnel, setSavingTunnel] = useState(false);
  const [togglingTunnel, setTogglingTunnel] = useState(false);
  const [updatingAuthField, setUpdatingAuthField] = useState<string | null>(null);
  const [rotatingSecrets, setRotatingSecrets] = useState(false);
  const [installingSkill, setInstallingSkill] = useState(false);
  const [appliedProtocol, setAppliedProtocol] = useState<TunnelProtocol | null>(null);

  const hasLoadedRef = useRef(false);
  const appliedActiveRef = useRef(false);
  const appliedStartedAtRef = useRef<string | null>(null);

  const syncAppliedProtocol = useCallback(
    (nextInfo: TunnelInfoResponse, forceLatchConfig = false) => {
      const activeNow = isTunnelActiveState(nextInfo.status.state);
      if (!activeNow) {
        appliedActiveRef.current = false;
        appliedStartedAtRef.current = null;
        setAppliedProtocol(null);
        return;
      }

      const startedAtChanged =
        appliedStartedAtRef.current !== null &&
        nextInfo.status.startedAt !== null &&
        nextInfo.status.startedAt !== appliedStartedAtRef.current;

      if (forceLatchConfig || !appliedActiveRef.current || startedAtChanged) {
        setAppliedProtocol(nextInfo.config.protocol);
      }

      appliedActiveRef.current = true;
      if (nextInfo.status.startedAt !== null) {
        appliedStartedAtRef.current = nextInfo.status.startedAt;
      }
    },
    [],
  );

  const loadAll = useCallback(
    async (silent: boolean) => {
      if (!silent && !hasLoadedRef.current) {
        setInitialLoading(true);
      }
      try {
        const [nextTunnel, nextAuth, nextSkill] = await Promise.all([
          api.getTunnel(),
          api.getAuth(),
          api.getSkillStatus().catch(() => null),
        ]);
        setTunnelInfo(nextTunnel);
        syncAppliedProtocol(nextTunnel, false);
        setAuthInfo(nextAuth);
        if (nextSkill !== null) {
          setSkillStatus(nextSkill);
        }
        onTunnelChanged?.(nextTunnel);
        setError(null);
        hasLoadedRef.current = true;
      } catch (err) {
        setError(extractErrorMessage(err, '加载隧道与鉴权配置失败'));
      } finally {
        setInitialLoading(false);
      }
    },
    [api, onTunnelChanged, syncAppliedProtocol],
  );

  useEffect(() => {
    void loadAll(hasLoadedRef.current || refreshSignal > 0);
  }, [loadAll, refreshSignal]);

  const handleSaveTunnel = useCallback(
    async (patch: TunnelConfigPatchPayload) => {
      setSavingTunnel(true);
      setTunnelActionError(null);
      try {
        const updated = await api.updateTunnel(patch);
        setTunnelInfo(updated);
        syncAppliedProtocol(updated, false);
        onTunnelChanged?.(updated);
        showToast('隧道配置已保存', 'success');
      } catch (err) {
        const msg = extractErrorMessage(err, '保存隧道配置失败');
        setTunnelActionError(msg);
        showToast(msg, 'error');
      } finally {
        setSavingTunnel(false);
      }
    },
    [api, onTunnelChanged, showToast, syncAppliedProtocol],
  );

  const handleStartTunnel = useCallback(
    async (mode: TunnelMode, pendingPatch?: TunnelConfigPatchPayload) => {
      setTogglingTunnel(true);
      setTunnelActionError(null);
      try {
        if (pendingPatch !== undefined) {
          await api.updateTunnel(pendingPatch);
        }
        const updated = await api.startTunnel(mode);
        setTunnelInfo(updated);
        syncAppliedProtocol(updated, true);
        onTunnelChanged?.(updated);
        const refreshedAuth = await api.getAuth();
        setAuthInfo(refreshedAuth);
        showToast('公网隧道已启动', 'success');
      } catch (err) {
        const msg = extractErrorMessage(err, '启动隧道失败');
        setTunnelActionError(msg);
        showToast(msg, 'error');
      } finally {
        setTogglingTunnel(false);
      }
    },
    [api, onTunnelChanged, showToast, syncAppliedProtocol],
  );

  const handleStopTunnel = useCallback(async () => {
    setTogglingTunnel(true);
    setTunnelActionError(null);
    try {
      const updated = await api.stopTunnel();
      setTunnelInfo(updated);
      syncAppliedProtocol(updated, false);
      onTunnelChanged?.(updated);
      const refreshedAuth = await api.getAuth();
      setAuthInfo(refreshedAuth);
      showToast('公网隧道已停止', 'info');
    } catch (err) {
      const msg = extractErrorMessage(err, '停止隧道失败');
      setTunnelActionError(msg);
      showToast(msg, 'error');
    } finally {
      setTogglingTunnel(false);
    }
  }, [api, onTunnelChanged, showToast, syncAppliedProtocol]);

  const handleUpdateAuth = useCallback(
    async (patch: Partial<PublicAuthConfig>, fieldKey: string) => {
      setUpdatingAuthField(fieldKey);
      try {
        const updated = await api.updateAuth(patch);
        setAuthInfo(updated);
        showToast('鉴权配置已更新', 'success');
      } catch (err) {
        showToast(extractErrorMessage(err, '更新鉴权配置失败'), 'error');
      } finally {
        setUpdatingAuthField(null);
      }
    },
    [api, showToast],
  );

  const handleRotateSecrets = useCallback(async () => {
    setRotatingSecrets(true);
    try {
      const updated = await api.rotateAuth();
      setAuthInfo(updated);
      const updatedTunnel = await api.getTunnel();
      setTunnelInfo(updatedTunnel);
      syncAppliedProtocol(updatedTunnel, false);
      onTunnelChanged?.(updatedTunnel);
      showToast('全部公网密钥已轮换', 'success');
    } catch (err) {
      showToast(extractErrorMessage(err, '轮换密钥失败'), 'error');
    } finally {
      setRotatingSecrets(false);
    }
  }, [api, onTunnelChanged, showToast, syncAppliedProtocol]);

  const handleInstallSkill = useCallback(
    async (targets: readonly SkillTargetId[]) => {
      setInstallingSkill(true);
      setSkillActionError(null);
      try {
        const result = await api.installSkill(targets);
        setSkillStatus({
          name: result.name,
          content: result.content,
          subSkills: result.subSkills,
          targets: result.targets,
        });
        showToast(`已安装 Skill 到 ${result.installedPaths.length} 个目录`, 'success');
      } catch (err) {
        const msg = extractErrorMessage(err, '安装 Skill 失败');
        setSkillActionError(msg);
        showToast(msg, 'error');
      } finally {
        setInstallingSkill(false);
      }
    },
    [api, showToast],
  );

  const kpiItems = useMemo<KpiItem[]>(() => {
    const publicPort = health?.publicPort ?? DEFAULT_PUBLIC_PORT;
    const internalPort = health?.internalPort ?? DEFAULT_INTERNAL_PORT;
    const state = tunnelInfo?.status.state ?? 'stopped';
    const stateMeta = getTunnelStateMeta(state);
    const modeLabel = tunnelInfo?.config.mode === 'named' ? '固定域名' : '临时域名';
    const configuredProtocol = tunnelInfo?.config.protocol ?? 'http2';
    const tunnelActive = isTunnelActiveState(state);
    const runningProtocol = tunnelActive
      ? (appliedProtocol ?? configuredProtocol)
      : configuredProtocol;
    const protocolLabel =
      tunnelActive && runningProtocol !== configuredProtocol
        ? `${getTunnelProtocolLabel(runningProtocol)} (待重启→${getTunnelProtocolLabel(configuredProtocol)})`
        : getTunnelProtocolLabel(runningProtocol);

    const authModeLabel = !authInfo
      ? '—'
      : !authInfo.publicAuth.requireAuth
        ? '无鉴权'
        : authInfo.publicAuth.oauthEnabled
          ? 'OAuth + 密钥'
          : '仅密钥';
    const authModeSubtext = !authInfo
      ? undefined
      : !authInfo.publicAuth.requireAuth
        ? '仅建议调试使用'
        : authInfo.publicAuth.oauthEnabled
          ? 'OAuth 2.1 · URL / Bearer'
          : 'URL 密钥 · Bearer';

    const tunnelAccent =
      state === 'running'
        ? 'emerald'
        : state === 'error'
          ? 'danger'
          : state === 'starting' || state === 'reconnecting'
            ? 'warning'
            : 'default';

    return [
      {
        label: '远端编程端口',
        value: String(publicPort),
        subtext: `${DEFAULT_BIND_HOST} · 隧道转发目标`,
      },
      {
        label: '内部控制端口',
        value: String(internalPort),
        subtext: `${DEFAULT_BIND_HOST} · 仅本机回环`,
      },
      {
        label: 'CF Tunnel',
        value: stateMeta.label,
        subtext: `${modeLabel} · ${protocolLabel}`,
        accent: tunnelAccent,
      },
      {
        label: '公网鉴权',
        value: authModeLabel,
        subtext: authModeSubtext,
        accent: authInfo && !authInfo.publicAuth.requireAuth ? 'warning' : 'default',
      },
    ];
  }, [health, tunnelInfo, authInfo, appliedProtocol]);

  if (initialLoading && tunnelInfo === null) {
    return (
      <div className="flex flex-col gap-4">
        <div className="wmc-card grid grid-cols-2 gap-4 p-4 sm:grid-cols-4">
          {['t1', 't2', 't3', 't4'].map((key) => (
            <div key={key} className="flex flex-col gap-2">
              <SkeletonBlock className="h-3 w-20" />
              <SkeletonBlock className="h-6 w-32" />
            </div>
          ))}
        </div>
        <div className="wmc-card p-4">
          <SkeletonBlock className="h-36 w-full" />
        </div>
        <div className="wmc-card p-4">
          <SkeletonBlock className="h-44 w-full" />
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      {error !== null ? (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-[var(--radius-md)] border border-[var(--status-danger)] bg-[var(--status-danger-soft)] px-3.5 py-2 text-[12px] text-[var(--status-danger)]"
        >
          <span className="truncate">{error}</span>
          <Button variant="secondary" size="sm" onClick={() => void loadAll(false)}>
            重试
          </Button>
        </div>
      ) : null}

      <KpiStrip items={kpiItems} />

      {tunnelInfo !== null ? (
        <TunnelConfigCard
          info={tunnelInfo}
          appliedProtocol={appliedProtocol}
          saving={savingTunnel}
          toggling={togglingTunnel}
          actionError={tunnelActionError}
          onSave={(patch) => void handleSaveTunnel(patch)}
          onStart={(mode, pendingPatch) => void handleStartTunnel(mode, pendingPatch)}
          onStop={() => void handleStopTunnel()}
        />
      ) : null}

      {authInfo !== null ? (
        <PublicAuthCard
          authInfo={authInfo}
          updatingField={updatingAuthField}
          rotating={rotatingSecrets}
          onUpdateAuth={(patch, fieldKey) => void handleUpdateAuth(patch, fieldKey)}
          onRotateSecrets={() => void handleRotateSecrets()}
        />
      ) : null}

      <section className="wmc-card overflow-hidden" aria-label="本机 Agent 接入配置">
        <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-4 py-2.5">
          <span className="text-[13px] font-semibold text-[var(--text-primary)]">
            本机 Agent 接入配置
          </span>
          <CopyButton text={LOCAL_AGENT_MCP_SNIPPET} label="复制 JSON" />
        </div>
        <div className="p-4">
          <pre className="m-0 overflow-x-auto rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-subtle)] p-3 font-mono text-[12px] leading-[18px] text-[var(--text-primary)]">
            {LOCAL_AGENT_MCP_SNIPPET}
          </pre>
        </div>
      </section>

      <AgentSkillCard
        skillStatus={skillStatus}
        rawSkillUrl={api.getSkillRawUrl()}
        installing={installingSkill}
        actionError={skillActionError}
        onInstall={(targets) => void handleInstallSkill(targets)}
      />
    </div>
  );
}
