import {
  DEFAULT_SUBAGENT_CONFIG,
  type ProjectConfig,
  type SubagentAttachResult,
  SubagentAttachResultSchema,
  type SubagentConfig,
  SubagentConfigSchema,
  type SubagentExecutionMode,
  type SubagentInspectResult,
  SubagentInspectResultSchema,
  type SubagentProviderStatus,
  SubagentProviderStatusSchema,
  type SubagentSession,
  type SubagentWindowMode,
} from '@wmc/shared';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { WebUiApiClient } from '../../api';
import {
  Button,
  type KpiItem,
  KpiStrip,
  SkeletonBlock,
  TableSkeleton,
  useToast,
} from '../../components/ui';
import { extractErrorMessage, formatDateTime, formatInteger } from '../shared/format';
import { AttachSessionDrawer, type AttachSessionFormValues } from './AttachSessionDrawer';
import { SessionHistoryDrawer } from './SessionHistoryDrawer';
import { SubagentControlCard } from './SubagentControlCard';
import { SubagentSessionsTable } from './SubagentSessionsTable';

export interface SubagentsPageProps {
  readonly api: WebUiApiClient;
  readonly projects: readonly ProjectConfig[];
  readonly refreshSignal: number;
}

const SUBAGENT_PLUGIN_ID = 'webmcp-subagent';

function parseProviderList(raw: unknown): SubagentProviderStatus[] {
  if (typeof raw !== 'object' || raw === null || !('providers' in raw)) {
    return [];
  }
  const maybeProviders = (raw as { readonly providers?: unknown }).providers;
  if (!Array.isArray(maybeProviders)) {
    return [];
  }
  const list: SubagentProviderStatus[] = [];
  for (const item of maybeProviders) {
    const parsed = SubagentProviderStatusSchema.safeParse(item);
    if (parsed.success) {
      list.push(parsed.data);
    }
  }
  return list;
}

export function SubagentsPage({ api, projects, refreshSignal }: SubagentsPageProps) {
  const { showToast } = useToast();
  const [config, setConfig] = useState<SubagentConfig>({ ...DEFAULT_SUBAGENT_CONFIG });
  const [providers, setProviders] = useState<SubagentProviderStatus[]>([]);
  const [sessions, setSessions] = useState<SubagentSession[]>([]);
  const [initialLoading, setInitialLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [loggingIn, setLoggingIn] = useState(false);
  const [refreshingStatus, setRefreshingStatus] = useState(false);
  const [savingSetting, setSavingSetting] = useState<string | null>(null);
  const [openingSessionId, setOpeningSessionId] = useState<string | null>(null);
  const [closingSessionId, setClosingSessionId] = useState<string | null>(null);
  const [attachOpen, setAttachOpen] = useState(false);
  const [attaching, setAttaching] = useState(false);
  const [attachError, setAttachError] = useState<string | null>(null);
  const [inspectSession, setInspectSession] = useState<SubagentSession | null>(null);
  const [inspectResult, setInspectResult] = useState<SubagentInspectResult | null>(null);
  const [inspectLoading, setInspectLoading] = useState(false);
  const [inspectError, setInspectError] = useState<string | null>(null);

  const hasLoadedRef = useRef(false);

  const loadAll = useCallback(
    async (silent: boolean) => {
      if (!silent && !hasLoadedRef.current) {
        setInitialLoading(true);
      }
      try {
        const [panelRes, statusRaw, sessionList] = await Promise.all([
          api.getPluginPanel(SUBAGENT_PLUGIN_ID),
          api.invokePluginAction<unknown>(SUBAGENT_PLUGIN_ID, 'provider_status', {
            verify: false,
          }),
          api.listSessions(),
        ]);

        const parsedConfig = SubagentConfigSchema.safeParse(panelRes.settings);
        setConfig(parsedConfig.success ? parsedConfig.data : { ...DEFAULT_SUBAGENT_CONFIG });
        setProviders(parseProviderList(statusRaw));
        setSessions(sessionList);
        setError(null);
        hasLoadedRef.current = true;
      } catch (err) {
        setError(extractErrorMessage(err, '加载子代理状态失败'));
      } finally {
        setInitialLoading(false);
      }
    },
    [api],
  );

  useEffect(() => {
    void loadAll(hasLoadedRef.current || refreshSignal > 0);
  }, [loadAll, refreshSignal]);

  const primaryProvider = useMemo(
    () => providers.find((item) => item.id === config.defaultProvider) ?? providers[0] ?? null,
    [providers, config.defaultProvider],
  );

  const handleLogin = useCallback(async () => {
    setLoggingIn(true);
    setActionError(null);
    try {
      await api.invokePluginAction(SUBAGENT_PLUGIN_ID, 'login', {
        provider: config.defaultProvider,
      });
      showToast('已拉起原生浏览器窗口，请完成登录', 'success');
      await loadAll(true);
    } catch (err) {
      const msg = extractErrorMessage(err, '启动浏览器登录失败');
      setActionError(msg);
      showToast(msg, 'error');
    } finally {
      setLoggingIn(false);
    }
  }, [api, config.defaultProvider, loadAll, showToast]);

  const handleRefreshStatus = useCallback(async () => {
    setRefreshingStatus(true);
    setActionError(null);
    try {
      const statusRaw = await api.invokePluginAction<unknown>(
        SUBAGENT_PLUGIN_ID,
        'provider_status',
        { verify: false },
      );
      setProviders(parseProviderList(statusRaw));
      const sessionList = await api.listSessions();
      setSessions(sessionList);
      showToast('已刷新子代理状态', 'info');
    } catch (err) {
      const msg = extractErrorMessage(err, '刷新登录状态失败');
      setActionError(msg);
      showToast(msg, 'error');
    } finally {
      setRefreshingStatus(false);
    }
  }, [api, showToast]);

  const handleUpdateSetting = useCallback(
    async (
      patch: {
        readonly defaultMode?: SubagentExecutionMode;
        readonly windowMode?: SubagentWindowMode;
        readonly autoConfirmToolDialog?: boolean;
      },
      fieldKey: string,
    ) => {
      setSavingSetting(fieldKey);
      setActionError(null);
      const previous = config;
      setConfig((prev) => ({
        ...prev,
        ...(patch.defaultMode !== undefined ? { defaultMode: patch.defaultMode } : {}),
        ...(patch.windowMode !== undefined ? { windowMode: patch.windowMode } : {}),
        ...(patch.autoConfirmToolDialog !== undefined
          ? { autoConfirmToolDialog: patch.autoConfirmToolDialog }
          : {}),
      }));
      try {
        const payload: Record<string, unknown> = {};
        if (patch.defaultMode !== undefined) {
          payload.defaultMode = patch.defaultMode;
        }
        if (patch.windowMode !== undefined) {
          payload.windowMode = patch.windowMode;
        }
        if (patch.autoConfirmToolDialog !== undefined) {
          payload.autoConfirmToolDialog = patch.autoConfirmToolDialog;
        }
        const res = await api.invokePluginAction<{ readonly settings?: unknown }>(
          SUBAGENT_PLUGIN_ID,
          'update_settings',
          payload,
        );
        const parsed = SubagentConfigSchema.safeParse(res.settings);
        if (parsed.success) {
          setConfig(parsed.data);
        }
        showToast('子代理配置已更新', 'success');
      } catch (err) {
        setConfig(previous);
        const msg = extractErrorMessage(err, '更新子代理配置失败');
        setActionError(msg);
        showToast(msg, 'error');
      } finally {
        setSavingSetting(null);
      }
    },
    [api, config, showToast],
  );

  const handleOpenHeaded = useCallback(
    async (sessionId: string) => {
      setOpeningSessionId(sessionId);
      setActionError(null);
      try {
        await api.invokePluginAction(SUBAGENT_PLUGIN_ID, 'open_session_headed', { sessionId });
        showToast(`已在有头窗口打开会话 ${sessionId}`, 'success');
      } catch (err) {
        const msg = extractErrorMessage(err, '打开会话窗口失败');
        setActionError(msg);
        showToast(msg, 'error');
      } finally {
        setOpeningSessionId(null);
      }
    },
    [api, showToast],
  );

  const handleCloseSession = useCallback(
    async (sessionId: string) => {
      setClosingSessionId(sessionId);
      setActionError(null);
      try {
        await api.invokePluginAction(SUBAGENT_PLUGIN_ID, 'close_session', { sessionId });
        showToast(`已关闭会话 ${sessionId}`, 'info');
        await loadAll(true);
      } catch (err) {
        const msg = extractErrorMessage(err, '关闭会话失败');
        setActionError(msg);
        showToast(msg, 'error');
      } finally {
        setClosingSessionId(null);
      }
    },
    [api, loadAll, showToast],
  );

  const handleInspectSession = useCallback(
    async (session: SubagentSession) => {
      setInspectSession(session);
      setInspectError(null);
      setInspectLoading(true);
      if (inspectSession?.sessionId !== session.sessionId) {
        setInspectResult(null);
      }
      try {
        const raw = await api.invokePluginAction<unknown>(SUBAGENT_PLUGIN_ID, 'inspect_session', {
          sessionId: session.sessionId,
        });
        const parsed = SubagentInspectResultSchema.safeParse(raw);
        if (!parsed.success) {
          throw new Error('服务端返回了无效的会话历史数据结构');
        }
        setInspectResult(parsed.data);
        await loadAll(true);
      } catch (err) {
        const msg = extractErrorMessage(err, '同步网页会话历史失败');
        setInspectError(msg);
        showToast(msg, 'error');
      } finally {
        setInspectLoading(false);
      }
    },
    [api, inspectSession?.sessionId, loadAll, showToast],
  );

  const handleAttachSubmit = useCallback(
    async (values: AttachSessionFormValues) => {
      setAttaching(true);
      setAttachError(null);
      try {
        const payload: Record<string, unknown> = {
          project: values.project,
          conversation: values.conversation,
          provider: config.defaultProvider,
          mode: values.mode,
          pure: values.pure,
          sync: values.sync,
        };
        if (values.title.length > 0) {
          payload.title = values.title;
        }
        const raw = await api.invokePluginAction<unknown>(
          SUBAGENT_PLUGIN_ID,
          'attach_session',
          payload,
        );
        const parsed = SubagentAttachResultSchema.safeParse(raw);
        const result: SubagentAttachResult | null = parsed.success ? parsed.data : null;

        setAttachOpen(false);
        await loadAll(true);

        if (result !== null) {
          showToast(
            result.alreadyExisted
              ? `已复用已有会话 ${result.session.sessionId}`
              : `已接管会话 ${result.session.sessionId}`,
            'success',
          );
          if (result.inspection !== null) {
            setInspectSession(result.session);
            setInspectResult(result.inspection);
            setInspectError(null);
          }
        } else {
          showToast('已接管已有会话', 'success');
        }
      } catch (err) {
        const msg = extractErrorMessage(err, '接管已有会话失败');
        setAttachError(msg);
        showToast(msg, 'error');
      } finally {
        setAttaching(false);
      }
    },
    [api, config.defaultProvider, loadAll, showToast],
  );

  const kpiItems = useMemo<KpiItem[]>(() => {
    const activeSessions = sessions.filter((item) => item.status !== 'closed');
    const runningCount = sessions.filter((item) => item.status === 'running').length;
    const isLoggedIn = primaryProvider?.loggedIn ?? false;

    return [
      {
        label: '默认 Provider',
        value: config.defaultProvider,
        subtext: primaryProvider?.displayName,
      },
      {
        label: '登录状态',
        value: isLoggedIn ? '已就绪' : '未登录',
        accent: isLoggedIn ? 'emerald' : 'warning',
        subtext:
          primaryProvider?.lastCheckedAt !== null && primaryProvider?.lastCheckedAt !== undefined
            ? `检测 ${formatDateTime(primaryProvider.lastCheckedAt)}`
            : undefined,
      },
      {
        label: '运行窗口',
        value: config.windowMode === 'headless' ? '无头后台' : '有头可见',
        subtext: config.defaultMode === 'task' ? '默认任务模式' : '默认对话模式',
      },
      {
        label: '活跃会话',
        value: formatInteger(activeSessions.length),
        accent: runningCount > 0 ? 'emerald' : 'default',
        subtext: runningCount > 0 ? `执行中 ${runningCount}` : `累计 ${sessions.length}`,
      },
    ];
  }, [config, primaryProvider, sessions]);

  if (initialLoading && providers.length === 0 && sessions.length === 0) {
    return (
      <div className="flex flex-col gap-4">
        <div className="wmc-card grid grid-cols-2 gap-4 p-4 sm:grid-cols-4">
          {['s1', 's2', 's3', 's4'].map((key) => (
            <div key={key} className="flex flex-col gap-2">
              <SkeletonBlock className="h-3 w-16" />
              <SkeletonBlock className="h-6 w-24" />
            </div>
          ))}
        </div>
        <div className="wmc-card p-4">
          <SkeletonBlock className="h-28 w-full" />
        </div>
        <TableSkeleton rows={4} cols={6} />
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

      <SubagentControlCard
        config={config}
        primaryProvider={primaryProvider}
        actionError={actionError}
        loggingIn={loggingIn}
        refreshingStatus={refreshingStatus}
        savingSetting={savingSetting}
        onLogin={() => void handleLogin()}
        onRefreshStatus={() => void handleRefreshStatus()}
        onChangeDefaultMode={(nextMode) =>
          void handleUpdateSetting({ defaultMode: nextMode }, 'defaultMode')
        }
        onChangeWindowMode={(nextMode) =>
          void handleUpdateSetting({ windowMode: nextMode }, 'windowMode')
        }
        onChangeAutoConfirm={(checked) =>
          void handleUpdateSetting({ autoConfirmToolDialog: checked }, 'autoConfirmToolDialog')
        }
      />

      <SubagentSessionsTable
        sessions={sessions}
        openingId={openingSessionId}
        inspectingId={inspectLoading ? (inspectSession?.sessionId ?? null) : null}
        closingId={closingSessionId}
        onOpenAttach={() => {
          setAttachError(null);
          setAttachOpen(true);
        }}
        onInspectSession={(session) => void handleInspectSession(session)}
        onOpenHeaded={(sessionId) => void handleOpenHeaded(sessionId)}
        onCloseSession={(sessionId) => void handleCloseSession(sessionId)}
      />

      <AttachSessionDrawer
        open={attachOpen}
        projects={projects}
        defaultMode={config.defaultMode}
        submitting={attaching}
        error={attachError}
        onClose={() => {
          if (!attaching) {
            setAttachOpen(false);
          }
        }}
        onSubmit={(values) => void handleAttachSubmit(values)}
      />

      <SessionHistoryDrawer
        session={inspectSession}
        result={inspectResult}
        loading={inspectLoading}
        error={inspectError}
        onClose={() => {
          setInspectSession(null);
          setInspectError(null);
        }}
        onRefresh={() => {
          if (inspectSession !== null) {
            void handleInspectSession(inspectSession);
          }
        }}
      />
    </div>
  );
}
