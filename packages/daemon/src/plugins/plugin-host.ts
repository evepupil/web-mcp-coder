import type {
  PluginCliCommandDefinition,
  PluginMcpTarget,
  PluginMcpToolDefinition,
  PluginRuntimeContext,
  PluginSubSkillDefinition,
  WmcPlugin,
} from '@wmc/plugin-sdk';
import {
  type PluginPanelSnapshot,
  PluginPanelSnapshotSchema,
  type PluginSummary,
  WmcError,
  isWmcError,
} from '@wmc/shared';
import { type PluginContextDeps, createPluginRuntimeContext } from './context-factory.js';
import {
  type RegisteredPluginRecord,
  assertNoCrossPluginCollisions,
  createPluginRegistryBuilder,
} from './registry.js';
import { mergePluginSettings, persistPluginSettings } from './settings.js';

export type PluginHostDeps = PluginContextDeps;

export interface RegisteredPluginTool {
  readonly pluginId: string;
  readonly tool: PluginMcpToolDefinition;
}

export interface RegisteredPluginCliCommand {
  readonly pluginId: string;
  readonly command: PluginCliCommandDefinition;
}

export interface RegisteredPluginSubSkill {
  readonly pluginId: string;
  readonly subSkill: PluginSubSkillDefinition;
}

interface RegisteredPluginEntry {
  readonly record: RegisteredPluginRecord;
  readonly defaultSettings: Record<string, unknown>;
  readonly context: PluginRuntimeContext;
}

async function safeDisposePlugin(plugin: WmcPlugin): Promise<void> {
  try {
    await plugin.dispose?.();
  } catch {
    // 隔离单个插件销毁时的异常，避免影响其余插件资源回收
  }
}

/**
 * 守护进程插件宿主内核：负责插件注册、跨插件命名冲突校验、启停与配置持久化、
 * 扩展能力聚合（本地/远端 MCP 工具、CLI 命令）以及声明式面板与动作分发。
 */
export class PluginHost {
  private readonly deps: PluginHostDeps;
  private readonly records = new Map<string, RegisteredPluginEntry>();
  private readonly pendingIds = new Set<string>();

  public constructor(deps: PluginHostDeps) {
    this.deps = deps;
  }

  public async registerPlugin(plugin: WmcPlugin): Promise<void> {
    const pluginId = plugin.manifest.id.trim();
    if (pluginId.length === 0 || pluginId !== plugin.manifest.id) {
      throw new WmcError('PLUGIN_ERROR', `插件 ID 无效: "${plugin.manifest.id}"`, {
        statusCode: 400,
        details: { pluginId: plugin.manifest.id },
      });
    }

    if (this.records.has(pluginId) || this.pendingIds.has(pluginId)) {
      throw new WmcError('PLUGIN_ERROR', `插件已注册，禁止重复加载: ${pluginId}`, {
        statusCode: 409,
        details: { pluginId },
      });
    }

    this.pendingIds.add(pluginId);
    const defaultSettings = mergePluginSettings(plugin.manifest.defaultSettings ?? {});
    const hadExistingConfig = this.deps.configStore.get().plugins[pluginId] !== undefined;
    let setupSucceeded = false;

    try {
      if (!hadExistingConfig) {
        await this.deps.configStore.update((draft) => {
          if (draft.plugins[pluginId] === undefined) {
            draft.plugins[pluginId] = {
              enabled: true,
              settings: mergePluginSettings(defaultSettings),
            };
          }
        });
      }

      const context = createPluginRuntimeContext(pluginId, defaultSettings, this.deps);
      const { builder, finalize } = createPluginRegistryBuilder(pluginId);

      try {
        await plugin.setup(builder, context);
      } catch (error: unknown) {
        if (isWmcError(error)) {
          throw error;
        }
        const message = error instanceof Error ? error.message : String(error);
        throw new WmcError('PLUGIN_ERROR', `插件 ${pluginId} 初始化失败: ${message}`, {
          cause: error,
          details: { pluginId },
        });
      }

      setupSucceeded = true;
      const registration = finalize();
      assertNoCrossPluginCollisions(
        pluginId,
        registration,
        [...this.records.values()].map((entry) => entry.record),
      );

      const record: RegisteredPluginRecord = {
        plugin,
        mcpTools: registration.mcpTools,
        cliCommands: registration.cliCommands,
        panelProvider: registration.panelProvider,
        actionHandler: registration.actionHandler,
        subSkills: registration.subSkills,
      };
      this.records.set(pluginId, { record, defaultSettings, context });
    } catch (error: unknown) {
      if (setupSucceeded) {
        await safeDisposePlugin(plugin);
      }
      if (!hadExistingConfig) {
        await this.rollbackNewPluginConfig(pluginId);
      }
      throw error;
    } finally {
      this.pendingIds.delete(pluginId);
    }
  }

  public hasPlugin(pluginId: string): boolean {
    return this.records.has(pluginId);
  }

  public getRecord(pluginId: string): RegisteredPluginRecord | null {
    return this.records.get(pluginId)?.record ?? null;
  }

  public listSummaries(): PluginSummary[] {
    return [...this.records.values()].map((entry) => this.toSummary(entry));
  }

  public isPluginEnabled(pluginId: string): boolean {
    if (!this.records.has(pluginId)) {
      return false;
    }
    return this.deps.configStore.get().plugins[pluginId]?.enabled ?? true;
  }

  public async setPluginEnabled(pluginId: string, enabled: boolean): Promise<PluginSummary> {
    const entry = this.requireEntry(pluginId);
    await this.deps.configStore.update((draft) => {
      const existing = draft.plugins[pluginId];
      draft.plugins[pluginId] = {
        enabled,
        settings: mergePluginSettings(entry.defaultSettings, existing?.settings),
      };
    });

    this.deps.eventBus.emit({
      type: 'plugin_updated',
      timestamp: new Date().toISOString(),
      data: { pluginId },
    });

    return this.toSummary(entry);
  }

  public getPluginSettings(pluginId: string): Record<string, unknown> {
    const entry = this.requireEntry(pluginId);
    const persisted = this.deps.configStore.get().plugins[pluginId]?.settings;
    return mergePluginSettings(entry.defaultSettings, persisted);
  }

  public async updatePluginSettings(
    pluginId: string,
    patch: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const entry = this.requireEntry(pluginId);
    return persistPluginSettings(
      this.deps.configStore,
      this.deps.eventBus,
      pluginId,
      entry.defaultSettings,
      patch,
    );
  }

  public getLocalMcpTools(): RegisteredPluginTool[] {
    return this.collectMcpTools('local');
  }

  public getRemoteMcpTools(): RegisteredPluginTool[] {
    return this.collectMcpTools('remote');
  }

  public getCliCommands(): RegisteredPluginCliCommand[] {
    const commands: RegisteredPluginCliCommand[] = [];
    for (const [pluginId, entry] of this.records) {
      if (!this.isPluginEnabled(pluginId)) {
        continue;
      }
      for (const command of entry.record.cliCommands) {
        commands.push({ pluginId, command });
      }
    }
    return commands;
  }

  public getSubSkills(): RegisteredPluginSubSkill[] {
    const subSkills: RegisteredPluginSubSkill[] = [];
    for (const [pluginId, entry] of this.records) {
      if (!this.isPluginEnabled(pluginId)) {
        continue;
      }
      for (const subSkill of entry.record.subSkills) {
        subSkills.push({ pluginId, subSkill });
      }
    }
    return subSkills;
  }

  public async getPanelSnapshot(pluginId: string): Promise<PluginPanelSnapshot | null> {
    const entry = this.requireEntry(pluginId);
    const provider = entry.record.panelProvider;
    if (provider === null) {
      return null;
    }

    let rawSnapshot: PluginPanelSnapshot;
    try {
      rawSnapshot = await provider(entry.context);
    } catch (error: unknown) {
      if (isWmcError(error)) {
        throw error;
      }
      const message = error instanceof Error ? error.message : String(error);
      throw new WmcError('PLUGIN_ERROR', `获取插件 ${pluginId} 面板快照失败: ${message}`, {
        cause: error,
        details: { pluginId },
      });
    }

    const parsed = PluginPanelSnapshotSchema.safeParse(rawSnapshot);
    if (!parsed.success) {
      throw new WmcError(
        'PLUGIN_ERROR',
        `插件 ${pluginId} 返回的面板快照结构无效: ${parsed.error.message}`,
        { details: { pluginId, issues: parsed.error.issues } },
      );
    }
    return parsed.data;
  }

  public async invokeAction(
    pluginId: string,
    actionId: string,
    payload: Record<string, unknown> = {},
  ): Promise<unknown> {
    const entry = this.requireEntry(pluginId);
    if (!this.isPluginEnabled(pluginId)) {
      throw new WmcError('PLUGIN_ERROR', `插件已停用，无法执行动作 ${actionId}: ${pluginId}`, {
        statusCode: 403,
        details: { pluginId, actionId },
      });
    }

    const normalizedAction = actionId.trim();
    if (normalizedAction.length === 0) {
      throw new WmcError('PLUGIN_ERROR', `插件 ${pluginId} 动作标识不能为空`, {
        statusCode: 400,
        details: { pluginId },
      });
    }

    const handler = entry.record.actionHandler;
    if (handler === null) {
      throw new WmcError('PLUGIN_ERROR', `插件 ${pluginId} 未注册动作处理器`, {
        statusCode: 400,
        details: { pluginId, actionId: normalizedAction },
      });
    }

    try {
      return await handler(normalizedAction, payload, entry.context);
    } catch (error: unknown) {
      if (isWmcError(error)) {
        throw error;
      }
      const message = error instanceof Error ? error.message : String(error);
      throw new WmcError(
        'PLUGIN_ERROR',
        `插件 ${pluginId} 执行动作 ${normalizedAction} 失败: ${message}`,
        { cause: error, details: { pluginId, actionId: normalizedAction } },
      );
    }
  }

  public getPluginContext(pluginId: string): PluginRuntimeContext {
    return this.requireEntry(pluginId).context;
  }

  public async disposeAll(): Promise<void> {
    const entries = [...this.records.values()].reverse();
    this.records.clear();
    for (const entry of entries) {
      await safeDisposePlugin(entry.record.plugin);
    }
  }

  private collectMcpTools(target: PluginMcpTarget): RegisteredPluginTool[] {
    const tools: RegisteredPluginTool[] = [];
    for (const [pluginId, entry] of this.records) {
      if (!this.isPluginEnabled(pluginId)) {
        continue;
      }
      for (const tool of entry.record.mcpTools) {
        if (tool.target === target) {
          tools.push({ pluginId, tool });
        }
      }
    }
    return tools;
  }

  private toSummary(entry: RegisteredPluginEntry): PluginSummary {
    const { manifest } = entry.record.plugin;
    return {
      id: manifest.id,
      name: manifest.name,
      version: manifest.version,
      description: manifest.description,
      enabled: this.isPluginEnabled(manifest.id),
      mcpTools: entry.record.mcpTools.map((tool) => tool.name),
      cliCommands: entry.record.cliCommands.map((command) => command.name),
      hasPanel: entry.record.panelProvider !== null,
    };
  }

  private requireEntry(pluginId: string): RegisteredPluginEntry {
    const entry = this.records.get(pluginId);
    if (entry === undefined) {
      throw new WmcError('PLUGIN_ERROR', `插件未注册: ${pluginId}`, {
        statusCode: 404,
        details: { pluginId },
      });
    }
    return entry;
  }

  private async rollbackNewPluginConfig(pluginId: string): Promise<void> {
    try {
      await this.deps.configStore.update((draft) => {
        const nextPlugins: typeof draft.plugins = {};
        for (const [id, state] of Object.entries(draft.plugins)) {
          if (id !== pluginId) {
            nextPlugins[id] = state;
          }
        }
        draft.plugins = nextPlugins;
      });
    } catch {
      // 回滚失败不掩盖原始插件初始化异常
    }
  }
}
