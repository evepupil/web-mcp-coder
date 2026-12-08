import type {
  ActivityLogEntry,
  PublicAuthConfig,
  SubagentSessionStatus,
  TunnelConfig,
  TunnelMode,
  TunnelProtocol,
  TunnelRuntimeStatus,
} from '@wmc/shared';

export interface TunnelAccessEndpoints {
  readonly publicBaseUrl: string | null;
  readonly mcpUrl: string | null;
  readonly secretMcpUrl: string | null;
  readonly oauthMetadataUrl: string | null;
  readonly localMcpUrl: string;
}

export interface TunnelOverviewResponse {
  readonly config?: TunnelConfig | undefined;
  readonly status: TunnelRuntimeStatus;
  readonly endpoints?: TunnelAccessEndpoints | undefined;
}

export interface TunnelConfigPatch {
  readonly mode?: TunnelMode | undefined;
  readonly protocol?: TunnelProtocol | undefined;
  readonly namedToken?: string | undefined;
  readonly publicHostname?: string | undefined;
  readonly autoStart?: boolean | undefined;
}

export interface PublicAuthResponse {
  readonly publicAuth: PublicAuthConfig;
  readonly endpoints?: TunnelAccessEndpoints | undefined;
}

export interface ActivityLogQueryResult {
  readonly items: ActivityLogEntry[];
  readonly total: number;
}

export interface UpdatePluginInput {
  readonly enabled?: boolean | undefined;
  readonly settings?: Record<string, unknown> | undefined;
}

export interface SessionQueryFilter {
  readonly provider?: string | undefined;
  readonly projectAlias?: string | undefined;
  readonly status?: SubagentSessionStatus | undefined;
}

export interface ShutdownResponse {
  readonly ok: boolean;
  readonly shuttingDown?: boolean | undefined;
  readonly message?: string | undefined;
}

export interface RemoveProjectResponse {
  readonly removed: boolean;
  readonly alias: string;
}

export interface ClearLogsResponse {
  readonly deleted: number;
}

export interface CloseSessionResponse {
  readonly closed: boolean;
  readonly sessionId: string;
}
