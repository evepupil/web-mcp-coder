import type {
  PluginActionHandler,
  PluginCliCommandDefinition,
  PluginMcpToolDefinition,
  PluginPanelProvider,
  PluginRegistryBuilder,
  PluginSubSkillDefinition,
  WmcPlugin,
} from '@wmc/plugin-sdk';
import { WmcError } from '@wmc/shared';

const SUB_SKILL_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;

export interface RegisteredPluginRecord {
  readonly plugin: WmcPlugin;
  readonly mcpTools: PluginMcpToolDefinition[];
  readonly cliCommands: PluginCliCommandDefinition[];
  readonly panelProvider: PluginPanelProvider | null;
  readonly actionHandler: PluginActionHandler | null;
  readonly subSkills: PluginSubSkillDefinition[];
}

export interface PluginRegistrationResult {
  readonly mcpTools: PluginMcpToolDefinition[];
  readonly cliCommands: PluginCliCommandDefinition[];
  readonly panelProvider: PluginPanelProvider | null;
  readonly actionHandler: PluginActionHandler | null;
  readonly subSkills: PluginSubSkillDefinition[];
}

export interface PluginRegistryHandle {
  readonly builder: PluginRegistryBuilder;
  finalize(): PluginRegistrationResult;
}

function validateIdentifier(rawName: string, label: string, pluginId: string): string {
  const trimmed = rawName.trim();
  if (trimmed.length === 0 || trimmed !== rawName) {
    throw new WmcError('PLUGIN_ERROR', `插件 ${pluginId} 注册的${label}名称无效: "${rawName}"`, {
      statusCode: 400,
      details: { pluginId, name: rawName },
    });
  }
  return trimmed;
}

/**
 * 为单个插件的 setup 阶段创建受控注册器：
 * 校验同目标 MCP 工具唯一、CLI 命令及子命令唯一、面板与动作处理器单次注册，并在 finalize 后锁定。
 */
export function createPluginRegistryBuilder(pluginId: string): PluginRegistryHandle {
  const mcpTools: PluginMcpToolDefinition[] = [];
  const mcpToolKeys = new Set<string>();
  const cliCommands: PluginCliCommandDefinition[] = [];
  const cliCommandNames = new Set<string>();
  const subSkills: PluginSubSkillDefinition[] = [];
  const subSkillIds = new Set<string>();
  let panelProvider: PluginPanelProvider | null = null;
  let actionHandler: PluginActionHandler | null = null;
  let finalized = false;

  const assertMutable = (): void => {
    if (finalized) {
      throw new WmcError('PLUGIN_ERROR', `插件 ${pluginId} 已完成初始化，禁止继续修改注册表`, {
        statusCode: 409,
        details: { pluginId },
      });
    }
  };

  const builder: PluginRegistryBuilder = {
    registerMcpTool(tool: PluginMcpToolDefinition): void {
      assertMutable();
      const toolName = validateIdentifier(tool.name, 'MCP 工具', pluginId);
      const targetKey = `${tool.target}:${toolName}`;
      if (mcpToolKeys.has(targetKey)) {
        throw new WmcError(
          'PLUGIN_ERROR',
          `插件 ${pluginId} 在 ${tool.target} 目标下重复注册了 MCP 工具: ${toolName}`,
          {
            statusCode: 409,
            details: { pluginId, target: tool.target, toolName },
          },
        );
      }
      mcpToolKeys.add(targetKey);
      mcpTools.push(tool);
    },

    registerCliCommand(command: PluginCliCommandDefinition): void {
      assertMutable();
      const commandName = validateIdentifier(command.name, 'CLI 命令', pluginId);
      if (cliCommandNames.has(commandName)) {
        throw new WmcError('PLUGIN_ERROR', `插件 ${pluginId} 重复注册了 CLI 命令: ${commandName}`, {
          statusCode: 409,
          details: { pluginId, commandName },
        });
      }

      const subcommandNames = new Set<string>();
      for (const subcommand of command.subcommands) {
        const subName = validateIdentifier(subcommand.name, 'CLI 子命令', pluginId);
        if (subcommandNames.has(subName)) {
          throw new WmcError(
            'PLUGIN_ERROR',
            `插件 ${pluginId} 在命令 ${commandName} 下重复注册了子命令: ${subName}`,
            {
              statusCode: 409,
              details: { pluginId, commandName, subcommandName: subName },
            },
          );
        }
        subcommandNames.add(subName);
      }

      cliCommandNames.add(commandName);
      cliCommands.push(command);
    },

    registerPanel(provider: PluginPanelProvider): void {
      assertMutable();
      if (panelProvider !== null) {
        throw new WmcError('PLUGIN_ERROR', `插件 ${pluginId} 重复注册了面板提供器`, {
          statusCode: 409,
          details: { pluginId },
        });
      }
      panelProvider = provider;
    },

    registerActionHandler(handler: PluginActionHandler): void {
      assertMutable();
      if (actionHandler !== null) {
        throw new WmcError('PLUGIN_ERROR', `插件 ${pluginId} 重复注册了动作处理器`, {
          statusCode: 409,
          details: { pluginId },
        });
      }
      actionHandler = handler;
    },

    registerSubSkill(subSkill: PluginSubSkillDefinition): void {
      assertMutable();
      const id = validateIdentifier(subSkill.id, '子 Skill', pluginId);
      if (!SUB_SKILL_ID_PATTERN.test(id)) {
        throw new WmcError(
          'PLUGIN_ERROR',
          `插件 ${pluginId} 注册的子 Skill ID 格式无效（仅允许小写字母、数字和短横线）: "${subSkill.id}"`,
          {
            statusCode: 400,
            details: { pluginId, subSkillId: subSkill.id },
          },
        );
      }
      if (subSkillIds.has(id)) {
        throw new WmcError('PLUGIN_ERROR', `插件 ${pluginId} 重复注册了子 Skill: ${id}`, {
          statusCode: 409,
          details: { pluginId, subSkillId: id },
        });
      }
      if (subSkill.title.trim().length === 0 || subSkill.content.trim().length === 0) {
        throw new WmcError(
          'PLUGIN_ERROR',
          `插件 ${pluginId} 注册的子 Skill "${id}" 标题或正文不能为空`,
          {
            statusCode: 400,
            details: { pluginId, subSkillId: id },
          },
        );
      }
      subSkillIds.add(id);
      subSkills.push(subSkill);
    },
  };

  return {
    builder,
    finalize(): PluginRegistrationResult {
      finalized = true;
      return {
        mcpTools: [...mcpTools],
        cliCommands: [...cliCommands],
        panelProvider,
        actionHandler,
        subSkills: [...subSkills],
      };
    },
  };
}

/**
 * 校验新插件注册的 MCP 工具（按 target 分隔）与 CLI 命令是否与已注册插件发生命名冲突。
 */
export function assertNoCrossPluginCollisions(
  pluginId: string,
  registration: PluginRegistrationResult,
  existingRecords: Iterable<RegisteredPluginRecord>,
): void {
  for (const existingRecord of existingRecords) {
    const existingPluginId = existingRecord.plugin.manifest.id;

    for (const newTool of registration.mcpTools) {
      const conflict = existingRecord.mcpTools.find(
        (tool) => tool.target === newTool.target && tool.name === newTool.name,
      );
      if (conflict !== undefined) {
        throw new WmcError(
          'PLUGIN_ERROR',
          `插件 ${pluginId} 的 ${newTool.target} MCP 工具 "${newTool.name}" 与插件 ${existingPluginId} 冲突`,
          {
            statusCode: 409,
            details: {
              pluginId,
              conflictingPluginId: existingPluginId,
              target: newTool.target,
              toolName: newTool.name,
            },
          },
        );
      }
    }

    for (const newCommand of registration.cliCommands) {
      const conflict = existingRecord.cliCommands.find((cmd) => cmd.name === newCommand.name);
      if (conflict !== undefined) {
        throw new WmcError(
          'PLUGIN_ERROR',
          `插件 ${pluginId} 注册的 CLI 命令 "${newCommand.name}" 与插件 ${existingPluginId} 冲突`,
          {
            statusCode: 409,
            details: {
              pluginId,
              conflictingPluginId: existingPluginId,
              commandName: newCommand.name,
            },
          },
        );
      }
    }

    for (const newSubSkill of registration.subSkills) {
      const conflict = existingRecord.subSkills.find((item) => item.id === newSubSkill.id);
      if (conflict !== undefined) {
        throw new WmcError(
          'PLUGIN_ERROR',
          `插件 ${pluginId} 注册的子 Skill "${newSubSkill.id}" 与插件 ${existingPluginId} 冲突`,
          {
            statusCode: 409,
            details: {
              pluginId,
              conflictingPluginId: existingPluginId,
              subSkillId: newSubSkill.id,
            },
          },
        );
      }
    }
  }
}
