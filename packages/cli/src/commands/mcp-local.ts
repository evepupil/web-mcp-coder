import type { Command } from 'commander';
import { runLocalMcpStdioBridge } from '../mcp-bridge/stdio-bridge.js';

export function registerMcpLocalCommand(program: Command): void {
  program
    .command('mcp-local')
    .description('启动 Stdio 桥接，将本机主 Agent 接入守护进程本地主控 MCP')
    .action(async () => {
      await runLocalMcpStdioBridge();
    });
}
