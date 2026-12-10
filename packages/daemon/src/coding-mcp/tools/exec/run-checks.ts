import { spawn } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { MAX_COMMAND_TIMEOUT_MS, WmcError } from '@wmc/shared';
import { z } from 'zod';
import { resolveProjectPath } from '../../../projects/index.js';
import { parseToolArgs, readOptionalStringArg } from '../../helpers/args.js';
import { formatRelativePath, mapFsError } from '../../helpers/fs-utils.js';
import { sliceUtf8Prefix, sliceUtf8Suffix, stripAnsi } from '../../helpers/text-output.js';
import { type CodingMcpToolDescriptor, resolveToolSource } from '../../types.js';

const MIN_TIMEOUT_MS = 1_000;
const MAX_CAPTURE_BYTES = 512 * 1024;
const DEFAULT_CONCURRENCY = 4;
export const DEFAULT_MAX_CHARS = 16_384;
export const MAX_ALLOWED_CHARS = 32_768;
const HEAD_RATIO = 0.7;
const KILL_GRACE_MS = 2_000;

const WIRE_RUN_CHECKS_SCHEMA = {
  project: z.string(),
  commands: z.array(
    z.object({
      name: z.string().optional(),
      command: z.string(),
      cwd: z.string().optional(),
    }),
  ),
  concurrency: z.number().optional(),
  timeoutMs: z.number().optional(),
  outputMode: z.enum(['compact', 'full']).optional(),
  maxChars: z.number().optional(),
};

const CHECK_COMMAND_ITEM_SCHEMA = z.object({
  name: z.string().min(1).optional(),
  command: z.string().min(1),
  cwd: z.string().optional(),
});

const RUN_CHECKS_SCHEMA = {
  project: z.string().min(1),
  commands: z.array(CHECK_COMMAND_ITEM_SCHEMA).min(1).max(8),
  concurrency: z.number().int().min(1).max(6).optional(),
  timeoutMs: z.number().int().min(MIN_TIMEOUT_MS).max(MAX_COMMAND_TIMEOUT_MS).optional(),
  outputMode: z.enum(['compact', 'full']).optional(),
  maxChars: z.number().int().min(500).max(MAX_ALLOWED_CHARS).optional(),
};

export interface CheckCommandOutcome {
  readonly name: string;
  readonly command?: string;
  readonly cwd?: string;
  readonly exitCode: number;
  readonly passed: boolean;
  readonly durationMs: number;
  readonly output?: string;
}

export interface RunChecksResult {
  readonly project: string;
  readonly outputMode: 'compact' | 'full';
  readonly passedCount: number;
  readonly failedCount: number;
  readonly results: readonly CheckCommandOutcome[];
  readonly truncated: boolean;
}

interface RawCheckCapture {
  readonly name: string;
  readonly command: string;
  readonly cwd: string;
  readonly exitCode: number;
  readonly passed: boolean;
  readonly durationMs: number;
  readonly rawOutput: string;
  readonly streamTruncated: boolean;
}

/**
 * 按 Head 70% + Tail 30% 策略对失败输出做 UTF-8 安全折叠，保留顶部首条报错根因（如 Rust error[E0xxx]）与尾部汇总。
 */
export function foldHead70Tail30(
  text: string,
  maxBytes: number,
): { readonly text: string; readonly truncated: boolean } {
  const originalBytes = Buffer.byteLength(text, 'utf8');
  if (originalBytes <= maxBytes) {
    return { text, truncated: false };
  }

  const markerReserve = 40;
  const bodyBudget = Math.max(24, maxBytes - markerReserve);
  const headBudget = Math.floor(bodyBudget * HEAD_RATIO);
  const tailBudget = Math.max(0, bodyBudget - headBudget);

  const head = sliceUtf8Prefix(text, headBudget);
  const tail = sliceUtf8Suffix(text, tailBudget);
  const headActual = Buffer.byteLength(head, 'utf8');
  const tailActual = Buffer.byteLength(tail, 'utf8');
  const omittedBytes = Math.max(0, originalBytes - headActual - tailActual);
  const marker = `\n...[truncated ${omittedBytes} bytes]...\n`;

  return {
    text: `${head}${marker}${tail}`,
    truncated: true,
  };
}

function executeBoundedCommand(
  command: string,
  cwd: string,
  timeoutMs: number,
): Promise<{
  readonly exitCode: number;
  readonly output: string;
  readonly durationMs: number;
  readonly streamTruncated: boolean;
}> {
  return new Promise((resolve) => {
    const start = performance.now();
    const child = spawn(command, {
      cwd,
      shell: true,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const chunks: Buffer[] = [];
    let collected = 0;
    let streamTruncated = false;
    let settled = false;

    const append = (chunk: Buffer): void => {
      if (collected >= MAX_CAPTURE_BYTES) {
        streamTruncated = true;
        return;
      }
      const room = MAX_CAPTURE_BYTES - collected;
      if (chunk.length <= room) {
        chunks.push(chunk);
        collected += chunk.length;
        return;
      }
      chunks.push(chunk.subarray(0, room));
      collected = MAX_CAPTURE_BYTES;
      streamTruncated = true;
    };

    const finish = (exitCode: number, extraNote?: string): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      const raw = Buffer.concat(chunks).toString('utf8');
      const cleaned = stripAnsi(raw).trimEnd();
      const output =
        extraNote !== undefined
          ? cleaned.length > 0
            ? `${cleaned}\n${extraNote}`
            : extraNote
          : cleaned;
      resolve({
        exitCode,
        output,
        durationMs: Math.max(0, Math.round(performance.now() - start)),
        streamTruncated,
      });
    };

    const timer = setTimeout(() => {
      try {
        child.kill('SIGTERM');
      } catch {
        // 忽略已退出进程异常
      }
      const hardTimer = setTimeout(() => {
        if (!child.killed) {
          try {
            child.kill('SIGKILL');
          } catch {
            // 忽略强杀异常
          }
        }
      }, KILL_GRACE_MS);
      hardTimer.unref();
      finish(-1, `[TIMEOUT after ${timeoutMs}ms]`);
    }, timeoutMs);

    child.stdout.on('data', append);
    child.stderr.on('data', append);
    child.on('error', (err) => finish(-1, `[SPAWN_ERROR] ${err.message}`));
    child.on('close', (code) => finish(code ?? -1));
  });
}

function allocateOutputQuotas(demands: readonly number[], totalBudget: number): readonly number[] {
  const activeIndices: number[] = [];
  let sumDemand = 0;
  for (let i = 0; i < demands.length; i += 1) {
    const d = demands[i] ?? 0;
    if (d > 0) {
      activeIndices.push(i);
      sumDemand += d;
    }
  }

  if (activeIndices.length === 0 || sumDemand <= totalBudget) {
    return demands;
  }

  const quotas = new Array<number>(demands.length).fill(0);
  const baseShare = Math.floor(totalBudget / activeIndices.length);
  let pool = Math.max(0, totalBudget - baseShare * activeIndices.length);
  const overflow: number[] = [];

  for (const idx of activeIndices) {
    const need = demands[idx] ?? 0;
    if (need <= baseShare) {
      quotas[idx] = need;
      pool += baseShare - need;
    } else {
      quotas[idx] = baseShare;
      overflow.push(idx);
    }
  }

  if (overflow.length > 0 && pool > 0) {
    const totalExcess = overflow.reduce(
      (acc, idx) => acc + Math.max(0, (demands[idx] ?? 0) - baseShare),
      0,
    );
    if (totalExcess > 0) {
      let distributed = 0;
      for (const idx of overflow) {
        const excess = Math.max(0, (demands[idx] ?? 0) - baseShare);
        const extra = Math.min(excess, Math.floor((pool * excess) / totalExcess));
        quotas[idx] = (quotas[idx] ?? 0) + extra;
        distributed += extra;
      }
      let rem = pool - distributed;
      for (const idx of overflow) {
        if (rem <= 0) {
          break;
        }
        const unmet = Math.max(0, (demands[idx] ?? 0) - (quotas[idx] ?? 0));
        const grant = Math.min(rem, unmet);
        quotas[idx] = (quotas[idx] ?? 0) + grant;
        rem -= grant;
      }
    }
  }

  return quotas;
}

export const runChecksTool: CodingMcpToolDescriptor = {
  name: 'run_checks',
  description: 'Concurrent compact checks',
  inputSchema: WIRE_RUN_CHECKS_SCHEMA,
  async execute(rawArgs, ctx): Promise<RunChecksResult> {
    const rawProject = readOptionalStringArg(rawArgs, 'project');

    return ctx.auditor.execute(
      {
        source: resolveToolSource(ctx),
        projectAlias: rawProject,
        toolName: 'run_checks',
        targetSummary: rawProject ?? 'run_checks',
        args: rawArgs,
      },
      async () => {
        const args = parseToolArgs(RUN_CHECKS_SCHEMA, rawArgs);
        const project = ctx.projectService.assertAccess(args.project, 'exec');
        const outputMode = args.outputMode ?? 'compact';
        const concurrency = Math.min(args.concurrency ?? DEFAULT_CONCURRENCY, args.commands.length);
        const maxChars = args.maxChars ?? DEFAULT_MAX_CHARS;
        const timeoutMs = Math.min(
          Math.max(MIN_TIMEOUT_MS, args.timeoutMs ?? project.commandTimeoutMs),
          MAX_COMMAND_TIMEOUT_MS,
        );

        const prepared = await Promise.all(
          args.commands.map(async (item, idx) => {
            const resolved = await resolveProjectPath(project.rootPath, item.cwd);
            const displayCwd = formatRelativePath(resolved.relativePath);
            try {
              const stats = await stat(resolved.resolvedPath);
              if (!stats.isDirectory()) {
                throw new WmcError('INVALID_ARGUMENT', `工作目录必须为有效目录: ${displayCwd}`);
              }
            } catch (err: unknown) {
              mapFsError(err, displayCwd);
            }
            return {
              index: idx,
              name: item.name ?? `check-${idx + 1}`,
              command: item.command,
              absCwd: resolved.resolvedPath,
              displayCwd,
            };
          }),
        );

        const rawCaptures = new Array<RawCheckCapture>(prepared.length);
        let cursor = 0;

        const worker = async (): Promise<void> => {
          while (true) {
            const nextIdx = cursor;
            cursor += 1;
            const job = prepared[nextIdx];
            if (job === undefined) {
              return;
            }
            const run = await executeBoundedCommand(job.command, job.absCwd, timeoutMs);
            rawCaptures[job.index] = {
              name: job.name,
              command: job.command,
              cwd: job.displayCwd,
              exitCode: run.exitCode,
              passed: run.exitCode === 0,
              durationMs: run.durationMs,
              rawOutput: run.output,
              streamTruncated: run.streamTruncated,
            };
          }
        };

        await Promise.all(Array.from({ length: concurrency }, () => worker()));

        // 计算元数据体积与输出需求：compact 通过态仅回传极简摘要（零警告、不回显冗长命令行，确保 <=256B）
        let envelopeBytes = 84;
        const outputDemands = rawCaptures.map((cap) => {
          const includeMetaCmd = !cap.passed || outputMode === 'full';
          envelopeBytes +=
            Buffer.byteLength(cap.name, 'utf8') +
            44 +
            (includeMetaCmd
              ? Buffer.byteLength(cap.command, 'utf8') + Buffer.byteLength(cap.cwd, 'utf8') + 24
              : 0);
          if (cap.passed && outputMode === 'compact') {
            return 0;
          }
          return Buffer.byteLength(cap.rawOutput, 'utf8');
        });

        const availableOutputBudget = Math.max(128, maxChars - envelopeBytes);
        const quotas = allocateOutputQuotas(outputDemands, availableOutputBudget);

        let truncated = false;
        const results: CheckCommandOutcome[] = rawCaptures.map((cap, idx) => {
          if (cap.passed && outputMode === 'compact') {
            return {
              name: cap.name,
              exitCode: cap.exitCode,
              passed: true,
              durationMs: cap.durationMs,
            };
          }

          const quota = quotas[idx] ?? 0;
          const folded = foldHead70Tail30(cap.rawOutput, Math.max(80, quota));
          if (folded.truncated || cap.streamTruncated) {
            truncated = true;
          }

          return {
            name: cap.name,
            command: cap.command,
            cwd: cap.cwd,
            exitCode: cap.exitCode,
            passed: cap.passed,
            durationMs: cap.durationMs,
            ...(folded.text.length > 0 ? { output: folded.text } : {}),
          };
        });

        const passedCount = results.filter((r) => r.passed).length;
        const failedCount = results.length - passedCount;

        return {
          value: {
            project: project.alias,
            outputMode,
            passedCount,
            failedCount,
            results,
            truncated,
          },
          resultSummary: `检查完成: ${passedCount}/${results.length} 通过${failedCount > 0 ? `，${failedCount} 失败` : ''}`,
          exitCode: failedCount === 0 ? 0 : 1,
        };
      },
    );
  },
};
