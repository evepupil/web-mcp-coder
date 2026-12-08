import type {
  PluginCliCommandDefinition,
  PluginMcpToolDefinition,
  PluginSubSkillDefinition,
  WmcPlugin,
} from '@wmc/plugin-sdk';
import { type ErrorCode, WmcError } from '@wmc/shared';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  type RegisteredPluginRecord,
  assertNoCrossPluginCollisions,
  createPluginRegistryBuilder,
} from '../registry.js';

function expectWmcErrorCode(action: () => unknown, expectedCode: ErrorCode): void {
  let thrown: unknown;
  try {
    action();
  } catch (error: unknown) {
    thrown = error;
  }
  expect(thrown).toBeInstanceOf(WmcError);
  expect((thrown as WmcError).code).toBe(expectedCode);
}

function createTool(name: string, target: 'local' | 'remote' = 'local'): PluginMcpToolDefinition {
  return {
    name,
    description: `工具 ${name}`,
    target,
    inputSchema: {
      input: z.string().optional(),
    },
    async handler() {
      return { ok: true, name };
    },
  };
}

function createCommand(name: string, subcommandNames: string[]): PluginCliCommandDefinition {
  return {
    name,
    description: `命令 ${name}`,
    subcommands: subcommandNames.map((subName) => ({
      name: subName,
      description: `子命令 ${subName}`,
      actionEndpoint: `/api/plugins/test/${subName}`,
      method: 'POST',
    })),
  };
}

function createSubSkill(id: string): PluginSubSkillDefinition {
  return {
    id,
    title: `SubSkill ${id}`,
    summary: `Summary for ${id}`,
    content: `# ${id}\n\nDetails for ${id}.\n`,
  };
}

describe('createPluginRegistryBuilder', () => {
  it('收集工具、CLI 命令、面板提供器与动作处理器，并允许同工具名挂载到不同目标端', () => {
    const { builder, finalize } = createPluginRegistryBuilder('demo-plugin');
    const localTool = createTool('shared_tool', 'local');
    const remoteTool = createTool('shared_tool', 'remote');
    const cliCommand = createCommand('demo', ['status', 'run']);

    builder.registerMcpTool(localTool);
    builder.registerMcpTool(remoteTool);
    builder.registerCliCommand(cliCommand);
    builder.registerPanel(async () => ({
      pluginId: 'demo-plugin',
      metrics: [],
      controls: [],
      actions: [],
    }));
    builder.registerActionHandler(async () => ({ handled: true }));
    const subSkill = createSubSkill('demo-guide');
    builder.registerSubSkill(subSkill);

    const result = finalize();
    expect(result.mcpTools).toHaveLength(2);
    expect(result.mcpTools.map((tool) => `${tool.target}:${tool.name}`)).toEqual([
      'local:shared_tool',
      'remote:shared_tool',
    ]);
    expect(result.cliCommands).toEqual([cliCommand]);
    expect(result.panelProvider).not.toBeNull();
    expect(result.actionHandler).not.toBeNull();
    expect(result.subSkills).toEqual([subSkill]);

    // finalize 后再调用注册方法必须拒绝，且再次 finalize 保持幂等
    expectWmcErrorCode(
      () => builder.registerMcpTool(createTool('late_tool', 'local')),
      'PLUGIN_ERROR',
    );
    expect(finalize().mcpTools).toHaveLength(2);
  });

  it('拦截单插件内同目标重复 MCP 工具名与非法名称', () => {
    const { builder } = createPluginRegistryBuilder('dup-tool-plugin');
    builder.registerMcpTool(createTool('subagent_run', 'local'));

    expectWmcErrorCode(
      () => builder.registerMcpTool(createTool('subagent_run', 'local')),
      'PLUGIN_ERROR',
    );
    expectWmcErrorCode(() => builder.registerMcpTool(createTool('  ', 'local')), 'PLUGIN_ERROR');
  });

  it('拦截重复 CLI 命令、重复子命令以及重复面板/动作处理器注册', () => {
    const { builder } = createPluginRegistryBuilder('strict-plugin');
    builder.registerCliCommand(createCommand('subagent', ['run', 'sessions']));

    expectWmcErrorCode(
      () => builder.registerCliCommand(createCommand('subagent', ['status'])),
      'PLUGIN_ERROR',
    );
    expectWmcErrorCode(
      () => builder.registerCliCommand(createCommand('other', ['dup', 'dup'])),
      'PLUGIN_ERROR',
    );

    builder.registerPanel(async () => ({
      pluginId: 'strict-plugin',
      metrics: [],
      controls: [],
      actions: [],
    }));
    expectWmcErrorCode(
      () =>
        builder.registerPanel(async () => ({
          pluginId: 'strict-plugin',
          metrics: [],
          controls: [],
          actions: [],
        })),
      'PLUGIN_ERROR',
    );

    builder.registerActionHandler(async () => null);
    expectWmcErrorCode(() => builder.registerActionHandler(async () => null), 'PLUGIN_ERROR');

    builder.registerSubSkill(createSubSkill('valid-skill'));
    expectWmcErrorCode(
      () => builder.registerSubSkill(createSubSkill('valid-skill')),
      'PLUGIN_ERROR',
    );
    expectWmcErrorCode(() => builder.registerSubSkill(createSubSkill('../escape')), 'PLUGIN_ERROR');
  });
});

describe('assertNoCrossPluginCollisions', () => {
  const existingPlugin: WmcPlugin = {
    manifest: {
      id: 'plugin-a',
      name: 'Plugin A',
      version: '1.0.0',
      description: '已有插件',
    },
    setup() {},
  };

  const existingRecords: RegisteredPluginRecord[] = [
    {
      plugin: existingPlugin,
      mcpTools: [createTool('inspect_repo', 'local')],
      cliCommands: [createCommand('subagent', ['run'])],
      panelProvider: null,
      actionHandler: null,
      subSkills: [createSubSkill('shared-sub-skill')],
    },
  ];

  it('允许跨插件在不同 target 下复用同名工具，拦截同 target 冲突与 CLI 命令/子 Skill 冲突', () => {
    // remote 与已有 local 不冲突
    expect(() =>
      assertNoCrossPluginCollisions(
        'plugin-b',
        {
          mcpTools: [createTool('inspect_repo', 'remote')],
          cliCommands: [createCommand('extra', ['ping'])],
          panelProvider: null,
          actionHandler: null,
          subSkills: [createSubSkill('other-sub-skill')],
        },
        existingRecords,
      ),
    ).not.toThrow();

    // 同 target 冲突必须拒绝
    expectWmcErrorCode(
      () =>
        assertNoCrossPluginCollisions(
          'plugin-b',
          {
            mcpTools: [createTool('inspect_repo', 'local')],
            cliCommands: [],
            panelProvider: null,
            actionHandler: null,
            subSkills: [],
          },
          existingRecords,
        ),
      'PLUGIN_ERROR',
    );

    // 跨插件同 CLI 命令名冲突必须拒绝
    expectWmcErrorCode(
      () =>
        assertNoCrossPluginCollisions(
          'plugin-b',
          {
            mcpTools: [],
            cliCommands: [createCommand('subagent', ['list'])],
            panelProvider: null,
            actionHandler: null,
            subSkills: [],
          },
          existingRecords,
        ),
      'PLUGIN_ERROR',
    );

    // 跨插件同子 Skill ID 冲突必须拒绝
    expectWmcErrorCode(
      () =>
        assertNoCrossPluginCollisions(
          'plugin-b',
          {
            mcpTools: [],
            cliCommands: [],
            panelProvider: null,
            actionHandler: null,
            subSkills: [createSubSkill('shared-sub-skill')],
          },
          existingRecords,
        ),
      'PLUGIN_ERROR',
    );
  });
});
