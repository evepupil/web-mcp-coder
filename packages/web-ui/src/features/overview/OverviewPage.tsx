import type { OverviewStats, OverviewTimeRange, ProjectConfig } from '@wmc/shared';
import { RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { WebUiApiClient } from '../../api';
import {
  Button,
  type KpiItem,
  KpiStrip,
  SegmentedControl,
  Select,
  SkeletonBlock,
  TableSkeleton,
} from '../../components/ui';
import {
  extractErrorMessage,
  formatDurationMs,
  formatInteger,
  formatPercent,
} from '../shared/format';
import { HourlyChartCard } from './HourlyChartCard';
import { ToolRankingTable } from './ToolRankingTable';

export interface OverviewPageProps {
  readonly api: WebUiApiClient;
  readonly projects: readonly ProjectConfig[];
  readonly refreshSignal: number;
}

const RANGE_OPTIONS = [
  { value: 'today', label: '今天' },
  { value: '24h', label: '24 小时' },
  { value: '7d', label: '7 天' },
  { value: '30d', label: '30 天' },
  { value: 'all', label: '全部' },
] as const;

const CADENCE_OPTIONS = [
  { value: '0', label: '自动刷新：关' },
  { value: '2000', label: '2 秒' },
  { value: '5000', label: '5 秒' },
  { value: '15000', label: '15 秒' },
] as const;

export function OverviewPage({ api, projects, refreshSignal }: OverviewPageProps) {
  const [range, setRange] = useState<OverviewTimeRange>('24h');
  const [projectFilter, setProjectFilter] = useState<string>('');
  const [cadenceMs, setCadenceMs] = useState<string>('5000');
  const [stats, setStats] = useState<OverviewStats | null>(null);
  const [initialLoading, setInitialLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const hasLoadedRef = useRef(false);

  const loadStats = useCallback(
    async (silent: boolean) => {
      if (!silent && !hasLoadedRef.current) {
        setInitialLoading(true);
      }
      try {
        const next = await api.getOverview(
          range,
          projectFilter.length > 0 ? projectFilter : undefined,
        );
        setStats(next);
        setError(null);
        hasLoadedRef.current = true;
      } catch (err) {
        setError(extractErrorMessage(err, '加载调用概览失败'));
      } finally {
        setInitialLoading(false);
      }
    },
    [api, range, projectFilter],
  );

  useEffect(() => {
    void loadStats(hasLoadedRef.current || refreshSignal > 0);
  }, [loadStats, refreshSignal]);

  useEffect(() => {
    const interval = Number(cadenceMs);
    if (!Number.isFinite(interval) || interval <= 0) {
      return;
    }
    const timer = window.setInterval(() => {
      void loadStats(true);
    }, interval);
    return () => {
      window.clearInterval(timer);
    };
  }, [cadenceMs, loadStats]);

  const projectOptions = useMemo(
    () => [
      { value: '', label: '全部项目' },
      ...projects.map((p) => ({ value: p.alias, label: p.alias })),
    ],
    [projects],
  );

  const kpiItems = useMemo<KpiItem[]>(() => {
    if (stats === null) {
      return [];
    }
    const successAccent =
      stats.totalCalls === 0
        ? 'default'
        : stats.successRate >= 95
          ? 'emerald'
          : stats.successRate >= 80
            ? 'warning'
            : 'danger';

    return [
      {
        label: '总调用次数',
        value: formatInteger(stats.totalCalls),
        subtext: `读 ${formatInteger(stats.readCalls)} · 写 ${formatInteger(stats.writeCalls)} · 命令 ${formatInteger(stats.execCalls)}`,
      },
      {
        label: '平均耗时',
        value: formatDurationMs(stats.avgDurationMs),
        subtext: `P95 ${formatDurationMs(stats.p95DurationMs)}`,
        accent: stats.avgDurationMs >= 1_000 ? 'warning' : 'default',
      },
      {
        label: '成功率',
        value: stats.totalCalls === 0 ? '—' : formatPercent(stats.successRate),
        accent: successAccent,
        progressPercent: stats.totalCalls === 0 ? 0 : stats.successRate,
      },
      {
        label: '权限 / 越界拦截',
        value: formatInteger(stats.deniedCount),
        subtext: `执行失败 ${formatInteger(stats.errorCount)}`,
        accent: stats.deniedCount > 0 ? 'warning' : stats.errorCount > 0 ? 'danger' : 'default',
      },
      {
        label: '子代理轮次',
        value: formatInteger(stats.subagentTurns),
        subtext: `活跃项目 ${formatInteger(stats.activeProjects)}`,
      },
    ];
  }, [stats]);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <SegmentedControl
            options={RANGE_OPTIONS}
            value={range}
            onChange={setRange}
            ariaLabel="统计时间范围"
          />
          <Select
            value={projectFilter}
            onChange={setProjectFilter}
            options={projectOptions}
            ariaLabel="筛选项目"
            className="w-[152px]"
          />
        </div>

        <div className="flex items-center gap-1.5">
          <RefreshCw size={12} aria-hidden="true" className="text-[var(--text-muted)]" />
          <Select
            value={cadenceMs}
            onChange={setCadenceMs}
            options={CADENCE_OPTIONS}
            ariaLabel="自动刷新间隔"
            className="w-[116px]"
          />
        </div>
      </div>

      {error !== null ? (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-[var(--radius-md)] border border-[var(--status-danger)] bg-[var(--status-danger-soft)] px-3.5 py-2 text-[12px] text-[var(--status-danger)]"
        >
          <span className="truncate">{error}</span>
          <Button variant="secondary" size="sm" onClick={() => void loadStats(false)}>
            重试
          </Button>
        </div>
      ) : null}

      {initialLoading && stats === null ? (
        <div className="flex flex-col gap-4">
          <div className="wmc-card grid grid-cols-2 gap-4 p-4 sm:grid-cols-5">
            {['k1', 'k2', 'k3', 'k4', 'k5'].map((key) => (
              <div key={key} className="flex flex-col gap-2">
                <SkeletonBlock className="h-3 w-16" />
                <SkeletonBlock className="h-6 w-24" />
                <SkeletonBlock className="h-3 w-28" />
              </div>
            ))}
          </div>
          <div className="wmc-card p-4">
            <SkeletonBlock className="h-[240px] w-full" />
          </div>
          <TableSkeleton rows={5} cols={5} />
        </div>
      ) : stats !== null ? (
        <>
          <KpiStrip items={kpiItems} />
          <HourlyChartCard
            hourlyBuckets={stats.hourlyBuckets}
            projectBreakdown={stats.projectBreakdown}
            toolRanking={stats.toolRanking}
          />
          <ToolRankingTable items={stats.toolRanking} />
        </>
      ) : null}
    </div>
  );
}
