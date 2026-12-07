import type { TunnelRuntimeStatus } from '@wmc/shared';
import { CopyButton } from '../ui/CopyButton';
import { describeTunnelStatus, formatCompactCalls } from './nav-config';

export interface TunnelSparklineCardProps {
  readonly tunnelStatus: TunnelRuntimeStatus | null;
  readonly tunnelMcpUrl: string | null;
  readonly sparklineValues: readonly number[];
  readonly totalCalls24h: number;
  readonly onOpenTunnel: () => void;
}

const SPARKLINE_WIDTH = 112;
const SPARKLINE_HEIGHT = 24;
const SPARKLINE_PADDING_Y = 3;

const DOT_TONE_CLASSES: Record<'success' | 'warning' | 'danger' | 'neutral', string> = {
  success: 'bg-[var(--status-success)]',
  warning: 'bg-[var(--status-warning)]',
  danger: 'bg-[var(--status-danger)]',
  neutral: 'bg-[var(--text-faint)]',
};

const TEXT_TONE_CLASSES: Record<'success' | 'warning' | 'danger' | 'neutral', string> = {
  success: 'text-[var(--status-success)]',
  warning: 'text-[var(--status-warning)]',
  danger: 'text-[var(--status-danger)]',
  neutral: 'text-[var(--text-muted)]',
};

function buildSparklineGeometry(values: readonly number[]): {
  readonly linePoints: string;
  readonly areaPoints: string;
} {
  const baselineY = SPARKLINE_HEIGHT - SPARKLINE_PADDING_Y;
  const safeValues = values.length >= 2 ? values : [0, 0];
  const maxVal = Math.max(...safeValues, 0);
  const usableHeight = SPARKLINE_HEIGHT - SPARKLINE_PADDING_Y * 2;
  const stepX = SPARKLINE_WIDTH / Math.max(1, safeValues.length - 1);

  const coords = safeValues.map((value, idx) => {
    const x = Number((idx * stepX).toFixed(2));
    const ratio = maxVal > 0 ? Math.max(0, value) / maxVal : 0;
    const y = Number((baselineY - ratio * usableHeight).toFixed(2));
    return `${x},${y}`;
  });

  const linePoints = coords.join(' ');
  const areaPoints = `0,${baselineY} ${linePoints} ${SPARKLINE_WIDTH},${baselineY}`;
  return { linePoints, areaPoints };
}

export function TunnelSparklineCard({
  tunnelStatus,
  tunnelMcpUrl,
  sparklineValues,
  totalCalls24h,
  onOpenTunnel,
}: TunnelSparklineCardProps) {
  const display = describeTunnelStatus(tunnelStatus);
  const { linePoints, areaPoints } = buildSparklineGeometry(sparklineValues);

  return (
    <div className="wmc-card px-3 py-2.5">
      <div className="flex items-center justify-between gap-1">
        <button
          type="button"
          onClick={onOpenTunnel}
          className="min-w-0 flex-1 text-left text-[11px] leading-4 font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] transition-colors"
        >
          公网隧道
        </button>
        {tunnelMcpUrl !== null && tunnelMcpUrl.length > 0 ? (
          <CopyButton text={tunnelMcpUrl} title="复制公网 MCP 地址" className="h-5 w-5" />
        ) : null}
      </div>

      <button type="button" onClick={onOpenTunnel} className="mt-1 block w-full text-left">
        <div className="flex items-center gap-1.5">
          <span
            aria-hidden="true"
            className={`h-1.5 w-1.5 shrink-0 rounded-full ${DOT_TONE_CLASSES[display.tone]} ${display.pulse ? 'wmc-pulse-dot' : ''}`.trim()}
          />
          <span
            className={`truncate text-[12px] leading-[18px] font-medium ${TEXT_TONE_CLASSES[display.tone]}`}
          >
            {display.cardLabel}
          </span>
        </div>

        <div className="mt-2 flex items-end justify-between gap-2">
          <svg
            width={SPARKLINE_WIDTH}
            height={SPARKLINE_HEIGHT}
            viewBox={`0 0 ${SPARKLINE_WIDTH} ${SPARKLINE_HEIGHT}`}
            className="min-w-0 flex-1 overflow-visible"
            aria-hidden="true"
          >
            <polygon points={areaPoints} fill="var(--accent-primary)" fillOpacity="0.1" />
            <polyline
              points={linePoints}
              fill="none"
              stroke="var(--accent-primary)"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
          <span
            className="shrink-0 text-[12px] leading-4 font-semibold text-[var(--text-primary)] tabular-nums"
            title={`近 24 小时调用 ${totalCalls24h} 次`}
          >
            {formatCompactCalls(totalCalls24h)}
          </span>
        </div>
      </button>
    </div>
  );
}
