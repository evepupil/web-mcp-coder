import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  type ActivityLogEntry,
  ActivityLogEntrySchema,
  type ActivityLogFilter,
  ActivityLogFilterSchema,
  type OverviewStats,
  type OverviewTimeRange,
  OverviewTimeRangeSchema,
  type ToolCallStatus,
  type ToolSource,
} from '@wmc/shared';
import { computeOverviewStats, resolveOverviewRangeStart } from './overview-stats.js';
import {
  type SqlParam,
  isSqlRecord,
  readSqlCount,
  readSqlNullableNumber,
  readSqlNullableString,
  readSqlNumber,
  readSqlString,
} from './sqlite-row.js';

const DEFAULT_QUERY_LIMIT = 100;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

const ACTIVITY_LOG_COLUMNS = `
  id, timestamp, source, project_alias, tool_name, target_summary,
  args_json, result_summary, diff_text, command_output, exit_code,
  duration_ms, status, error_code, session_id
`;

export interface NewActivityLogInput {
  id?: string | undefined;
  timestamp?: string | undefined;
  source: ToolSource;
  projectAlias?: string | null | undefined;
  toolName: string;
  targetSummary: string;
  argsJson: string;
  resultSummary: string;
  diffText?: string | null | undefined;
  commandOutput?: string | null | undefined;
  exitCode?: number | null | undefined;
  durationMs: number;
  status: ToolCallStatus;
  errorCode?: string | null | undefined;
  sessionId?: string | null | undefined;
}

export interface ActivityLogQueryResult {
  items: ActivityLogEntry[];
  total: number;
}

function toToolSource(value: string): ToolSource {
  switch (value) {
    case 'remote-coding-mcp':
    case 'local-control-mcp':
    case 'cli':
    case 'subagent':
      return value;
    default:
      return 'remote-coding-mcp';
  }
}

function toToolCallStatus(value: string): ToolCallStatus {
  switch (value) {
    case 'success':
    case 'denied':
    case 'out_of_bounds':
    case 'error':
      return value;
    default:
      return 'error';
  }
}

function escapeLikePattern(keyword: string): string {
  return keyword.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function mapActivityLogRow(raw: unknown): ActivityLogEntry | null {
  if (!isSqlRecord(raw)) {
    return null;
  }
  return {
    id: readSqlString(raw, 'id'),
    timestamp: readSqlString(raw, 'timestamp'),
    source: toToolSource(readSqlString(raw, 'source')),
    projectAlias: readSqlNullableString(raw, 'project_alias'),
    toolName: readSqlString(raw, 'tool_name'),
    targetSummary: readSqlString(raw, 'target_summary'),
    argsJson: readSqlString(raw, 'args_json'),
    resultSummary: readSqlString(raw, 'result_summary'),
    diffText: readSqlNullableString(raw, 'diff_text'),
    commandOutput: readSqlNullableString(raw, 'command_output'),
    exitCode: readSqlNullableNumber(raw, 'exit_code'),
    durationMs: readSqlNumber(raw, 'duration_ms'),
    status: toToolCallStatus(readSqlString(raw, 'status')),
    errorCode: readSqlNullableString(raw, 'error_code'),
    sessionId: readSqlNullableString(raw, 'session_id'),
  };
}

function mapActivityLogRows(rows: readonly unknown[]): ActivityLogEntry[] {
  const result: ActivityLogEntry[] = [];
  for (const row of rows) {
    const mapped = mapActivityLogRow(row);
    if (mapped !== null) {
      result.push(mapped);
    }
  }
  return result;
}

export class ActivityLogStore {
  private readonly db: DatabaseSync;

  public constructor(db: DatabaseSync) {
    this.db = db;
  }

  public insert(input: NewActivityLogInput): ActivityLogEntry {
    const entry = ActivityLogEntrySchema.parse({
      id: input.id ?? randomUUID(),
      timestamp: input.timestamp ?? new Date().toISOString(),
      source: input.source,
      projectAlias: input.projectAlias ?? null,
      toolName: input.toolName,
      targetSummary: input.targetSummary,
      argsJson: input.argsJson,
      resultSummary: input.resultSummary,
      diffText: input.diffText ?? null,
      commandOutput: input.commandOutput ?? null,
      exitCode: input.exitCode ?? null,
      durationMs: input.durationMs,
      status: input.status,
      errorCode: input.errorCode ?? null,
      sessionId: input.sessionId ?? null,
    });

    this.db
      .prepare(
        `INSERT INTO activity_logs (
           id, timestamp, source, project_alias, tool_name, target_summary,
           args_json, result_summary, diff_text, command_output, exit_code,
           duration_ms, status, error_code, session_id
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        entry.id,
        entry.timestamp,
        entry.source,
        entry.projectAlias,
        entry.toolName,
        entry.targetSummary,
        entry.argsJson,
        entry.resultSummary,
        entry.diffText,
        entry.commandOutput,
        entry.exitCode,
        entry.durationMs,
        entry.status,
        entry.errorCode,
        entry.sessionId,
      );

    return entry;
  }

  public query(filter?: ActivityLogFilter): ActivityLogQueryResult {
    const parsed = ActivityLogFilterSchema.parse(filter ?? {});
    const conditions: string[] = [];
    const params: SqlParam[] = [];

    if (parsed.projectAlias !== undefined) {
      conditions.push('project_alias = ?');
      params.push(parsed.projectAlias);
    }
    if (parsed.toolName !== undefined) {
      conditions.push('tool_name = ?');
      params.push(parsed.toolName);
    }
    if (parsed.source !== undefined) {
      conditions.push('source = ?');
      params.push(parsed.source);
    }
    if (parsed.status !== undefined) {
      conditions.push('status = ?');
      params.push(parsed.status);
    }
    if (parsed.since !== undefined) {
      conditions.push('timestamp >= ?');
      params.push(parsed.since);
    }
    if (parsed.until !== undefined) {
      conditions.push('timestamp <= ?');
      params.push(parsed.until);
    }

    const keyword = parsed.search?.trim();
    if (keyword !== undefined && keyword.length > 0) {
      const pattern = `%${escapeLikePattern(keyword)}%`;
      conditions.push(
        `(
          tool_name LIKE ? ESCAPE '\\'
          OR target_summary LIKE ? ESCAPE '\\'
          OR result_summary LIKE ? ESCAPE '\\'
          OR COALESCE(project_alias, '') LIKE ? ESCAPE '\\'
          OR args_json LIKE ? ESCAPE '\\'
        )`,
      );
      params.push(pattern, pattern, pattern, pattern, pattern);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const countRow: unknown = this.db
      .prepare(`SELECT COUNT(*) AS count FROM activity_logs ${whereClause}`)
      .get(...params);
    const total = readSqlCount(countRow);

    const limit = parsed.limit ?? DEFAULT_QUERY_LIMIT;
    const offset = parsed.offset ?? 0;
    const rows: unknown[] = this.db
      .prepare(
        `SELECT ${ACTIVITY_LOG_COLUMNS}
         FROM activity_logs
         ${whereClause}
         ORDER BY timestamp DESC, rowid DESC
         LIMIT ? OFFSET ?`,
      )
      .all(...params, limit, offset);

    return {
      items: mapActivityLogRows(rows),
      total,
    };
  }

  public getById(id: string): ActivityLogEntry | null {
    const row: unknown = this.db
      .prepare(
        `SELECT ${ACTIVITY_LOG_COLUMNS}
         FROM activity_logs
         WHERE id = ?`,
      )
      .get(id);
    return mapActivityLogRow(row);
  }

  public queryProjectWindow(
    projectAlias: string,
    sinceIso: string,
    untilIso: string,
  ): ActivityLogEntry[] {
    const rows: unknown[] = this.db
      .prepare(
        `SELECT ${ACTIVITY_LOG_COLUMNS}
         FROM activity_logs
         WHERE project_alias = ? AND timestamp >= ? AND timestamp <= ?
         ORDER BY timestamp ASC, rowid ASC`,
      )
      .all(projectAlias, sinceIso, untilIso);
    return mapActivityLogRows(rows);
  }

  public getOverviewStats(
    range: OverviewTimeRange,
    projectAlias?: string,
    now = new Date(),
  ): OverviewStats {
    const validatedRange = OverviewTimeRangeSchema.parse(range);
    const startIso = resolveOverviewRangeStart(validatedRange, now);

    const conditions: string[] = [];
    const params: SqlParam[] = [];
    if (startIso !== null) {
      conditions.push('timestamp >= ?');
      params.push(startIso);
    }
    const trimmedAlias = projectAlias?.trim();
    if (trimmedAlias !== undefined && trimmedAlias.length > 0) {
      conditions.push('project_alias = ?');
      params.push(trimmedAlias);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const rows: unknown[] = this.db
      .prepare(
        `SELECT ${ACTIVITY_LOG_COLUMNS}
         FROM activity_logs
         ${whereClause}
         ORDER BY timestamp ASC, rowid ASC`,
      )
      .all(...params);

    return computeOverviewStats(mapActivityLogRows(rows));
  }

  public prune(retentionDays: number, maxRows: number, now = new Date()): number {
    let deleted = 0;

    if (retentionDays > 0) {
      const cutoffIso = new Date(now.getTime() - retentionDays * MS_PER_DAY).toISOString();
      const ageResult = this.db
        .prepare('DELETE FROM activity_logs WHERE timestamp < ?')
        .run(cutoffIso);
      deleted += Number(ageResult.changes);
    }

    if (maxRows <= 0) {
      deleted += this.clear();
      return deleted;
    }

    const capResult = this.db
      .prepare(
        `DELETE FROM activity_logs
         WHERE rowid NOT IN (
           SELECT rowid
           FROM activity_logs
           ORDER BY timestamp DESC, rowid DESC
           LIMIT ?
         )`,
      )
      .run(maxRows);
    deleted += Number(capResult.changes);

    return deleted;
  }

  public clear(): number {
    const result = this.db.prepare('DELETE FROM activity_logs').run();
    return Number(result.changes);
  }
}
