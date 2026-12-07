import { type SubagentWindowMode, WmcError } from '@wmc/shared';
import type { Command } from 'commander';
import { printJsonOrText } from '../formatters/output.js';
import {
  renderGenericActionResult,
  renderSubagentRunResult,
  renderSubagentSessions,
  renderSubagentStatus,
} from '../formatters/subagent.js';
import { connectDaemon, isJsonOutput } from './context.js';

const SUBAGENT_PLUGIN_ID = 'webmcp-subagent';
const DEFAULT_PROVIDER = 'gemini-web';

interface SubagentStatusOptions {
  readonly verify?: boolean | undefined;
}

interface SubagentLoginOptions {
  readonly provider?: string | undefined;
}

interface SubagentRunOptions {
  readonly project: string;
  readonly prompt: string;
  readonly provider?: string | undefined;
  readonly session?: string | undefined;
  readonly headed?: boolean | undefined;
  readonly headless?: boolean | undefined;
}

interface SubagentSessionsOptions {
  readonly project?: string | undefined;
  readonly provider?: string | undefined;
  readonly status?: string | undefined;
}

export function registerSubagentCommand(program: Command): void {
  const subagent = program.command('subagent').description('控制 webmcp-subagent 网页版 AI 子代理');

  subagent
    .command('status')
    .description('查看子代理 Provider 登录态与运行配置')
    .option('--verify', '拉起受控浏览器实时验证网页登录状态')
    .action(async (options: SubagentStatusOptions, command: Command) => {
      const asJson = isJsonOutput(command);
      const { client } = await connectDaemon();
      const payload = options.verify === true ? { verify: true } : {};
      const result = await client.invokePluginAction<unknown>(
        SUBAGENT_PLUGIN_ID,
        'provider_status',
        payload,
      );

      printJsonOrText(result, asJson, () => renderSubagentStatus(result));
    });

  subagent
    .command('login')
    .description('拉起原生有头浏览器完成网页端账号登录初始化')
    .option('-p, --provider <id>', '目标网页 Provider（默认 gemini-web）', DEFAULT_PROVIDER)
    .action(async (options: SubagentLoginOptions, command: Command) => {
      const provider = options.provider?.trim() || DEFAULT_PROVIDER;
      const asJson = isJsonOutput(command);
      const { client } = await connectDaemon();
      const result = await client.invokePluginAction<unknown>(SUBAGENT_PLUGIN_ID, 'login', {
        provider,
      });

      printJsonOrText(result, asJson, () => renderGenericActionResult(result));
    });

  subagent
    .command('run')
    .description('向网页子代理派发编程任务或复用既有会话继续追问')
    .requiredOption('--project <alias>', '目标受管项目别名')
    .requiredOption('--prompt <text>', '任务指令内容')
    .option('-p, --provider <id>', '目标网页 Provider（默认 gemini-web）', DEFAULT_PROVIDER)
    .option('-s, --session <id>', '复用已有子代理会话 ID')
    .option('--headed', '本次任务以有头浏览器窗口运行')
    .option('--headless', '本次任务以无头静默模式运行')
    .action(async (options: SubagentRunOptions, command: Command) => {
      if (options.headed === true && options.headless === true) {
        throw new WmcError('INVALID_ARGUMENT', '--headed 与 --headless 不能同时指定');
      }

      const windowMode: SubagentWindowMode | undefined =
        options.headed === true ? 'headed' : options.headless === true ? 'headless' : undefined;

      const payload: Record<string, unknown> = {
        project: options.project.trim(),
        prompt: options.prompt,
        provider: options.provider?.trim() || DEFAULT_PROVIDER,
      };
      if (options.session !== undefined && options.session.trim().length > 0) {
        payload.sessionId = options.session.trim();
      }
      if (windowMode !== undefined) {
        payload.windowMode = windowMode;
      }

      const asJson = isJsonOutput(command);
      const { client } = await connectDaemon();
      const result = await client.invokePluginAction<unknown>(SUBAGENT_PLUGIN_ID, 'run', payload);

      printJsonOrText(result, asJson, () => renderSubagentRunResult(result));
    });

  subagent
    .command('sessions')
    .description('列出当前活跃与历史子代理会话')
    .option('--project <alias>', '按项目别名筛选')
    .option('-p, --provider <id>', '按 Provider 筛选')
    .option('--status <status>', '按会话状态筛选（idle | running | closed | error）')
    .action(async (options: SubagentSessionsOptions, command: Command) => {
      const payload: Record<string, unknown> = {};
      if (options.project !== undefined && options.project.trim().length > 0) {
        payload.projectAlias = options.project.trim();
      }
      if (options.provider !== undefined && options.provider.trim().length > 0) {
        payload.provider = options.provider.trim();
      }
      if (options.status !== undefined && options.status.trim().length > 0) {
        payload.status = options.status.trim();
      }

      const asJson = isJsonOutput(command);
      const { client } = await connectDaemon();
      const result = await client.invokePluginAction<unknown>(
        SUBAGENT_PLUGIN_ID,
        'list_sessions',
        payload,
      );

      printJsonOrText(result, asJson, () => renderSubagentSessions(result));
    });

  subagent
    .command('close <sessionId>')
    .description('关闭并清理指定子代理会话')
    .action(async (sessionId: string, _options: unknown, command: Command) => {
      const asJson = isJsonOutput(command);
      const { client } = await connectDaemon();
      const result = await client.invokePluginAction<unknown>(SUBAGENT_PLUGIN_ID, 'close_session', {
        sessionId,
      });

      printJsonOrText(result, asJson, () => `已关闭子代理会话: ${sessionId}`);
    });
}
