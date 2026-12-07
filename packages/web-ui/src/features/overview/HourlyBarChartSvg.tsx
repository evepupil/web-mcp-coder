import type { OverviewHourlyBucket } from '@wmc/shared';
import { useState } from 'react';
import { formatCompactNumber, formatDurationMs, formatInteger } from '../shared/format';

export type HourlyChartMetric = 'calls' | 'duration';

export interface HourlyBarChartSvgProps {
  readonly buckets: readonly OverviewHourlyBucket[];
  readonly metric: HourlyChartMetric;
  readonly maxValue: number;
}

const SVG_WIDTH = 640;
const SVG_HEIGHT = 216;
const PAD_LEFT = 46;
const PAD_RIGHT = 12;
const PAD_TOP = 14;
const PAD_BOTTOM = 28;
const PLOT_WIDTH = SVG_WIDTH - PAD_LEFT - PAD_RIGHT;
const PLOT_HEIGHT = SVG_HEIGHT - PAD_TOP - PAD_BOTTOM;

function formatAxisTick(value: number, metric: HourlyChartMetric): string {
  if (metric === 'duration') {
    if (value === 0) {
      return '0';
    }
    if (value >= 1_000) {
      return `${(value / 1_000).toFixed(1).replace(/\.0$/, '')}s`;
    }
    return `${Math.round(value)}ms`;
  }
  return formatCompactNumber(value);
}

function toLocalHourBuckets(
  buckets: readonly OverviewHourlyBucket[],
): readonly OverviewHourlyBucket[] {
  if (buckets.length !== 24) {
    return buckets;
  }
  const offsetHours = -Math.round(new Date().getTimezoneOffset() / 60);
  return Array.from({ length: 24 }, (_, localHour) => {
    const utcHour = (((localHour - offsetHours) % 24) + 24) % 24;
    const source = buckets[utcHour];
    return {
      hour: `${String(localHour).padStart(2, '0')}:00`,
      successCount: source?.successCount ?? 0,
      execCount: source?.execCount ?? 0,
      errorOrDeniedCount: source?.errorOrDeniedCount ?? 0,
      avgDurationMs: source?.avgDurationMs ?? 0,
    };
  });
}

export function HourlyBarChartSvg({ buckets, metric, maxValue }: HourlyBarChartSvgProps) {
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);
  const localBuckets = toLocalHourBuckets(buckets);

  const hoveredBucket = hoveredIndex !== null ? (localBuckets[hoveredIndex] ?? null) : null;
  const stepX = PLOT_WIDTH / Math.max(1, localBuckets.length);
  const barWidth = Math.max(6, Math.min(16, stepX - 6));
  const yTicks = [0, 0.25, 0.5, 0.75, 1];

  return (
    <div className="relative px-4 pt-3 pb-3">
      <svg
        role="img"
        viewBox={`0 0 ${SVG_WIDTH} ${SVG_HEIGHT}`}
        className="h-[216px] w-full overflow-visible"
        onMouseLeave={() => setHoveredIndex(null)}
      >
        <title>24 小时分时调用与耗时分布图</title>

        {yTicks.map((ratio) => {
          const y = PAD_TOP + PLOT_HEIGHT * (1 - ratio);
          const tickValue = maxValue * ratio;
          return (
            <g key={ratio}>
              <line
                x1={PAD_LEFT}
                x2={SVG_WIDTH - PAD_RIGHT}
                y1={y}
                y2={y}
                stroke={ratio === 0 ? 'var(--border-default)' : 'var(--border-subtle)'}
                strokeWidth="1"
                strokeDasharray={ratio === 0 ? undefined : '2 2'}
              />
              <text
                x={PAD_LEFT - 8}
                y={y + 3.5}
                textAnchor="end"
                fill="var(--text-faint)"
                fontSize="10"
                style={{ fontVariantNumeric: 'tabular-nums' }}
              >
                {formatAxisTick(tickValue, metric)}
              </text>
            </g>
          );
        })}

        {localBuckets.map((bucket, index) => {
          const slotX = PAD_LEFT + index * stepX;
          const barX = slotX + (stepX - barWidth) / 2;
          const isHovered = hoveredIndex === index;
          const baseY = PAD_TOP + PLOT_HEIGHT;

          if (metric === 'duration') {
            const height =
              bucket.avgDurationMs > 0
                ? Math.max(2, (bucket.avgDurationMs / maxValue) * PLOT_HEIGHT)
                : 0;
            const fillColor =
              bucket.avgDurationMs >= 1_000 ? 'var(--status-warning)' : 'var(--accent-indigo)';
            return (
              <g key={bucket.hour} onMouseEnter={() => setHoveredIndex(index)}>
                <rect
                  x={slotX}
                  y={PAD_TOP}
                  width={stepX}
                  height={PLOT_HEIGHT}
                  fill={isHovered ? 'var(--bg-hover)' : 'transparent'}
                  rx="2"
                />
                {height > 0 ? (
                  <rect
                    x={barX}
                    y={baseY - height}
                    width={barWidth}
                    height={height}
                    fill={fillColor}
                    rx="1.5"
                  />
                ) : null}
                {index % 2 === 0 ? (
                  <text
                    x={slotX + stepX / 2}
                    y={SVG_HEIGHT - 8}
                    textAnchor="middle"
                    fill="var(--text-faint)"
                    fontSize="10"
                    style={{ fontVariantNumeric: 'tabular-nums' }}
                  >
                    {bucket.hour}
                  </text>
                ) : null}
              </g>
            );
          }

          const total = bucket.successCount + bucket.execCount + bucket.errorOrDeniedCount;
          const successH = total > 0 ? (bucket.successCount / maxValue) * PLOT_HEIGHT : 0;
          const execH = total > 0 ? (bucket.execCount / maxValue) * PLOT_HEIGHT : 0;
          const errH = total > 0 ? (bucket.errorOrDeniedCount / maxValue) * PLOT_HEIGHT : 0;

          const successY = baseY - successH;
          const execY = successY - execH;
          const errY = execY - errH;

          return (
            <g key={bucket.hour} onMouseEnter={() => setHoveredIndex(index)}>
              <rect
                x={slotX}
                y={PAD_TOP}
                width={stepX}
                height={PLOT_HEIGHT}
                fill={isHovered ? 'var(--bg-hover)' : 'transparent'}
                rx="2"
              />
              {successH > 0 ? (
                <rect
                  x={barX}
                  y={successY}
                  width={barWidth}
                  height={Math.max(1.5, successH)}
                  fill="var(--accent-primary)"
                  rx="1"
                />
              ) : null}
              {execH > 0 ? (
                <rect
                  x={barX}
                  y={execY}
                  width={barWidth}
                  height={Math.max(1.5, execH)}
                  fill="var(--accent-indigo)"
                  rx="1"
                />
              ) : null}
              {errH > 0 ? (
                <rect
                  x={barX}
                  y={errY}
                  width={barWidth}
                  height={Math.max(1.5, errH)}
                  fill="var(--status-danger)"
                  rx="1"
                />
              ) : null}
              {index % 2 === 0 ? (
                <text
                  x={slotX + stepX / 2}
                  y={SVG_HEIGHT - 8}
                  textAnchor="middle"
                  fill="var(--text-faint)"
                  fontSize="10"
                  style={{ fontVariantNumeric: 'tabular-nums' }}
                >
                  {bucket.hour}
                </text>
              ) : null}
            </g>
          );
        })}
      </svg>

      {hoveredBucket !== null ? (
        <div className="pointer-events-none absolute top-3 right-4 rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-2 text-[11px] leading-[16px] shadow-[var(--shadow-popover)] tabular-nums">
          <div className="font-mono font-semibold text-[var(--text-primary)]">
            {hoveredBucket.hour}
          </div>
          <div className="mt-1 flex items-center justify-between gap-4 text-[var(--text-secondary)]">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-[2px] bg-[var(--accent-primary)]" />
              读写成功
            </span>
            <span className="font-medium">{formatInteger(hoveredBucket.successCount)}</span>
          </div>
          <div className="flex items-center justify-between gap-4 text-[var(--text-secondary)]">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-[2px] bg-[var(--accent-indigo)]" />
              命令执行
            </span>
            <span className="font-medium">{formatInteger(hoveredBucket.execCount)}</span>
          </div>
          <div className="flex items-center justify-between gap-4 text-[var(--text-secondary)]">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-[2px] bg-[var(--status-danger)]" />
              拦截/失败
            </span>
            <span className="font-medium">{formatInteger(hoveredBucket.errorOrDeniedCount)}</span>
          </div>
          <div className="mt-1 flex items-center justify-between gap-4 border-t border-[var(--border-subtle)] pt-1 text-[var(--text-muted)]">
            <span>平均耗时</span>
            <span className="font-mono font-medium text-[var(--text-primary)]">
              {formatDurationMs(hoveredBucket.avgDurationMs)}
            </span>
          </div>
        </div>
      ) : null}

      <div className="mt-1.5 flex flex-wrap items-center gap-4 px-1 text-[11px] text-[var(--text-muted)]">
        {metric === 'calls' ? (
          <>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-[2px] bg-[var(--accent-primary)]" />
              读写成功
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-[2px] bg-[var(--accent-indigo)]" />
              命令执行
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-[2px] bg-[var(--status-danger)]" />
              拦截 / 失败
            </span>
          </>
        ) : (
          <>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-[2px] bg-[var(--accent-indigo)]" />
              正常耗时 (&lt; 1s)
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-[2px] bg-[var(--status-warning)]" />
              慢调用 (&ge; 1s)
            </span>
          </>
        )}
      </div>
    </div>
  );
}
