import type {
  OverviewHourlyBucket,
  OverviewProjectBreakdown,
  OverviewToolRanking,
} from '@wmc/shared';
import { BarChart3 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { EmptyState, SegmentedControl } from '../../components/ui';
import { formatCompactNumber, formatDurationMs, formatInteger } from '../shared/format';
import { HourlyBarChartSvg, type HourlyChartMetric } from './HourlyBarChartSvg';

export interface HourlyChartCardProps {
  readonly hourlyBuckets: readonly OverviewHourlyBucket[];
  readonly projectBreakdown: readonly OverviewProjectBreakdown[];
  readonly toolRanking: readonly OverviewToolRanking[];
}

type BreakdownDimension = 'project' | 'tool';

interface BreakdownRow {
  readonly key: string;
  readonly label: string;
  readonly calls: number;
  readonly avgDurationMs: number;
  readonly failedCount: number;
  readonly sharePercent: number;
  readonly colorVar: string;
}

const METRIC_OPTIONS = [
  { value: 'calls', label: '调用次数' },
  { value: 'duration', label: '平均耗时' },
] as const;

const DIMENSION_OPTIONS = [
  { value: 'project', label: '按项目' },
  { value: 'tool', label: '按工具' },
] as const;

const SWATCH_VARS = [
  'var(--accent-primary)',
  'var(--accent-indigo)',
  'var(--status-danger)',
  'var(--status-warning)',
  'var(--text-secondary)',
  'var(--text-muted)',
] as const;

function computeNiceMax(rawMax: number): number {
  if (rawMax <= 0) {
    return 4;
  }
  const magnitude = 10 ** Math.floor(Math.log10(rawMax));
  const normalized = rawMax / magnitude;
  if (normalized <= 1) {
    return magnitude;
  }
  if (normalized <= 2) {
    return 2 * magnitude;
  }
  if (normalized <= 5) {
    return 5 * magnitude;
  }
  return 10 * magnitude;
}

export function HourlyChartCard({
  hourlyBuckets,
  projectBreakdown,
  toolRanking,
}: HourlyChartCardProps) {
  const [metric, setMetric] = useState<HourlyChartMetric>('calls');
  const [dimension, setDimension] = useState<BreakdownDimension>('project');

  const buckets = useMemo<readonly OverviewHourlyBucket[]>(() => {
    if (hourlyBuckets.length > 0) {
      return hourlyBuckets;
    }
    return Array.from({ length: 24 }, (_, hour) => ({
      hour: `${String(hour).padStart(2, '0')}:00`,
      successCount: 0,
      execCount: 0,
      errorOrDeniedCount: 0,
      avgDurationMs: 0,
    }));
  }, [hourlyBuckets]);

  const maxValue = useMemo(() => {
    let peak = 0;
    for (const bucket of buckets) {
      const value =
        metric === 'calls'
          ? bucket.successCount + bucket.execCount + bucket.errorOrDeniedCount
          : bucket.avgDurationMs;
      if (value > peak) {
        peak = value;
      }
    }
    return computeNiceMax(peak);
  }, [buckets, metric]);

  const breakdownRows = useMemo<BreakdownRow[]>(() => {
    if (dimension === 'project') {
      const total = projectBreakdown.reduce((acc, item) => acc + item.calls, 0);
      return projectBreakdown.slice(0, 6).map((item, idx) => ({
        key: item.projectAlias,
        label: item.projectAlias,
        calls: item.calls,
        avgDurationMs: item.avgDurationMs,
        failedCount: item.errorOrDeniedCount,
        sharePercent: total > 0 ? Math.round((item.calls / total) * 100) : 0,
        colorVar: SWATCH_VARS[idx % SWATCH_VARS.length] ?? 'var(--accent-primary)',
      }));
    }

    const total = toolRanking.reduce((acc, item) => acc + item.calls, 0);
    return toolRanking.slice(0, 6).map((item, idx) => ({
      key: item.toolName,
      label: item.toolName,
      calls: item.calls,
      avgDurationMs: item.avgDurationMs,
      failedCount: item.failedCount,
      sharePercent: total > 0 ? Math.round((item.calls / total) * 100) : 0,
      colorVar: SWATCH_VARS[idx % SWATCH_VARS.length] ?? 'var(--accent-primary)',
    }));
  }, [dimension, projectBreakdown, toolRanking]);

  const maxBreakdownMetric = useMemo(() => {
    let peak = 0;
    for (const row of breakdownRows) {
      const val = metric === 'calls' ? row.calls : row.avgDurationMs;
      if (val > peak) {
        peak = val;
      }
    }
    return peak > 0 ? peak : 1;
  }, [breakdownRows, metric]);

  return (
    <section className="wmc-card overflow-hidden" aria-label="分时调用分布">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-4 py-2.5">
        <SegmentedControl
          options={METRIC_OPTIONS}
          value={metric}
          onChange={setMetric}
          ariaLabel="统计指标切换"
        />
        <div className="flex items-center gap-2">
          <span className="text-[11px] font-medium text-[var(--text-muted)]">分组维度</span>
          <SegmentedControl
            options={DIMENSION_OPTIONS}
            value={dimension}
            onChange={setDimension}
            ariaLabel="分布维度切换"
          />
        </div>
      </div>

      <div className="grid grid-cols-1 divide-y divide-[var(--border-subtle)] lg:grid-cols-[minmax(0,1.85fr)_minmax(248px,1fr)] lg:divide-x lg:divide-y-0">
        <HourlyBarChartSvg buckets={buckets} metric={metric} maxValue={maxValue} />

        <div className="flex flex-col justify-start px-4 py-3">
          {breakdownRows.length === 0 ? (
            <EmptyState
              icon={<BarChart3 size={20} />}
              message={dimension === 'project' ? '暂无项目调用分布' : '暂无工具调用分布'}
              className="min-h-[200px]"
            />
          ) : (
            <div className="flex flex-col gap-3">
              {breakdownRows.map((row) => {
                const barPercent = Math.max(
                  4,
                  Math.round(
                    ((metric === 'calls' ? row.calls : row.avgDurationMs) / maxBreakdownMetric) *
                      100,
                  ),
                );
                return (
                  <div key={row.key} className="min-w-0">
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex min-w-0 items-center gap-2">
                        <span
                          aria-hidden="true"
                          className="h-2 w-2 shrink-0 rounded-[2px]"
                          style={{ backgroundColor: row.colorVar }}
                        />
                        <span
                          className="truncate font-mono text-[12px] font-semibold text-[var(--text-primary)]"
                          title={row.label}
                        >
                          {row.label}
                        </span>
                      </span>
                      <span className="shrink-0 font-mono text-[12px] font-semibold text-[var(--text-primary)] tabular-nums">
                        {metric === 'calls'
                          ? formatCompactNumber(row.calls)
                          : formatDurationMs(row.avgDurationMs)}
                      </span>
                    </div>
                    <div className="mt-1.5 h-[3px] w-full overflow-hidden rounded-full bg-[var(--bg-subtle)]">
                      <div
                        className="h-full rounded-full transition-[width] duration-[var(--duration-fast)] ease-[var(--ease-standard)]"
                        style={{
                          width: `${barPercent}%`,
                          backgroundColor: row.colorVar,
                        }}
                      />
                    </div>
                    <div className="mt-1 flex items-center justify-between gap-2 text-[11px] leading-[16px] text-[var(--text-muted)] tabular-nums">
                      <span className="truncate">
                        {formatInteger(row.calls)} 次 · 平均 {formatDurationMs(row.avgDurationMs)} ·{' '}
                        {row.sharePercent}%
                      </span>
                      {row.failedCount > 0 ? (
                        <span className="shrink-0 text-[var(--status-danger)]">
                          异常 {row.failedCount}
                        </span>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
