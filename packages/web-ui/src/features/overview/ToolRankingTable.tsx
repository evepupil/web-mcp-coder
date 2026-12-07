import type { OverviewToolRanking } from '@wmc/shared';
import { Wrench } from 'lucide-react';
import { EmptyState } from '../../components/ui';
import { formatDurationMs, formatInteger } from '../shared/format';

export interface ToolRankingTableProps {
  readonly items: readonly OverviewToolRanking[];
}

export function ToolRankingTable({ items }: ToolRankingTableProps) {
  return (
    <section className="wmc-card overflow-hidden" aria-label="工具耗时排行">
      <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-4 py-2.5">
        <span className="text-[13px] leading-[20px] font-semibold text-[var(--text-primary)]">
          工具耗时排行
        </span>
        <span className="text-[11px] font-medium text-[var(--text-muted)] tabular-nums">
          {items.length} 项
        </span>
      </div>

      {items.length === 0 ? (
        <EmptyState icon={<Wrench size={20} />} message="当前时间范围内无工具调用数据" />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left">
            <thead>
              <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 text-[11px] leading-[16px] font-medium text-[var(--text-muted)]">
                <th className="px-4 py-2 font-medium">工具</th>
                <th className="px-4 py-2 text-right font-medium">调用次数</th>
                <th className="px-4 py-2 text-right font-medium">平均耗时</th>
                <th className="px-4 py-2 text-right font-medium">最大耗时</th>
                <th className="px-4 py-2 text-right font-medium">失败 / 拦截</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-subtle)] text-[12px] leading-[18px]">
              {items.map((item) => (
                <tr
                  key={item.toolName}
                  className="h-[38px] bg-[var(--bg-surface)] transition-colors duration-[var(--duration-fast)] hover:bg-[var(--bg-hover)]"
                >
                  <td className="px-4 py-2 font-mono font-medium text-[var(--text-primary)]">
                    {item.toolName}
                  </td>
                  <td className="px-4 py-2 text-right font-mono text-[var(--text-secondary)] tabular-nums">
                    {formatInteger(item.calls)}
                  </td>
                  <td
                    className={`px-4 py-2 text-right font-mono tabular-nums ${
                      item.avgDurationMs >= 1_000
                        ? 'font-medium text-[var(--status-warning)]'
                        : 'text-[var(--text-secondary)]'
                    }`}
                  >
                    {formatDurationMs(item.avgDurationMs)}
                  </td>
                  <td
                    className={`px-4 py-2 text-right font-mono tabular-nums ${
                      item.maxDurationMs >= 1_000
                        ? 'font-medium text-[var(--status-warning)]'
                        : 'text-[var(--text-muted)]'
                    }`}
                  >
                    {formatDurationMs(item.maxDurationMs)}
                  </td>
                  <td
                    className={`px-4 py-2 text-right font-mono tabular-nums ${
                      item.failedCount > 0
                        ? 'font-medium text-[var(--status-danger)]'
                        : 'text-[var(--text-faint)]'
                    }`}
                  >
                    {formatInteger(item.failedCount)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
