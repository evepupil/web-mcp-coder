import type { ActivityLogEntry } from '@wmc/shared';
import { ScrollText } from 'lucide-react';
import { Button, EmptyState, StatusDot } from '../../components/ui';
import {
  formatDurationMs,
  formatInteger,
  formatLogStatusLabel,
  formatSourceLabel,
  formatTimeWithMs,
} from '../shared/format';
import { getLogStatusTone } from './LogDetailDrawer';

export interface LogsTableProps {
  readonly items: readonly ActivityLogEntry[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
  readonly selectedId: string | null;
  readonly onSelect: (entry: ActivityLogEntry) => void;
  readonly onPageChange: (nextPage: number) => void;
}

export function LogsTable({
  items,
  total,
  page,
  pageSize,
  selectedId,
  onSelect,
  onPageChange,
}: LogsTableProps) {
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const rangeStart = total === 0 ? 0 : page * pageSize + 1;
  const rangeEnd = Math.min(total, (page + 1) * pageSize);

  return (
    <section className="wmc-card overflow-hidden" aria-label="调用日志列表">
      {items.length === 0 ? (
        <EmptyState icon={<ScrollText size={20} />} message="当前筛选条件下无调用记录" />
      ) : (
        <>
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left">
              <thead>
                <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 text-[11px] leading-[16px] font-medium text-[var(--text-muted)]">
                  <th className="w-[108px] px-4 py-2 font-medium">时间</th>
                  <th className="w-[84px] px-3 py-2 font-medium">来源</th>
                  <th className="w-[120px] px-3 py-2 font-medium">项目</th>
                  <th className="w-[148px] px-3 py-2 font-medium">工具</th>
                  <th className="px-3 py-2 font-medium">目标路径 / 命令</th>
                  <th className="w-[84px] px-3 py-2 text-right font-medium">耗时</th>
                  <th className="w-[96px] px-4 py-2 text-right font-medium">状态</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)] text-[12px] leading-[18px]">
                {items.map((entry) => {
                  const isSelected = selectedId === entry.id;
                  const summary =
                    entry.targetSummary.length > 0 ? entry.targetSummary : entry.resultSummary;

                  return (
                    <tr
                      key={entry.id}
                      tabIndex={0}
                      onClick={() => onSelect(entry)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' || event.key === ' ') {
                          event.preventDefault();
                          onSelect(entry);
                        }
                      }}
                      className={`h-[38px] cursor-pointer transition-colors duration-[var(--duration-fast)] ${
                        isSelected
                          ? 'bg-[var(--accent-indigo-soft)]'
                          : 'bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)]'
                      }`}
                    >
                      <td className="px-4 py-2 font-mono text-[var(--text-muted)] tabular-nums whitespace-nowrap">
                        {formatTimeWithMs(entry.timestamp)}
                      </td>
                      <td className="px-3 py-2 text-[var(--text-secondary)] whitespace-nowrap">
                        {formatSourceLabel(entry.source)}
                      </td>
                      <td className="max-w-[130px] truncate px-3 py-2 font-mono text-[var(--text-primary)]">
                        <span title={entry.projectAlias ?? ''}>{entry.projectAlias ?? '—'}</span>
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap">
                        <span className="inline-block rounded-[var(--radius-xs)] bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[11px] font-medium text-[var(--text-primary)]">
                          {entry.toolName}
                        </span>
                      </td>
                      <td className="max-w-[320px] truncate px-3 py-2 font-mono text-[var(--text-secondary)]">
                        <span title={summary}>{summary.length > 0 ? summary : '—'}</span>
                      </td>
                      <td
                        className={`px-3 py-2 text-right font-mono tabular-nums whitespace-nowrap ${
                          entry.durationMs >= 1_000
                            ? 'font-medium text-[var(--status-warning)]'
                            : 'text-[var(--text-secondary)]'
                        }`}
                      >
                        {formatDurationMs(entry.durationMs)}
                      </td>
                      <td className="px-4 py-2 text-right whitespace-nowrap">
                        <StatusDot
                          tone={getLogStatusTone(entry.status)}
                          label={formatLogStatusLabel(entry.status)}
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="flex items-center justify-between gap-2 border-t border-[var(--border-subtle)] px-4 py-2 text-[11px] text-[var(--text-muted)] tabular-nums">
            <span>
              {formatInteger(rangeStart)} - {formatInteger(rangeEnd)} / 共 {formatInteger(total)} 条
            </span>
            {totalPages > 1 ? (
              <div className="flex items-center gap-1.5">
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={page <= 0}
                  onClick={() => onPageChange(Math.max(0, page - 1))}
                >
                  上一页
                </Button>
                <span className="px-1.5 font-mono">
                  {page + 1} / {totalPages}
                </span>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={page + 1 >= totalPages}
                  onClick={() => onPageChange(Math.min(totalPages - 1, page + 1))}
                >
                  下一页
                </Button>
              </div>
            ) : null}
          </div>
        </>
      )}
    </section>
  );
}
