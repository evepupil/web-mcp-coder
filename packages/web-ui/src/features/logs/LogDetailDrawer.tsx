import type { ActivityLogEntry, ToolCallStatus } from '@wmc/shared';
import { CopyButton, Drawer, StatusDot, type StatusDotTone } from '../../components/ui';
import {
  formatDateTime,
  formatDurationMs,
  formatJsonPretty,
  formatLogStatusLabel,
  formatSourceLabel,
} from '../shared/format';
import { DiffViewer } from './DiffViewer';

export interface LogDetailDrawerProps {
  readonly entry: ActivityLogEntry | null;
  readonly onClose: () => void;
}

export function getLogStatusTone(status: ToolCallStatus): StatusDotTone {
  switch (status) {
    case 'success':
      return 'success';
    case 'denied':
    case 'out_of_bounds':
      return 'warning';
    case 'error':
      return 'danger';
  }
}

export function LogDetailDrawer({ entry, onClose }: LogDetailDrawerProps) {
  if (entry === null) {
    return (
      <Drawer open={false} onClose={onClose} title="">
        <div />
      </Drawer>
    );
  }

  const formattedArgs = formatJsonPretty(entry.argsJson);
  const hasDiff = entry.diffText !== null && entry.diffText.length > 0;
  const hasCommandOutput = entry.commandOutput !== null || entry.exitCode !== null;

  return (
    <Drawer
      open={true}
      onClose={onClose}
      title={entry.toolName}
      subtitle={entry.targetSummary.length > 0 ? entry.targetSummary : entry.id}
      headerExtra={
        <div className="flex items-center gap-2.5">
          {entry.projectAlias !== null && entry.projectAlias.length > 0 ? (
            <span className="rounded-[var(--radius-xs)] bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[11px] font-medium text-[var(--text-secondary)]">
              {entry.projectAlias}
            </span>
          ) : null}
          <span
            className={`font-mono text-[12px] font-medium tabular-nums ${
              entry.durationMs >= 1_000
                ? 'text-[var(--status-warning)]'
                : 'text-[var(--text-secondary)]'
            }`}
          >
            {formatDurationMs(entry.durationMs)}
          </span>
          <StatusDot
            tone={getLogStatusTone(entry.status)}
            label={formatLogStatusLabel(entry.status)}
          />
        </div>
      }
    >
      <div className="flex flex-col gap-4">
        {/* 元数据紧凑网格 */}
        <section className="grid grid-cols-2 gap-x-4 gap-y-2.5 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 text-[12px]">
          <div className="min-w-0">
            <div className="text-[11px] text-[var(--text-muted)]">时间</div>
            <div className="mt-0.5 font-mono text-[var(--text-primary)] tabular-nums">
              {formatDateTime(entry.timestamp)}
            </div>
          </div>
          <div className="min-w-0">
            <div className="text-[11px] text-[var(--text-muted)]">来源</div>
            <div className="mt-0.5 text-[var(--text-primary)]">
              {formatSourceLabel(entry.source)}
            </div>
          </div>
          <div className="min-w-0">
            <div className="text-[11px] text-[var(--text-muted)]">项目</div>
            <div className="mt-0.5 truncate font-mono text-[var(--text-primary)]">
              {entry.projectAlias ?? '—'}
            </div>
          </div>
          <div className="min-w-0">
            <div className="text-[11px] text-[var(--text-muted)]">耗时</div>
            <div className="mt-0.5 font-mono text-[var(--text-primary)] tabular-nums">
              {entry.durationMs} ms
            </div>
          </div>
          {entry.errorCode !== null && entry.errorCode.length > 0 ? (
            <div className="col-span-2 min-w-0">
              <div className="text-[11px] text-[var(--text-muted)]">错误码</div>
              <div className="mt-0.5 font-mono text-[var(--status-danger)]">{entry.errorCode}</div>
            </div>
          ) : null}
          {entry.sessionId !== null && entry.sessionId.length > 0 ? (
            <div className="col-span-2 min-w-0">
              <div className="text-[11px] text-[var(--text-muted)]">会话 ID</div>
              <div className="mt-0.5 flex items-center gap-1.5">
                <span
                  className="truncate font-mono text-[var(--text-primary)]"
                  title={entry.sessionId}
                >
                  {entry.sessionId}
                </span>
                <CopyButton text={entry.sessionId} title="复制会话 ID" />
              </div>
            </div>
          ) : null}
          {entry.resultSummary.length > 0 ? (
            <div className="col-span-2 min-w-0">
              <div className="text-[11px] text-[var(--text-muted)]">执行摘要</div>
              <div className="mt-0.5 break-words text-[var(--text-secondary)]">
                {entry.resultSummary}
              </div>
            </div>
          ) : null}
        </section>

        {/* 调用参数 JSON */}
        <section className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[12px] font-semibold text-[var(--text-primary)]">入参 JSON</span>
            <CopyButton text={formattedArgs} label="复制 JSON" />
          </div>
          <pre className="m-0 max-h-[220px] overflow-auto rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-subtle)] p-3 font-mono text-[12px] leading-[18px] text-[var(--text-primary)]">
            {formattedArgs}
          </pre>
        </section>

        {/* 文件变更 Diff */}
        {hasDiff && entry.diffText !== null ? (
          <section className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[12px] font-semibold text-[var(--text-primary)]">
                文件变更 Diff
              </span>
              <CopyButton text={entry.diffText} label="复制 Diff" />
            </div>
            <DiffViewer diffText={entry.diffText} />
          </section>
        ) : null}

        {/* 命令输出与退出码 */}
        {hasCommandOutput ? (
          <section className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="text-[12px] font-semibold text-[var(--text-primary)]">
                  终端输出
                </span>
                {entry.exitCode !== null ? (
                  <span
                    className={`rounded-[var(--radius-xs)] px-1.5 py-0.5 font-mono text-[11px] font-medium tabular-nums ${
                      entry.exitCode === 0
                        ? 'bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]'
                        : 'bg-[var(--status-danger-soft)] text-[var(--status-danger)]'
                    }`}
                  >
                    exit {entry.exitCode}
                  </span>
                ) : null}
              </div>
              {entry.commandOutput !== null && entry.commandOutput.length > 0 ? (
                <CopyButton text={entry.commandOutput} label="复制输出" />
              ) : null}
            </div>
            <pre className="m-0 max-h-[260px] overflow-auto rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-subtle)] p-3 font-mono text-[12px] leading-[18px] text-[var(--text-primary)] whitespace-pre-wrap break-all">
              {entry.commandOutput !== null && entry.commandOutput.length > 0
                ? entry.commandOutput
                : '(无输出)'}
            </pre>
          </section>
        ) : null}
      </div>
    </Drawer>
  );
}
