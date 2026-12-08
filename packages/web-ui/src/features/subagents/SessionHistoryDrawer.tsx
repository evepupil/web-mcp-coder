import type { SubagentInspectResult, SubagentSession } from '@wmc/shared';
import { MessageSquare, RefreshCw } from 'lucide-react';
import {
  Button,
  CopyButton,
  Drawer,
  EmptyState,
  SkeletonBlock,
  StatusDot,
  type StatusDotTone,
} from '../../components/ui';
import { formatDateTime, formatInteger, formatSessionStatusLabel } from '../shared/format';

export interface SessionHistoryDrawerProps {
  readonly session: SubagentSession | null;
  readonly result: SubagentInspectResult | null;
  readonly loading: boolean;
  readonly error: string | null;
  readonly onClose: () => void;
  readonly onRefresh: () => void;
}

function getInspectStatusMeta(result: SubagentInspectResult): {
  readonly label: string;
  readonly tone: StatusDotTone;
  readonly pulse: boolean;
} {
  if (result.hasPendingConfirm) {
    return { label: '等待确认', tone: 'warning', pulse: true };
  }
  if (result.isGenerating || result.status === 'running') {
    return { label: '运行中', tone: 'success', pulse: true };
  }
  if (result.status === 'error') {
    return { label: '异常', tone: 'danger', pulse: false };
  }
  if (result.status === 'closed') {
    return { label: '已关闭', tone: 'neutral', pulse: false };
  }
  return { label: formatSessionStatusLabel(result.status), tone: 'success', pulse: false };
}

export function SessionHistoryDrawer({
  session,
  result,
  loading,
  error,
  onClose,
  onRefresh,
}: SessionHistoryDrawerProps) {
  const open = session !== null;
  const title = result?.title || session?.title || '会话历史';
  const subtitle = session?.sessionId;
  const statusMeta = result !== null ? getInspectStatusMeta(result) : null;

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title={title}
      subtitle={subtitle}
      headerExtra={
        <Button
          variant="secondary"
          size="sm"
          loading={loading}
          icon={<RefreshCw size={12} aria-hidden="true" />}
          onClick={onRefresh}
        >
          重新同步
        </Button>
      }
    >
      <div className="flex flex-col gap-3.5">
        {error !== null ? (
          <div
            role="alert"
            className="flex items-start justify-between gap-3 rounded-[var(--radius-sm)] border border-[var(--status-danger)] bg-[var(--status-danger-soft)] px-3 py-2 text-[12px] leading-[18px] text-[var(--status-danger)]"
          >
            <span className="min-w-0 flex-1 break-words">{error}</span>
            <Button variant="secondary" size="sm" onClick={onRefresh}>
              重试
            </Button>
          </div>
        ) : null}

        {loading && result === null ? (
          <div className="flex flex-col gap-3">
            <SkeletonBlock className="h-16 w-full" />
            <SkeletonBlock className="h-24 w-full" />
            <SkeletonBlock className="h-28 w-full" />
          </div>
        ) : null}

        {result !== null ? (
          <>
            <div className="flex flex-col gap-2 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 text-[12px]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  {statusMeta !== null ? (
                    <StatusDot
                      tone={statusMeta.tone}
                      label={statusMeta.label}
                      pulse={statusMeta.pulse}
                    />
                  ) : null}
                  <span className="text-[11px] text-[var(--text-muted)] tabular-nums">
                    轮次 {formatInteger(result.turnCount)}
                  </span>
                  <span className="text-[11px] text-[var(--text-muted)] tabular-nums">
                    消息 {formatInteger(result.messages.length)} /{' '}
                    {formatInteger(result.totalMessages)}
                  </span>
                </div>
                <span className="font-mono text-[11px] text-[var(--text-muted)] tabular-nums">
                  {formatDateTime(result.syncedAt)}
                </span>
              </div>

              <div className="flex items-center gap-1.5 min-w-0">
                <span
                  className="min-w-0 flex-1 truncate font-mono text-[11px] text-[var(--text-muted)]"
                  title={result.conversationUrl}
                >
                  {result.conversationUrl}
                </span>
                <CopyButton text={result.conversationUrl} title="复制对话链接" />
              </div>

              {result.progressText !== null && result.progressText.length > 0 ? (
                <div className="rounded-[var(--radius-xs)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[11px] text-[var(--text-secondary)] break-words">
                  {result.progressText}
                </div>
              ) : null}

              {result.note !== null && result.note !== undefined && result.note.length > 0 ? (
                <div className="text-[11px] text-[var(--text-muted)] break-words">
                  {result.note}
                </div>
              ) : null}
            </div>

            {result.messages.length === 0 ? (
              result.latestReply !== null && result.latestReply.length > 0 ? (
                <article className="rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3">
                  <div className="mb-1.5 text-[11px] font-medium text-[var(--text-muted)]">
                    最近回复
                  </div>
                  <div className="whitespace-pre-wrap break-words text-[12px] leading-[19px] text-[var(--text-primary)]">
                    {result.latestReply}
                  </div>
                </article>
              ) : (
                <EmptyState icon={<MessageSquare size={18} />} message="暂未读取到网页历史消息" />
              )
            ) : (
              <div className="flex flex-col gap-2.5">
                {result.truncated ? (
                  <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
                    仅展示最近 {formatInteger(result.messages.length)} /{' '}
                    {formatInteger(result.totalMessages)} 条消息
                  </div>
                ) : null}

                {result.messages.map((message) => {
                  const isUser = message.role === 'user';
                  return (
                    <article
                      key={`${message.index}-${message.role}`}
                      className={`rounded-[var(--radius-sm)] border p-3 ${
                        isUser
                          ? 'border-[var(--border-default)] bg-[var(--bg-canvas)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-surface)]'
                      }`}
                    >
                      <div className="mb-1.5 flex items-center justify-between gap-2">
                        <span
                          className={`text-[11px] font-medium ${
                            isUser ? 'text-[var(--text-secondary)]' : 'text-[var(--accent-primary)]'
                          }`}
                        >
                          #{message.index + 1} {isUser ? '用户' : '助手'}
                        </span>
                        <CopyButton text={message.text} title="复制消息内容" />
                      </div>
                      <div className="whitespace-pre-wrap break-words text-[12px] leading-[19px] text-[var(--text-primary)]">
                        {message.text}
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </>
        ) : null}
      </div>
    </Drawer>
  );
}
