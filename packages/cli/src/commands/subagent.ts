import {
  type SubagentExecutionMode,
  SubagentExecutionModeSchema,
  type SubagentModelPreference,
  SubagentModelPreferenceSchema,
  type SubagentPollResult,
  SubagentPollResultSchema,
  type SubagentPriority,
  SubagentPrioritySchema,
  type SubagentWindowMode,
  WmcError,
} from '@wmc/shared';
import type { Command } from 'commander';
import { printJsonOrText } from '../formatters/output.js';
import {
  renderGenericActionResult,
  renderSubagentAttachResult,
  renderSubagentCapacity,
  renderSubagentInspectResult,
  renderSubagentPollResult,
  renderSubagentRunResult,
  renderSubagentSessions,
  renderSubagentStatus,
} from '../formatters/subagent.js';
import {
  connectDaemon,
  isJsonOutput,
  parsePositiveIntOption,
  readExplicitBooleanOption,
} from './context.js';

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
  readonly pure?: boolean | undefined;
  readonly priority?: string | undefined;
  readonly ephemeral?: boolean | undefined;
  readonly weight?: string | undefined;
  readonly async?: boolean | undefined;
  readonly sync?: boolean | undefined;
  readonly headed?: boolean | undefined;
  readonly headless?: boolean | undefined;
}

interface SubagentPollOptions {
  readonly wait?: boolean | undefined;
  readonly live?: boolean | undefined;
  readonly interval?: string | undefined;
  readonly headed?: boolean | undefined;
  readonly headless?: boolean | undefined;
}

interface SubagentAttachOptions {
  readonly project: string;
  readonly provider?: string | undefined;
  readonly mode?: string | undefined;
  readonly model?: string | undefined;
  readonly pure?: boolean | undefined;
  readonly title?: string | undefined;
  readonly sync?: boolean | undefined;
  readonly maxMessages?: string | undefined;
  readonly headed?: boolean | undefined;
  readonly headless?: boolean | undefined;
}

interface SubagentInspectOptions {
  readonly provider?: string | undefined;
  readonly maxMessages?: string | undefined;
  readonly autoConfirm?: boolean | undefined;
  readonly headed?: boolean | undefined;
  readonly headless?: boolean | undefined;
}

interface SubagentSessionsOptions {
  readonly project?: string | undefined;
  readonly provider?: string | undefined;
  readonly status?: string | undefined;
  readonly priority?: string | undefined;
}

function parsePriorityOption(raw: string | undefined): SubagentPriority | undefined {
  if (raw === undefined || raw.trim().length === 0) {
    return undefined;
  }
  const parsed = SubagentPrioritySchema.safeParse(raw.trim().toLowerCase());
  if (!parsed.success) {
    throw new WmcError('INVALID_ARGUMENT', `--priority 仅支持 standard 或 reserved，收到 "${raw}"`);
  }
  return parsed.data;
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
    .command('capacity')
    .description('查看子代理并发权重双池（40+10）、活跃标签页余量与按项目在途占用快照')
    .action(async (_options: Record<string, unknown>, command: Command) => {
      const asJson = isJsonOutput(command);
      const { client } = await connectDaemon();
      const result = await client.invokePluginAction<unknown>(SUBAGENT_PLUGIN_ID, 'capacity', {});

      printJsonOrText(result, asJson, () => renderSubagentCapacity(result));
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
    .option('--pure', '纯净模式：原样发送任务正文，不注入远程编程 MCP 与项目约束指令头')
    .option('--no-pure', '关闭纯净模式，恢复注入远程编程 MCP 约束指令头')
    .option('--priority <priority>', '容量池优先级（standard / reserved）')
    .option('--ephemeral', '单轮临时会话：完成后自动关闭浏览器标签页并释放槽位')
    .option('--weight <n>', '显式覆盖本轮并发权重消耗（默认 chat=1, task=4）')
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
      const priority = parsePriorityOption(options.priority);
      const weight =
        options.weight !== undefined
          ? parsePositiveIntOption(options.weight, '--weight', { min: 1, max: 500 })
          : undefined;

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
      const explicitPure = readExplicitBooleanOption(command, 'pure');
      if (explicitPure !== undefined) {
        payload.pure = explicitPure;
      }
      if (priority !== undefined) {
        payload.priority = priority;
      }
      if (options.ephemeral === true) {
        payload.ephemeral = true;
      }
      if (weight !== undefined) {
        payload.weight = weight;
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
    .command('attach <conversation>')
    .description('接管网页端已有对话（编号或链接）并登记进本地会话列表')
    .requiredOption('--project <alias>', '绑定到的目标受管项目别名')
    .option('-p, --provider <id>', '目标网页 Provider（默认 gemini-web）', DEFAULT_PROVIDER)
    .option('-m, --mode <mode>', '执行模式（chat 对话 / task 云端沙箱任务）')
    .option('--model <model>', '网页模型档位（default / auto / hydrogen / neon / carbon）')
    .option('--pure', '纯净模式：标记后续续聊也不注入远程编程 MCP 与项目包装指令头')
    .option('--title <title>', '自定义会话标题（留空时自动从网页提取）')
    .option('--no-sync', '仅登记到本地列表，不立即打开网页同步历史')
    .option('--max-messages <n>', '同步返回的历史问答条数上限（1-100，默认 20）')
    .option('--headed', '本次同步以有头浏览器窗口运行')
    .option('--headless', '本次同步以无头静默模式运行')
    .action(async (conversation: string, options: SubagentAttachOptions, command: Command) => {
      if (options.headed === true && options.headless === true) {
        throw new WmcError('INVALID_ARGUMENT', '--headed 与 --headless 不能同时指定');
      }

      const windowMode: SubagentWindowMode | undefined =
        options.headed === true ? 'headed' : options.headless === true ? 'headless' : undefined;
      const mode = parseExecutionMode(options.mode);
      const model = parseModelPreference(options.model);
      const maxMessages =
        options.maxMessages !== undefined
          ? parsePositiveIntOption(options.maxMessages, '--max-messages', { min: 1, max: 100 })
          : undefined;
      const explicitSync = readExplicitBooleanOption(command, 'sync');

      const payload: Record<string, unknown> = {
        project: options.project.trim(),
        conversation: conversation.trim(),
        provider: options.provider?.trim() || DEFAULT_PROVIDER,
      };
      if (mode !== undefined) {
        payload.mode = mode;
      }
      if (model !== undefined) {
        payload.model = model;
      }
      if (options.pure === true) {
        payload.pure = true;
      }
      if (options.title !== undefined && options.title.trim().length > 0) {
        payload.title = options.title.trim();
      }
      if (explicitSync !== undefined) {
        payload.sync = explicitSync;
      }
      if (maxMessages !== undefined) {
        payload.maxMessages = maxMessages;
      }
      if (windowMode !== undefined) {
        payload.windowMode = windowMode;
      }

      const asJson = isJsonOutput(command);
      const { client } = await connectDaemon();
      const result = await client.invokePluginAction<unknown>(
        SUBAGENT_PLUGIN_ID,
        'attach_session',
        payload,
      );

      printJsonOrText(result, asJson, () => renderSubagentAttachResult(result));
    });

  subagent
    .command('inspect <target>')
    .description(
      '只读打开网页抓取会话实时状态、进度与历史问答（支持本地会话 ID 或网页对话编号/链接）',
    )
    .option(
      '-p, --provider <id>',
      '按网页对话编号查看时的 Provider（默认 gemini-web）',
      DEFAULT_PROVIDER,
    )
    .option('--max-messages <n>', '返回最近的历史问答条数上限（1-100，默认 20）')
    .option('--auto-confirm', '顺手放行页面上挂起的权限或执行计划确认按钮（默认严格只读）')
    .option('--headed', '本次查看以有头浏览器窗口运行')
    .option('--headless', '本次查看以无头静默模式运行')
    .action(async (target: string, options: SubagentInspectOptions, command: Command) => {
      if (options.headed === true && options.headless === true) {
        throw new WmcError('INVALID_ARGUMENT', '--headed 与 --headless 不能同时指定');
      }

      const trimmedTarget = target.trim();
      const windowMode: SubagentWindowMode | undefined =
        options.headed === true ? 'headed' : options.headless === true ? 'headless' : undefined;
      const maxMessages =
        options.maxMessages !== undefined
          ? parsePositiveIntOption(options.maxMessages, '--max-messages', { min: 1, max: 100 })
          : undefined;

      const payload: Record<string, unknown> = trimmedTarget.startsWith('sess_')
        ? { sessionId: trimmedTarget }
        : {
            conversation: trimmedTarget,
            provider: options.provider?.trim() || DEFAULT_PROVIDER,
          };

      if (maxMessages !== undefined) {
        payload.maxMessages = maxMessages;
      }
      if (options.autoConfirm === true) {
        payload.autoConfirm = true;
      }
      if (windowMode !== undefined) {
        payload.windowMode = windowMode;
      }

      const asJson = isJsonOutput(command);
      const { client } = await connectDaemon();
      const result = await client.invokePluginAction<unknown>(
        SUBAGENT_PLUGIN_ID,
        'inspect_session',
        payload,
      );

      printJsonOrText(result, asJson, () => renderSubagentInspectResult(result));
    });

  subagent
    .command('poll <sessionId>')
    .description('查询指定子代理会话的执行进度与最终回复结果')
    .option('-w, --wait', '持续轮询直到该会话离开 running 状态')
    .option('--live', '主动只读打开网页拉取最新进度与结果（适合追踪接管进来的运行中会话）')
    .option('--interval <ms>', '配合 --wait 使用的轮询间隔毫秒数（默认 3000）')
    .option('--headed', '配合 --live 以有头浏览器窗口同步')
    .option('--headless', '配合 --live 以无头静默模式同步')
    .action(async (sessionId: string, options: SubagentPollOptions, command: Command) => {
      if (options.headed === true && options.headless === true) {
        throw new WmcError('INVALID_ARGUMENT', '--headed 与 --headless 不能同时指定');
      }

      const asJson = isJsonOutput(command);
      const intervalMs =
        options.interval !== undefined
          ? parsePositiveIntOption(options.interval, '--interval', { min: 500 })
          : DEFAULT_POLL_INTERVAL_MS;
      const windowMode: SubagentWindowMode | undefined =
        options.headed === true ? 'headed' : options.headless === true ? 'headless' : undefined;
      const pollPayload: Record<string, unknown> = { sessionId };
      if (options.live === true) {
        pollPayload.live = true;
      }
      if (windowMode !== undefined) {
        pollPayload.windowMode = windowMode;
      }

      const { client } = await connectDaemon();
      let latestRaw = await client.invokePluginAction<unknown>(
        SUBAGENT_PLUGIN_ID,
        'poll_session',
        pollPayload,
      );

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
          latestRaw = await client.invokePluginAction<unknown>(
            SUBAGENT_PLUGIN_ID,
            'poll_session',
            pollPayload,
          );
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
    .option('--priority <priority>', '按容量池优先级筛选（standard | reserved）')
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
      const priority = parsePriorityOption(options.priority);
      if (priority !== undefined) {
        payload.priority = priority;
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
