import { DEFAULT_BIND_HOST } from '@wmc/shared';
import { Power } from 'lucide-react';
import { type FormEvent, useCallback, useEffect, useId, useRef, useState } from 'react';
import type { HealthResponse, SettingsResponse, WebUiApiClient } from '../../api';
import {
  Button,
  CopyButton,
  Input,
  type KpiItem,
  KpiStrip,
  SkeletonBlock,
  useToast,
} from '../../components/ui';
import { extractErrorMessage, formatUptime } from '../shared/format';

export interface SettingsPageProps {
  readonly api: WebUiApiClient;
  readonly health: HealthResponse | null;
  readonly refreshSignal: number;
  readonly onDaemonShutdown?: (() => void) | undefined;
}

export function SettingsPage({ api, health, refreshSignal, onDaemonShutdown }: SettingsPageProps) {
  const { showToast } = useToast();
  const retentionId = useId();
  const maxRowsId = useId();

  const [settings, setSettings] = useState<SettingsResponse | null>(null);
  const [retentionDays, setRetentionDays] = useState('30');
  const [maxRows, setMaxRows] = useState('100000');
  const [initialLoading, setInitialLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmShutdown, setConfirmShutdown] = useState(false);
  const [shuttingDown, setShuttingDown] = useState(false);

  const hasLoadedRef = useRef(false);

  const loadSettings = useCallback(
    async (silent: boolean) => {
      if (!silent && !hasLoadedRef.current) {
        setInitialLoading(true);
      }
      try {
        const data = await api.getSettings();
        setSettings(data);
        setRetentionDays(String(data.logging.retentionDays));
        setMaxRows(String(data.logging.maxRows));
        setError(null);
        hasLoadedRef.current = true;
      } catch (err) {
        setError(extractErrorMessage(err, '加载系统设置失败'));
      } finally {
        setInitialLoading(false);
      }
    },
    [api],
  );

  useEffect(() => {
    void loadSettings(hasLoadedRef.current || refreshSignal > 0);
  }, [loadSettings, refreshSignal]);

  const handleSaveLogging = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      const parsedDays = Number.parseInt(retentionDays.trim(), 10);
      const parsedRows = Number.parseInt(maxRows.trim(), 10);

      if (!Number.isInteger(parsedDays) || parsedDays < 1 || parsedDays > 3650) {
        setFormError('日志保留天数需为 1 - 3650 之间的整数');
        return;
      }
      if (!Number.isInteger(parsedRows) || parsedRows < 100 || parsedRows > 5_000_000) {
        setFormError('最大日志条数需为 100 - 5,000,000 之间的整数');
        return;
      }

      setFormError(null);
      setSaving(true);
      try {
        const updated = await api.updateSettings({
          retentionDays: parsedDays,
          maxRows: parsedRows,
        });
        setSettings(updated);
        setRetentionDays(String(updated.logging.retentionDays));
        setMaxRows(String(updated.logging.maxRows));
        showToast('日志保留策略已保存', 'success');
      } catch (err) {
        const msg = extractErrorMessage(err, '保存日志策略失败');
        setFormError(msg);
        showToast(msg, 'error');
      } finally {
        setSaving(false);
      }
    },
    [api, maxRows, retentionDays, showToast],
  );

  const handleShutdown = useCallback(async () => {
    setShuttingDown(true);
    try {
      await api.shutdownDaemon();
      setConfirmShutdown(false);
      showToast('已发送守护进程停止指令', 'info');
      onDaemonShutdown?.();
    } catch (err) {
      showToast(extractErrorMessage(err, '停止守护进程失败'), 'error');
    } finally {
      setShuttingDown(false);
    }
  }, [api, onDaemonShutdown, showToast]);

  const isDirty =
    settings !== null &&
    (retentionDays.trim() !== String(settings.logging.retentionDays) ||
      maxRows.trim() !== String(settings.logging.maxRows));

  const kpiItems: KpiItem[] = [
    {
      label: '内部控制端口',
      value: `${DEFAULT_BIND_HOST}:${settings?.internalPort ?? health?.internalPort ?? 17880}`,
    },
    {
      label: '远端编程端口',
      value: `${DEFAULT_BIND_HOST}:${settings?.publicPort ?? health?.publicPort ?? 17881}`,
    },
    {
      label: '守护进程 PID',
      value: health !== null ? String(health.pid) : '—',
      subtext: health !== null ? `v${health.version}` : undefined,
    },
    {
      label: '运行时长',
      value: formatUptime(health?.startedAt),
    },
  ];

  if (initialLoading && settings === null) {
    return (
      <div className="flex flex-col gap-4">
        <div className="wmc-card grid grid-cols-2 gap-4 p-4 sm:grid-cols-4">
          {['g1', 'g2', 'g3', 'g4'].map((key) => (
            <div key={key} className="flex flex-col gap-2">
              <SkeletonBlock className="h-3 w-20" />
              <SkeletonBlock className="h-6 w-28" />
            </div>
          ))}
        </div>
        <div className="wmc-card p-4">
          <SkeletonBlock className="h-32 w-full" />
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
          <Button variant="secondary" size="sm" onClick={() => void loadSettings(false)}>
            重试
          </Button>
        </div>
      ) : null}

      <KpiStrip items={kpiItems} />

      <section className="wmc-card overflow-hidden" aria-label="本机数据目录">
        <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-4 py-2.5">
          <span className="text-[13px] font-semibold text-[var(--text-primary)]">数据目录</span>
          {settings !== null && settings.homeDir.length > 0 ? (
            <CopyButton text={settings.homeDir} label="复制路径" />
          ) : null}
        </div>
        <div className="px-4 py-3">
          <div
            className="truncate font-mono text-[12px] text-[var(--text-secondary)]"
            title={settings?.homeDir ?? ''}
          >
            {settings?.homeDir && settings.homeDir.length > 0 ? settings.homeDir : '—'}
          </div>
        </div>
      </section>

      <section className="wmc-card overflow-hidden" aria-label="日志保留策略">
        <form
          onSubmit={(event) => {
            void handleSaveLogging(event);
          }}
        >
          <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-4 py-2.5">
            <span className="text-[13px] font-semibold text-[var(--text-primary)]">
              日志保留策略
            </span>
            <Button variant="primary" size="sm" type="submit" loading={saving} disabled={!isDirty}>
              保存策略
            </Button>
          </div>

          <div className="flex flex-col gap-3 p-4">
            {formError !== null ? (
              <div
                role="alert"
                className="rounded-[var(--radius-sm)] border border-[var(--status-danger)] bg-[var(--status-danger-soft)] px-3 py-2 text-[12px] text-[var(--status-danger)]"
              >
                {formError}
              </div>
            ) : null}

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="flex flex-col gap-1">
                <label
                  htmlFor={retentionId}
                  className="text-[12px] font-medium text-[var(--text-secondary)]"
                >
                  日志保留天数
                </label>
                <Input
                  id={retentionId}
                  size="md"
                  type="number"
                  min={1}
                  max={3650}
                  value={retentionDays}
                  onChange={(event) => setRetentionDays(event.target.value)}
                  className="font-mono tabular-nums"
                />
              </div>

              <div className="flex flex-col gap-1">
                <label
                  htmlFor={maxRowsId}
                  className="text-[12px] font-medium text-[var(--text-secondary)]"
                >
                  最大日志条数
                </label>
                <Input
                  id={maxRowsId}
                  size="md"
                  type="number"
                  min={100}
                  max={5000000}
                  value={maxRows}
                  onChange={(event) => setMaxRows(event.target.value)}
                  className="font-mono tabular-nums"
                />
              </div>
            </div>
          </div>
        </form>
      </section>

      <section className="wmc-card overflow-hidden" aria-label="守护进程控制">
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
          <span className="text-[13px] font-semibold text-[var(--text-primary)]">守护进程</span>

          {confirmShutdown ? (
            <div className="flex items-center gap-1.5">
              <Button
                variant="danger"
                size="sm"
                loading={shuttingDown}
                onClick={() => void handleShutdown()}
              >
                确认停止
              </Button>
              <Button
                variant="secondary"
                size="sm"
                disabled={shuttingDown}
                onClick={() => setConfirmShutdown(false)}
              >
                取消
              </Button>
            </div>
          ) : (
            <Button
              variant="secondary"
              size="sm"
              icon={<Power size={13} aria-hidden="true" />}
              onClick={() => setConfirmShutdown(true)}
              className="text-[var(--status-danger)] hover:border-[var(--status-danger)]"
            >
              停止守护进程
            </Button>
          )}
        </div>
      </section>
    </div>
  );
}
