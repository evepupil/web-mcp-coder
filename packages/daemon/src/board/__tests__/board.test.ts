import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { type ErrorCode, WmcError, isReadOnlyBoardActor } from '@wmc/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createCodingBoardTools } from '../../coding-mcp/tools/board.js';
import { deletePathTool } from '../../coding-mcp/tools/path/delete-path.js';
import { movePathTool } from '../../coding-mcp/tools/path/move-path.js';
import { editFileTool } from '../../coding-mcp/tools/write/edit-file.js';
import { writeFileTool } from '../../coding-mcp/tools/write/write-file.js';
import { ToolAuditor } from '../../logging/index.js';
import { ProjectService } from '../../projects/index.js';
import {
  ActivityLogStore,
  BoardStore,
  ConfigStore,
  DaemonEventBus,
  openWmcDatabase,
} from '../../storage/index.js';
import { BoardService } from '../board-service.js';
import {
  doLockPathsOverlap,
  extractMentions,
  normalizeRelativeLockPath,
  toCanonicalPhysicalLockPath,
} from '../path-lock.js';

function expectWmcError(action: () => unknown, expectedCode: ErrorCode): WmcError {
  let caught: unknown;
  try {
    action();
  } catch (err: unknown) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(WmcError);
  expect((caught as WmcError).code).toBe(expectedCode);
  return caught as WmcError;
}

describe('Multi-agent coordination board, advisory path locks, read-only reviewer guard & stall detection', () => {
  let tempDir = '';
  let repoDir = '';
  let db: DatabaseSync | null = null;
  let nowMs = Date.parse('2026-12-09T10:00:00.000Z');
  let configStore: ConfigStore;
  let projectService: ProjectService;
  let boardStore: BoardStore;
  let boardService: BoardService;
  let toolLogger: ToolAuditor;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'wmc-board-'));
    repoDir = join(tempDir, 'repo');
    await writeFile(join(tempDir, 'placeholder.txt'), 'ok', 'utf8');
    await mkdir(join(repoDir, 'src', 'a'), { recursive: true });
    await mkdir(join(repoDir, 'src', 'ab'), { recursive: true });

    configStore = new ConfigStore(join(tempDir, 'config.json'));
    await configStore.load();
    db = openWmcDatabase(join(tempDir, 'data.sqlite'));

    const eventBus = new DaemonEventBus();
    projectService = new ProjectService(configStore, eventBus);
    await projectService.create({ alias: 'demo', rootPath: repoDir });

    boardStore = new BoardStore(db);
    boardService = new BoardService({
      boardStore,
      projectService,
      eventBus,
      now: () => nowMs,
    });
    toolLogger = new ToolAuditor(new ActivityLogStore(db), eventBus);
  });

  afterEach(async () => {
    db?.close();
    db = null;
    await rm(tempDir, { recursive: true, force: true });
  });

  it('normalizes relative lock paths, checks ancestor/descendant overlaps, and assigns monotonic #seq messages', () => {
    expect(normalizeRelativeLockPath('src\\a\\file.ts')).toBe('src/a/file.ts');
    expectWmcError(() => normalizeRelativeLockPath('/etc/passwd'), 'BOARD_ERROR');
    expectWmcError(() => normalizeRelativeLockPath('C:\\Windows\\system32'), 'BOARD_ERROR');
    expectWmcError(() => normalizeRelativeLockPath('../outside.ts'), 'BOARD_ERROR');

    expect(doLockPathsOverlap('src/a', 'src/a/b.ts')).toBe(true);
    expect(doLockPathsOverlap('src/a/b.ts', 'src/a')).toBe(true);
    expect(doLockPathsOverlap('src/a', 'src/ab')).toBe(false);
    expect(
      extractMentions('Please have @reviewer-core and @worker-beta verify #1', ['coordinator']),
    ).toEqual(['coordinator', 'reviewer-core', 'worker-beta']);

    const board = boardService.createBoard({
      projectAlias: 'demo',
      title: 'Monotonic Feed Verification',
      goal: 'Verify strictly monotonic sequence numbers',
      threads: ['core', 'review'],
    });
    const m1 = boardService.postMessage(board.id, {
      from: 'coordinator',
      channel: 'main',
      kind: 'brief',
      body: 'Assigning work to @worker-a',
    });
    const m2 = boardService.postMessage(board.id, {
      from: 'worker-a',
      channel: 'core',
      body: 'Acknowledged @coordinator',
    });
    const m3 = boardService.postMessage(board.id, {
      from: 'reviewer-core',
      channel: 'review',
      body: 'Verification complete @worker-a',
    });

    expect([m1.seq, m2.seq, m3.seq]).toEqual([1, 2, 3]);
    const inc = boardService.getBoardSnapshot(board.id, { sinceSeq: 1 });
    expect(inc.messages.map((m) => m.seq)).toEqual([2, 3]);
    expect(
      boardStore.listMessages(board.id, { mentionsFor: 'worker-a' }).map((m) => m.seq),
    ).toEqual([1, 3]);
    expect(boardStore.listMessages(board.id, { channel: 'core' }).map((m) => m.seq)).toEqual([2]);
  });

  it('prevents overlapping exclusivePaths across tasks, enforces locks on remote file tools, and releases locks on done', async () => {
    const board = boardService.createBoard({
      projectAlias: 'demo',
      title: 'Advisory Path Lock Verification',
    });

    const t1 = boardService.upsertTask(board.id, {
      id: 't-alpha',
      title: 'Refactor src/a module',
      assignee: 'worker-alpha',
      status: 'in_progress',
      exclusivePaths: ['src/a'],
    });

    expectWmcError(
      () =>
        boardService.upsertTask(board.id, {
          id: 't-beta',
          title: 'Edit nested file',
          assignee: 'worker-beta',
          status: 'pending',
          exclusivePaths: ['src/a/sub.ts'],
        }),
      'PATH_LOCKED',
    );

    const tBeta = boardService.upsertTask(board.id, {
      id: 't-beta',
      title: 'Edit sibling src/ab',
      assignee: 'worker-beta',
      status: 'in_progress',
      exclusivePaths: ['src/ab'],
    });
    expect(tBeta.id).toBe('t-beta');

    const ctx = {
      projectService,
      auditor: toolLogger,
      source: 'remote-coding-mcp' as const,
      boardService,
    };
    await expect(
      writeFileTool.execute({ project: 'demo', path: 'src/a/new.ts', content: 'x' }, ctx),
    ).rejects.toMatchObject({ code: 'PATH_LOCKED' });
    await expect(
      writeFileTool.execute(
        { project: 'demo', path: 'src/a/new.ts', content: 'x', actor: 'worker-beta' },
        ctx,
      ),
    ).rejects.toMatchObject({ code: 'PATH_LOCKED' });

    const allowedWrite = await writeFileTool.execute(
      { project: 'demo', path: 'src/a/new.ts', content: 'ok', actor: 'worker-alpha' },
      ctx,
    );
    expect((allowedWrite as { path: string }).path).toBe('src/a/new.ts');

    await projectService.update('demo', { permissions: { deleteMove: true } });
    await expect(
      movePathTool.execute(
        {
          project: 'demo',
          fromPath: 'src/a/new.ts',
          toPath: 'src/ab/moved.ts',
          actor: 'worker-beta',
        },
        ctx,
      ),
    ).rejects.toMatchObject({ code: 'PATH_LOCKED' });

    boardService.updateTask(board.id, t1.id, { status: 'done' });
    const tGamma = boardService.upsertTask(board.id, {
      id: 't-gamma',
      title: 'Follow-up on src/a/new.ts',
      assignee: 'worker-gamma',
      exclusivePaths: ['src/a/new.ts'],
    });
    expect(tGamma.exclusivePaths).toEqual(['src/a/new.ts']);
  });

  it('enforces generic actorRole="readonly" and reviewer-* permission guards across write tools and board actions', async () => {
    expect(isReadOnlyBoardActor('worker-alpha')).toBe(false);
    expect(isReadOnlyBoardActor('worker-alpha', 'readonly')).toBe(true);
    expect(isReadOnlyBoardActor('reviewer-core')).toBe(true);
    expect(isReadOnlyBoardActor('readonly-bot')).toBe(true);

    const board = boardService.createBoard({
      projectAlias: 'demo',
      title: 'Read-Only Guard Test',
      threads: ['main', 'review'],
    });
    boardService.upsertTask(board.id, {
      id: 't-open',
      title: 'Open implementation task',
      status: 'pending',
      exclusivePaths: ['src/a/feature.ts'],
    });

    const ctx = {
      projectService,
      auditor: toolLogger,
      source: 'remote-coding-mcp' as const,
      boardService,
    };
    await projectService.update('demo', { permissions: { deleteMove: true } });

    // Both actorRole: 'readonly' and reviewer-* handles are blocked from file/path mutations
    await expect(
      writeFileTool.execute(
        {
          project: 'demo',
          path: 'src/ab/unlocked.ts',
          content: 'nope',
          actor: 'custom-agent',
          actorRole: 'readonly',
        },
        ctx,
      ),
    ).rejects.toMatchObject({ code: 'PERMISSION_DENIED', statusCode: 403 });

    await expect(
      deletePathTool.execute(
        {
          project: 'demo',
          path: 'src/ab/unlocked.ts',
          actor: 'reviewer-ux',
        },
        ctx,
      ),
    ).rejects.toMatchObject({ code: 'PERMISSION_DENIED', statusCode: 403 });

    const boardTools = createCodingBoardTools();
    const claimTool = boardTools.find((t) => t.name === 'board_claim_task');
    const postTool = boardTools.find((t) => t.name === 'board_post_message');

    await expect(
      claimTool?.execute(
        {
          project: 'demo',
          taskId: 't-open',
          actor: 'custom-agent',
          actorRole: 'readonly',
        },
        ctx,
      ),
    ).rejects.toMatchObject({ code: 'PERMISSION_DENIED', statusCode: 403 });

    // Read-only actors cannot post to non-review channels or non-review kinds
    await expect(
      postTool?.execute(
        {
          project: 'demo',
          from: 'reviewer-core',
          channel: 'main',
          kind: 'review',
          body: 'Attempted main channel post',
        },
        ctx,
      ),
    ).rejects.toMatchObject({ code: 'PERMISSION_DENIED', statusCode: 403 });

    await expect(
      postTool?.execute(
        {
          project: 'demo',
          from: 'custom-inspector',
          actorRole: 'readonly',
          kind: 'handoff',
          body: 'Attempted handoff kind',
        },
        ctx,
      ),
    ).rejects.toMatchObject({ code: 'PERMISSION_DENIED', statusCode: 403 });

    // Read-only actors CAN post review/blocker findings to review/verify channel
    const posted = (await postTool?.execute(
      {
        project: 'demo',
        from: 'custom-inspector',
        actorRole: 'readonly',
        body: 'VERDICT: PASS - all invariants hold',
      },
      ctx,
    )) as { channel: string; kind: string; seq: number };
    expect(posted.channel).toBe('review');
    expect(posted.kind).toBe('review');
    expect(posted.seq).toBe(1);
  });

  it('isolates host paths on remote endpoints and detects stale tasks, unanswered @mentions, and all-waiting states', () => {
    const board = boardService.createBoard({
      projectAlias: 'demo',
      title: 'Security & Stall Detection',
    });
    boardService.upsertTask(board.id, {
      id: 't-open',
      title: 'Claimable task',
      status: 'pending',
      exclusivePaths: ['src/a/work.ts'],
    });

    const remoteView = boardService.getActiveBoardForRemote('demo');
    expect(remoteView.active).toBe(true);
    expect(JSON.stringify(remoteView)).not.toContain(repoDir);

    expectWmcError(
      () =>
        boardService.postMessageForRemote('demo', {
          from: 'worker-alpha',
          kind: 'system',
          body: 'Spoofed system message',
        }),
      'PERMISSION_DENIED',
    );

    const claimed = boardService.claimTaskForRemote('demo', 't-open', 'worker-alpha');
    expect(claimed.assignee).toBe('worker-alpha');
    expect(claimed.status).toBe('in_progress');
    expectWmcError(
      () => boardService.updateTaskForRemote('demo', 't-open', 'worker-beta', 'done'),
      'PERMISSION_DENIED',
    );

    boardService.postMessageForRemote('demo', {
      from: 'worker-alpha',
      kind: 'handoff',
      body: 'Ready for @verifier check',
    });

    nowMs += 400_000;
    const stall1 = boardService.detectStalls(board.id, 300);
    expect(stall1.stalled).toBe(true);
    expect(stall1.staleTasks.map((s) => s.taskId)).toEqual(['t-open']);
    expect(stall1.unansweredMentions.map((m) => m.target)).toEqual(['verifier']);
    expect(stall1.allWaiting).toBe(false);

    boardService.postMessageForRemote('demo', {
      from: 'verifier',
      kind: 'blocker',
      body: 'Found edge-case blocker',
    });
    boardService.updateTaskForRemote('demo', 't-open', 'worker-alpha', 'blocked', 'Awaiting fix');
    const stall2 = boardService.detectStalls(board.id, 300);
    expect(stall2.stalled).toBe(true);
    expect(stall2.unansweredMentions).toEqual([]);
    expect(stall2.allWaiting).toBe(true);
  });

  it('supports up to 4 concurrent active boards per project, enforces workflowKey uniqueness, and fails closed on ambiguous boardId', async () => {
    const b1 = boardService.createBoard({
      projectAlias: 'demo',
      title: 'Workflow One',
      workflowKey: 'wf-1',
      scopePaths: ['src/a'],
    });
    const b2 = boardService.createBoard({
      projectAlias: 'demo',
      title: 'Workflow Two',
      workflowKey: 'wf-2',
      scopePaths: ['src/ab'],
    });
    expect(b1.workflowKey).toBe('wf-1');
    expect(b1.scopePaths).toEqual(['src/a']);
    expect(boardService.listActiveBoardsByProject('demo')).toHaveLength(2);

    const dupErr = expectWmcError(
      () =>
        boardService.createBoard({
          projectAlias: 'demo',
          title: 'Duplicate Workflow One',
          workflowKey: 'wf-1',
        }),
      'BOARD_ERROR',
    );
    expect(dupErr.statusCode).toBe(409);
    expect(dupErr.details?.existingBoardId).toBe(b1.id);

    boardService.upsertTask(b1.id, {
      id: 't1',
      title: 'Board 1 task',
      status: 'pending',
      exclusivePaths: ['src/a'],
    });
    boardService.upsertTask(b2.id, {
      id: 't2',
      title: 'Board 2 task',
      assignee: 'worker-beta',
      status: 'in_progress',
      exclusivePaths: ['src/ab'],
    });

    const ambigErr = expectWmcError(
      () => boardService.resolveTargetActiveBoard('demo'),
      'BOARD_ERROR',
    );
    expect(ambigErr.statusCode).toBe(409);
    expect(ambigErr.details?.reason).toBe('BOARD_AMBIGUOUS');

    const ctx = {
      projectService,
      auditor: toolLogger,
      source: 'remote-coding-mcp' as const,
      boardService,
    };
    const boardTools = createCodingBoardTools();
    const claimTool = boardTools.find((t) => t.name === 'board_claim_task');

    await expect(
      writeFileTool.execute(
        { project: 'demo', path: 'src/ab/ok.ts', content: 'hi', actor: 'worker-beta' },
        ctx,
      ),
    ).rejects.toMatchObject({
      code: 'BOARD_ERROR',
      statusCode: 409,
      details: { reason: 'BOARD_AMBIGUOUS' },
    });

    const claimed = (await claimTool?.execute(
      { project: 'demo', boardId: b1.id, taskId: 't1', actor: 'worker-a' },
      ctx,
    )) as { status: string };
    expect(claimed.status).toBe('in_progress');

    const writeRes = (await writeFileTool.execute(
      {
        project: 'demo',
        boardId: b2.id,
        path: 'src/ab/ok.ts',
        content: 'export const x = 1;\n',
        actor: 'worker-beta',
      },
      ctx,
    )) as { path: string };
    expect(writeRes.path).toBe('src/ab/ok.ts');

    const editRes = (await editFileTool.execute(
      {
        project: 'demo',
        boardId: b2.id,
        path: 'src/ab/ok.ts',
        edits: [{ oldText: 'x = 1', newText: 'x = 2' }],
        actor: 'worker-beta',
      },
      ctx,
    )) as { replacements: number };
    expect(editRes.replacements).toBe(1);

    boardService.createBoard({
      projectAlias: 'demo',
      title: 'Workflow Three',
      workflowKey: 'wf-3',
    });
    boardService.createBoard({ projectAlias: 'demo', title: 'Workflow Four', workflowKey: 'wf-4' });
    const capErr = expectWmcError(
      () =>
        boardService.createBoard({
          projectAlias: 'demo',
          title: 'Workflow Five Overflow',
          workflowKey: 'wf-5',
        }),
      'BOARD_ERROR',
    );
    expect(capErr.statusCode).toBe(409);
    expect(capErr.details?.reason).toBe('MAX_ACTIVE_BOARDS_EXCEEDED');
  });

  it('enforces cross-board and parent/child project physical path mutual exclusion with zero host path leakage and 2-round review circuit breaker', async () => {
    const winParent = toCanonicalPhysicalLockPath('D:\\workspace\\monorepo', 'sub\\src\\index.ts');
    const winChild = toCanonicalPhysicalLockPath('d:\\workspace\\Monorepo\\Sub\\', 'SRC/index.ts');
    expect(winParent).toBe('d:/workspace/monorepo/sub/src/index.ts');
    expect(winChild).toBe('d:/workspace/monorepo/sub/src/index.ts');
    expect(
      doLockPathsOverlap(
        winParent,
        toCanonicalPhysicalLockPath('D:\\workspace\\monorepo\\sub', ''),
      ),
    ).toBe(true);

    const subDir = join(repoDir, 'src', 'a');
    await projectService.create({
      alias: 'demo-sub',
      rootPath: subDir,
      permissions: { read: true, write: true, deleteMove: true, exec: false },
    });

    const parentBoard = boardService.createBoard({
      projectAlias: 'demo',
      title: 'Parent Repo Board',
      workflowKey: 'parent-wf',
      threads: ['main', 'review'],
    });
    boardService.upsertTask(parentBoard.id, {
      id: 't-parent-lock',
      title: 'Lock src/a/shared.ts in parent project',
      assignee: 'worker-alpha',
      status: 'in_progress',
      exclusivePaths: ['src/a/shared.ts'],
    });

    const ctx = {
      projectService,
      auditor: toolLogger,
      source: 'remote-coding-mcp' as const,
      boardService,
    };

    let crossAliasErr: unknown;
    try {
      await writeFileTool.execute(
        {
          project: 'demo-sub',
          path: 'shared.ts',
          content: 'bypass attempt',
          actor: 'worker-alpha',
        },
        ctx,
      );
    } catch (err: unknown) {
      crossAliasErr = err;
    }
    expect(crossAliasErr).toBeInstanceOf(WmcError);
    const wmcCrossErr = crossAliasErr as WmcError;
    expect(wmcCrossErr.code).toBe('PATH_LOCKED');
    expect(wmcCrossErr.statusCode).toBe(409);
    const serializedErr = JSON.stringify(wmcCrossErr.toJSON());
    expect(serializedErr).not.toContain(repoDir);
    expect(serializedErr).not.toContain(subDir);
    expect(serializedErr).not.toContain(tempDir);

    // Review rejection circuit breaker: 2 rejections automatically move task to 'blocked' and emit system alert
    const afterRound1 = boardService.recordReviewRejection(parentBoard.id, 't-parent-lock', {
      reviewer: 'reviewer-core',
      reason: '[F-01] Missing concurrency unit test',
    });
    expect(afterRound1.reviewRounds).toBe(1);
    expect(afterRound1.status).toBe('in_progress');

    const afterRound2 = boardService.recordReviewRejection(parentBoard.id, 't-parent-lock', {
      reviewer: 'reviewer-core',
      reason: '[F-01] Edge case still unresolved',
    });
    expect(afterRound2.reviewRounds).toBe(2);
    expect(afterRound2.status).toBe('blocked');

    const reviewMsgs = boardStore.listMessages(parentBoard.id, { channel: 'review' });
    expect(reviewMsgs).toHaveLength(1);
    expect(reviewMsgs[0]?.kind).toBe('system');
    expect(reviewMsgs[0]?.body).toContain('automatically moved to blocked');
  });
});
