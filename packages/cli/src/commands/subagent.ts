import {
  type SubagentExecutionMode,
  SubagentExecutionModeSchema,
  type SubagentModelPreference,
  SubagentModelPreferenceSchema,
  type SubagentPollResult,
  SubagentPollResultSchema,
  type SubagentWindowMode,
  WmcError,
} from '@wmc/shared';
import type { Command } from 'commander';
import { printJsonOrText } from '../formatters/output.js';
import {
  renderGenericActionResult,
  renderSubagentPollResult,
  renderSubagentRunResult,
  renderSubagentSessions,
  renderSubagentStatus,
} from '../formatters/subagent.js';
import { connectDaemon, isJsonOutput, parsePositiveIntOption } from './context.js';

const SUBAGENT_PLUGIN_ID = 'webmcp-subagent';
const DEFAULT_PROVIDER = 'gemini-web';
const DEFAULT_POLL_INTERVAL_MS = 3_000;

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
  readonly mode?: string | undefined;
  readonly model?: string | undefined;
  readonly async?: boolean | undefined;
  readonly sync?: boolean | undefined;
  readonly headed?: boolean | undefined;
  readonly headless?: boolean | undefined;
}

interface SubagentPollOptions {
  readonly wait?: boolean | undefined;
  readonly interval?: string | undefined;
}

interface SubagentSessionsOptions {
  readonly project?: string | undefined;
  readonly provider?: string | undefined;
  readonly status?: string | undefined;
}

function parseExecutionMode(raw: string | undefined): SubagentExecutionMode | undefined {
  if (raw === undefined || raw.trim().length === 0) {
    return undefined;
  }
  const parsed = SubagentExecutionModeSchema.safeParse(raw.trim().toLowerCase());
  if (!parsed.success) {
    throw new WmcError('INVALID_ARGUMENT', `--mode 仅支持 chat 或 task，收到 "${raw}"`);
  }
  return parsed.data;
}

function parseModelPreference(raw: string | undefined): SubagentModelPreference | undefined {
  if (raw === undefined || raw.trim().length === 0) {
    return undefined;
  }
  const parsed = SubagentModelPreferenceSchema.safeParse(raw.trim().toLowerCase());
  if (!parsed.success) {
    throw new WmcError(
      'INVALID_ARGUMENT',
      `--model 仅支持 default / auto / hydrogen / neon / carbon，收到 "${raw}"`,
    );
  }
  return parsed.data;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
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
    .option('-m, --mode <mode>', '执行模式（chat 对话 / task 云端沙箱任务）')
    .option('--model <model>', '网页模型档位（default / auto / hydrogen / neon / carbon）')
    .option('--async', '提交后立即返回 sessionId，配合 wmc subagent poll 查询结果')
    .option('--sync', '强制同步等待任务执行完成后返回')
    .option('--headed', '本次任务以有头浏览器窗口运行')
    .option('--headless', '本次任务以无头静默模式运行')
    .action(async (options: SubagentRunOptions, command: Command) => {
      if (options.headed === true && options.headless === true) {
        throw new WmcError('INVALID_ARGUMENT', '--headed 与 --headless 不能同时指定');
      }
      if (options.async === true && options.sync === true) {
        throw new WmcError('INVALID_ARGUMENT', '--async 与 --sync 不能同时指定');
      }

      const windowMode: SubagentWindowMode | undefined =
        options.headed === true ? 'headed' : options.headless === true ? 'headless' : undefined;
      const mode = parseExecutionMode(options.mode);
      const model = parseModelPreference(options.model);

      const payload: Record<string, unknown> = {
        project: options.project.trim(),
        prompt: options.prompt,
        provider: options.provider?.trim() || DEFAULT_PROVIDER,
      };
      if (options.session !== undefined && options.session.trim().length > 0) {
        payload.sessionId = options.session.trim();
      }
      if (mode !== undefined) {
        payload.mode = mode;
      }
      if (model !== undefined) {
        payload.model = model;
      }
      if (options.async === true) {
        payload.async = true;
      } else if (options.sync === true) {
        payload.async = false;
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
    .command('poll <sessionId>')
    .description('查询指定子代理会话的执行进度与最终回复结果')
    .option('-w, --wait', '持续轮询直到该会话离开 running 状态')
    .option('--interval <ms>', '配合 --wait 使用的轮询间隔毫秒数（默认 3000）')
    .action(async (sessionId: string, options: SubagentPollOptions, command: Command) => {
      const asJson = isJsonOutput(command);
      const intervalMs =
        options.interval !== undefined
          ? parsePositiveIntOption(options.interval, '--interval', { min: 500 })
          : DEFAULT_POLL_INTERVAL_MS;
      const { client } = await connectDaemon();

      let latestRaw = await client.invokePluginAction<unknown>(SUBAGENT_PLUGIN_ID, 'poll_session', {
        sessionId,
      });

      if (options.wait === true) {
        let lastPrintedProgress: string | null = null;
        while (true) {
          const parsed = SubagentPollResultSchema.safeParse(latestRaw);
          if (!parsed.success || parsed.data.status !== 'running') {
            break;
          }
          const progress: SubagentPollResult['progressText'] = parsed.data.progressText;
          if (!asJson && progress !== null && progress !== lastPrintedProgress) {
            lastPrintedProgress = progress;
            process.stderr.write(`[${sessionId}] ${progress}\n`);
          }
          await sleep(intervalMs);
          latestRaw = await client.invokePluginAction<unknown>(SUBAGENT_PLUGIN_ID, 'poll_session', {
            sessionId,
          });
        }
      }

      printJsonOrText(latestRaw, asJson, () => renderSubagentPollResult(latestRaw));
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
