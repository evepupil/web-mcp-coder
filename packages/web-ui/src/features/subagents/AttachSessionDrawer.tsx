import type { ProjectConfig, SubagentExecutionMode } from '@wmc/shared';
import { Link2 } from 'lucide-react';
import { type FormEvent, useEffect, useId, useMemo, useState } from 'react';
import { Button, Drawer, Input, SegmentedControl, Select, Switch } from '../../components/ui';

export interface AttachSessionFormValues {
  readonly project: string;
  readonly conversation: string;
  readonly mode: SubagentExecutionMode;
  readonly pure: boolean;
  readonly title: string;
  readonly sync: boolean;
}

export interface AttachSessionDrawerProps {
  readonly open: boolean;
  readonly projects: readonly ProjectConfig[];
  readonly defaultMode: SubagentExecutionMode;
  readonly submitting: boolean;
  readonly error: string | null;
  readonly onClose: () => void;
  readonly onSubmit: (values: AttachSessionFormValues) => void;
}

const MODE_OPTIONS = [
  { value: 'chat', label: '对话' },
  { value: 'task', label: '任务' },
] as const;

export function AttachSessionDrawer({
  open,
  projects,
  defaultMode,
  submitting,
  error,
  onClose,
  onSubmit,
}: AttachSessionDrawerProps) {
  const conversationId = useId();
  const titleId = useId();

  const enabledProjects = useMemo(() => projects.filter((item) => item.enabled), [projects]);
  const projectOptions = useMemo(
    () => enabledProjects.map((item) => ({ value: item.alias, label: item.alias })),
    [enabledProjects],
  );

  const [project, setProject] = useState('');
  const [conversation, setConversation] = useState('');
  const [mode, setMode] = useState<SubagentExecutionMode>(defaultMode);
  const [pure, setPure] = useState(false);
  const [title, setTitle] = useState('');
  const [sync, setSync] = useState(true);

  useEffect(() => {
    if (!open) {
      return;
    }
    setConversation('');
    setTitle('');
    setMode(defaultMode);
    setPure(false);
    setSync(true);
    setProject((prev) => {
      if (enabledProjects.some((item) => item.alias === prev)) {
        return prev;
      }
      return enabledProjects[0]?.alias ?? '';
    });
  }, [open, defaultMode, enabledProjects]);

  const canSubmit = !submitting && project.length > 0 && conversation.trim().length > 0;

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canSubmit) {
      return;
    }
    onSubmit({
      project,
      conversation: conversation.trim(),
      mode,
      pure,
      title: title.trim(),
      sync,
    });
  };

  return (
    <Drawer open={open} onClose={onClose} title="接管已有会话">
      <form className="flex flex-col gap-4" onSubmit={handleSubmit}>
        {error !== null ? (
          <div
            role="alert"
            className="rounded-[var(--radius-sm)] border border-[var(--status-danger)] bg-[var(--status-danger-soft)] px-3 py-2 text-[12px] leading-[18px] text-[var(--status-danger)] break-words"
          >
            {error}
          </div>
        ) : null}

        {enabledProjects.length === 0 ? (
          <div
            role="alert"
            className="rounded-[var(--radius-sm)] border border-[var(--status-warning)] bg-[var(--bg-subtle)] px-3 py-2 text-[12px] leading-[18px] text-[var(--text-secondary)]"
          >
            暂无已启用项目，请先在「项目管理」中启用目标项目。
          </div>
        ) : null}

        <div className="flex flex-col gap-1.5">
          <label
            htmlFor={conversationId}
            className="text-[12px] font-medium text-[var(--text-secondary)]"
          >
            对话编号或网址
          </label>
          <Input
            id={conversationId}
            size="md"
            value={conversation}
            disabled={submitting}
            onChange={(event) => setConversation(event.target.value)}
            placeholder="976752fdcf02a9c1 或 https://gemini.google.com/app/..."
            className="font-mono"
            autoFocus
          />
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <span className="text-[12px] font-medium text-[var(--text-secondary)]">绑定项目</span>
            <Select
              value={project}
              onChange={setProject}
              options={projectOptions}
              disabled={submitting || projectOptions.length === 0}
              ariaLabel="绑定项目"
              className="w-full"
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <span className="text-[12px] font-medium text-[var(--text-secondary)]">执行模式</span>
            <SegmentedControl<SubagentExecutionMode>
              options={MODE_OPTIONS}
              value={mode}
              disabled={submitting}
              onChange={setMode}
              ariaLabel="执行模式"
            />
          </div>
        </div>

        <div className="flex flex-col gap-1.5">
          <label htmlFor={titleId} className="text-[12px] font-medium text-[var(--text-secondary)]">
            标题（选填）
          </label>
          <Input
            id={titleId}
            size="md"
            value={title}
            disabled={submitting}
            onChange={(event) => setTitle(event.target.value)}
            placeholder="留空自动从网页提取"
          />
        </div>

        <div className="flex items-center justify-between gap-3 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5 text-[12px] text-[var(--text-secondary)]">
          <span>纯净模式（续聊不注入 MCP 指令）</span>
          <Switch checked={pure} disabled={submitting} onChange={setPure} ariaLabel="纯净模式" />
        </div>

        <div className="flex items-center justify-between gap-3 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5 text-[12px] text-[var(--text-secondary)]">
          <span>登记时立即同步网页状态与历史</span>
          <Switch
            checked={sync}
            disabled={submitting}
            onChange={setSync}
            ariaLabel="登记时立即同步网页状态与历史"
          />
        </div>

        <div className="flex items-center justify-end gap-2 pt-2">
          <Button variant="secondary" size="md" disabled={submitting} onClick={onClose}>
            取消
          </Button>
          <Button
            type="submit"
            variant="primary"
            size="md"
            loading={submitting}
            disabled={!canSubmit}
            icon={<Link2 size={13} aria-hidden="true" />}
          >
            确认接管
          </Button>
        </div>
      </form>
    </Drawer>
  );
}
