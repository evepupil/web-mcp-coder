import { spawn } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { MAX_COMMAND_TIMEOUT_MS, WmcError } from '@wmc/shared';
import { z } from 'zod';
import { resolveProjectPath } from '../../../projects/index.js';
import { parseToolArgs, readOptionalStringArg } from '../../helpers/args.js';
import { formatRelativePath, mapFsError } from '../../helpers/fs-utils.js';
import { foldHeadTailBytes, stripAnsi } from '../../helpers/text-output.js';
import { type CodingMcpToolDescriptor, resolveToolSource } from '../../types.js';

const MIN_COMMAND_TIMEOUT_MS = 1_000;
const MAX_CAPTURE_BYTES = 128 * 1024;
const DEFAULT_MAX_OUTPUT_BYTES = 32 * 1024;
const DEFAULT_HEAD_OUTPUT_BYTES = 8 * 1024;
const DEFAULT_TAIL_OUTPUT_BYTES = 24 * 1024;
const KILL_GRACE_MS = 2_000;

const RUN_COMMAND_SCHEMA = {
  project: z.string().min(1).describe('项目别名'),
  command: z.string().min(1).describe('要在项目内执行的 Shell 命令'),
  cwd: z.string().optional().describe('项目内相对工作目录，默认项目根目录'),
  timeoutMs: z
    .number()
    .int()
    .min(MIN_COMMAND_TIMEOUT_MS)
    .max(MAX_COMMAND_TIMEOUT_MS)
    .optional()
    .describe('超时毫秒数（默认使用项目配置，上限 300000ms）'),
  maxOutputBytes: z
    .number()
    .int()
    .min(1_024)
    .max(MAX_CAPTURE_BYTES)
    .optional()
    .describe('返回输出上限字节数（默认 32768，保留前 8KB + 后 24KB）'),
  preserveAnsi: z.boolean().optional().describe('是否保留终端 ANSI 控制码（默认 false 强制剥离）'),
};

export interface RunCommandResult {
  readonly project: string;
  readonly cwd: string;
  readonly exitCode: number;
  readonly signal: string | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly truncated: boolean;
}

interface SpawnCommandOutcome {
  readonly exitCode: number;
  readonly signal: string | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly combinedOutput: string;
  readonly truncated: boolean;
}

class ByteCappedCollector {
  private readonly chunks: Buffer[] = [];
  private collectedBytes = 0;
  private isTruncated = false;

  public append(chunk: Buffer): void {
    if (this.collectedBytes >= MAX_CAPTURE_BYTES) {
      this.isTruncated = true;
      return;
    }

    const remaining = MAX_CAPTURE_BYTES - this.collectedBytes;
    if (chunk.length <= remaining) {
      this.chunks.push(chunk);
      this.collectedBytes += chunk.length;
      return;
    }

    this.chunks.push(chunk.subarray(0, remaining));
    this.collectedBytes = MAX_CAPTURE_BYTES;
    this.isTruncated = true;
  }

  public get truncated(): boolean {
    return this.isTruncated;
  }

  public toString(): string {
    return Buffer.concat(this.chunks).toString('utf8');
  }
}

function executeShellCommand(
  command: string,
  cwd: string,
  timeoutMs: number,
): Promise<SpawnCommandOutcome> {
  return new Promise<SpawnCommandOutcome>((resolve, reject) => {
    const child = spawn(command, {
      cwd,
      shell: true,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const stdoutCollector = new ByteCappedCollector();
    const stderrCollector = new ByteCappedCollector();
    const combinedCollector = new ByteCappedCollector();
    let settled = false;

    const finishError = (err: WmcError): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      reject(err);
    };

    const timer = setTimeout(() => {
      try {
        child.kill('SIGTERM');
      } catch {
        // 进程可能已退出
      }

      const forceKillTimer = setTimeout(() => {
        if (!child.killed) {
          try {
            child.kill('SIGKILL');
          } catch {
            // 忽略强杀时已退出异常
          }
        }
      }, KILL_GRACE_MS);
      forceKillTimer.unref();

      finishError(
        new WmcError('COMMAND_TIMEOUT', `命令执行超时（${timeoutMs}ms）`, {
          details: {
            timeoutMs,
            commandOutput: combinedCollector.toString(),
          },
        }),
      );
    }, timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => {
      stdoutCollector.append(chunk);
      combinedCollector.append(chunk);
    });

    child.stderr.on('data', (chunk: Buffer) => {
      stderrCollector.append(chunk);
      combinedCollector.append(chunk);
    });

    child.on('error', (err: Error) => {
      finishError(new WmcError('COMMAND_FAILED', `启动命令失败: ${err.message}`, { cause: err }));
    });

    child.on('close', (code: number | null, signal: NodeJS.Signals | null) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      resolve({
        exitCode: code ?? -1,
        signal: signal ?? null,
        stdout: stdoutCollector.toString(),
        stderr: stderrCollector.toString(),
        combinedOutput: combinedCollector.toString(),
        truncated:
          stdoutCollector.truncated || stderrCollector.truncated || combinedCollector.truncated,
      });
    });
  });
}

export const runCommandTool: CodingMcpToolDescriptor = {
  name: 'run_command',
  description: '在项目沙箱目录内执行受超时约束的 Shell 命令（需开启 exec 权限）',
  inputSchema: RUN_COMMAND_SCHEMA,
  async execute(rawArgs, ctx): Promise<RunCommandResult> {
    const rawProject = readOptionalStringArg(rawArgs, 'project');
    const rawCommand = readOptionalStringArg(rawArgs, 'command') ?? '';

    return ctx.auditor.execute(
      {
        source: resolveToolSource(ctx),
        projectAlias: rawProject,
        toolName: 'run_command',
        targetSummary: rawCommand,
        args: rawArgs,
      },
      async () => {
        const args = parseToolArgs(RUN_COMMAND_SCHEMA, rawArgs);
        const project = ctx.projectService.assertAccess(args.project, 'exec');
        const resolved = await resolveProjectPath(project.rootPath, args.cwd);
        const displayCwd = formatRelativePath(resolved.relativePath);

        try {
          const stats = await stat(resolved.resolvedPath);
          if (!stats.isDirectory()) {
            throw new WmcError('INVALID_ARGUMENT', `工作目录必须为有效目录: ${displayCwd}`);
          }
        } catch (err: unknown) {
          mapFsError(err, displayCwd);
        }

        const effectiveTimeoutMs = Math.min(
          Math.max(MIN_COMMAND_TIMEOUT_MS, args.timeoutMs ?? project.commandTimeoutMs),
          MAX_COMMAND_TIMEOUT_MS,
        );

        const outcome = await executeShellCommand(
          args.command,
          resolved.resolvedPath,
          effectiveTimeoutMs,
        );

        const maxOutputBytes = args.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
        const headBudget = Math.min(DEFAULT_HEAD_OUTPUT_BYTES, Math.floor(maxOutputBytes * 0.25));
        const tailBudget =
          args.maxOutputBytes === undefined
            ? DEFAULT_TAIL_OUTPUT_BYTES
            : Math.max(512, maxOutputBytes - headBudget);
        const strip = args.preserveAnsi !== true;

        const cleanStdout = strip ? stripAnsi(outcome.stdout) : outcome.stdout;
        const cleanStderr = strip ? stripAnsi(outcome.stderr) : outcome.stderr;
        const cleanCombined = strip ? stripAnsi(outcome.combinedOutput) : outcome.combinedOutput;

        const foldedStdout = foldHeadTailBytes(cleanStdout, maxOutputBytes, headBudget, tailBudget);
        const foldedStderr = foldHeadTailBytes(cleanStderr, maxOutputBytes, headBudget, tailBudget);
        const foldedCombined = foldHeadTailBytes(
          cleanCombined,
          maxOutputBytes,
          headBudget,
          tailBudget,
        );
        const truncated = outcome.truncated || foldedStdout.truncated || foldedStderr.truncated;

        return {
          value: {
            project: project.alias,
            cwd: displayCwd,
            exitCode: outcome.exitCode,
            signal: outcome.signal,
            stdout: foldedStdout.text,
            stderr: foldedStderr.text,
            truncated,
          },
          resultSummary: `退出码 ${outcome.exitCode}${truncated ? ' (已折叠头尾输出)' : ''}`,
          commandOutput: foldedCombined.text,
          exitCode: outcome.exitCode,
        };
      },
    );
  },
};
