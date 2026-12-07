import type { PluginPublicMcpEndpoint, PluginRuntimeContext } from '@wmc/plugin-sdk';
import type {
  ActivityLogEntry,
  ActivityLogFilter,
  CreateActivityLogInput,
  DaemonWsEvent,
  ProjectConfig,
} from '@wmc/shared';
import type { ProjectService } from '../projects/index.js';
import type {
  ActivityLogStore,
  ConfigStore,
  DaemonEventBus,
  SessionStore,
  WmcPaths,
} from '../storage/index.js';
import type { TunnelManager } from '../tunnel/index.js';
import { mergePluginSettings, persistPluginSettings } from './settings.js';

export interface PluginContextDeps {
  readonly paths: WmcPaths;
  readonly configStore: ConfigStore;
  readonly projectService: ProjectService;
  readonly activityLogStore: ActivityLogStore;
  readonly sessionStore: SessionStore;
  readonly tunnelManager: TunnelManager;
  readonly eventBus: DaemonEventBus;
}

/**
 * 为指定插件构造受控的运行时上下文，隔离其设置命名空间并收敛对宿主服务的访问入口。
 */
export function createPluginRuntimeContext(
  pluginId: string,
  defaultSettings: Record<string, unknown>,
  deps: PluginContextDeps,
): PluginRuntimeContext {
  // 深拷贝默认配置，防止外部调用方后续修改原对象影响插件默认行为
  const baseDefaults = mergePluginSettings(defaultSettings);

  return {
    homeDir: deps.paths.homeDir,

    async getSettings<T = Record<string, unknown>>(): Promise<T> {
      const persisted = deps.configStore.get().plugins[pluginId]?.settings;
      return mergePluginSettings(baseDefaults, persisted) as T;
    },

    async updateSettings(patch: Record<string, unknown>): Promise<Record<string, unknown>> {
      return persistPluginSettings(deps.configStore, deps.eventBus, pluginId, baseDefaults, patch);
    },

    async getProject(alias: string): Promise<ProjectConfig | null> {
      return deps.projectService.get(alias);
    },

    async listProjects(): Promise<ProjectConfig[]> {
      return deps.projectService.list();
    },

    async getPublicMcpEndpoint(): Promise<PluginPublicMcpEndpoint> {
      const config = deps.configStore.get();
      const status = deps.tunnelManager.getStatus();
      const endpoints = deps.tunnelManager.getAccessEndpoints();
      return {
        publicUrl: endpoints.publicBaseUrl,
        mcpUrl: endpoints.mcpUrl,
        localPort: config.publicPort,
        tunnelRunning: status.state === 'running',
      };
    },

    async queryActivityLogs(filter?: ActivityLogFilter): Promise<ActivityLogEntry[]> {
      return deps.activityLogStore.query(filter).items;
    },

    async recordActivityLog(input: CreateActivityLogInput): Promise<ActivityLogEntry> {
      const entry = deps.activityLogStore.insert(input);
      deps.eventBus.emit({
        type: 'activity_log',
        timestamp: entry.timestamp,
        data: entry,
      });
      return entry;
    },

    sessions: deps.sessionStore,

    emitEvent(event: DaemonWsEvent): void {
      deps.eventBus.emit(event);
    },
  };
}
