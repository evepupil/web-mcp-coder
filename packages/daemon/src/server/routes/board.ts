import {
  BoardStatusSchema,
  ClaimBoardTaskInputSchema,
  CreateBoardInputSchema,
  PostBoardMessageInputSchema,
  RecordReviewRejectionInputSchema,
  UpdateBoardTaskInputSchema,
  UpsertBoardTaskInputSchema,
} from '@wmc/shared';
import { Hono } from 'hono';
import type { BoardService } from '../../board/index.js';
import {
  handleRouteError,
  parseJsonBody,
  parseOptionalIntQuery,
  parseOptionalJsonBody,
  readTrimmedQuery,
} from './helpers.js';

export interface BoardRouteDeps {
  readonly boardService: BoardService;
}

export function createBoardRouter(deps: BoardRouteDeps): Hono {
  const app = new Hono();
  app.onError((error, c) => handleRouteError(c, error));

  app.get('/boards', (c) => {
    const projectAlias = readTrimmedQuery(c, 'projectAlias', 'project');
    const workflowKey = readTrimmedQuery(c, 'workflowKey', 'workflow');
    const rawStatus = readTrimmedQuery(c, 'status');
    const status = rawStatus !== undefined ? BoardStatusSchema.parse(rawStatus) : undefined;
    const boards = deps.boardService.listBoards({ projectAlias, status, workflowKey });
    return c.json({ boards }, 200);
  });

  app.post('/boards', async (c) => {
    const input = await parseJsonBody(c, CreateBoardInputSchema);
    const board = deps.boardService.createBoard(input);
    return c.json({ board }, 201);
  });

  app.get('/boards/:id', (c) => {
    const boardId = c.req.param('id');
    const sinceSeq = parseOptionalIntQuery(c.req.query('sinceSeq'), 'sinceSeq', { min: 0 });
    const channel = readTrimmedQuery(c, 'channel');
    const mentionsFor = readTrimmedQuery(c, 'mentionsFor');
    const limit = parseOptionalIntQuery(c.req.query('limit'), 'limit', { min: 1, max: 200 });
    const snapshot = deps.boardService.getBoardSnapshot(boardId, {
      sinceSeq,
      channel,
      mentionsFor,
      limit,
    });
    return c.json(snapshot, 200);
  });

  app.post('/boards/:id/archive', (c) => {
    const boardId = c.req.param('id');
    const board = deps.boardService.archiveBoard(boardId);
    return c.json({ board }, 200);
  });

  app.post('/boards/:id/tasks', async (c) => {
    const boardId = c.req.param('id');
    const input = await parseJsonBody(c, UpsertBoardTaskInputSchema);
    const task = deps.boardService.upsertTask(boardId, input);
    return c.json({ task }, 201);
  });

  app.post('/boards/:id/tasks/:taskId/claim', async (c) => {
    const boardId = c.req.param('id');
    const taskId = c.req.param('taskId');
    const input = await parseJsonBody(c, ClaimBoardTaskInputSchema);
    const task = deps.boardService.claimTask(boardId, taskId, input.actor, input.actorRole);
    return c.json({ task }, 200);
  });

  app.patch('/boards/:id/tasks/:taskId', async (c) => {
    const boardId = c.req.param('id');
    const taskId = c.req.param('taskId');
    const patch = await parseJsonBody(c, UpdateBoardTaskInputSchema);
    const task = deps.boardService.updateTask(boardId, taskId, patch);
    return c.json({ task }, 200);
  });

  app.post('/boards/:id/tasks/:taskId/reject', async (c) => {
    const boardId = c.req.param('id');
    const taskId = c.req.param('taskId');
    const input = await parseOptionalJsonBody(c, RecordReviewRejectionInputSchema);
    const task = deps.boardService.recordReviewRejection(boardId, taskId, input);
    return c.json({ task }, 200);
  });

  app.post('/boards/:id/messages', async (c) => {
    const boardId = c.req.param('id');
    const input = await parseJsonBody(c, PostBoardMessageInputSchema);
    const message = deps.boardService.postMessage(boardId, input);
    return c.json({ message }, 201);
  });

  app.get('/boards/:id/status', (c) => {
    const boardId = c.req.param('id');
    const thresholdSec = parseOptionalIntQuery(c.req.query('thresholdSec'), 'thresholdSec', {
      min: 1,
      max: 86_400,
    });
    const report = deps.boardService.detectStalls(boardId, thresholdSec);
    return c.json(report, 200);
  });

  return app;
}
