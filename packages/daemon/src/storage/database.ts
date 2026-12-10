import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const MIGRATION_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS activity_logs (
    id TEXT PRIMARY KEY,
    timestamp TEXT NOT NULL,
    source TEXT NOT NULL,
    project_alias TEXT,
    tool_name TEXT NOT NULL,
    target_summary TEXT NOT NULL,
    args_json TEXT NOT NULL,
    result_summary TEXT NOT NULL,
    diff_text TEXT,
    command_output TEXT,
    exit_code INTEGER,
    duration_ms REAL NOT NULL,
    status TEXT NOT NULL,
    error_code TEXT,
    session_id TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_activity_logs_timestamp
    ON activity_logs (timestamp DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_activity_logs_project_alias
    ON activity_logs (project_alias)`,
  `CREATE INDEX IF NOT EXISTS idx_activity_logs_tool_name
    ON activity_logs (tool_name)`,
  `CREATE INDEX IF NOT EXISTS idx_activity_logs_status
    ON activity_logs (status)`,
  `CREATE INDEX IF NOT EXISTS idx_activity_logs_project_timestamp
    ON activity_logs (project_alias, timestamp ASC)`,

  `CREATE TABLE IF NOT EXISTS oauth_clients (
    client_id TEXT PRIMARY KEY,
    client_name TEXT NOT NULL,
    redirect_uris_json TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,

  `CREATE TABLE IF NOT EXISTS oauth_codes (
    code TEXT PRIMARY KEY,
    client_id TEXT NOT NULL,
    redirect_uri TEXT NOT NULL,
    code_challenge TEXT NOT NULL,
    code_challenge_method TEXT NOT NULL,
    scope TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    used INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE INDEX IF NOT EXISTS idx_oauth_codes_expires_at
    ON oauth_codes (expires_at)`,

  `CREATE TABLE IF NOT EXISTS oauth_tokens (
    access_token TEXT PRIMARY KEY,
    refresh_token TEXT,
    client_id TEXT NOT NULL,
    scope TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    revoked INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_oauth_tokens_refresh_token
    ON oauth_tokens (refresh_token)`,
  `CREATE INDEX IF NOT EXISTS idx_oauth_tokens_client_id
    ON oauth_tokens (client_id)`,

  `CREATE TABLE IF NOT EXISTS subagent_sessions (
    session_id TEXT PRIMARY KEY,
    provider TEXT NOT NULL,
    project_alias TEXT NOT NULL,
    mode TEXT NOT NULL DEFAULT 'chat',
    model TEXT NOT NULL DEFAULT 'default',
    pure INTEGER NOT NULL DEFAULT 0,
    conversation_url TEXT,
    title TEXT NOT NULL,
    status TEXT NOT NULL,
    turn_count INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    last_active_at TEXT NOT NULL,
    last_error TEXT,
    progress_text TEXT,
    last_reply TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_subagent_sessions_provider
    ON subagent_sessions (provider)`,
  `CREATE INDEX IF NOT EXISTS idx_subagent_sessions_project_alias
    ON subagent_sessions (project_alias)`,
  `CREATE INDEX IF NOT EXISTS idx_subagent_sessions_last_active_at
    ON subagent_sessions (last_active_at DESC)`,

  `CREATE TABLE IF NOT EXISTS boards (
    id TEXT PRIMARY KEY,
    project_alias TEXT NOT NULL,
    title TEXT NOT NULL,
    goal TEXT NOT NULL DEFAULT '',
    workflow_key TEXT,
    scope_paths_json TEXT NOT NULL DEFAULT '[]',
    threads_json TEXT NOT NULL DEFAULT '[]',
    status TEXT NOT NULL DEFAULT 'active',
    next_seq INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_boards_project_status
    ON boards (project_alias, status)`,
  `CREATE INDEX IF NOT EXISTS idx_boards_project_workflow
    ON boards (project_alias, workflow_key, status)`,

  `CREATE TABLE IF NOT EXISTS board_tasks (
    id TEXT PRIMARY KEY,
    board_id TEXT NOT NULL,
    thread TEXT NOT NULL DEFAULT 'main',
    title TEXT NOT NULL,
    assignee TEXT,
    status TEXT NOT NULL DEFAULT 'pending',
    exclusive_paths_json TEXT NOT NULL DEFAULT '[]',
    summary TEXT NOT NULL DEFAULT '',
    review_rounds INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (board_id) REFERENCES boards(id) ON DELETE CASCADE
  )`,
  `CREATE INDEX IF NOT EXISTS idx_board_tasks_board_status
    ON board_tasks (board_id, status)`,

  `CREATE TABLE IF NOT EXISTS board_messages (
    board_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    channel TEXT NOT NULL DEFAULT 'main',
    sender TEXT NOT NULL,
    mentions_json TEXT NOT NULL DEFAULT '[]',
    kind TEXT NOT NULL DEFAULT 'update',
    body TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (board_id, seq),
    FOREIGN KEY (board_id) REFERENCES boards(id) ON DELETE CASCADE
  )`,
  `CREATE INDEX IF NOT EXISTS idx_board_messages_board_channel
    ON board_messages (board_id, channel, seq)`,
];

const SUBAGENT_SESSION_EXTRA_COLUMNS: readonly {
  readonly name: string;
  readonly definition: string;
}[] = [
  { name: 'mode', definition: "TEXT NOT NULL DEFAULT 'chat'" },
  { name: 'model', definition: "TEXT NOT NULL DEFAULT 'default'" },
  { name: 'pure', definition: 'INTEGER NOT NULL DEFAULT 0' },
  { name: 'progress_text', definition: 'TEXT' },
  { name: 'last_reply', definition: 'TEXT' },
];

/**
 * 为既有旧版 SQLite 数据库幂等补齐 subagent_sessions 新增列，确保升级零停机、不丢历史会话。
 */
function ensureSubagentSessionColumns(db: DatabaseSync): void {
  const rows = db.prepare('PRAGMA table_info(subagent_sessions)').all() as Array<{
    readonly name?: unknown;
  }>;
  const existingNames = new Set(
    rows
      .map((row) => (typeof row.name === 'string' ? row.name : ''))
      .filter((name) => name.length > 0),
  );

  for (const column of SUBAGENT_SESSION_EXTRA_COLUMNS) {
    if (!existingNames.has(column.name)) {
      db.exec(`ALTER TABLE subagent_sessions ADD COLUMN ${column.name} ${column.definition}`);
    }
  }
}

export function openWmcDatabase(sqlitePath: string): DatabaseSync {
  if (sqlitePath !== ':memory:') {
    mkdirSync(dirname(sqlitePath), { recursive: true });
  }

  const db = new DatabaseSync(sqlitePath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA synchronous = NORMAL;');
  db.exec('PRAGMA foreign_keys = ON;');

  for (const statement of MIGRATION_STATEMENTS) {
    db.exec(statement);
  }
  ensureSubagentSessionColumns(db);

  return db;
}
