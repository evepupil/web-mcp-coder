import type { PluginSummary } from '@wmc/shared';
import type { Command } from 'commander';
import { formatKeyValue, formatTable, printJsonOrText } from '../formatters/output.js';
import { connectDaemon, isJsonOutput } from './context.js';

function renderPluginDetail(plugin: PluginSummary): string {
  return formatKeyValue([
    ['插件 ID', plugin.id],
    ['名称', plugin.name],
    ['版本', plugin.version],
    ['状态', plugin.enabled ? '已启用' : '已停用'],
    ['MCP 工具', plugin.mcpTools.length > 0 ? plugin.mcpTools.join(', ') : '-'],
    ['CLI 命令', plugin.cliCommands.length > 0 ? plugin.cliCommands.join(', ') : '-'],
    ['说明', plugin.description || '-'],
  ]);
}

export function registerPluginCommand(program: Command): void {
  const plugin = program.command('plugin').description('查看与启停守护进程插件');

  plugin
    .command('list')
    .description('列出全部已注册插件')
    .action(async (_options: unknown, command: Command) => {
      const asJson = isJsonOutput(command);
      const { client } = await connectDaemon();
      const plugins = await client.listPlugins();

      printJsonOrText(plugins, asJson, () => {
        if (plugins.length === 0) {
          return '暂无已注册插件';
        }
        return formatTable(
          ['ID', '名称', '版本', '状态', 'MCP 工具', '说明'],
          plugins.map((item) => [
            item.id,
            item.name,
            item.version,
            item.enabled ? '启用' : '停用',
            item.mcpTools.length > 0 ? item.mcpTools.join(', ') : '-',
            item.description || '-',
          ]),
        );
      });
    });

  plugin
    .command('enable <id>')
    .description('启用指定插件')
    .action(async (id: string, _options: unknown, command: Command) => {
      const asJson = isJsonOutput(command);
      const { client } = await connectDaemon();
      const updated = await client.updatePlugin(id, { enabled: true });

      printJsonOrText(updated, asJson, () => renderPluginDetail(updated));
    });

  plugin
    .command('disable <id>')
    .description('停用指定插件')
    .action(async (id: string, _options: unknown, command: Command) => {
      const asJson = isJsonOutput(command);
      const { client } = await connectDaemon();
      const updated = await client.updatePlugin(id, { enabled: false });

      printJsonOrText(updated, asJson, () => renderPluginDetail(updated));
    });
}
