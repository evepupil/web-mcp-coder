import type { ConfigStore, DaemonEventBus } from '../storage/index.js';

const FORBIDDEN_SETTING_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * 将插件默认配置与已持久化配置（或局部补丁）合并，跳过未定义项并过滤原型链污染键。
 */
export function mergePluginSettings(
  defaultSettings: Record<string, unknown>,
  overrideSettings?: Record<string, unknown>,
): Record<string, unknown> {
  const merged: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(defaultSettings)) {
    if (!FORBIDDEN_SETTING_KEYS.has(key) && value !== undefined) {
      merged[key] = structuredClone(value);
    }
  }

  if (overrideSettings === undefined) {
    return merged;
  }

  for (const [key, value] of Object.entries(overrideSettings)) {
    if (!FORBIDDEN_SETTING_KEYS.has(key) && value !== undefined) {
      merged[key] = structuredClone(value);
    }
  }

  return merged;
}

/**
 * 持久化单个插件的设置补丁，并在落盘成功后通过事件总线广播 plugin_updated。
 */
export async function persistPluginSettings(
  configStore: ConfigStore,
  eventBus: DaemonEventBus,
  pluginId: string,
  defaultSettings: Record<string, unknown>,
  patch: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const updatedConfig = await configStore.update((draft) => {
    const existing = draft.plugins[pluginId];
    const currentSettings = mergePluginSettings(defaultSettings, existing?.settings);
    const nextSettings = mergePluginSettings(currentSettings, patch);
    draft.plugins[pluginId] = {
      enabled: existing?.enabled ?? true,
      settings: nextSettings,
    };
  });

  eventBus.emit({
    type: 'plugin_updated',
    timestamp: new Date().toISOString(),
    data: { pluginId },
  });

  return mergePluginSettings(defaultSettings, updatedConfig.plugins[pluginId]?.settings);
}
