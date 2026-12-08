import type { PluginPanelSnapshot } from '@wmc/shared';
import type { z } from 'zod';
import type { PluginRuntimeContext } from './context.js';
import type { PluginManifest } from './manifest.js';

export type PluginMcpTarget = 'local' | 'remote';

export interface PluginMcpToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly target: PluginMcpTarget;
  readonly inputSchema: z.ZodRawShape;
  handler(args: Record<string, unknown>, ctx: PluginRuntimeContext): Promise<unknown>;
}

export interface PluginCliOptionSpec {
  readonly flags: string;
  readonly description: string;
  readonly required?: boolean | undefined;
  readonly defaultValue?: string | boolean | undefined;
}

export type PluginCliHttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface PluginCliSubcommandSpec {
  readonly name: string;
  readonly description: string;
  readonly options?: readonly PluginCliOptionSpec[] | undefined;
  readonly actionEndpoint: string;
  readonly method: PluginCliHttpMethod;
}

export interface PluginCliCommandDefinition {
  readonly name: string;
  readonly description: string;
  readonly subcommands: readonly PluginCliSubcommandSpec[];
}

export type PluginActionHandler = (
  actionId: string,
  payload: Record<string, unknown>,
  ctx: PluginRuntimeContext,
) => Promise<unknown>;

export type PluginPanelProvider = (ctx: PluginRuntimeContext) => Promise<PluginPanelSnapshot>;

export interface PluginSubSkillDefinition {
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly content: string;
}

/**
 * 插件初始化阶段使用的注册器，分别声明 MCP 工具、CLI 命令、面板快照、动作处理器与挂载子 Skill。
 */
export interface PluginRegistryBuilder {
  registerMcpTool(tool: PluginMcpToolDefinition): void;
  registerCliCommand(command: PluginCliCommandDefinition): void;
  registerPanel(provider: PluginPanelProvider): void;
  registerActionHandler(handler: PluginActionHandler): void;
  registerSubSkill(subSkill: PluginSubSkillDefinition): void;
}

/**
 * 所有内置与扩展插件必须实现的标准入口契约。
 */
export interface WmcPlugin {
  readonly manifest: PluginManifest;
  setup(registry: PluginRegistryBuilder, ctx: PluginRuntimeContext): Promise<void> | void;
  dispose?(): Promise<void> | void;
}
