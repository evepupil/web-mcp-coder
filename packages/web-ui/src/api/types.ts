import type {
  ActivityLogEntry,
  PluginPanelSnapshot,
  PluginSummary,
  PublicAuthConfig,
  TunnelConfig,
  TunnelRuntimeStatus,
} from '@wmc/shared';

export type NavPageId =
  | 'overview'
  | 'logs'
  | 'projects'
  | 'tunnel'
  | 'subagents'
  | 'plugins'
  | 'settings';

export interface DaemonConnectionConfig {
  readonly baseUrl: string;
  readonly wsUrl: string;
  readonly token: string;
}

export interface HealthResponse {
  readonly ok: boolean;
  readonly pid: number;
  readonly internalPort: number;
  readonly publicPort: number;
  readonly startedAt: string;
  readonly version: string;
}

export interface TunnelEndpoints {
  readonly publicBaseUrl: string | null;
  readonly mcpUrl: string | null;
  readonly secretMcpUrl: string | null;
  readonly oauthMetadataUrl: string | null;
  readonly localMcpUrl: string;
}

export interface TunnelInfoResponse {
  readonly config: TunnelConfig;
  readonly status: TunnelRuntimeStatus;
  readonly endpoints: TunnelEndpoints;
}

export interface AuthInfoResponse {
  readonly publicAuth: PublicAuthConfig;
  readonly endpoints: TunnelEndpoints;
}

export interface LogsListResponse {
  readonly items: ActivityLogEntry[];
  readonly total: number;
}

export interface PluginsListResponse {
  readonly plugins: PluginSummary[];
}

export interface PluginPanelResponse {
  readonly panel: PluginPanelSnapshot | null;
  readonly settings: Record<string, unknown>;
}

export interface SettingsResponse {
  readonly homeDir: string;
  readonly internalPort: number;
  readonly publicPort: number;
  readonly logging: {
    readonly retentionDays: number;
    readonly maxRows: number;
  };
}
