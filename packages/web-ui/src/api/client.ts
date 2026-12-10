import type {
  ActivityLogEntry,
  ActivityLogFilter,
  BoardMessage,
  BoardSnapshot,
  BoardStallReport,
  BoardStatus,
  BoardSummary,
  BoardTask,
  CreateBoardInput,
  CreateProjectInput,
  InstallSkillResponse,
  OverviewStats,
  OverviewTimeRange,
  PluginSummary,
  PostBoardMessageInput,
  ProjectConfig,
  PublicAuthConfig,
  ReadBoardMessagesQuery,
  SkillStatusResponse,
  SkillTargetId,
  SubagentSession,
  TunnelConfig,
  TunnelMode,
  UpdateBoardTaskInput,
  UpdateProjectInput,
  UpsertBoardTaskInput,
} from '@wmc/shared';
import type {
  AuthInfoResponse,
  DaemonConnectionConfig,
  HealthResponse,
  LogsListResponse,
  PluginPanelResponse,
  SettingsResponse,
  TunnelInfoResponse,
} from './types';

interface RawSettingsResponse {
  readonly homeDir?: string;
  readonly internalPort: number;
  readonly publicPort: number;
  readonly logging: {
    readonly retentionDays: number;
    readonly maxRows: number;
  };
  readonly paths?: {
    readonly homeDir?: string;
  };
}

interface RawErrorPayload {
  readonly error?: unknown;
  readonly message?: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function normalizeSettingsResponse(raw: RawSettingsResponse): SettingsResponse {
  return {
    homeDir: raw.paths?.homeDir ?? raw.homeDir ?? '',
    internalPort: raw.internalPort,
    publicPort: raw.publicPort,
    logging: {
      retentionDays: raw.logging.retentionDays,
      maxRows: raw.logging.maxRows,
    },
  };
}

export class ApiRequestError extends Error {
  public readonly status: number;
  public readonly code: string;

  public constructor(message: string, status: number, code: string) {
    super(message);
    this.name = 'ApiRequestError';
    this.status = status;
    this.code = code;
  }
}

export class WebUiApiClient {
  private readonly baseUrl: string;

  public constructor(connection: DaemonConnectionConfig) {
    this.baseUrl = connection.baseUrl.replace(/\/+$/, '');
  }

  private async request<T>(
    path: string,
    options?: {
      readonly method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
      readonly body?: unknown;
    },
  ): Promise<T> {
    const method = options?.method ?? 'GET';
    const headers: Record<string, string> = {
      Accept: 'application/json',
    };

    let bodyText: string | undefined;
    if (options?.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      bodyText = JSON.stringify(options.body);
    }

    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}${path}`, {
        method,
        headers,
        ...(bodyText !== undefined ? { body: bodyText } : {}),
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : '无法连接本机守护进程';
      throw new ApiRequestError(reason, 0, 'NETWORK_ERROR');
    }

    const rawText = await response.text();
    let parsed: unknown = null;
    if (rawText.trim().length > 0) {
      try {
        parsed = JSON.parse(rawText);
      } catch {
        if (!response.ok) {
          throw new ApiRequestError(rawText, response.status, 'HTTP_ERROR');
        }
        throw new ApiRequestError(
          '服务端返回了无效 JSON 响应',
          response.status,
          'INVALID_RESPONSE',
        );
      }
    }

    if (!response.ok) {
      const payload: RawErrorPayload = isRecord(parsed) ? parsed : {};
      const code =
        typeof payload.error === 'string' && payload.error.length > 0
          ? payload.error
          : 'HTTP_ERROR';
      const message =
        typeof payload.message === 'string' && payload.message.length > 0
          ? payload.message
          : `请求失败 (HTTP ${response.status})`;
      throw new ApiRequestError(message, response.status, code);
    }

    return parsed as T;
  }

  public getHealth(): Promise<HealthResponse> {
    return this.request<HealthResponse>('/api/health');
  }

  public getOverview(range: OverviewTimeRange, project?: string): Promise<OverviewStats> {
    const params = new URLSearchParams({ range });
    if (project !== undefined && project.trim().length > 0) {
      params.set('project', project.trim());
    }
    return this.request<OverviewStats>(`/api/overview?${params.toString()}`);
  }

  public async listProjects(): Promise<ProjectConfig[]> {
    const data = await this.request<{ readonly projects: ProjectConfig[] }>('/api/projects');
    return data.projects;
  }

  public async createProject(input: CreateProjectInput): Promise<ProjectConfig> {
    const data = await this.request<{ readonly project: ProjectConfig }>('/api/projects', {
      method: 'POST',
      body: input,
    });
    return data.project;
  }

  public async updateProject(alias: string, patch: UpdateProjectInput): Promise<ProjectConfig> {
    const data = await this.request<{ readonly project: ProjectConfig }>(
      `/api/projects/${encodeURIComponent(alias)}`,
      {
        method: 'PATCH',
        body: patch,
      },
    );
    return data.project;
  }

  public async deleteProject(alias: string): Promise<void> {
    await this.request<unknown>(`/api/projects/${encodeURIComponent(alias)}`, {
      method: 'DELETE',
    });
  }

  public getTunnel(): Promise<TunnelInfoResponse> {
    return this.request<TunnelInfoResponse>('/api/tunnel');
  }

  public updateTunnel(patch: Partial<TunnelConfig>): Promise<TunnelInfoResponse> {
    return this.request<TunnelInfoResponse>('/api/tunnel', {
      method: 'PATCH',
      body: patch,
    });
  }

  public startTunnel(mode?: TunnelMode): Promise<TunnelInfoResponse> {
    return this.request<TunnelInfoResponse>('/api/tunnel/start', {
      method: 'POST',
      body: mode !== undefined ? { mode } : {},
    });
  }

  public stopTunnel(): Promise<TunnelInfoResponse> {
    return this.request<TunnelInfoResponse>('/api/tunnel/stop', {
      method: 'POST',
      body: {},
    });
  }

  public getAuth(): Promise<AuthInfoResponse> {
    return this.request<AuthInfoResponse>('/api/auth');
  }

  public updateAuth(patch: Partial<PublicAuthConfig>): Promise<AuthInfoResponse> {
    return this.request<AuthInfoResponse>('/api/auth', {
      method: 'PATCH',
      body: patch,
    });
  }

  public rotateAuth(): Promise<AuthInfoResponse> {
    return this.request<AuthInfoResponse>('/api/auth/rotate', {
      method: 'POST',
      body: {},
    });
  }

  public queryLogs(filter?: ActivityLogFilter): Promise<LogsListResponse> {
    const params = new URLSearchParams();
    if (filter !== undefined) {
      if (filter.projectAlias !== undefined && filter.projectAlias.length > 0) {
        params.set('projectAlias', filter.projectAlias);
      }
      if (filter.toolName !== undefined && filter.toolName.length > 0) {
        params.set('toolName', filter.toolName);
      }
      if (filter.source !== undefined) {
        params.set('source', filter.source);
      }
      if (filter.status !== undefined) {
        params.set('status', filter.status);
      }
      if (filter.search !== undefined && filter.search.trim().length > 0) {
        params.set('search', filter.search.trim());
      }
      if (filter.since !== undefined && filter.since.length > 0) {
        params.set('since', filter.since);
      }
      if (filter.until !== undefined && filter.until.length > 0) {
        params.set('until', filter.until);
      }
      if (filter.limit !== undefined) {
        params.set('limit', String(filter.limit));
      }
      if (filter.offset !== undefined) {
        params.set('offset', String(filter.offset));
      }
    }
    const queryString = params.toString();
    const path = queryString.length > 0 ? `/api/logs?${queryString}` : '/api/logs';
    return this.request<LogsListResponse>(path);
  }

  public async getLogById(id: string): Promise<ActivityLogEntry> {
    const data = await this.request<{ readonly item: ActivityLogEntry }>(
      `/api/logs/${encodeURIComponent(id)}`,
    );
    return data.item;
  }

  public async clearLogs(): Promise<number> {
    const data = await this.request<{ readonly deleted: number }>('/api/logs', {
      method: 'DELETE',
    });
    return data.deleted;
  }

  public async listPlugins(): Promise<PluginSummary[]> {
    const data = await this.request<{ readonly plugins: PluginSummary[] }>('/api/plugins');
    return data.plugins;
  }

  public async updatePlugin(
    id: string,
    patch: {
      readonly enabled?: boolean | undefined;
      readonly settings?: Record<string, unknown> | undefined;
    },
  ): Promise<{ plugin: PluginSummary; settings: Record<string, unknown> }> {
    const body: Record<string, unknown> = {};
    if (patch.enabled !== undefined) {
      body.enabled = patch.enabled;
    }
    if (patch.settings !== undefined) {
      body.settings = patch.settings;
    }

    const data = await this.request<{
      readonly plugin: PluginSummary | null;
      readonly settings: Record<string, unknown>;
    }>(`/api/plugins/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body,
    });

    if (data.plugin === null) {
      throw new ApiRequestError(`未找到插件: ${id}`, 404, 'PLUGIN_ERROR');
    }
    return {
      plugin: data.plugin,
      settings: data.settings,
    };
  }

  public async getPluginPanel(id: string): Promise<PluginPanelResponse> {
    try {
      return await this.request<PluginPanelResponse>(
        `/api/plugins/${encodeURIComponent(id)}/panel`,
      );
    } catch (error) {
      if (error instanceof ApiRequestError && error.status === 404) {
        return { panel: null, settings: {} };
      }
      throw error;
    }
  }

  public async invokePluginAction<T = unknown>(
    id: string,
    actionId: string,
    payload?: Record<string, unknown>,
  ): Promise<T> {
    const data = await this.request<{ readonly result: T }>(
      `/api/plugins/${encodeURIComponent(id)}/actions/${encodeURIComponent(actionId)}`,
      {
        method: 'POST',
        body: payload ?? {},
      },
    );
    return data.result;
  }

  public async listSessions(filter?: {
    readonly provider?: string | undefined;
    readonly project?: string | undefined;
    readonly status?: string | undefined;
  }): Promise<SubagentSession[]> {
    const params = new URLSearchParams();
    if (filter?.provider !== undefined && filter.provider.trim().length > 0) {
      params.set('provider', filter.provider.trim());
    }
    if (filter?.project !== undefined && filter.project.trim().length > 0) {
      params.set('project', filter.project.trim());
    }
    if (filter?.status !== undefined && filter.status.trim().length > 0) {
      params.set('status', filter.status.trim());
    }
    const queryString = params.toString();
    const path = queryString.length > 0 ? `/api/sessions?${queryString}` : '/api/sessions';
    const data = await this.request<{ readonly sessions: SubagentSession[] }>(path);
    return data.sessions;
  }

  public async deleteSession(sessionId: string): Promise<void> {
    await this.request<unknown>(`/api/sessions/${encodeURIComponent(sessionId)}`, {
      method: 'DELETE',
    });
  }

  public async getSettings(): Promise<SettingsResponse> {
    const raw = await this.request<RawSettingsResponse>('/api/settings');
    return normalizeSettingsResponse(raw);
  }

  public async updateSettings(patch: {
    readonly retentionDays?: number | undefined;
    readonly maxRows?: number | undefined;
  }): Promise<SettingsResponse> {
    const loggingPatch: Record<string, number> = {};
    if (patch.retentionDays !== undefined) {
      loggingPatch.retentionDays = patch.retentionDays;
    }
    if (patch.maxRows !== undefined) {
      loggingPatch.maxRows = patch.maxRows;
    }
    const raw = await this.request<RawSettingsResponse>('/api/settings', {
      method: 'PATCH',
      body: { logging: loggingPatch },
    });
    return normalizeSettingsResponse(raw);
  }

  public async shutdownDaemon(): Promise<void> {
    await this.request<unknown>('/api/daemon/shutdown', {
      method: 'POST',
      body: {},
    });
  }

  public getSkillRawUrl(): string {
    return `${this.baseUrl}/api/skill/raw`;
  }

  public getSkillStatus(): Promise<SkillStatusResponse> {
    return this.request<SkillStatusResponse>('/api/skill');
  }

  public installSkill(targets?: readonly SkillTargetId[]): Promise<InstallSkillResponse> {
    return this.request<InstallSkillResponse>('/api/skill/install', {
      method: 'POST',
      body: targets !== undefined && targets.length > 0 ? { targets } : {},
    });
  }

  public async listBoards(filter?: {
    readonly projectAlias?: string | undefined;
    readonly status?: BoardStatus | undefined;
    readonly workflowKey?: string | undefined;
  }): Promise<BoardSummary[]> {
    const params = new URLSearchParams();
    if (filter?.projectAlias !== undefined && filter.projectAlias.trim().length > 0) {
      params.set('projectAlias', filter.projectAlias.trim());
    }
    if (filter?.status !== undefined) {
      params.set('status', filter.status);
    }
    if (filter?.workflowKey !== undefined && filter.workflowKey.trim().length > 0) {
      params.set('workflowKey', filter.workflowKey.trim());
    }
    const qs = params.toString();
    const data = await this.request<{ readonly boards: BoardSummary[] }>(
      qs.length > 0 ? `/api/boards?${qs}` : '/api/boards',
    );
    return data.boards;
  }

  public async createBoard(input: CreateBoardInput): Promise<BoardSummary> {
    const data = await this.request<{ readonly board: BoardSummary }>('/api/boards', {
      method: 'POST',
      body: input,
    });
    return data.board;
  }

  public getBoardSnapshot(boardId: string, query?: ReadBoardMessagesQuery): Promise<BoardSnapshot> {
    const params = new URLSearchParams();
    if (query?.sinceSeq !== undefined) {
      params.set('sinceSeq', String(query.sinceSeq));
    }
    if (query?.channel !== undefined && query.channel.trim().length > 0) {
      params.set('channel', query.channel.trim());
    }
    if (query?.mentionsFor !== undefined && query.mentionsFor.trim().length > 0) {
      params.set('mentionsFor', query.mentionsFor.trim());
    }
    if (query?.limit !== undefined) {
      params.set('limit', String(query.limit));
    }
    const qs = params.toString();
    const encoded = encodeURIComponent(boardId);
    return this.request<BoardSnapshot>(
      qs.length > 0 ? `/api/boards/${encoded}?${qs}` : `/api/boards/${encoded}`,
    );
  }

  public async archiveBoard(boardId: string): Promise<BoardSummary> {
    const encoded = encodeURIComponent(boardId);
    const data = await this.request<{ readonly board: BoardSummary }>(
      `/api/boards/${encoded}/archive`,
      { method: 'POST', body: {} },
    );
    return data.board;
  }

  public async upsertBoardTask(boardId: string, input: UpsertBoardTaskInput): Promise<BoardTask> {
    const encoded = encodeURIComponent(boardId);
    const data = await this.request<{ readonly task: BoardTask }>(`/api/boards/${encoded}/tasks`, {
      method: 'POST',
      body: input,
    });
    return data.task;
  }

  public async updateBoardTask(
    boardId: string,
    taskId: string,
    patch: UpdateBoardTaskInput,
  ): Promise<BoardTask> {
    const encodedBoard = encodeURIComponent(boardId);
    const encodedTask = encodeURIComponent(taskId);
    const data = await this.request<{ readonly task: BoardTask }>(
      `/api/boards/${encodedBoard}/tasks/${encodedTask}`,
      { method: 'PATCH', body: patch },
    );
    return data.task;
  }

  public async postBoardMessage(
    boardId: string,
    input: PostBoardMessageInput,
  ): Promise<BoardMessage> {
    const encoded = encodeURIComponent(boardId);
    const data = await this.request<{ readonly message: BoardMessage }>(
      `/api/boards/${encoded}/messages`,
      { method: 'POST', body: input },
    );
    return data.message;
  }

  public getBoardStallStatus(boardId: string, thresholdSec?: number): Promise<BoardStallReport> {
    const encoded = encodeURIComponent(boardId);
    const qs = thresholdSec !== undefined ? `?thresholdSec=${thresholdSec}` : '';
    return this.request<BoardStallReport>(`/api/boards/${encoded}/status${qs}`);
  }
}
