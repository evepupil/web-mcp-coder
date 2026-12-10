export { AGENT_SKILL_NAME, WEB_MCP_CODER_SKILL_MD } from './agent-skill.js';

// 守护进程与公网编程服务默认仅绑定回环地址，由双端口实现物理隔离
export const DEFAULT_BIND_HOST = '127.0.0.1';
export const DEFAULT_INTERNAL_PORT = 17880;
export const DEFAULT_PUBLIC_PORT = 17881;

// 本机数据目录与核心运行时文件名约定
export const APP_DIR_NAME = '.web-mcp-coder';
export const ENV_WMC_HOME = 'WMC_HOME';
export const CONFIG_FILE_NAME = 'config.json';
export const SQLITE_FILE_NAME = 'data.sqlite';
export const DAEMON_INFO_FILE_NAME = 'daemon.json';
export const CURRENT_CONFIG_SCHEMA_VERSION = 1;

// 命令执行与子代理超时基线（毫秒）
export const DEFAULT_COMMAND_TIMEOUT_MS = 30_000;
export const MAX_COMMAND_TIMEOUT_MS = 300_000;
export const DEFAULT_SESSION_IDLE_TIMEOUT_MS = 15 * 60_000;
export const DEFAULT_SUBAGENT_TASK_TIMEOUT_MS = 10 * 60_000;
export const DEFAULT_SUBAGENT_WORK_TIMEOUT_MS = 30 * 60_000;

// Subagent concurrency weight pools (40 standard + 10 reserved = 50) & physical tab lease defaults
export const DEFAULT_MAX_TOTAL_WEIGHT = 50;
export const DEFAULT_STANDARD_POOL_MAX_WEIGHT = 40;
export const DEFAULT_RESERVED_POOL_MAX_WEIGHT = 10;
export const DEFAULT_CHAT_WEIGHT = 1;
export const DEFAULT_TASK_WEIGHT = 4;
export const DEFAULT_MAX_CONCURRENT_TABS = 5;
export const MAX_CONCURRENT_TABS_HARD_CAP = 12;
export const DEFAULT_RESERVED_PRIORITY_TABS = 2;
export const MIN_RESERVED_PRIORITY_TABS = 1;
export const DEFAULT_RUNNING_LEASE_TIMEOUT_MS = 35 * 60_000;

// 调用日志保留上限默认值
export const DEFAULT_LOG_RETENTION_DAYS = 30;
export const DEFAULT_LOG_MAX_ROWS = 50_000;

// 目录列举与代码搜索默认跳过的构建产物及依赖目录
export const IGNORED_DIRECTORY_NAMES = [
  '.git',
  'node_modules',
  'dist',
  'build',
  '.next',
  '.turbo',
  'target',
  '__pycache__',
  '.venv',
] as const;

export type IgnoredDirectoryName = (typeof IGNORED_DIRECTORY_NAMES)[number];
