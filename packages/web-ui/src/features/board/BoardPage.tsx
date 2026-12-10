import type {
  BoardMessageKind,
  BoardSnapshot,
  BoardStallReport,
  BoardSummary,
  BoardTaskStatus,
  ProjectConfig,
} from '@wmc/shared';
import { AlertTriangle, Archive, Lock, Plus, Send } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { WebUiApiClient } from '../../api';
import {
  Button,
  EmptyState,
  Input,
  type KpiItem,
  KpiStrip,
  Select,
  SkeletonBlock,
  StatusDot,
  type StatusDotTone,
  TableSkeleton,
  useToast,
} from '../../components/ui';
import { extractErrorMessage, formatDateTime } from '../shared/format';

export interface BoardPageProps {
  readonly api: WebUiApiClient;
  readonly projects: readonly ProjectConfig[];
  readonly refreshSignal: number;
}

const TASK_STATUS_TONE: Record<BoardTaskStatus, StatusDotTone> = {
  pending: 'neutral',
  in_progress: 'success',
  review: 'warning',
  done: 'success',
  blocked: 'danger',
  failed: 'danger',
};

const TASK_STATUS_LABELS: Record<BoardTaskStatus, string> = {
  pending: '待处理',
  in_progress: '进行中',
  review: '待复核',
  done: '已完成',
  blocked: '已阻塞',
  failed: '已失败',
};

const TASK_STATUS_OPTIONS = [
  { value: 'pending', label: '待处理' },
  { value: 'in_progress', label: '进行中' },
  { value: 'review', label: '待复核' },
  { value: 'done', label: '已完成' },
  { value: 'blocked', label: '已阻塞' },
  { value: 'failed', label: '已失败' },
];

const MESSAGE_KIND_OPTIONS = [
  { value: 'update', label: '进度同步' },
  { value: 'brief', label: '方案说明' },
  { value: 'handoff', label: '交接说明' },
  { value: 'review', label: '代码复核' },
  { value: 'blocker', label: '阻塞上报' },
  { value: 'done', label: '完工归档' },
];

const BOARD_STATUS_LABELS: Record<BoardSummary['status'], string> = {
  active: '进行中',
  archived: '已归档',
};

const KPI_SKELETON_KEYS = ['k1', 'k2', 'k3', 'k4', 'k5'] as const;

export function BoardPage({ api, projects, refreshSignal }: BoardPageProps) {
  const { showToast } = useToast();
  const [boards, setBoards] = useState<BoardSummary[]>([]);
  const [selectedBoardId, setSelectedBoardId] = useState<string>('');
  const [snapshot, setSnapshot] = useState<BoardSnapshot | null>(null);
  const [stallReport, setStallReport] = useState<BoardStallReport | null>(null);
  const [initialLoading, setInitialLoading] = useState(true);
  const [switchingBoard, setSwitchingBoard] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [creatingBoard, setCreatingBoard] = useState(false);

  const [creatingSubmit, setCreatingSubmit] = useState(false);
  const [confirmArchive, setConfirmArchive] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const [checkingStall, setCheckingStall] = useState(false);
  const [addingTask, setAddingTask] = useState(false);
  const [updatingTaskId, setUpdatingTaskId] = useState<string | null>(null);
  const [postingMessage, setPostingMessage] = useState(false);

  const selectedBoardIdRef = useRef<string>('');
  const hasLoadedRef = useRef(false);

  const [newProject, setNewProject] = useState('');
  const [newTitle, setNewTitle] = useState('');
  const [newGoal, setNewGoal] = useState('');
  const [newThreads, setNewThreads] = useState('core,ui,review');

  const [taskTitle, setTaskTitle] = useState('');
  const [taskThread, setTaskThread] = useState('core');
  const [taskAssignee, setTaskAssignee] = useState('');
  const [taskPaths, setTaskPaths] = useState('');

  const [msgChannel, setMsgChannel] = useState('all');
  const [msgFrom, setMsgFrom] = useState('coordinator');
  const [msgKind, setMsgKind] = useState<BoardMessageKind>('update');
  const [msgBody, setMsgBody] = useState('');

  useEffect(() => {
    if (newProject === '' && projects.length > 0 && projects[0]) {
      setNewProject(projects[0].alias);
    }
  }, [newProject, projects]);

  const loadSnapshot = useCallback(
    async (boardId: string) => {
      if (!boardId) {
        setSnapshot(null);
        setStallReport(null);
        return;
      }
      const nextSnapshot = await api.getBoardSnapshot(boardId, { limit: 100 });
      setSnapshot(nextSnapshot);
    },
    [api],
  );

  const loadAll = useCallback(
    async (silent = false) => {
      if (!silent) {
        setError(null);
      }
      try {
        const list = await api.listBoards();
        setBoards(list);
        const currentId = selectedBoardIdRef.current;
        const targetId =
          currentId && list.some((b) => b.id === currentId)
            ? currentId
            : (list.find((b) => b.status === 'active')?.id ?? list[0]?.id ?? '');
        if (targetId !== currentId) {
          selectedBoardIdRef.current = targetId;
          setSelectedBoardId(targetId);
          setStallReport(null);
          setConfirmArchive(false);
        }
        await loadSnapshot(targetId);
        setError(null);
      } catch (err) {
        const message = extractErrorMessage(err, '加载协作看板失败');
        setError(message);
        if (!silent) {
          showToast(message, 'error');
        }
      } finally {
        hasLoadedRef.current = true;
        setInitialLoading(false);
      }
    },
    [api, loadSnapshot, showToast],
  );

  useEffect(() => {
    if (refreshSignal >= 0) {
      void loadAll(hasLoadedRef.current);
    }
  }, [loadAll, refreshSignal]);

  const handleSelectBoard = (boardId: string) => {
    if (boardId === selectedBoardIdRef.current && snapshot?.board.id === boardId) {
      return;
    }
    selectedBoardIdRef.current = boardId;
    setSelectedBoardId(boardId);
    setStallReport(null);
    setConfirmArchive(false);
    setError(null);
    setSwitchingBoard(true);
    void loadSnapshot(boardId)
      .catch((err) => {
        const message = extractErrorMessage(err, '加载看板快照失败');
        setError(message);
        showToast(message, 'error');
      })
      .finally(() => {
        setSwitchingBoard(false);
      });
  };

  const handleCreateBoard = async () => {
    if (creatingSubmit) return;
    if (!newProject.trim() || !newTitle.trim()) {
      showToast('请选择目标项目并填写看板标题', 'error');
      return;
    }
    setCreatingSubmit(true);
    try {
      const created = await api.createBoard({
        projectAlias: newProject.trim(),
        title: newTitle.trim(),
        goal: newGoal.trim() || undefined,
        threads: newThreads
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean),
      });
      setNewTitle('');
      setNewGoal('');
      setCreatingBoard(false);
      setConfirmArchive(false);
      setStallReport(null);
      selectedBoardIdRef.current = created.id;
      setSelectedBoardId(created.id);
      showToast(`已创建协作看板 ${created.id}`, 'success');
      await loadAll(true);
    } catch (err) {
      showToast(extractErrorMessage(err, '创建协作看板失败'), 'error');
    } finally {
      setCreatingSubmit(false);
    }
  };

  const handleArchiveBoard = async () => {
    if (!snapshot || archiving) return;
    setArchiving(true);
    try {
      await api.archiveBoard(snapshot.board.id);
      setConfirmArchive(false);
      setStallReport(null);
      showToast(`已归档协作看板 ${snapshot.board.id}`, 'success');
      await loadAll(true);
    } catch (err) {
      showToast(extractErrorMessage(err, '归档协作看板失败'), 'error');
    } finally {
      setArchiving(false);
    }
  };

  const handleCheckStall = async () => {
    if (!snapshot || snapshot.board.status !== 'active' || checkingStall) return;
    setCheckingStall(true);
    try {
      const report = await api.getBoardStallStatus(snapshot.board.id, 300);
      setStallReport(report);
      showToast(
        report.stalled ? '检测到超时任务或未响应 @提及' : '当前各协作线程运行正常',
        report.stalled ? 'error' : 'success',
      );
    } catch (err) {
      showToast(extractErrorMessage(err, '停滞检测失败'), 'error');
    } finally {
      setCheckingStall(false);
    }
  };

  const handleAddTask = async () => {
    if (!snapshot || snapshot.board.status !== 'active' || addingTask) return;
    if (!taskTitle.trim()) {
      showToast('请输入任务标题', 'error');
      return;
    }
    setAddingTask(true);
    try {
      await api.upsertBoardTask(snapshot.board.id, {
        title: taskTitle.trim(),
        thread: taskThread.trim() || 'main',
        assignee: taskAssignee.trim() || null,
        exclusivePaths: taskPaths
          .split(',')
          .map((p) => p.trim())
          .filter(Boolean),
      });
      setTaskTitle('');
      setTaskPaths('');
      showToast('任务已保存并完成独占路径锁校验', 'success');
      await loadSnapshot(snapshot.board.id);
    } catch (err) {
      showToast(extractErrorMessage(err, '保存任务失败'), 'error');
    } finally {
      setAddingTask(false);
    }
  };

  const handleTaskStatusChange = async (taskId: string, status: string) => {
    if (!snapshot || snapshot.board.status !== 'active' || updatingTaskId !== null) return;
    setUpdatingTaskId(taskId);
    try {
      await api.updateBoardTask(snapshot.board.id, taskId, {
        status: status as BoardTaskStatus,
      });
      await loadSnapshot(snapshot.board.id);
    } catch (err) {
      showToast(extractErrorMessage(err, '更新任务状态失败'), 'error');
    } finally {
      setUpdatingTaskId(null);
    }
  };

  const handlePostMessage = async () => {
    if (!snapshot || snapshot.board.status !== 'active' || postingMessage) return;
    if (!msgBody.trim()) {
      showToast('请输入协作消息内容', 'error');
      return;
    }
    setPostingMessage(true);
    try {
      await api.postBoardMessage(snapshot.board.id, {
        from: msgFrom.trim() || 'coordinator',
        channel: msgChannel === 'all' ? 'main' : msgChannel,
        kind: msgKind,
        body: msgBody.trim(),
      });
      setMsgBody('');
      await loadSnapshot(snapshot.board.id);
    } catch (err) {
      showToast(extractErrorMessage(err, '发送协作消息失败'), 'error');
    } finally {
      setPostingMessage(false);
    }
  };

  const kpiItems = useMemo<KpiItem[]>(() => {
    if (!snapshot) return [];
    const total = snapshot.tasks.length;
    const active = snapshot.tasks.filter(
      (t) => t.status === 'in_progress' || t.status === 'review',
    ).length;
    const done = snapshot.tasks.filter((t) => t.status === 'done').length;
    return [
      { label: '任务总数', value: total },
      { label: '进行中 / 待复核', value: active, accent: active > 0 ? 'emerald' : 'default' },
      { label: '已完成', value: done, progressPercent: total > 0 ? (done / total) * 100 : 0 },
      {
        label: '活跃路径锁',
        value: snapshot.locks.length,
        accent: snapshot.locks.length > 0 ? 'warning' : 'default',
      },
      { label: '最新 #seq', value: `#${snapshot.lastSeq}` },
    ];
  }, [snapshot]);

  const filteredMessages = useMemo(() => {
    if (!snapshot) return [];
    if (msgChannel === 'all') return snapshot.messages;
    return snapshot.messages.filter((m) => m.channel === msgChannel);
  }, [msgChannel, snapshot]);

  const channelOptions = useMemo(() => {
    const channels = new Set<string>(['main']);
    for (const t of snapshot?.board.threads ?? []) channels.add(t);
    for (const m of snapshot?.messages ?? []) channels.add(m.channel);
    return [
      { value: 'all', label: '全部频道' },
      ...[...channels].map((ch) => ({ value: ch, label: `#${ch}` })),
    ];
  }, [snapshot]);

  const boardOptions = useMemo(
    () =>
      boards.map((b) => ({
        value: b.id,
        label: `[${b.projectAlias}] ${b.title} (${BOARD_STATUS_LABELS[b.status]})`,
      })),
    [boards],
  );

  const isBoardActive = snapshot?.board.status === 'active';

  if (initialLoading && snapshot === null && boards.length === 0) {
    return (
      <div className="flex flex-col gap-4">
        <div className="wmc-card grid grid-cols-2 gap-4 p-4 sm:grid-cols-5">
          {KPI_SKELETON_KEYS.map((key) => (
            <div key={key} className="flex flex-col gap-2">
              <SkeletonBlock className="h-3 w-20" />
              <SkeletonBlock className="h-6 w-24" />
            </div>
          ))}
        </div>
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
          <div className="min-w-0 xl:col-span-7">
            <TableSkeleton rows={5} cols={4} />
          </div>
          <div className="min-w-0 xl:col-span-5">
            <TableSkeleton rows={5} cols={2} />
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {boardOptions.length > 0 ? (
            <Select
              ariaLabel="选择协作看板"
              value={selectedBoardId}
              disabled={switchingBoard || archiving}
              onChange={handleSelectBoard}
              options={boardOptions}
              className="min-w-[220px] max-w-full sm:max-w-[420px]"
            />
          ) : null}
          <Button
            variant="secondary"
            size="sm"
            disabled={creatingSubmit}
            icon={<Plus size={13} aria-hidden="true" />}
            onClick={() => setCreatingBoard((prev) => !prev)}
          >
            新建看板
          </Button>
        </div>

        {snapshot ? (
          <div className="flex flex-wrap items-center gap-2">
            {isBoardActive ? (
              <>
                <Button
                  variant="secondary"
                  size="sm"
                  loading={checkingStall}
                  disabled={checkingStall || archiving}
                  icon={<AlertTriangle size={13} aria-hidden="true" />}
                  onClick={() => void handleCheckStall()}
                >
                  停滞检测
                </Button>
                {confirmArchive ? (
                  <fieldset
                    aria-label="归档看板二次确认"
                    className="m-0 flex flex-wrap items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--status-warning)] bg-[var(--bg-surface)] px-2 py-1"
                  >
                    <span className="text-[12px] text-[var(--status-warning)]">
                      确认归档为只读？
                    </span>
                    <Button
                      variant="danger"
                      size="sm"
                      loading={archiving}
                      disabled={archiving}
                      onClick={() => void handleArchiveBoard()}
                    >
                      确认归档
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={archiving}
                      onClick={() => setConfirmArchive(false)}
                    >
                      取消
                    </Button>
                  </fieldset>
                ) : (
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={archiving}
                    icon={<Archive size={13} aria-hidden="true" />}
                    onClick={() => setConfirmArchive(true)}
                  >
                    归档看板
                  </Button>
                )}
              </>
            ) : (
              <output className="inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-subtle)] px-2.5 py-1 text-[12px] font-medium text-[var(--text-muted)]">
                <Lock size={12} aria-hidden="true" className="shrink-0" />
                已归档 · 只读模式
              </output>
            )}
          </div>
        ) : null}
      </div>

      {error !== null ? (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-[var(--radius-md)] border border-[var(--status-danger)] bg-[var(--status-danger-soft)] px-3.5 py-2 text-[12px] text-[var(--status-danger)]"
        >
          <span className="min-w-0 flex-1 break-words">{error}</span>
          <Button variant="secondary" size="sm" onClick={() => void loadAll(false)}>
            重试
          </Button>
        </div>
      ) : null}

      {creatingBoard ? (
        <section className="wmc-card flex flex-col gap-3 p-4">
          <div className="text-[13px] font-semibold text-[var(--text-primary)]">
            创建多智能体协作看板
          </div>
          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-4">
            <Select
              ariaLabel="选择目标项目"
              value={newProject}
              disabled={creatingSubmit}
              onChange={setNewProject}
              options={projects.map((p) => ({ value: p.alias, label: p.alias }))}
            />
            <Input
              aria-label="看板标题"
              placeholder="看板标题（如 v0.2 并行重构）"
              disabled={creatingSubmit}
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
            />
            <Input
              aria-label="工作线程列表"
              placeholder="线程列表（逗号分隔，如 core,ui,review）"
              disabled={creatingSubmit}
              value={newThreads}
              onChange={(e) => setNewThreads(e.target.value)}
            />
            <Input
              aria-label="协作目标摘要"
              placeholder="协作目标摘要（可选）"
              disabled={creatingSubmit}
              value={newGoal}
              onChange={(e) => setNewGoal(e.target.value)}
            />
          </div>
          <div className="flex justify-end gap-2">
            <Button
              variant="ghost"
              size="sm"
              disabled={creatingSubmit}
              onClick={() => setCreatingBoard(false)}
            >
              取消
            </Button>
            <Button
              variant="primary"
              size="sm"
              loading={creatingSubmit}
              disabled={creatingSubmit}
              onClick={() => void handleCreateBoard()}
            >
              创建看板
            </Button>
          </div>
        </section>
      ) : null}

      {stallReport?.stalled ? (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-[var(--radius-md)] border border-[var(--status-danger)] bg-[var(--status-danger-soft)] px-3.5 py-2.5 text-[12px] text-[var(--text-primary)]"
        >
          <AlertTriangle
            size={15}
            aria-hidden="true"
            className="mt-0.5 shrink-0 text-[var(--status-danger)]"
          />
          <div className="flex min-w-0 flex-1 flex-col gap-0.5 break-words">
            <span className="font-semibold text-[var(--status-danger)]">
              检测到协作停滞（阈值 {stallReport.thresholdSec} 秒）
            </span>
            <span className="text-[var(--text-secondary)]">
              超时未更新任务：{stallReport.staleTasks.length} · 未响应 @提及：
              {stallReport.unansweredMentions.length} · 全员等待：
              {stallReport.allWaiting ? '是' : '否'}
            </span>
          </div>
        </div>
      ) : null}

      {switchingBoard && !snapshot ? <TableSkeleton rows={5} cols={4} /> : null}

      {!initialLoading && !switchingBoard && error === null && !snapshot ? (
        <section className="wmc-card">
          <EmptyState
            message="暂无协作看板，点击上方「新建看板」或运行 wmc board create 创建。"
            action={
              <Button
                variant="primary"
                size="sm"
                icon={<Plus size={13} aria-hidden="true" />}
                onClick={() => setCreatingBoard(true)}
              >
                新建看板
              </Button>
            }
          />
        </section>
      ) : null}

      {snapshot ? (
        <>
          <KpiStrip items={kpiItems} />

          {snapshot.board.goal ? (
            <section className="wmc-card flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-[12px]">
              <div className="min-w-0 flex-1 break-words">
                <span className="font-semibold text-[var(--text-primary)]">协作目标：</span>
                <span className="text-[var(--text-secondary)]">{snapshot.board.goal}</span>
              </div>
              <span className="max-w-full break-all font-mono text-[11px] text-[var(--text-muted)]">
                {snapshot.board.id} · {snapshot.board.projectAlias}
              </span>
            </section>
          ) : null}

          <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
            <section className="wmc-card flex min-w-0 flex-col overflow-hidden xl:col-span-7">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-4 py-3">
                <h2 className="m-0 text-[13px] font-semibold text-[var(--text-primary)]">
                  任务列表与独占路径锁
                </h2>
                <span className="font-mono text-[11px] text-[var(--text-muted)]">
                  {snapshot.locks.length} 个活跃路径锁
                </span>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-[12px]">
                  <thead>
                    <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[11px] text-[var(--text-muted)]">
                      <th className="px-3 py-2 font-medium">任务 / 线程</th>
                      <th className="px-3 py-2 font-medium">负责人</th>
                      <th className="px-3 py-2 font-medium">独占路径锁</th>
                      <th className="px-3 py-2 font-medium">状态</th>
                    </tr>
                  </thead>
                  <tbody>
                    {snapshot.tasks.length === 0 ? (
                      <tr>
                        <td colSpan={4} className="px-3 py-6 text-center text-[var(--text-muted)]">
                          暂无任务，可在下方添加任务并声明独占路径边界。
                        </td>
                      </tr>
                    ) : (
                      snapshot.tasks.map((task) => (
                        <tr
                          key={task.id}
                          className="border-b border-[var(--border-subtle)] last:border-b-0"
                        >
                          <td className="px-3 py-2.5 align-top">
                            <div className="min-w-0 break-words font-medium text-[var(--text-primary)]">
                              {task.title}
                            </div>
                            <div className="mt-0.5 break-all font-mono text-[11px] text-[var(--text-muted)]">
                              {task.id} · #{task.thread}
                              {task.reviewRounds > 0 ? ` · 复核轮次: ${task.reviewRounds}` : ''}
                            </div>
                            {task.summary ? (
                              <div className="mt-1 min-w-0 break-words text-[11px] text-[var(--text-secondary)]">
                                {task.summary}
                              </div>
                            ) : null}
                          </td>
                          <td className="px-3 py-2.5 align-top break-all font-mono text-[11px] text-[var(--text-secondary)]">
                            {task.assignee ?? '未分配'}
                          </td>
                          <td className="px-3 py-2.5 align-top">
                            {task.exclusivePaths.length === 0 ? (
                              <span className="text-[11px] text-[var(--text-faint)]">无</span>
                            ) : (
                              <div className="flex min-w-0 flex-wrap gap-1">
                                {task.exclusivePaths.map((p) => (
                                  <span
                                    key={p}
                                    className="inline-flex max-w-full items-center gap-1 break-all rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--text-secondary)]"
                                  >
                                    <Lock size={10} aria-hidden="true" className="shrink-0" />
                                    <span className="min-w-0 break-all">{p}</span>
                                  </span>
                                ))}
                              </div>
                            )}
                          </td>
                          <td className="px-3 py-2.5 align-top">
                            <div className="flex flex-col gap-1">
                              <StatusDot
                                tone={TASK_STATUS_TONE[task.status]}
                                label={TASK_STATUS_LABELS[task.status]}
                                pulse={task.status === 'in_progress'}
                              />
                              <Select
                                ariaLabel={`任务 ${task.id} 状态`}
                                value={task.status}
                                disabled={!isBoardActive || updatingTaskId !== null}
                                onChange={(next) => void handleTaskStatusChange(task.id, next)}
                                options={TASK_STATUS_OPTIONS}
                              />
                            </div>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>

              {isBoardActive ? (
                <div className="grid grid-cols-1 gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 p-3 md:grid-cols-12">
                  <Input
                    aria-label="新任务标题"
                    wrapperClassName="md:col-span-3"
                    placeholder="新任务标题"
                    disabled={addingTask}
                    value={taskTitle}
                    onChange={(e) => setTaskTitle(e.target.value)}
                  />
                  <Input
                    aria-label="任务所属线程"
                    wrapperClassName="md:col-span-2"
                    placeholder="线程"
                    disabled={addingTask}
                    value={taskThread}
                    onChange={(e) => setTaskThread(e.target.value)}
                  />
                  <Input
                    aria-label="任务负责人"
                    wrapperClassName="md:col-span-2"
                    placeholder="负责人（可选）"
                    disabled={addingTask}
                    value={taskAssignee}
                    onChange={(e) => setTaskAssignee(e.target.value)}
                  />
                  <Input
                    aria-label="任务独占路径锁"
                    wrapperClassName="md:col-span-3"
                    placeholder="独占路径（逗号分隔）"
                    disabled={addingTask}
                    value={taskPaths}
                    onChange={(e) => setTaskPaths(e.target.value)}
                  />
                  <Button
                    variant="primary"
                    size="sm"
                    loading={addingTask}
                    disabled={addingTask}
                    icon={<Plus size={13} aria-hidden="true" />}
                    className="md:col-span-2"
                    onClick={() => void handleAddTask()}
                  >
                    添加
                  </Button>
                </div>
              ) : (
                <div className="border-t border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 px-4 py-2.5 text-[12px] text-[var(--text-muted)]">
                  当前看板已归档，任务与独占路径锁处于只读状态。
                </div>
              )}
            </section>

            <section className="wmc-card flex min-w-0 flex-col overflow-hidden xl:col-span-5">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-4 py-2.5">
                <h2 className="m-0 text-[13px] font-semibold text-[var(--text-primary)]">
                  消息流 (#seq)
                </h2>
                <Select
                  ariaLabel="按频道筛选消息"
                  value={msgChannel}
                  onChange={setMsgChannel}
                  options={channelOptions}
                />
              </div>

              <div className="flex max-h-[380px] flex-1 flex-col gap-2 overflow-y-auto p-3">
                {filteredMessages.length === 0 ? (
                  <div className="py-10 text-center text-[12px] text-[var(--text-muted)]">
                    当前频道暂无协作消息
                  </div>
                ) : (
                  filteredMessages.map((msg) => (
                    <div
                      key={msg.seq}
                      className="min-w-0 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 px-3 py-2 text-[12px]"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--text-muted)]">
                        <span className="min-w-0 break-all font-mono font-semibold text-[var(--text-primary)]">
                          #{msg.seq} · {msg.from} · [{msg.channel}/{msg.kind}]
                        </span>
                        <span className="shrink-0 font-mono">{formatDateTime(msg.createdAt)}</span>
                      </div>
                      <p className="mt-1 mb-0 whitespace-pre-wrap break-words text-[var(--text-secondary)]">
                        {msg.body}
                      </p>
                      {msg.mentions.length > 0 ? (
                        <div className="mt-1.5 flex flex-wrap gap-1">
                          {msg.mentions.map((target) => (
                            <span
                              key={target}
                              className="max-w-full break-all rounded bg-[var(--accent-primary)]/12 px-1.5 py-0.5 font-mono text-[10px] text-[var(--accent-primary)]"
                            >
                              @{target}
                            </span>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  ))
                )}
              </div>

              {isBoardActive ? (
                <div className="flex flex-col gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <Input
                      aria-label="消息发送者标识"
                      wrapperClassName="w-[140px]"
                      placeholder="发送者标识"
                      disabled={postingMessage}
                      value={msgFrom}
                      onChange={(e) => setMsgFrom(e.target.value)}
                    />
                    <Select
                      ariaLabel="消息类型"
                      value={msgKind}
                      disabled={postingMessage}
                      onChange={(val) => setMsgKind(val as BoardMessageKind)}
                      options={MESSAGE_KIND_OPTIONS}
                    />
                  </div>
                  <div className="flex items-center gap-2">
                    <Input
                      aria-label="协作消息内容"
                      wrapperClassName="min-w-0 flex-1"
                      placeholder="输入协作消息内容（支持 @worker-alpha 提及）"
                      disabled={postingMessage}
                      value={msgBody}
                      onChange={(e) => setMsgBody(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.nativeEvent.isComposing && !postingMessage) {
                          e.preventDefault();
                          void handlePostMessage();
                        }
                      }}
                    />
                    <Button
                      variant="primary"
                      size="sm"
                      loading={postingMessage}
                      disabled={postingMessage}
                      icon={<Send size={13} aria-hidden="true" />}
                      onClick={() => void handlePostMessage()}
                    >
                      发送
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="border-t border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 px-4 py-2.5 text-[12px] text-[var(--text-muted)]">
                  当前看板已归档，消息流处于只读状态。
                </div>
              )}
            </section>
          </div>
        </>
      ) : null}
    </div>
  );
}
