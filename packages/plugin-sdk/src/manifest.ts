/**
 * 插件静态清单，供宿主加载、展示摘要及初始化默认插件设置。
 */
export interface PluginManifest {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly description: string;
  readonly defaultSettings?: Record<string, unknown> | undefined;
}
