import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type {
  PluginSessionFilter,
  PluginSessionPatch,
  PluginSessionStorePort,
} from '@wmc/plugin-sdk';
import {
  type SubagentExecutionMode,
  type SubagentModelPreference,
  type SubagentPriority,
  SubagentPrioritySchema,
  type SubagentSession,
  SubagentSessionSchema,
  type SubagentSessionStatus,
  WmcError,
} from '@wmc/shared';
import { ensureSubagentSessionColumns } from './database.js';
import {
  type SqlParam,
  isSqlRecord,
  readSqlNullableNumber,
  readSqlNullableString,
  readSqlNumber,
  readSqlString,
} from './sqlite-row.js';

const SESSION_COLUMNS = `
  session_id, provider, project_alias, mode, model, pure, conversation_url, title,
  status, turn_count, created_at, last_active_at, last_error, progress_text, last_reply,
  priority, ephemeral, weight
`;

const DEFAULT_STALE_RUNNING_ERROR = '守护进程重启导致运行中会话中断';

export interface CreateSessionInput {
  sessionId?: string | undefined;
  provider: string;
  projectAlias: string;
  mode?: SubagentExecutionMode | undefined;
  model?: SubagentModelPreference | undefined;
  pure?: boolean | undefined;
  priority?: SubagentPriority | undefined;
  ephemeral?: boolean | undefined;
  weight?: number | null | undefined;
  conversationUrl?: string | null | undefined;
  title?: string | undefined;
  status?: SubagentSessionStatus | undefined;
  turnCount?: number | undefined;
  createdAt?: string | undefined;
  lastActiveAt?: string | undefined;
  lastError?: string | null | undefined;
  progressText?: string | null | undefined;
  lastReply?: string | null | undefined;
}

export interface SessionUpdatePatch extends PluginSessionPatch {
  incrementTurnCount?: number | undefined;
}

function toSessionStatus(value: string): SubagentSessionStatus {
  switch (value) {
    case 'idle':
    case 'running':
    case 'closed':
    case 'error':
      return value;
    default:
      return 'error';
  }
}

function toExecutionMode(value: string): SubagentExecutionMode {
  return value === 'task' ? 'task' : 'chat';
}

function toModelPreference(value: string): SubagentModelPreference {
  switch (value) {
    case 'auto':
    case 'hydrogen':
    case 'neon':
    case 'carbon':
      return value;
    default:
      return 'default';
  }
}

function toSessionPriority(value: string | null): SubagentPriority | undefined {
  switch (value) {
    case 'standard':
    case 'reserved':
      return value;
    default:
      return undefined;
  }
}

function toSessionWeight(value: number | null): number | undefined {
  if (value === null || !Number.isInteger(value) || value < 1 || value > 500) {
    return undefined;
  }
  return value;
}

function mapSessionRow(raw: unknown): SubagentSession | null {
  if (!isSqlRecord(raw)) {
    return null;
  }
  const priority = toSessionPriority(readSqlNullableString(raw, 'priority'));
  const rawEphemeral = readSqlNullableNumber(raw, 'ephemeral');
  const weight = toSessionWeight(readSqlNullableNumber(raw, 'weight'));
  return {
    sessionId: readSqlString(raw, 'session_id'),
    provider: readSqlString(raw, 'provider'),
    projectAlias: readSqlString(raw, 'project_alias'),
    mode: toExecutionMode(readSqlString(raw, 'mode')),
    model: toModelPreference(readSqlString(raw, 'model')),
    pure: readSqlNumber(raw, 'pure') === 1,
    conversationUrl: readSqlNullableString(raw, 'conversation_url'),
    title: readSqlString(raw, 'title'),
    status: toSessionStatus(readSqlString(raw, 'status')),
    turnCount: readSqlNumber(raw, 'turn_count'),
    createdAt: readSqlString(raw, 'created_at'),
    lastActiveAt: readSqlString(raw, 'last_active_at'),
    lastError: readSqlNullableString(raw, 'last_error'),
    progressText: readSqlNullableString(raw, 'progress_text'),
    lastReply: readSqlNullableString(raw, 'last_reply'),
    ...(priority !== undefined ? { priority } : {}),
    ...(rawEphemeral !== null ? { ephemeral: rawEphemeral === 1 } : {}),
    ...(weight !== undefined ? { weight } : {}),
  };
}

export class SessionStore implements PluginSessionStorePort {
  private readonly db: DatabaseSync;

  public constructor(db: DatabaseSync) {
    this.db = db;
    ensureSubagentSessionColumns(this.db);
  }

  public async list(filter?: PluginSessionFilter): Promise<SubagentSession[]> {
    const conditions: string[] = [];
    const params: SqlParam[] = [];

    if (filter?.provider !== undefined) {
      conditions.push('provider = ?');
      params.push(filter.provider);
    }
    if (filter?.projectAlias !== undefined) {
      conditions.push('project_alias = ?');
      params.push(filter.projectAlias);
    }
    if (filter?.status !== undefined) {
      conditions.push('status = ?');
      params.push(filter.status);
    }
    if (filter?.priority !== undefined) {
      if (filter.priority === 'standard') {
        conditions.push("(priority = 'standard' OR priority IS NULL)");
      } else {
        conditions.push('priority = ?');
        params.push(filter.priority);
      }
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const rows: unknown[] = this.db
      .prepare(
        `SELECT ${SESSION_COLUMNS}
         FROM subagent_sessions
         ${whereClause}
         ORDER BY last_active_at DESC, rowid DESC`,
      )
      .all(...params);

    const sessions: SubagentSession[] = [];
    for (const row of rows) {
      const mapped = mapSessionRow(row);
      if (mapped !== null) {
        sessions.push(mapped);
      }
    }
    return sessions;
  }

  public async get(sessionId: string): Promise<SubagentSession | null> {
    const row: unknown = this.db
      .prepare(
        `SELECT ${SESSION_COLUMNS}
         FROM subagent_sessions
         WHERE session_id = ?`,
      )
      .get(sessionId);
    return mapSessionRow(row);
  }

  public async create(input: CreateSessionInput): Promise<SubagentSession> {
    const nowIso = new Date().toISOString();
    const createdAt = input.createdAt ?? nowIso;
    const session = SubagentSessionSchema.parse({
      sessionId: input.sessionId?.trim() || `sess_${randomUUID().replace(/-/g, '').slice(0, 16)}`,
      provider: input.provider,
      projectAlias: input.projectAlias,
      mode: input.mode ?? 'chat',
      model: input.model ?? 'default',
      pure: input.pure ?? false,
      conversationUrl: input.conversationUrl ?? null,
      title: input.title ?? '',
      status: input.status ?? 'idle',
      turnCount: input.turnCount ?? 0,
      createdAt,
      lastActiveAt: input.lastActiveAt ?? createdAt,
      lastError: input.lastError ?? null,
      progressText: input.progressText ?? null,
      lastReply: input.lastReply ?? null,
      ...(input.priority !== undefined ? { priority: input.priority } : {}),
      ...(input.ephemeral !== undefined ? { ephemeral: input.ephemeral } : {}),
      ...(input.weight !== undefined && input.weight !== null ? { weight: input.weight } : {}),
    });

    this.db
      .prepare(
        `INSERT INTO subagent_sessions (
           session_id, provider, project_alias, mode, model, pure, conversation_url, title,
           status, turn_count, created_at, last_active_at, last_error, progress_text, last_reply,
           priority, ephemeral, weight
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        session.sessionId,
        session.provider,
        session.projectAlias,
        session.mode,
        session.model,
        session.pure ? 1 : 0,
        session.conversationUrl,
        session.title,
        session.status,
        session.turnCount,
        session.createdAt,
        session.lastActiveAt,
        session.lastError,
        session.progressText,
        session.lastReply,
        session.priority ?? null,
        session.ephemeral !== undefined ? (session.ephemeral ? 1 : 0) : null,
        session.weight ?? null,
      );

    return session;
  }

  public async update(
    sessionId: string,
    patch: SessionUpdatePatch,
  ): Promise<SubagentSession | null> {
    const assignments: string[] = [];
    const params: SqlParam[] = [];

    if (patch.mode !== undefined) {
      assignments.push('mode = ?');
      params.push(patch.mode);
    }
    if (patch.model !== undefined) {
      assignments.push('model = ?');
      params.push(patch.model);
    }
    if (patch.pure !== undefined) {
      assignments.push('pure = ?');
      params.push(patch.pure ? 1 : 0);
    }
    if (patch.priority !== undefined) {
      assignments.push('priority = ?');
      if (patch.priority === null) {
        params.push(null);
      } else {
        const parsedPriority = SubagentPrioritySchema.safeParse(patch.priority);
        if (!parsedPriority.success) {
          throw new WmcError(
            'INVALID_ARGUMENT',
            `Invalid session priority: ${String(patch.priority)}`,
          );
        }
        params.push(parsedPriority.data);
      }
    }
    if (patch.ephemeral !== undefined) {
      assignments.push('ephemeral = ?');
      params.push(patch.ephemeral === null ? null : patch.ephemeral ? 1 : 0);
    }
    if (patch.weight !== undefined) {
      assignments.push('weight = ?');
      if (patch.weight === null) {
        params.push(null);
      } else {
        if (!Number.isInteger(patch.weight) || patch.weight < 1 || patch.weight > 500) {
          throw new WmcError('INVALID_ARGUMENT', `Invalid session weight: ${String(patch.weight)}`);
        }
        params.push(patch.weight);
      }
    }
    if (patch.conversationUrl !== undefined) {
      assignments.push('conversation_url = ?');
      params.push(patch.conversationUrl);
    }
    if (patch.title !== undefined) {
      assignments.push('title = ?');
      params.push(patch.title);
    }
    if (patch.status !== undefined) {
      assignments.push('status = ?');
      params.push(patch.status);
    }
    if (patch.turnCount !== undefined) {
      assignments.push('turn_count = ?');
      params.push(patch.turnCount);
    } else if (patch.incrementTurnCount !== undefined) {
      assignments.push('turn_count = turn_count + ?');
      params.push(patch.incrementTurnCount);
    }
    if (patch.lastError !== undefined) {
      assignments.push('last_error = ?');
      params.push(patch.lastError);
    }
    if (patch.progressText !== undefined) {
      assignments.push('progress_text = ?');
      params.push(patch.progressText);
    }
    if (patch.lastReply !== undefined) {
      assignments.push('last_reply = ?');
      params.push(patch.lastReply);
    }

    const lastActiveAt = patch.lastActiveAt ?? new Date().toISOString();
    assignments.push('last_active_at = ?');
    params.push(lastActiveAt);

    const result = this.db
      .prepare(
        `UPDATE subagent_sessions
         SET ${assignments.join(', ')}
         WHERE session_id = ?`,
      )
      .run(...params, sessionId);

    if (Number(result.changes) === 0) {
      return null;
    }

    return this.get(sessionId);
  }

  public async delete(sessionId: string): Promise<boolean> {
    const result = this.db
      .prepare('DELETE FROM subagent_sessions WHERE session_id = ?')
      .run(sessionId);
    return Number(result.changes) > 0;
  }

  public async markStaleRunningAsError(reason = DEFAULT_STALE_RUNNING_ERROR): Promise<number> {
    const nowIso = new Date().toISOString();
    const result = this.db
      .prepare(
        `UPDATE subagent_sessions
         SET status = 'error', last_error = ?, last_active_at = ?
         WHERE status = 'running'`,
      )
      .run(reason, nowIso);
    return Number(result.changes);
  }
}
