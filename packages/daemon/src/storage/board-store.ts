import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  type BoardMessage,
  type BoardMessageKind,
  type BoardStatus,
  type BoardSummary,
  type BoardTask,
  type BoardTaskStatus,
  WmcError,
} from '@wmc/shared';
import {
  type SqlParam,
  isSqlRecord,
  readSqlNullableString,
  readSqlNumber,
  readSqlString,
} from './sqlite-row.js';

export interface CreateBoardRecordInput {
  readonly id?: string | undefined;
  readonly projectAlias: string;
  readonly title: string;
  readonly goal?: string | undefined;
  readonly workflowKey?: string | null | undefined;
  readonly scopePaths?: readonly string[] | undefined;
  readonly threads?: readonly string[] | undefined;
  readonly nowIso?: string | undefined;
}

export interface UpsertBoardTaskRecordInput {
  readonly id: string;
  readonly boardId: string;
  readonly thread: string;
  readonly title: string;
  readonly assignee: string | null;
  readonly status: BoardTaskStatus;
  readonly exclusivePaths: readonly string[];
  readonly summary: string;
  readonly reviewRounds?: number | undefined;
  readonly nowIso?: string | undefined;
}

export interface UpdateBoardTaskRecordPatch {
  readonly thread?: string | undefined;
  readonly title?: string | undefined;
  readonly assignee?: string | null | undefined;
  readonly status?: BoardTaskStatus | undefined;
  readonly exclusivePaths?: readonly string[] | undefined;
  readonly summary?: string | undefined;
  readonly reviewRounds?: number | undefined;
  readonly nowIso?: string | undefined;
}

export interface AppendBoardMessageRecordInput {
  readonly boardId: string;
  readonly channel: string;
  readonly from: string;
  readonly mentions: readonly string[];
  readonly kind: BoardMessageKind;
  readonly body: string;
  readonly createdAt?: string | undefined;
}

export interface ListBoardMessagesOptions {
  readonly sinceSeq?: number | undefined;
  readonly channel?: string | undefined;
  readonly mentionsFor?: string | undefined;
  readonly limit?: number | undefined;
}

function parseStringArrayJson(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter((item): item is string => typeof item === 'string');
    }
  } catch {
    // Fall back to empty list on malformed JSON so reading the board never crashes
  }
  return [];
}

function toBoardStatus(raw: string): BoardStatus {
  return raw === 'archived' ? 'archived' : 'active';
}

function toTaskStatus(raw: string): BoardTaskStatus {
  switch (raw) {
    case 'pending':
    case 'in_progress':
    case 'review':
    case 'done':
    case 'blocked':
    case 'failed':
      return raw;
    default:
      return 'pending';
  }
}

function toMessageKind(raw: string): BoardMessageKind {
  switch (raw) {
    case 'brief':
    case 'update':
    case 'handoff':
    case 'review':
    case 'blocker':
    case 'stall':
    case 'done':
    case 'system':
      return raw;
    default:
      return 'update';
  }
}

const BOARD_EXTRA_COLUMNS: readonly {
  readonly name: string;
  readonly definition: string;
}[] = [
  { name: 'workflow_key', definition: 'TEXT' },
  { name: 'scope_paths_json', definition: "TEXT NOT NULL DEFAULT '[]'" },
];

const BOARD_TASK_EXTRA_COLUMNS: readonly {
  readonly name: string;
  readonly definition: string;
}[] = [{ name: 'review_rounds', definition: 'INTEGER NOT NULL DEFAULT 0' }];

function ensureTableColumns(
  db: DatabaseSync,
  tableName: 'boards' | 'board_tasks',
  columns: readonly { readonly name: string; readonly definition: string }[],
): void {
  const rows = db.prepare(`PRAGMA table_info(${tableName})`).all();
  const existingNames = new Set<string>();
  for (const row of rows) {
    if (isSqlRecord(row)) {
      const colName = readSqlString(row, 'name');
      if (colName.length > 0) {
        existingNames.add(colName);
      }
    }
  }
  if (existingNames.size === 0) {
    return;
  }
  for (const column of columns) {
    if (!existingNames.has(column.name)) {
      db.exec(`ALTER TABLE ${tableName} ADD COLUMN ${column.name} ${column.definition}`);
    }
  }
}

function ensureBoardSchemaMigrations(db: DatabaseSync): void {
  ensureTableColumns(db, 'boards', BOARD_EXTRA_COLUMNS);
  ensureTableColumns(db, 'board_tasks', BOARD_TASK_EXTRA_COLUMNS);
  db.exec(
    'CREATE INDEX IF NOT EXISTS idx_boards_project_workflow ON boards (project_alias, workflow_key, status)',
  );
}

function mapBoardRow(raw: unknown): BoardSummary | null {
  if (!isSqlRecord(raw)) {
    return null;
  }
  const rawWorkflowKey = readSqlNullableString(raw, 'workflow_key');
  const workflowKey =
    rawWorkflowKey !== null && rawWorkflowKey.trim().length > 0 ? rawWorkflowKey.trim() : undefined;
  return {
    id: readSqlString(raw, 'id'),
    projectAlias: readSqlString(raw, 'project_alias'),
    title: readSqlString(raw, 'title'),
    goal: readSqlString(raw, 'goal'),
    ...(workflowKey !== undefined ? { workflowKey } : {}),
    scopePaths: parseStringArrayJson(readSqlString(raw, 'scope_paths_json')),
    threads: parseStringArrayJson(readSqlString(raw, 'threads_json')),
    status: toBoardStatus(readSqlString(raw, 'status')),
    nextSeq: Math.max(1, readSqlNumber(raw, 'next_seq')),
    createdAt: readSqlString(raw, 'created_at'),
    updatedAt: readSqlString(raw, 'updated_at'),
  };
}

function mapTaskRow(raw: unknown): BoardTask | null {
  if (!isSqlRecord(raw)) {
    return null;
  }
  return {
    id: readSqlString(raw, 'id'),
    boardId: readSqlString(raw, 'board_id'),
    thread: readSqlString(raw, 'thread') || 'main',
    title: readSqlString(raw, 'title'),
    assignee: readSqlNullableString(raw, 'assignee'),
    status: toTaskStatus(readSqlString(raw, 'status')),
    exclusivePaths: parseStringArrayJson(readSqlString(raw, 'exclusive_paths_json')),
    summary: readSqlString(raw, 'summary'),
    reviewRounds: Math.max(0, Math.floor(readSqlNumber(raw, 'review_rounds'))),
    createdAt: readSqlString(raw, 'created_at'),
    updatedAt: readSqlString(raw, 'updated_at'),
  };
}

function mapMessageRow(raw: unknown): BoardMessage | null {
  if (!isSqlRecord(raw)) {
    return null;
  }
  return {
    seq: readSqlNumber(raw, 'seq'),
    boardId: readSqlString(raw, 'board_id'),
    channel: readSqlString(raw, 'channel') || 'main',
    from: readSqlString(raw, 'sender'),
    mentions: parseStringArrayJson(readSqlString(raw, 'mentions_json')),
    kind: toMessageKind(readSqlString(raw, 'kind')),
    body: readSqlString(raw, 'body'),
    createdAt: readSqlString(raw, 'created_at'),
  };
}

/**
 * SQLite (WAL) persistence store for multi-agent coordination boards, advisory task path locks,
 * and strictly monotonic `#seq` message streams.
 */
export class BoardStore {
  private readonly db: DatabaseSync;

  public constructor(db: DatabaseSync) {
    this.db = db;
    ensureBoardSchemaMigrations(this.db);
  }

  public createBoard(input: CreateBoardRecordInput): BoardSummary {
    const id = input.id?.trim() || `brd_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const nowIso = input.nowIso ?? new Date().toISOString();
    const threads = [...new Set((input.threads ?? ['main']).map((t) => t.trim()).filter(Boolean))];
    const finalThreads = threads.length > 0 ? threads : ['main'];
    const workflowKey =
      input.workflowKey !== undefined &&
      input.workflowKey !== null &&
      input.workflowKey.trim().length > 0
        ? input.workflowKey.trim()
        : null;
    const scopePaths = [
      ...new Set((input.scopePaths ?? []).map((item) => item.trim()).filter(Boolean)),
    ];

    this.db
      .prepare(
        `INSERT INTO boards (
          id, project_alias, title, goal, workflow_key, scope_paths_json, threads_json, status, next_seq, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'active', 1, ?, ?)`,
      )
      .run(
        id,
        input.projectAlias,
        input.title,
        input.goal ?? '',
        workflowKey,
        JSON.stringify(scopePaths),
        JSON.stringify(finalThreads),
        nowIso,
        nowIso,
      );

    const created = this.getBoard(id);
    if (created === null) {
      throw new WmcError('INTERNAL_ERROR', `Failed to read newly created board: ${id}`);
    }
    return created;
  }

  public getBoard(boardId: string): BoardSummary | null {
    const row = this.db.prepare('SELECT * FROM boards WHERE id = ?').get(boardId);
    return mapBoardRow(row);
  }

  public getActiveBoardByProject(projectAlias: string): BoardSummary | null {
    const row = this.db
      .prepare(
        `SELECT * FROM boards
         WHERE project_alias = ? AND status = 'active'
         ORDER BY updated_at DESC, created_at DESC, rowid DESC LIMIT 1`,
      )
      .get(projectAlias);
    return mapBoardRow(row);
  }

  public listActiveBoardsByProject(projectAlias: string): BoardSummary[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM boards
         WHERE project_alias = ? AND status = 'active'
         ORDER BY updated_at DESC, created_at DESC, rowid DESC`,
      )
      .all(projectAlias);
    const items: BoardSummary[] = [];
    for (const row of rows) {
      const mapped = mapBoardRow(row);
      if (mapped !== null) {
        items.push(mapped);
      }
    }
    return items;
  }

  public getActiveBoardByWorkflowKey(
    projectAlias: string,
    workflowKey: string,
  ): BoardSummary | null {
    const trimmedKey = workflowKey.trim();
    if (trimmedKey.length === 0) {
      return null;
    }
    const row = this.db
      .prepare(
        `SELECT * FROM boards
         WHERE project_alias = ? AND workflow_key = ? AND status = 'active'
         ORDER BY updated_at DESC, created_at DESC, rowid DESC LIMIT 1`,
      )
      .get(projectAlias, trimmedKey);
    return mapBoardRow(row);
  }

  public listBoards(filter?: {
    readonly projectAlias?: string | undefined;
    readonly status?: BoardStatus | undefined;
    readonly workflowKey?: string | undefined;
  }): BoardSummary[] {
    const clauses: string[] = [];
    const params: SqlParam[] = [];

    if (filter?.projectAlias !== undefined) {
      clauses.push('project_alias = ?');
      params.push(filter.projectAlias);
    }
    if (filter?.status !== undefined) {
      clauses.push('status = ?');
      params.push(filter.status);
    }
    if (filter?.workflowKey !== undefined && filter.workflowKey.trim().length > 0) {
      clauses.push('workflow_key = ?');
      params.push(filter.workflowKey.trim());
    }

    const whereClause = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = this.db
      .prepare(
        `SELECT * FROM boards ${whereClause} ORDER BY updated_at DESC, created_at DESC, rowid DESC`,
      )
      .all(...params);

    const items: BoardSummary[] = [];
    for (const row of rows) {
      const mapped = mapBoardRow(row);
      if (mapped !== null) {
        items.push(mapped);
      }
    }
    return items;
  }

  public archiveBoard(boardId: string, nowIso = new Date().toISOString()): BoardSummary | null {
    const result = this.db
      .prepare(`UPDATE boards SET status = 'archived', updated_at = ? WHERE id = ?`)
      .run(nowIso, boardId);
    if (result.changes === 0) {
      return null;
    }
    return this.getBoard(boardId);
  }

  public getTask(boardId: string, taskId: string): BoardTask | null {
    const row = this.db
      .prepare('SELECT * FROM board_tasks WHERE board_id = ? AND id = ?')
      .get(boardId, taskId);
    return mapTaskRow(row);
  }

  public listTasks(boardId: string): BoardTask[] {
    const rows = this.db
      .prepare('SELECT * FROM board_tasks WHERE board_id = ? ORDER BY created_at ASC, id ASC')
      .all(boardId);
    const items: BoardTask[] = [];
    for (const row of rows) {
      const mapped = mapTaskRow(row);
      if (mapped !== null) {
        items.push(mapped);
      }
    }
    return items;
  }

  public upsertTask(input: UpsertBoardTaskRecordInput): BoardTask {
    const nowIso = input.nowIso ?? new Date().toISOString();
    const existing = this.getTask(input.boardId, input.id);
    const reviewRounds =
      input.reviewRounds !== undefined
        ? Math.max(0, Math.floor(input.reviewRounds))
        : (existing?.reviewRounds ?? 0);

    if (existing === null) {
      this.db
        .prepare(
          `INSERT INTO board_tasks (
            id, board_id, thread, title, assignee, status, exclusive_paths_json, summary, review_rounds, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          input.id,
          input.boardId,
          input.thread,
          input.title,
          input.assignee,
          input.status,
          JSON.stringify(input.exclusivePaths),
          input.summary,
          reviewRounds,
          nowIso,
          nowIso,
        );
    } else {
      this.db
        .prepare(
          `UPDATE board_tasks
           SET thread = ?, title = ?, assignee = ?, status = ?, exclusive_paths_json = ?, summary = ?, review_rounds = ?, updated_at = ?
           WHERE board_id = ? AND id = ?`,
        )
        .run(
          input.thread,
          input.title,
          input.assignee,
          input.status,
          JSON.stringify(input.exclusivePaths),
          input.summary,
          reviewRounds,
          nowIso,
          input.boardId,
          input.id,
        );
    }

    this.db.prepare('UPDATE boards SET updated_at = ? WHERE id = ?').run(nowIso, input.boardId);
    const saved = this.getTask(input.boardId, input.id);
    if (saved === null) {
      throw new WmcError('INTERNAL_ERROR', `Failed to save board task: ${input.id}`);
    }
    return saved;
  }

  public updateTask(
    boardId: string,
    taskId: string,
    patch: UpdateBoardTaskRecordPatch,
  ): BoardTask | null {
    const existing = this.getTask(boardId, taskId);
    if (existing === null) {
      return null;
    }

    const nowIso = patch.nowIso ?? new Date().toISOString();
    const nextThread = patch.thread ?? existing.thread;
    const nextTitle = patch.title ?? existing.title;
    const nextAssignee = patch.assignee !== undefined ? patch.assignee : existing.assignee;
    const nextStatus = patch.status ?? existing.status;
    const nextPaths = patch.exclusivePaths ?? existing.exclusivePaths;
    const nextSummary = patch.summary ?? existing.summary;
    const nextReviewRounds =
      patch.reviewRounds !== undefined
        ? Math.max(0, Math.floor(patch.reviewRounds))
        : existing.reviewRounds;

    this.db
      .prepare(
        `UPDATE board_tasks
         SET thread = ?, title = ?, assignee = ?, status = ?, exclusive_paths_json = ?, summary = ?, review_rounds = ?, updated_at = ?
         WHERE board_id = ? AND id = ?`,
      )
      .run(
        nextThread,
        nextTitle,
        nextAssignee,
        nextStatus,
        JSON.stringify(nextPaths),
        nextSummary,
        nextReviewRounds,
        nowIso,
        boardId,
        taskId,
      );

    this.db.prepare('UPDATE boards SET updated_at = ? WHERE id = ?').run(nowIso, boardId);
    return this.getTask(boardId, taskId);
  }

  /**
   * Atomically allocates a strictly monotonic `#seq` inside an `IMMEDIATE` transaction and appends a board message.
   */
  public appendMessage(input: AppendBoardMessageRecordInput): BoardMessage {
    const createdAt = input.createdAt ?? new Date().toISOString();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const boardRow = this.db
        .prepare('SELECT next_seq FROM boards WHERE id = ?')
        .get(input.boardId);
      if (!isSqlRecord(boardRow)) {
        throw new WmcError('BOARD_ERROR', `Board not found: ${input.boardId}`, { statusCode: 404 });
      }
      const seq = Math.max(1, readSqlNumber(boardRow, 'next_seq'));

      this.db
        .prepare('UPDATE boards SET next_seq = ?, updated_at = ? WHERE id = ?')
        .run(seq + 1, createdAt, input.boardId);

      this.db
        .prepare(
          `INSERT INTO board_messages (
            board_id, seq, channel, sender, mentions_json, kind, body, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          input.boardId,
          seq,
          input.channel,
          input.from,
          JSON.stringify(input.mentions),
          input.kind,
          input.body,
          createdAt,
        );

      this.db.exec('COMMIT');
      return {
        seq,
        boardId: input.boardId,
        channel: input.channel,
        from: input.from,
        mentions: [...input.mentions],
        kind: input.kind,
        body: input.body,
        createdAt,
      };
    } catch (error: unknown) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // Ignore secondary rollback failure
      }
      throw error;
    }
  }

  public listMessages(boardId: string, options?: ListBoardMessagesOptions): BoardMessage[] {
    const clauses: string[] = ['board_id = ?'];
    const params: SqlParam[] = [boardId];

    if (options?.sinceSeq !== undefined) {
      clauses.push('seq > ?');
      params.push(options.sinceSeq);
    }
    if (options?.channel !== undefined) {
      clauses.push('channel = ?');
      params.push(options.channel);
    }

    const rows = this.db
      .prepare(`SELECT * FROM board_messages WHERE ${clauses.join(' AND ')} ORDER BY seq ASC`)
      .all(...params);

    const mapped: BoardMessage[] = [];
    for (const row of rows) {
      const item = mapMessageRow(row);
      if (item === null) {
        continue;
      }
      if (options?.mentionsFor !== undefined && !item.mentions.includes(options.mentionsFor)) {
        continue;
      }
      mapped.push(item);
    }

    const limit = options?.limit;
    if (limit !== undefined && limit > 0 && mapped.length > limit) {
      return options?.sinceSeq !== undefined ? mapped.slice(0, limit) : mapped.slice(-limit);
    }
    return mapped;
  }
}
