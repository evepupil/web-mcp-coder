import { randomUUID } from 'node:crypto';
import type {
  BoardActorRole,
  BoardMessage,
  BoardPathLock,
  BoardSnapshot,
  BoardStallReport,
  BoardStatus,
  BoardSummary,
  BoardTask,
  BoardTaskStatus,
  CreateBoardInput,
  PostBoardMessageInput,
  ReadBoardMessagesQuery,
  UpdateBoardTaskInput,
  UpsertBoardTaskInput,
} from '@wmc/shared';
import {
  MAX_ACTIVE_BOARDS_PER_PROJECT,
  MAX_REVIEW_REJECTION_ROUNDS,
  WmcError,
  isReadOnlyBoardActor,
} from '@wmc/shared';
import type { ProjectService } from '../projects/index.js';
import type { BoardStore, DaemonEventBus } from '../storage/index.js';
import {
  type GlobalBoardLockEntry,
  type GlobalPathLockConflict,
  extractMentions,
  findGlobalPathLockConflicts,
  isTaskLockActive,
  normalizeExclusivePaths,
  normalizeRelativeLockPath,
  normalizeScopePaths,
} from './path-lock.js';

const DEFAULT_STALL_THRESHOLD_SEC = 300;
const READONLY_ALLOWED_CHANNELS: ReadonlySet<string> = new Set(['review', 'verify']);

export interface BoardServiceOptions {
  readonly boardStore: BoardStore;
  readonly projectService: ProjectService;
  readonly eventBus?: DaemonEventBus | undefined;
  readonly now?: (() => number) | undefined;
}

export interface RemoteBoardSnapshotResult {
  readonly active: boolean;
  readonly projectAlias: string;
  readonly snapshot: BoardSnapshot | null;
}

function buildLocksFromTasks(tasks: readonly BoardTask[]): BoardPathLock[] {
  const locks: BoardPathLock[] = [];
  for (const task of tasks) {
    if (!isTaskLockActive(task.status)) {
      continue;
    }
    for (const path of task.exclusivePaths) {
      locks.push({
        path,
        taskId: task.id,
        taskTitle: task.title,
        assignee: task.assignee,
        status: task.status,
      });
    }
  }
  return locks;
}

/**
 * Multi-agent coordination board orchestration service:
 * - Provides full board lifecycle, advisory path locks, monotonic `#seq` message feeds, and stall detection for local control MCP, CLI, and Web UI;
 * - Enforces permission-scoped member views, read-only reviewer guards, and pre-write exclusive path lock checks on remote coding MCP tools.
 */
export class BoardService {
  private readonly boardStore: BoardStore;
  private readonly projectService: ProjectService;
  private readonly eventBus?: DaemonEventBus | undefined;
  private readonly now: () => number;

  public constructor(options: BoardServiceOptions) {
    this.boardStore = options.boardStore;
    this.projectService = options.projectService;
    this.eventBus = options.eventBus;
    this.now = options.now ?? (() => Date.now());
  }

  public createBoard(input: CreateBoardInput): BoardSummary {
    const project = this.projectService.get(input.projectAlias);
    if (project === null) {
      throw new WmcError('PROJECT_NOT_FOUND', `Project not found: ${input.projectAlias}`, {
        details: { projectAlias: input.projectAlias },
      });
    }

    const workflowKey =
      input.workflowKey !== undefined && input.workflowKey.trim().length > 0
        ? input.workflowKey.trim()
        : undefined;
    if (workflowKey !== undefined) {
      const existingWorkflow = this.boardStore.getActiveBoardByWorkflowKey(
        input.projectAlias,
        workflowKey,
      );
      if (existingWorkflow !== null) {
        throw new WmcError(
          'BOARD_ERROR',
          `Project "${input.projectAlias}" already has an active board "${existingWorkflow.title}" (${existingWorkflow.id}) with workflowKey "${workflowKey}"`,
          {
            statusCode: 409,
            details: {
              reason: 'WORKFLOW_ALREADY_ACTIVE',
              existingBoardId: existingWorkflow.id,
              projectAlias: input.projectAlias,
              workflowKey,
            },
          },
        );
      }
    }

    const activeBoards = this.boardStore.listActiveBoardsByProject(input.projectAlias);
    if (activeBoards.length >= MAX_ACTIVE_BOARDS_PER_PROJECT) {
      throw new WmcError(
        'BOARD_ERROR',
        `Project "${input.projectAlias}" has reached the active board limit (${MAX_ACTIVE_BOARDS_PER_PROJECT}); archive a completed board before creating a new one`,
        {
          statusCode: 409,
          details: {
            reason: 'MAX_ACTIVE_BOARDS_EXCEEDED',
            projectAlias: input.projectAlias,
            maxActiveBoards: MAX_ACTIVE_BOARDS_PER_PROJECT,
            activeBoardIds: activeBoards.map((b) => b.id),
          },
        },
      );
    }

    const scopePaths = normalizeScopePaths(input.scopePaths);
    const created = this.boardStore.createBoard({
      projectAlias: input.projectAlias,
      title: input.title,
      goal: input.goal,
      workflowKey,
      scopePaths,
      threads: input.threads,
      nowIso: this.nowIso(),
    });
    this.emitBoardUpdated(created, 'board');
    return created;
  }

  public listBoards(filter?: {
    readonly projectAlias?: string | undefined;
    readonly status?: BoardStatus | undefined;
    readonly workflowKey?: string | undefined;
  }): BoardSummary[] {
    return this.boardStore.listBoards(filter);
  }

  public listActiveBoardsByProject(projectAlias: string): BoardSummary[] {
    return this.boardStore.listActiveBoardsByProject(projectAlias);
  }

  /**
   * Resolves the target active board for a project:
   * - When `boardId` is provided: verifies the board exists, belongs to `projectAlias`, and is `'active'`;
   * - When `boardId` is omitted: returns the sole active board when count === 1; throws 404 when 0; fails closed with 409 `BOARD_AMBIGUOUS` when >= 2.
   */
  public resolveTargetActiveBoard(projectAlias: string, boardId?: string): BoardSummary {
    const trimmedBoardId =
      boardId !== undefined && boardId.trim().length > 0 ? boardId.trim() : undefined;

    if (trimmedBoardId !== undefined) {
      const board = this.requireBoard(trimmedBoardId);
      if (board.projectAlias !== projectAlias) {
        throw new WmcError(
          'BOARD_ERROR',
          `Board "${trimmedBoardId}" does not belong to project "${projectAlias}"`,
          {
            statusCode: 409,
            details: {
              reason: 'BOARD_PROJECT_MISMATCH',
              boardId: trimmedBoardId,
              projectAlias,
              boardProjectAlias: board.projectAlias,
            },
          },
        );
      }
      if (board.status !== 'active') {
        throw new WmcError(
          'BOARD_ERROR',
          `Board "${trimmedBoardId}" is archived and cannot be modified`,
          {
            statusCode: 409,
            details: {
              reason: 'BOARD_NOT_ACTIVE',
              boardId: trimmedBoardId,
              status: board.status,
            },
          },
        );
      }
      return board;
    }

    const activeBoards = this.boardStore.listActiveBoardsByProject(projectAlias);
    if (activeBoards.length === 0) {
      throw new WmcError('BOARD_ERROR', `Project "${projectAlias}" has no active board`, {
        statusCode: 404,
        details: { projectAlias },
      });
    }
    if (activeBoards.length >= 2) {
      throw new WmcError(
        'BOARD_ERROR',
        `Project "${projectAlias}" has ${activeBoards.length} concurrent active boards; pass boardId explicitly to disambiguate`,
        {
          statusCode: 409,
          details: {
            reason: 'BOARD_AMBIGUOUS',
            projectAlias,
            activeBoardIds: activeBoards.map((b) => b.id),
          },
        },
      );
    }

    const single = activeBoards[0];
    if (single === undefined) {
      throw new WmcError('BOARD_ERROR', `Project "${projectAlias}" has no active board`, {
        statusCode: 404,
        details: { projectAlias },
      });
    }
    return single;
  }

  public archiveBoard(boardId: string): BoardSummary {
    const existing = this.requireBoard(boardId);
    if (existing.status === 'archived') {
      return existing;
    }
    const archived = this.boardStore.archiveBoard(boardId, this.nowIso());
    if (archived === null) {
      throw new WmcError('BOARD_ERROR', `Board not found: ${boardId}`, { statusCode: 404 });
    }
    this.emitBoardUpdated(archived, 'board');
    return archived;
  }

  public getBoardSnapshot(boardId: string, query?: ReadBoardMessagesQuery): BoardSnapshot {
    const board = this.requireBoard(boardId);
    const tasks = this.boardStore.listTasks(board.id);
    const messages = this.boardStore.listMessages(board.id, query);
    return {
      board,
      tasks,
      messages,
      locks: buildLocksFromTasks(tasks),
      lastSeq: Math.max(0, board.nextSeq - 1),
    };
  }

  public upsertTask(boardId: string, input: UpsertBoardTaskInput): BoardTask {
    const board = this.requireActiveBoard(boardId);
    const taskId = input.id?.trim() || `tsk_${randomUUID().replace(/-/g, '').slice(0, 8)}`;
    const existing = this.boardStore.getTask(board.id, taskId);
    const nextReviewRounds =
      input.reviewRounds !== undefined
        ? Math.max(0, Math.floor(input.reviewRounds))
        : (existing?.reviewRounds ?? 0);
    const requestedStatus = input.status ?? existing?.status ?? 'pending';
    const shouldTripCircuitBreaker =
      nextReviewRounds >= MAX_REVIEW_REJECTION_ROUNDS && requestedStatus !== 'done';
    const targetStatus: BoardTaskStatus = shouldTripCircuitBreaker ? 'blocked' : requestedStatus;
    const targetAssignee =
      input.assignee !== undefined ? input.assignee : (existing?.assignee ?? null);
    if (targetAssignee !== null) {
      this.assertWritableActor(targetAssignee);
    }
    const targetPaths =
      input.exclusivePaths !== undefined
        ? normalizeExclusivePaths(input.exclusivePaths)
        : (existing?.exclusivePaths ?? []);

    if (isTaskLockActive(targetStatus) && targetPaths.length > 0) {
      const conflict = this.findGlobalLockConflict(board.projectAlias, targetPaths, {
        currentBoardId: board.id,
        actor: targetAssignee,
        excludeTaskId: taskId,
      });
      if (conflict !== null) {
        throw this.buildPathLockedError(
          `Exclusive path "${conflict.requestedPath}" conflicts with board (${conflict.boardId}) task "${conflict.taskTitle}" (${conflict.taskId}${conflict.assignee ? `, assignee=${conflict.assignee}` : ''}) locked path "${conflict.lockedPath}"`,
          conflict,
        );
      }
    }

    const saved = this.boardStore.upsertTask({
      id: taskId,
      boardId: board.id,
      thread: input.thread ?? existing?.thread ?? 'main',
      title: input.title,
      assignee: targetAssignee,
      status: targetStatus,
      exclusivePaths: targetPaths,
      summary: input.summary ?? existing?.summary ?? '',
      reviewRounds: nextReviewRounds,
      nowIso: this.nowIso(),
    });

    if (
      shouldTripCircuitBreaker &&
      (existing === null ||
        existing.status !== 'blocked' ||
        existing.reviewRounds < MAX_REVIEW_REJECTION_ROUNDS)
    ) {
      this.appendReviewCircuitBreakerAlert(board, saved, nextReviewRounds);
    }

    this.emitBoardUpdated(this.requireBoard(board.id), 'task');
    return saved;
  }

  public claimTask(
    boardId: string,
    taskId: string,
    actor: string,
    actorRole?: BoardActorRole,
  ): BoardTask {
    this.assertWritableActor(actor, actorRole);
    const board = this.requireActiveBoard(boardId);
    const existing = this.boardStore.getTask(board.id, taskId);
    if (existing === null) {
      throw new WmcError('BOARD_ERROR', `Board task not found: ${taskId}`, { statusCode: 404 });
    }

    if (existing.assignee === actor) {
      if (existing.status === 'pending') {
        const progressed = this.boardStore.updateTask(board.id, taskId, {
          status: 'in_progress',
          nowIso: this.nowIso(),
        });
        if (progressed !== null) {
          this.emitBoardUpdated(this.requireBoard(board.id), 'task');
          return progressed;
        }
      }
      return existing;
    }

    if (existing.assignee !== null && existing.assignee !== actor) {
      throw new WmcError(
        'BOARD_ERROR',
        `Task "${existing.title}" (${taskId}) is already claimed by "${existing.assignee}" and cannot be claimed by "${actor}"`,
        { statusCode: 409, details: { taskId, assignee: existing.assignee } },
      );
    }

    if (existing.exclusivePaths.length > 0) {
      const conflict = this.findGlobalLockConflict(board.projectAlias, existing.exclusivePaths, {
        currentBoardId: board.id,
        actor,
        excludeTaskId: taskId,
      });
      if (conflict !== null) {
        throw this.buildPathLockedError(
          `Cannot claim task: path "${conflict.requestedPath}" conflicts with board (${conflict.boardId}) task "${conflict.taskTitle}" (${conflict.taskId}) locked path "${conflict.lockedPath}"`,
          conflict,
        );
      }
    }

    const updated = this.boardStore.updateTask(board.id, taskId, {
      assignee: actor,
      status: existing.status === 'pending' ? 'in_progress' : existing.status,
      nowIso: this.nowIso(),
    });
    if (updated === null) {
      throw new WmcError('BOARD_ERROR', `Failed to update board task: ${taskId}`);
    }
    this.emitBoardUpdated(this.requireBoard(board.id), 'task');
    return updated;
  }

  public updateTask(boardId: string, taskId: string, patch: UpdateBoardTaskInput): BoardTask {
    if (patch.actor !== undefined || patch.actorRole !== undefined) {
      this.assertWritableActor(patch.actor, patch.actorRole);
    }
    if (patch.assignee !== undefined && patch.assignee !== null) {
      this.assertWritableActor(patch.assignee);
    }
    const board = this.requireActiveBoard(boardId);
    const existing = this.boardStore.getTask(board.id, taskId);
    if (existing === null) {
      throw new WmcError('BOARD_ERROR', `Board task not found: ${taskId}`, { statusCode: 404 });
    }

    const nextReviewRounds =
      patch.reviewRounds !== undefined
        ? Math.max(0, Math.floor(patch.reviewRounds))
        : existing.reviewRounds;
    const requestedStatus = patch.status ?? existing.status;
    const shouldTripCircuitBreaker =
      nextReviewRounds >= MAX_REVIEW_REJECTION_ROUNDS && requestedStatus !== 'done';
    const nextStatus: BoardTaskStatus = shouldTripCircuitBreaker ? 'blocked' : requestedStatus;
    const nextAssignee = patch.assignee !== undefined ? patch.assignee : existing.assignee;
    const nextPaths =
      patch.exclusivePaths !== undefined
        ? normalizeExclusivePaths(patch.exclusivePaths)
        : existing.exclusivePaths;

    if (isTaskLockActive(nextStatus) && nextPaths.length > 0) {
      const conflict = this.findGlobalLockConflict(board.projectAlias, nextPaths, {
        currentBoardId: board.id,
        actor: nextAssignee,
        excludeTaskId: taskId,
      });
      if (conflict !== null) {
        throw this.buildPathLockedError(
          `Cannot update path lock: "${conflict.requestedPath}" conflicts with board (${conflict.boardId}) task "${conflict.taskTitle}" (${conflict.taskId})`,
          conflict,
        );
      }
    }

    const updated = this.boardStore.updateTask(board.id, taskId, {
      thread: patch.thread,
      title: patch.title,
      assignee: patch.assignee,
      status: patch.status !== undefined || shouldTripCircuitBreaker ? nextStatus : undefined,
      exclusivePaths: patch.exclusivePaths !== undefined ? nextPaths : undefined,
      summary: patch.summary,
      reviewRounds: patch.reviewRounds !== undefined ? nextReviewRounds : undefined,
      nowIso: this.nowIso(),
    });
    if (updated === null) {
      throw new WmcError('BOARD_ERROR', `Failed to update board task: ${taskId}`);
    }

    if (
      shouldTripCircuitBreaker &&
      (existing.status !== 'blocked' || existing.reviewRounds < MAX_REVIEW_REJECTION_ROUNDS)
    ) {
      this.appendReviewCircuitBreakerAlert(board, updated, nextReviewRounds);
    }

    this.emitBoardUpdated(this.requireBoard(board.id), 'task');
    return updated;
  }

  /**
   * Records a review rejection round; automatically transitions the task to `blocked` and appends
   * a system alert once `reviewRounds >= MAX_REVIEW_REJECTION_ROUNDS` (2).
   */
  public recordReviewRejection(
    boardId: string,
    taskId: string,
    options?: { readonly reviewer?: string | undefined; readonly reason?: string | undefined },
  ): BoardTask {
    const board = this.requireActiveBoard(boardId);
    const existing = this.boardStore.getTask(board.id, taskId);
    if (existing === null) {
      throw new WmcError('BOARD_ERROR', `Board task not found: ${taskId}`, { statusCode: 404 });
    }
    const nextRounds = existing.reviewRounds + 1;
    const nextStatus: BoardTaskStatus =
      nextRounds >= MAX_REVIEW_REJECTION_ROUNDS ? 'blocked' : 'in_progress';
    return this.updateTask(board.id, taskId, {
      reviewRounds: nextRounds,
      status: nextStatus,
      ...(options?.reason !== undefined ? { summary: options.reason } : {}),
    });
  }

  public postMessage(boardId: string, input: PostBoardMessageInput): BoardMessage {
    const board = this.requireActiveBoard(boardId);
    const mentions = extractMentions(input.body, input.mentions);
    const message = this.boardStore.appendMessage({
      boardId: board.id,
      channel: input.channel?.trim() || 'main',
      from: input.from,
      mentions,
      kind: input.kind ?? 'update',
      body: input.body,
      createdAt: this.nowIso(),
    });
    this.emitBoardUpdated(this.requireBoard(board.id), 'message');
    return message;
  }

  public detectStalls(
    boardId: string,
    thresholdSec = DEFAULT_STALL_THRESHOLD_SEC,
  ): BoardStallReport {
    const board = this.requireBoard(boardId);
    const tasks = this.boardStore.listTasks(board.id);
    const messages = this.boardStore.listMessages(board.id);
    const nowMs = this.now();
    const safeThresholdSec = Math.max(1, Math.floor(thresholdSec));

    const staleTasks = tasks
      .filter((task) => task.status === 'in_progress' || task.status === 'review')
      .map((task) => ({
        task,
        idleSeconds: Math.max(0, Math.floor((nowMs - Date.parse(task.updatedAt)) / 1000)),
      }))
      .filter(
        (entry) => Number.isFinite(entry.idleSeconds) && entry.idleSeconds >= safeThresholdSec,
      )
      .map((entry) => ({
        taskId: entry.task.id,
        title: entry.task.title,
        assignee: entry.task.assignee,
        status: entry.task.status,
        idleSeconds: entry.idleSeconds,
      }));

    const unansweredMentions: Array<{
      seq: number;
      from: string;
      target: string;
      channel: string;
      idleSeconds: number;
    }> = [];

    for (let i = 0; i < messages.length; i += 1) {
      const msg = messages[i];
      if (msg === undefined || msg.mentions.length === 0) {
        continue;
      }
      const idleSeconds = Math.max(0, Math.floor((nowMs - Date.parse(msg.createdAt)) / 1000));
      if (!Number.isFinite(idleSeconds) || idleSeconds < safeThresholdSec) {
        continue;
      }

      for (const target of msg.mentions) {
        if (target === msg.from) {
          continue;
        }
        const repliedLater = messages
          .slice(i + 1)
          .some((later) => later.from === target && later.channel === msg.channel);
        if (!repliedLater) {
          unansweredMentions.push({
            seq: msg.seq,
            from: msg.from,
            target,
            channel: msg.channel,
            idleSeconds,
          });
        }
      }
    }

    const hasWaiting = tasks.some((t) => t.status === 'pending' || t.status === 'blocked');
    const hasInProgress = tasks.some((t) => t.status === 'in_progress');
    const allWaiting = hasWaiting && !hasInProgress && board.status === 'active';
    const stalled =
      staleTasks.length > 0 || unansweredMentions.length > 0 || (allWaiting && tasks.length > 0);

    if (stalled) {
      this.emitBoardUpdated(board, 'stall');
    }

    return {
      boardId: board.id,
      stalled,
      thresholdSec: safeThresholdSec,
      staleTasks,
      unansweredMentions,
      allWaiting,
      checkedAt: new Date(nowMs).toISOString(),
    };
  }

  /**
   * Validates that a target relative path is unlocked across all active boards before remote file mutation:
   * - Rejects read-only actors (`actorRole: 'readonly'`, `reviewer-*`, `readonly-*`) with 403 `PERMISSION_DENIED`;
   * - Fails closed with 409 `BOARD_AMBIGUOUS` if the project has >= 2 active boards and `boardId` is omitted;
   * - Compares canonical physical paths across all active boards without leaking host paths in error details.
   */
  public assertPathUnlocked(
    projectAlias: string,
    relativePath: string,
    actor?: string,
    boardId?: string,
    actorRole?: BoardActorRole,
  ): void {
    this.assertWritableActor(actor, actorRole);

    let currentBoardId: string | null = null;
    if (boardId !== undefined && boardId.trim().length > 0) {
      const targetBoard = this.resolveTargetActiveBoard(projectAlias, boardId);
      currentBoardId = targetBoard.id;
    } else {
      const projectActiveBoards = this.boardStore.listActiveBoardsByProject(projectAlias);
      if (projectActiveBoards.length >= 2) {
        this.resolveTargetActiveBoard(projectAlias);
      }
      currentBoardId = projectActiveBoards[0]?.id ?? null;
    }

    const cleaned = relativePath
      .trim()
      .replaceAll('\\', '/')
      .replace(/^\/+|\/+$/gu, '');
    if (cleaned.length === 0 || cleaned === '.') {
      return;
    }

    const normalized = normalizeRelativeLockPath(cleaned);
    const conflict = this.findGlobalLockConflict(projectAlias, [normalized], {
      currentBoardId,
      actor: actor ?? null,
    });
    if (conflict !== null) {
      throw this.buildPathLockedError(
        `Path "${normalized}" is exclusively locked by board (${conflict.boardId}) task "${conflict.taskTitle}" (${conflict.taskId}${conflict.assignee ? `, assignee=${conflict.assignee}` : ''})`,
        conflict,
      );
    }
  }

  public getActiveBoardForRemote(
    projectAlias: string,
    query?: ReadBoardMessagesQuery,
    boardId?: string,
  ): RemoteBoardSnapshotResult {
    this.projectService.assertAccess(projectAlias, 'read');
    const trimmedBoardId =
      boardId !== undefined && boardId.trim().length > 0 ? boardId.trim() : undefined;
    if (trimmedBoardId === undefined) {
      const activeBoards = this.boardStore.listActiveBoardsByProject(projectAlias);
      if (activeBoards.length === 0) {
        return {
          active: false,
          projectAlias,
          snapshot: null,
        };
      }
    }
    const active = this.resolveTargetActiveBoard(projectAlias, trimmedBoardId);
    return {
      active: true,
      projectAlias,
      snapshot: this.getBoardSnapshot(active.id, query),
    };
  }

  public readMessagesForRemote(
    projectAlias: string,
    query?: ReadBoardMessagesQuery,
    boardId?: string,
  ): { readonly boardId: string; readonly messages: BoardMessage[]; readonly lastSeq: number } {
    this.projectService.assertAccess(projectAlias, 'read');
    const board = this.resolveTargetActiveBoard(projectAlias, boardId);
    const messages = this.boardStore.listMessages(board.id, query);
    return {
      boardId: board.id,
      messages,
      lastSeq: Math.max(0, board.nextSeq - 1),
    };
  }

  public postMessageForRemote(
    projectAlias: string,
    input: PostBoardMessageInput,
    boardId?: string,
  ): BoardMessage {
    this.projectService.assertAccess(projectAlias, 'read');
    if (input.kind === 'system') {
      throw new WmcError(
        'PERMISSION_DENIED',
        'Remote agents are not permitted to post system-kind board messages',
      );
    }

    const board = this.resolveTargetActiveBoard(projectAlias, boardId);
    let effectiveInput: PostBoardMessageInput = input;

    if (isReadOnlyBoardActor(input.from, input.actorRole)) {
      const trimmedChannel = input.channel?.trim();
      if (
        trimmedChannel !== undefined &&
        trimmedChannel.length > 0 &&
        !READONLY_ALLOWED_CHANNELS.has(trimmedChannel)
      ) {
        throw new WmcError(
          'PERMISSION_DENIED',
          `Read-only reviewer "${input.from}" may only post to "review" or "verify" channels, not "${trimmedChannel}"`,
          {
            statusCode: 403,
            details: {
              actor: input.from,
              actorRole: input.actorRole ?? 'readonly',
              channel: trimmedChannel,
              reason: 'READONLY_ACTOR_CHANNEL_RESTRICTED',
            },
          },
        );
      }
      if (input.kind !== undefined && input.kind !== 'review' && input.kind !== 'blocker') {
        throw new WmcError(
          'PERMISSION_DENIED',
          `Read-only reviewer "${input.from}" may only post "review" or "blocker" messages, not "${input.kind}"`,
          {
            statusCode: 403,
            details: {
              actor: input.from,
              actorRole: input.actorRole ?? 'readonly',
              kind: input.kind,
              reason: 'READONLY_ACTOR_KIND_RESTRICTED',
            },
          },
        );
      }
      const defaultReviewChannel =
        trimmedChannel && trimmedChannel.length > 0
          ? trimmedChannel
          : board.threads.includes('review')
            ? 'review'
            : 'verify';
      effectiveInput = {
        ...input,
        channel: defaultReviewChannel,
        kind: input.kind ?? 'review',
      };
    }

    return this.postMessage(board.id, effectiveInput);
  }

  public claimTaskForRemote(
    projectAlias: string,
    taskId: string,
    actor: string,
    boardId?: string,
    actorRole?: BoardActorRole,
  ): BoardTask {
    this.assertWritableActor(actor, actorRole);
    this.projectService.assertAccess(projectAlias, 'read');
    const board = this.resolveTargetActiveBoard(projectAlias, boardId);
    return this.claimTask(board.id, taskId, actor, actorRole);
  }

  public updateTaskForRemote(
    projectAlias: string,
    taskId: string,
    actor: string,
    status: BoardTaskStatus,
    summary?: string,
    boardId?: string,
    actorRole?: BoardActorRole,
  ): BoardTask {
    this.assertWritableActor(actor, actorRole);
    this.projectService.assertAccess(projectAlias, 'read');
    const board = this.resolveTargetActiveBoard(projectAlias, boardId);
    const existing = this.boardStore.getTask(board.id, taskId);
    if (existing === null) {
      throw new WmcError('BOARD_ERROR', `Board task not found: ${taskId}`, { statusCode: 404 });
    }
    if (existing.assignee !== actor) {
      throw new WmcError(
        'PERMISSION_DENIED',
        `Task "${taskId}" belongs to "${existing.assignee ?? 'unassigned'}"; actor "${actor}" cannot modify another assignee's task`,
      );
    }
    return this.updateTask(board.id, taskId, {
      status,
      ...(summary !== undefined ? { summary } : {}),
    });
  }

  private assertWritableActor(actor?: string | null, actorRole?: BoardActorRole): void {
    if (isReadOnlyBoardActor(actor, actorRole)) {
      const trimmed = actor?.trim() ?? '';
      throw new WmcError(
        'PERMISSION_DENIED',
        `Read-only actor "${trimmed || 'readonly'}" is restricted from mutating files, paths, or task assignments`,
        {
          statusCode: 403,
          details: {
            actor: trimmed,
            actorRole: actorRole ?? 'readonly',
            reason: 'READONLY_ACTOR_RESTRICTED',
          },
        },
      );
    }
  }

  private findGlobalLockConflict(
    targetProjectAlias: string,
    requestedPaths: readonly string[],
    options?: {
      readonly currentBoardId?: string | null | undefined;
      readonly actor?: string | null | undefined;
      readonly excludeTaskId?: string | undefined;
    },
  ): GlobalPathLockConflict | null {
    const allActiveBoards = this.boardStore.listBoards({ status: 'active' });
    if (allActiveBoards.length === 0) {
      return null;
    }

    const entries: GlobalBoardLockEntry[] = allActiveBoards.map((activeBoard) => {
      const proj = this.projectService.get(activeBoard.projectAlias);
      return {
        boardId: activeBoard.id,
        projectAlias: activeBoard.projectAlias,
        projectRootPath: proj?.rootPath ?? null,
        tasks: this.boardStore.listTasks(activeBoard.id),
      };
    });

    const targetProject = this.projectService.get(targetProjectAlias);
    return findGlobalPathLockConflicts(
      targetProjectAlias,
      targetProject?.rootPath ?? null,
      requestedPaths,
      entries,
      options,
    );
  }

  private buildPathLockedError(message: string, conflict: GlobalPathLockConflict): WmcError {
    return new WmcError('PATH_LOCKED', message, {
      statusCode: 409,
      details: {
        boardId: conflict.boardId,
        projectAlias: conflict.projectAlias,
        taskId: conflict.taskId,
        assignee: conflict.assignee,
        lockedBy: conflict.assignee,
        lockedPath: conflict.lockedPath,
        requestedPath: conflict.requestedPath,
      },
    });
  }

  private appendReviewCircuitBreakerAlert(
    board: BoardSummary,
    task: BoardTask,
    reviewRounds: number,
  ): void {
    const channel = board.threads.includes('review')
      ? 'review'
      : board.threads.includes('verify')
        ? 'verify'
        : 'main';
    this.boardStore.appendMessage({
      boardId: board.id,
      channel,
      from: 'system',
      mentions: task.assignee !== null ? [task.assignee] : [],
      kind: 'system',
      body: `[Review Circuit Breaker] Task "${task.title}" (${task.id}) reached ${reviewRounds} review rejections (limit: ${MAX_REVIEW_REJECTION_ROUNDS}) and was automatically moved to blocked for coordinator triage.`,
      createdAt: this.nowIso(),
    });
    this.emitBoardUpdated(this.requireBoard(board.id), 'message');
  }

  private requireBoard(boardId: string): BoardSummary {
    const board = this.boardStore.getBoard(boardId);
    if (board === null) {
      throw new WmcError('BOARD_ERROR', `Board not found: ${boardId}`, { statusCode: 404 });
    }
    return board;
  }

  private requireActiveBoard(boardId: string): BoardSummary {
    const board = this.requireBoard(boardId);
    if (board.status !== 'active') {
      throw new WmcError('BOARD_ERROR', `Board "${boardId}" is archived and cannot be modified`, {
        statusCode: 409,
      });
    }
    return board;
  }

  private emitBoardUpdated(
    board: BoardSummary,
    reason: 'board' | 'task' | 'message' | 'stall',
  ): void {
    this.eventBus?.emit({
      type: 'board_updated',
      timestamp: this.nowIso(),
      data: {
        boardId: board.id,
        projectAlias: board.projectAlias,
        reason,
        lastSeq: Math.max(0, board.nextSeq - 1),
      },
    });
  }

  private nowIso(): string {
    return new Date(this.now()).toISOString();
  }
}
