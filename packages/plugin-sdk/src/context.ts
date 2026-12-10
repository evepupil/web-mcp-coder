import type {
  ActivityLogEntry,
  ActivityLogFilter,
  CreateActivityLogInput,
  DaemonWsEvent,
  ProjectConfig,
  SubagentExecutionMode,
  SubagentModelPreference,
  SubagentPriority,
  SubagentSession,
  SubagentSessionStatus,
} from '@wmc/shared';

export interface PluginSessionFilter {
  provider?: string | undefined;
  projectAlias?: string | undefined;
  status?: SubagentSessionStatus | undefined;
  priority?: SubagentPriority | undefined;
}

export interface PluginSessionPatch {
  mode?: SubagentExecutionMode | undefined;
  model?: SubagentModelPreference | undefined;
  pure?: boolean | undefined;
  priority?: SubagentPriority | null | undefined;
  ephemeral?: boolean | null | undefined;
  weight?: number | null | undefined;
  conversationUrl?: string | null | undefined;
  title?: string | undefined;
  status?: SubagentSessionStatus | undefined;
  turnCount?: number | undefined;
  lastActiveAt?: string | undefined;
  lastError?: string | null | undefined;
  progressText?: string | null | undefined;
  lastReply?: string | null | undefined;
}

/**
 * 宿主向插件暴露的会话持久化端口，隔离底层 SQLite 存储实现。
 */
export interface PluginSessionStorePort {
  list(filter?: PluginSessionFilter): Promise<SubagentSession[]>;
  get(sessionId: string): Promise<SubagentSession | null>;
  create(session: SubagentSession): Promise<SubagentSession>;
  update(sessionId: string, patch: PluginSessionPatch): Promise<SubagentSession | null>;
  delete(sessionId: string): Promise<boolean>;
}

export interface PluginPublicMcpEndpoint {
  readonly publicUrl: string | null;
  readonly mcpUrl: string | null;
  readonly localPort: number;
  readonly tunnelRunning: boolean;
}

/**
 * 宿主注入给插件的受控运行时上下文。
 */
export interface PluginRuntimeContext {
  readonly homeDir: string;
  getSettings<T = Record<string, unknown>>(): Promise<T>;
  updateSettings(patch: Record<string, unknown>): Promise<Record<string, unknown>>;
  getProject(alias: string): Promise<ProjectConfig | null>;
  listProjects(): Promise<ProjectConfig[]>;
  getPublicMcpEndpoint(): Promise<PluginPublicMcpEndpoint>;
  queryActivityLogs(filter?: ActivityLogFilter): Promise<ActivityLogEntry[]>;
  recordActivityLog(input: CreateActivityLogInput): Promise<ActivityLogEntry>;
  readonly sessions: PluginSessionStorePort;
  emitEvent(event: DaemonWsEvent): void;
}
