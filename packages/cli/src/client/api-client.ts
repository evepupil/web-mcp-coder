import {
  type ActivityLogEntry,
  type ActivityLogFilter,
  type BoardMessage,
  type BoardSnapshot,
  type BoardStallReport,
  type BoardStatus,
  type BoardSummary,
  type BoardTask,
  type CreateBoardInput,
  type CreateProjectInput,
  type DaemonRuntimeInfo,
  type PluginSummary,
  type PostBoardMessageInput,
  type ProjectConfig,
  type ReadBoardMessagesQuery,
  type RecordReviewRejectionInput,
  type SubagentSession,
  type TunnelMode,
  type UpdateBoardTaskInput,
  type UpdateProjectInput,
  type UpsertBoardTaskInput,
  WmcError,
} from '@wmc/shared';
import { type DaemonConnectionInfo, extractDaemonRuntimeInfo } from './daemon-launcher.js';
import {
  buildErrorFromResponse,
  buildQueryString,
  isRecord,
  normalizeAuthResponse,
  normalizeTunnelResponse,
  readOptionalString,
  unwrapArray,
  unwrapObject,
} from './http-helpers.js';
import type {
  ActivityLogQueryResult,
  ClearLogsResponse,
  CloseSessionResponse,
  PublicAuthResponse,
  RemoveProjectResponse,
  SessionQueryFilter,
  ShutdownResponse,
  TunnelConfigPatch,
  TunnelOverviewResponse,
  UpdatePluginInput,
} from './types.js';

/**
 * 本地守护进程内部控制面 REST API 客户端，映射结构化 WmcError。
 */
export class DaemonApiClient {
  public readonly baseUrl: string;
  public readonly wsUrl: string;

  public constructor(connection: Pick<DaemonConnectionInfo, 'baseUrl' | 'wsUrl'>) {
    this.baseUrl = connection.baseUrl.replace(/\/+$/, '');
    this.wsUrl = connection.wsUrl;
  }

  public async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const url = `${this.baseUrl}${path.startsWith('/') ? path : `/${path}`}`;
    const headers: Record<string, string> = {
      Accept: 'application/json',
    };

    const init: RequestInit = { method, headers };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }

    let response: Response;
    try {
      response = await fetch(url, init);
    } catch (error: unknown) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new WmcError('INTERNAL_ERROR', `无法连接本地守护进程 (${this.baseUrl}): ${reason}`, {
        cause: error,
      });
    }

    const rawText = await response.text();
    if (!response.ok) {
      throw buildErrorFromResponse(response.status, rawText);
    }

    if (rawText.trim().length === 0) {
      return undefined as T;
    }

    try {
      return JSON.parse(rawText) as T;
    } catch (error: unknown) {
      throw new WmcError('INTERNAL_ERROR', `守护进程返回了无效 JSON（${method} ${path}）`, {
        cause: error,
      });
    }
  }

  public async getHealth(): Promise<DaemonRuntimeInfo> {
    const payload = await this.request<unknown>('GET', '/api/health');
    const info = extractDaemonRuntimeInfo(payload);
    if (info === null) {
      throw new WmcError('INTERNAL_ERROR', '守护进程健康检查返回结构无效');
    }
    return info;
  }

  public async shutdownDaemon(): Promise<ShutdownResponse> {
    const payload = await this.request<unknown>('POST', '/api/daemon/shutdown');
    if (isRecord(payload)) {
      return {
        ok: typeof payload.ok === 'boolean' ? payload.ok : true,
        shuttingDown: typeof payload.shuttingDown === 'boolean' ? payload.shuttingDown : undefined,
        message: readOptionalString(payload, 'message'),
      };
    }
    return { ok: true };
  }

  public async listProjects(): Promise<ProjectConfig[]> {
    const payload = await this.request<unknown>('GET', '/api/projects');
    return unwrapArray<ProjectConfig>(payload, 'projects');
  }

  public async createProject(input: CreateProjectInput): Promise<ProjectConfig> {
    const payload = await this.request<unknown>('POST', '/api/projects', input);
    return unwrapObject<ProjectConfig>(payload, 'project');
  }

  public async updateProject(alias: string, patch: UpdateProjectInput): Promise<ProjectConfig> {
    const encoded = encodeURIComponent(alias);
    const payload = await this.request<unknown>('PATCH', `/api/projects/${encoded}`, patch);
    return unwrapObject<ProjectConfig>(payload, 'project');
  }

  public async removeProject(alias: string): Promise<RemoveProjectResponse> {
    const encoded = encodeURIComponent(alias);
    const payload = await this.request<unknown>('DELETE', `/api/projects/${encoded}`);
    const removed = isRecord(payload)
      ? typeof payload.deleted === 'boolean'
        ? payload.deleted
        : typeof payload.removed === 'boolean'
          ? payload.removed
          : true
      : true;
    return { removed, alias };
  }

  public async getTunnel(): Promise<TunnelOverviewResponse> {
    const payload = await this.request<unknown>('GET', '/api/tunnel');
    return normalizeTunnelResponse(payload);
  }

  public async updateTunnel(patch: TunnelConfigPatch): Promise<TunnelOverviewResponse> {
    const payload = await this.request<unknown>('PATCH', '/api/tunnel', patch);
    return normalizeTunnelResponse(payload);
  }

  public async startTunnel(mode?: TunnelMode): Promise<TunnelOverviewResponse> {
    const body = mode !== undefined ? { mode } : {};
    const payload = await this.request<unknown>('POST', '/api/tunnel/start', body);
    return normalizeTunnelResponse(payload);
  }

  public async stopTunnel(): Promise<TunnelOverviewResponse> {
    const payload = await this.request<unknown>('POST', '/api/tunnel/stop');
    return normalizeTunnelResponse(payload);
  }

  public async getAuth(): Promise<PublicAuthResponse> {
    const payload = await this.request<unknown>('GET', '/api/auth');
    return normalizeAuthResponse(payload);
  }

  public async rotateAuth(): Promise<PublicAuthResponse> {
    const payload = await this.request<unknown>('POST', '/api/auth/rotate');
    return normalizeAuthResponse(payload);
  }

  public async queryLogs(filter?: ActivityLogFilter): Promise<ActivityLogQueryResult> {
    const query = buildQueryString({
      projectAlias: filter?.projectAlias,
      toolName: filter?.toolName,
      source: filter?.source,
      status: filter?.status,
      search: filter?.search,
      since: filter?.since,
      until: filter?.until,
      limit: filter?.limit,
      offset: filter?.offset,
    });
    const payload = await this.request<unknown>('GET', `/api/logs${query}`);
    if (isRecord(payload) && Array.isArray(payload.items)) {
      return {
        items: payload.items as ActivityLogEntry[],
        total: typeof payload.total === 'number' ? payload.total : payload.items.length,
      };
    }
    const items = unwrapArray<ActivityLogEntry>(payload, 'logs');
    return { items, total: items.length };
  }

  public async clearLogs(): Promise<ClearLogsResponse> {
    const payload = await this.request<unknown>('DELETE', '/api/logs');
    const deleted = isRecord(payload) && typeof payload.deleted === 'number' ? payload.deleted : 0;
    return { deleted };
  }

  public async listPlugins(): Promise<PluginSummary[]> {
    const payload = await this.request<unknown>('GET', '/api/plugins');
    return unwrapArray<PluginSummary>(payload, 'plugins');
  }

  public async updatePlugin(id: string, patch: UpdatePluginInput): Promise<PluginSummary> {
    const encoded = encodeURIComponent(id);
    const payload = await this.request<unknown>('PATCH', `/api/plugins/${encoded}`, patch);
    if (isRecord(payload) && 'plugin' in payload) {
      if (payload.plugin === null) {
        throw new WmcError('PLUGIN_ERROR', `插件不存在: ${id}`, {
          statusCode: 404,
          details: { pluginId: id },
        });
      }
      return payload.plugin as PluginSummary;
    }
    return payload as PluginSummary;
  }

  public async invokePluginAction<T = unknown>(
    id: string,
    action: string,
    payload?: Record<string, unknown>,
  ): Promise<T> {
    const encodedId = encodeURIComponent(id);
    const encodedAction = encodeURIComponent(action);
    const raw = await this.request<unknown>(
      'POST',
      `/api/plugins/${encodedId}/actions/${encodedAction}`,
      payload ?? {},
    );
    if (isRecord(raw) && 'result' in raw && 'actionId' in raw) {
      return raw.result as T;
    }
    return raw as T;
  }

  public async listSessions(filter?: SessionQueryFilter): Promise<SubagentSession[]> {
    const query = buildQueryString({
      provider: filter?.provider,
      projectAlias: filter?.projectAlias,
      status: filter?.status,
    });
    const payload = await this.request<unknown>('GET', `/api/sessions${query}`);
    return unwrapArray<SubagentSession>(payload, 'sessions');
  }

  public async closeSession(sessionId: string): Promise<CloseSessionResponse> {
    const encoded = encodeURIComponent(sessionId);
    const payload = await this.request<unknown>('DELETE', `/api/sessions/${encoded}`);
    const closed = isRecord(payload)
      ? typeof payload.deleted === 'boolean'
        ? payload.deleted
        : typeof payload.closed === 'boolean'
          ? payload.closed
          : true
      : true;
    return { closed, sessionId };
  }

  public async listBoards(filter?: {
    readonly projectAlias?: string | undefined;
    readonly status?: BoardStatus | undefined;
    readonly workflowKey?: string | undefined;
  }): Promise<BoardSummary[]> {
    const query = buildQueryString({
      projectAlias: filter?.projectAlias,
      status: filter?.status,
      workflowKey: filter?.workflowKey,
    });
    const payload = await this.request<unknown>('GET', `/api/boards${query}`);
    return unwrapArray<BoardSummary>(payload, 'boards');
  }

  public async createBoard(input: CreateBoardInput): Promise<BoardSummary> {
    const payload = await this.request<unknown>('POST', '/api/boards', input);
    return unwrapObject<BoardSummary>(payload, 'board');
  }

  public async getBoardSnapshot(
    boardId: string,
    query?: ReadBoardMessagesQuery,
  ): Promise<BoardSnapshot> {
    const qs = buildQueryString({
      sinceSeq: query?.sinceSeq,
      channel: query?.channel,
      mentionsFor: query?.mentionsFor,
      limit: query?.limit,
    });
    return await this.request<BoardSnapshot>(
      'GET',
      `/api/boards/${encodeURIComponent(boardId)}${qs}`,
    );
  }

  public async archiveBoard(boardId: string): Promise<BoardSummary> {
    const payload = await this.request<unknown>(
      'POST',
      `/api/boards/${encodeURIComponent(boardId)}/archive`,
      {},
    );
    return unwrapObject<BoardSummary>(payload, 'board');
  }

  public async upsertBoardTask(boardId: string, input: UpsertBoardTaskInput): Promise<BoardTask> {
    const payload = await this.request<unknown>(
      'POST',
      `/api/boards/${encodeURIComponent(boardId)}/tasks`,
      input,
    );
    return unwrapObject<BoardTask>(payload, 'task');
  }

  public async claimBoardTask(boardId: string, taskId: string, actor: string): Promise<BoardTask> {
    const payload = await this.request<unknown>(
      'POST',
      `/api/boards/${encodeURIComponent(boardId)}/tasks/${encodeURIComponent(taskId)}/claim`,
      { actor },
    );
    return unwrapObject<BoardTask>(payload, 'task');
  }

  public async updateBoardTask(
    boardId: string,
    taskId: string,
    patch: UpdateBoardTaskInput,
  ): Promise<BoardTask> {
    const payload = await this.request<unknown>(
      'PATCH',
      `/api/boards/${encodeURIComponent(boardId)}/tasks/${encodeURIComponent(taskId)}`,
      patch,
    );
    return unwrapObject<BoardTask>(payload, 'task');
  }

  public async recordBoardTaskRejection(
    boardId: string,
    taskId: string,
    input?: RecordReviewRejectionInput,
  ): Promise<BoardTask> {
    const payload = await this.request<unknown>(
      'POST',
      `/api/boards/${encodeURIComponent(boardId)}/tasks/${encodeURIComponent(taskId)}/reject`,
      input ?? {},
    );
    return unwrapObject<BoardTask>(payload, 'task');
  }

  public async postBoardMessage(
    boardId: string,
    input: PostBoardMessageInput,
  ): Promise<BoardMessage> {
    const payload = await this.request<unknown>(
      'POST',
      `/api/boards/${encodeURIComponent(boardId)}/messages`,
      input,
    );
    return unwrapObject<BoardMessage>(payload, 'message');
  }

  public async getBoardStallStatus(
    boardId: string,
    thresholdSec?: number,
  ): Promise<BoardStallReport> {
    const qs = buildQueryString({ thresholdSec });
    return await this.request<BoardStallReport>(
      'GET',
      `/api/boards/${encodeURIComponent(boardId)}/status${qs}`,
    );
  }
}
