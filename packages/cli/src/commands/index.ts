import { Command } from 'commander';
import { registerAuthCommand } from './auth.js';
import { registerBoardCommand } from './board.js';
import { registerDaemonCommand } from './daemon.js';
import { registerLogsCommand } from './logs.js';
import { registerMcpLocalCommand } from './mcp-local.js';
import { registerPluginCommand } from './plugin.js';
import { registerProjectCommand } from './project.js';
import { registerSubagentCommand } from './subagent.js';
import { registerTunnelCommand } from './tunnel.js';

const CLI_VERSION = '0.1.0';

function attachJsonOptionRecursively(command: Command): void {
  for (const subcommand of command.commands) {
    // mcp-local 的 stdout 专用于标准 JSON-RPC 协议帧，不挂载 CLI --json 选项
    if (subcommand.name() === 'mcp-local') {
      continue;
    }
    const alreadyHasJson = subcommand.options.some((opt) => opt.long === '--json');
    if (!alreadyHasJson) {
      subcommand.option('--json', '以 JSON 格式输出结果');
    }
    attachJsonOptionRecursively(subcommand);
  }
}

export function createCliProgram(): Command {
  const program = new Command();

  program
    .name('wmc')
    .description('Web MCP Coder 本地守护进程、项目权限、隧道与网页子代理命令行工具')
    .version(CLI_VERSION)
    .option('--json', '以 JSON 格式输出结果');

  registerDaemonCommand(program);
  registerProjectCommand(program);
  registerBoardCommand(program);
  registerTunnelCommand(program);
  registerAuthCommand(program);
  registerLogsCommand(program);
  registerPluginCommand(program);
  registerSubagentCommand(program);
  registerMcpLocalCommand(program);

  attachJsonOptionRecursively(program);

  return program;
}
