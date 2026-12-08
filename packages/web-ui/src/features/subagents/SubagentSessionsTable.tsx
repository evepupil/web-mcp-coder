import type { SubagentSession, SubagentSessionStatus } from '@wmc/shared';
import { Bot, ExternalLink, XCircle } from 'lucide-react';
import { useMemo, useState } from 'react';
import {
  Button,
  CopyButton,
  EmptyState,
  SegmentedControl,
  StatusDot,
  type StatusDotTone,
} from '../../components/ui';
import {
  formatDateTime,
  formatInteger,
  formatRelativeTime,
  formatSessionStatusLabel,
} from '../shared/format';

export interface SubagentSessionsTableProps {
  readonly sessions: readonly SubagentSession[];
  readonly openingId: string | null;
  readonly closingId: string | null;
  readonly onOpenHeaded: (sessionId: string) => void;
  readonly onCloseSession: (sessionId: string) => void;
}

type SessionFilterMode = 'all' | 'active' | 'closed';

const FILTER_OPTIONS = [
  { value: 'all', label: '全部' },
  { value: 'active', label: '活跃' },
  { value: 'closed', label: '已关闭' },
] as const;

function getSessionStatusMeta(status: SubagentSessionStatus): {
  readonly tone: StatusDotTone;
  readonly pulse: boolean;
} {
  switch (status) {
    case 'idle':
      return { tone: 'success', pulse: false };
    case 'running':
      return { tone: 'success', pulse: true };
    case 'error':
      return { tone: 'danger', pulse: false };
    case 'closed':
      return { tone: 'neutral', pulse: false };
  }
}

export function SubagentSessionsTable({
  sessions,
  openingId,
  closingId,
  onOpenHeaded,
  onCloseSession,
}: SubagentSessionsTableProps) {
  const [filterMode, setFilterMode] = useState<SessionFilterMode>('all');

  const filtered = useMemo(() => {
    if (filterMode === 'active') {
      return sessions.filter((item) => item.status !== 'closed');
    }
    if (filterMode === 'closed') {
      return sessions.filter((item) => item.status === 'closed');
    }
    return sessions;
  }, [sessions, filterMode]);

  return (
    <section className="wmc-card overflow-hidden" aria-label="子代理会话列表">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-4 py-2.5">
        <div className="flex items-center gap-2">
          <span className="text-[13px] font-semibold text-[var(--text-primary)]">会话列表</span>
          <span className="text-[11px] font-medium text-[var(--text-muted)] tabular-nums">
            {filtered.length}
          </span>
        </div>
        <SegmentedControl
          options={FILTER_OPTIONS}
          value={filterMode}
          onChange={setFilterMode}
          ariaLabel="筛选会话状态"
        />
      </div>

      {filtered.length === 0 ? (
        <EmptyState icon={<Bot size={20} />} message="暂无子代理会话" />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left">
            <thead>
              <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 text-[11px] leading-[16px] font-medium text-[var(--text-muted)]">
                <th className="w-[168px] px-3 py-2 font-medium whitespace-nowrap">session_id</th>
                <th className="w-[132px] px-2.5 py-2 font-medium whitespace-nowrap">Provider</th>
                <th className="w-[120px] px-2.5 py-2 font-medium whitespace-nowrap">项目</th>
                <th className="w-[52px] px-2.5 py-2 text-right font-medium whitespace-nowrap">
                  轮次
                </th>
                <th className="w-[82px] px-2.5 py-2 font-medium whitespace-nowrap">最后活跃</th>
                <th className="w-[116px] px-2.5 py-2 font-medium whitespace-nowrap">状态</th>
                <th className="w-[148px] px-3 py-2 text-right font-medium whitespace-nowrap">
                  操作
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-subtle)] text-[12px] leading-[18px]">
              {filtered.map((session) => {
                const statusMeta = getSessionStatusMeta(session.status);
                const isClosed = session.status === 'closed';
                const isRunning = session.status === 'running';
                return (
                  <tr
                    key={session.sessionId}
                    className={`h-[40px] bg-[var(--bg-surface)] transition-colors duration-[var(--duration-fast)] hover:bg-[var(--bg-hover)] ${
                      isClosed ? 'opacity-60' : ''
                    }`}
                  >
                    <td className="max-w-[164px] px-3 py-2">
                      <div className="flex items-center gap-1 min-w-0">
                        <span
                          className="truncate font-mono text-[var(--text-primary)]"
                          title={session.sessionId}
                        >
                          {session.sessionId}
                        </span>
                        <CopyButton text={session.sessionId} title="复制 session_id" />
                      </div>
                    </td>
                    <td className="px-2.5 py-2 whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        <span className="font-mono text-[var(--text-secondary)]">
                          {session.provider}
                        </span>
                        <span
                          className={`rounded-[var(--radius-sm)] border px-1.5 py-0.5 text-[10px] leading-[12px] font-medium ${
                            session.mode === 'task'
                              ? 'border-[var(--accent-primary)]/30 bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]'
                              : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-muted)]'
                          }`}
                        >
                          {session.mode === 'task' ? '任务' : '对话'}
                        </span>
                      </div>
                    </td>
                    <td className="max-w-[120px] truncate px-2.5 py-2 font-mono font-medium text-[var(--text-primary)]">
                      <span title={session.projectAlias}>{session.projectAlias}</span>
                    </td>
                    <td className="px-2.5 py-2 text-right font-mono text-[var(--text-secondary)] tabular-nums">
                      {formatInteger(session.turnCount)}
                    </td>
                    <td
                      className="px-2.5 py-2 text-[var(--text-muted)] tabular-nums whitespace-nowrap"
                      title={formatDateTime(session.lastActiveAt)}
                    >
                      {formatRelativeTime(session.lastActiveAt)}
                    </td>
                    <td className="px-2.5 py-2 whitespace-nowrap">
                      <div className="flex flex-col">
                        <StatusDot
                          tone={statusMeta.tone}
                          label={formatSessionStatusLabel(session.status)}
                          pulse={statusMeta.pulse}
                        />
                        {isRunning &&
                        session.progressText !== null &&
                        session.progressText.length > 0 ? (
                          <span
                            className="max-w-[132px] truncate text-[10px] text-[var(--text-muted)]"
                            title={session.progressText}
                          >
                            {session.progressText}
                          </span>
                        ) : null}
                        {session.lastError !== null && session.lastError.length > 0 ? (
                          <span
                            className="max-w-[132px] truncate text-[10px] text-[var(--status-danger)]"
                            title={session.lastError}
                          >
                            {session.lastError}
                          </span>
                        ) : null}
                      </div>
                    </td>
                    <td className="px-3 py-2 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        <Button
                          variant="secondary"
                          size="sm"
                          loading={openingId === session.sessionId}
                          icon={<ExternalLink size={12} aria-hidden="true" />}
                          onClick={() => onOpenHeaded(session.sessionId)}
                        >
                          有头查看
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={isClosed || isRunning}
                          loading={closingId === session.sessionId}
                          icon={<XCircle size={12} aria-hidden="true" />}
                          onClick={() => onCloseSession(session.sessionId)}
                          className="text-[var(--text-muted)] hover:text-[var(--status-danger)]"
                        >
                          关闭
                        </Button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
