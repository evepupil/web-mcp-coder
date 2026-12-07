import type { PluginSummary } from '@wmc/shared';
import { ChevronDown, ChevronRight, Puzzle } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { PluginPanelResponse, WebUiApiClient } from '../../api';
import {
  Button,
  EmptyState,
  SkeletonBlock,
  StatusDot,
  Switch,
  useToast,
} from '../../components/ui';
import { extractErrorMessage } from '../shared/format';
import { DeclarativePanelRenderer } from './DeclarativePanelRenderer';

export interface PluginsPageProps {
  readonly api: WebUiApiClient;
  readonly refreshSignal: number;
}

export function PluginsPage({ api, refreshSignal }: PluginsPageProps) {
  const { showToast } = useToast();
  const [plugins, setPlugins] = useState<PluginSummary[]>([]);
  const [initialLoading, setInitialLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [expandedIds, setExpandedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [panelsById, setPanelsById] = useState<Record<string, PluginPanelResponse>>({});
  const [loadingPanelId, setLoadingPanelId] = useState<string | null>(null);
  const [busyKeyByPlugin, setBusyKeyByPlugin] = useState<Record<string, string | null>>({});

  const hasLoadedRef = useRef(false);
  const loadedPanelsRef = useRef<Set<string>>(new Set());

  const loadPanel = useCallback(
    async (pluginId: string, silent: boolean) => {
      if (!silent) {
        setLoadingPanelId(pluginId);
      }
      try {
        const res = await api.getPluginPanel(pluginId);
        loadedPanelsRef.current.add(pluginId);
        setPanelsById((prev) => ({ ...prev, [pluginId]: res }));
      } catch (err) {
        showToast(extractErrorMessage(err, `加载插件 ${pluginId} 面板失败`), 'error');
      } finally {
        setLoadingPanelId((prev) => (prev === pluginId ? null : prev));
      }
    },
    [api, showToast],
  );

  const loadPlugins = useCallback(
    async (silent: boolean) => {
      if (!silent && !hasLoadedRef.current) {
        setInitialLoading(true);
      }
      try {
        const list = await api.listPlugins();
        setPlugins(list);
        setError(null);
        hasLoadedRef.current = true;
      } catch (err) {
        setError(extractErrorMessage(err, '加载插件列表失败'));
      } finally {
        setInitialLoading(false);
      }
    },
    [api],
  );

  useEffect(() => {
    void loadPlugins(hasLoadedRef.current || refreshSignal > 0);
  }, [loadPlugins, refreshSignal]);

  useEffect(() => {
    for (const id of expandedIds) {
      const silent = loadedPanelsRef.current.has(id) || refreshSignal > 0;
      void loadPanel(id, silent);
    }
  }, [expandedIds, loadPanel, refreshSignal]);

  const handleToggleExpand = useCallback((pluginId: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(pluginId)) {
        next.delete(pluginId);
      } else {
        next.add(pluginId);
      }
      return next;
    });
  }, []);

  const handleToggleEnabled = useCallback(
    async (plugin: PluginSummary, nextEnabled: boolean) => {
      setTogglingId(plugin.id);
      const previous = plugins;
      setPlugins(
        plugins.map((item) => (item.id === plugin.id ? { ...item, enabled: nextEnabled } : item)),
      );
      try {
        const updated = await api.updatePlugin(plugin.id, { enabled: nextEnabled });
        setPlugins(previous.map((item) => (item.id === plugin.id ? updated.plugin : item)));
        showToast(`插件 ${plugin.name} 已${nextEnabled ? '启用' : '停用'}`, 'success');
      } catch (err) {
        setPlugins(previous);
        showToast(extractErrorMessage(err, '更新插件状态失败'), 'error');
      } finally {
        setTogglingId(null);
      }
    },
    [api, plugins, showToast],
  );

  const handleControlChange = useCallback(
    async (pluginId: string, key: string, value: unknown) => {
      setBusyKeyByPlugin((prev) => ({ ...prev, [pluginId]: `control:${key}` }));
      try {
        const existingSettings = panelsById[pluginId]?.settings ?? {};
        await api.updatePlugin(pluginId, {
          settings: { ...existingSettings, [key]: value },
        });
        await loadPanel(pluginId, true);
        showToast('插件配置已更新', 'success');
      } catch (err) {
        showToast(extractErrorMessage(err, '更新插件配置失败'), 'error');
      } finally {
        setBusyKeyByPlugin((prev) => ({ ...prev, [pluginId]: null }));
      }
    },
    [api, loadPanel, panelsById, showToast],
  );

  const handleAction = useCallback(
    async (pluginId: string, actionId: string) => {
      setBusyKeyByPlugin((prev) => ({ ...prev, [pluginId]: `action:${actionId}` }));
      try {
        await api.invokePluginAction(pluginId, actionId, {});
        await loadPanel(pluginId, true);
        showToast(`已执行动作 ${actionId}`, 'success');
      } catch (err) {
        showToast(extractErrorMessage(err, `执行动作 ${actionId} 失败`), 'error');
      } finally {
        setBusyKeyByPlugin((prev) => ({ ...prev, [pluginId]: null }));
      }
    },
    [api, loadPanel, showToast],
  );

  if (initialLoading && plugins.length === 0) {
    return (
      <div className="flex flex-col gap-3">
        {['p1', 'p2'].map((key) => (
          <div key={key} className="wmc-card p-4">
            <SkeletonBlock className="h-5 w-48" />
            <SkeletonBlock className="mt-3 h-4 w-72" />
          </div>
        ))}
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
          <Button variant="secondary" size="sm" onClick={() => void loadPlugins(false)}>
            重试
          </Button>
        </div>
      ) : null}

      {plugins.length === 0 ? (
        <section className="wmc-card">
          <EmptyState icon={<Puzzle size={20} />} message="暂无已加载插件" />
        </section>
      ) : (
        <div className="flex flex-col gap-3">
          {plugins.map((plugin) => {
            const expanded = expandedIds.has(plugin.id);
            const panelData = panelsById[plugin.id];
            const isLoadingPanel = loadingPanelId === plugin.id && panelData === undefined;

            return (
              <section
                key={plugin.id}
                className={`wmc-card overflow-hidden ${plugin.enabled ? '' : 'opacity-75'}`}
                aria-label={`插件 ${plugin.name}`}
              >
                <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[13px] font-semibold text-[var(--text-primary)]">
                        {plugin.name}
                      </span>
                      <span className="rounded-[var(--radius-xs)] bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--text-muted)]">
                        {plugin.id}
                      </span>
                      <span className="rounded-[var(--radius-xs)] bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--text-muted)] tabular-nums">
                        v{plugin.version}
                      </span>
                      <StatusDot
                        tone={plugin.enabled ? 'success' : 'neutral'}
                        label={plugin.enabled ? '已启用' : '已停用'}
                      />
                    </div>

                    <div className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-1.5 text-[11px]">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[var(--text-muted)]">MCP 工具</span>
                        {plugin.mcpTools.length === 0 ? (
                          <span className="text-[var(--text-faint)]">—</span>
                        ) : (
                          plugin.mcpTools.map((tool) => (
                            <span
                              key={tool}
                              className="rounded-[var(--radius-xs)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono text-[var(--text-secondary)]"
                            >
                              {tool}
                            </span>
                          ))
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[var(--text-muted)]">CLI 子命令</span>
                        {plugin.cliCommands.length === 0 ? (
                          <span className="text-[var(--text-faint)]">—</span>
                        ) : (
                          plugin.cliCommands.map((cmd) => (
                            <span
                              key={cmd}
                              className="rounded-[var(--radius-xs)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono text-[var(--text-secondary)]"
                            >
                              {cmd}
                            </span>
                          ))
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-3">
                    {plugin.hasPanel ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        icon={
                          expanded ? (
                            <ChevronDown size={13} aria-hidden="true" />
                          ) : (
                            <ChevronRight size={13} aria-hidden="true" />
                          )
                        }
                        onClick={() => handleToggleExpand(plugin.id)}
                      >
                        {expanded ? '收起面板' : '展开面板'}
                      </Button>
                    ) : null}

                    <Switch
                      checked={plugin.enabled}
                      loading={togglingId === plugin.id}
                      onChange={(checked) => void handleToggleEnabled(plugin, checked)}
                      ariaLabel={`启用插件 ${plugin.name}`}
                    />
                  </div>
                </div>

                {expanded && plugin.hasPanel ? (
                  <div className="border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)]/40 p-4">
                    {isLoadingPanel ? (
                      <SkeletonBlock className="h-32 w-full" />
                    ) : panelData?.panel !== null && panelData?.panel !== undefined ? (
                      <DeclarativePanelRenderer
                        snapshot={panelData.panel}
                        busyKey={busyKeyByPlugin[plugin.id] ?? null}
                        onControlChange={(key, value) =>
                          void handleControlChange(plugin.id, key, value)
                        }
                        onAction={(actionId) => void handleAction(plugin.id, actionId)}
                      />
                    ) : (
                      <div className="py-4 text-center text-[12px] text-[var(--text-muted)]">
                        该插件未返回面板快照
                      </div>
                    )}
                  </div>
                ) : null}
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
