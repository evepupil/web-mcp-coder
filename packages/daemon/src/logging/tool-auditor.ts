import { performance } from 'node:perf_hooks';
import { type ToolCallStatus, type ToolSource, isWmcError } from '@wmc/shared';
import type { ActivityLogStore, DaemonEventBus } from '../storage/index.js';

const MAX_STORED_TEXT_BYTES = 64 * 1024;
const TRUNCATION_SUFFIX = '\n... [truncated]';

export interface AuditedToolOutcome<T> {
  readonly value: T;
  readonly resultSummary: string;
  readonly diffText?: string | null | undefined;
  readonly commandOutput?: string | null | undefined;
  readonly exitCode?: number | null | undefined;
}

export interface ToolAuditMeta {
  readonly source: ToolSource;
  readonly projectAlias: string | null;
  readonly toolName: string;
  readonly targetSummary: string;
  readonly args: Record<string, unknown>;
  readonly sessionId?: string | null | undefined;
}

interface ClassifiedError {
  readonly status: ToolCallStatus;
  readonly errorCode: string;
  readonly message: string;
  readonly commandOutput: string | null;
  readonly exitCode: number | null;
}

/**
 * 按 UTF-8 字节上限安全截断字符串，避免截断多字节汉字或 UTF-16 代理对。
 */
function truncateUtf8(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) {
    return text;
  }

  const suffixBytes = Buffer.byteLength(TRUNCATION_SUFFIX, 'utf8');
  const budget = Math.max(0, maxBytes - suffixBytes);

  let low = 0;
  let high = text.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (Buffer.byteLength(text.slice(0, mid), 'utf8') <= budget) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }

  if (low > 0) {
    const lastCode = text.charCodeAt(low - 1);
    if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
      low -= 1;
    }
  }

  return `${text.slice(0, low)}${TRUNCATION_SUFFIX}`;
}

function truncateNullable(text: string | null | undefined): string | null {
  if (text === null || text === undefined) {
    return null;
  }
  return truncateUtf8(text, MAX_STORED_TEXT_BYTES);
}

function serializeArgs(args: Record<string, unknown>): string {
  try {
    const json = JSON.stringify(args);
    return truncateUtf8(json ?? '{}', MAX_STORED_TEXT_BYTES);
  } catch {
    return '{"error":"unserializable_args"}';
  }
}

function classifyError(err: unknown): ClassifiedError {
  if (isWmcError(err)) {
    let status: ToolCallStatus = 'error';
    if (err.code === 'PERMISSION_DENIED' || err.code === 'PROJECT_DISABLED') {
      status = 'denied';
    } else if (err.code === 'PATH_OUT_OF_BOUNDS' || err.code === 'SYMLINK_ESCAPE') {
      status = 'out_of_bounds';
    }

    const rawOutput = err.details?.commandOutput;
    const rawExitCode = err.details?.exitCode;

    return {
      status,
      errorCode: err.code,
      message: err.message,
      commandOutput:
        typeof rawOutput === 'string' ? truncateUtf8(rawOutput, MAX_STORED_TEXT_BYTES) : null,
      exitCode:
        typeof rawExitCode === 'number' && Number.isInteger(rawExitCode) ? rawExitCode : null,
    };
  }

  if (err instanceof Error) {
    return {
      status: 'error',
      errorCode: 'INTERNAL_ERROR',
      message: err.message,
      commandOutput: null,
      exitCode: null,
    };
  }

  return {
    status: 'error',
    errorCode: 'INTERNAL_ERROR',
    message: String(err),
    commandOutput: null,
    exitCode: null,
  };
}

/**
 * 工具调用统一计时与审计拦截器：落库 SQLite 并实时广播给 WebSocket 订阅者。
 */
export class ToolAuditor {
  private readonly logStore: ActivityLogStore;
  private readonly eventBus: DaemonEventBus;

  public constructor(logStore: ActivityLogStore, eventBus: DaemonEventBus) {
    this.logStore = logStore;
    this.eventBus = eventBus;
  }

  public async execute<T>(
    meta: ToolAuditMeta,
    runner: () => Promise<AuditedToolOutcome<T>>,
  ): Promise<T> {
    const start = performance.now();
    const argsJson = serializeArgs(meta.args);

    try {
      const outcome = await runner();
      const durationMs = Math.max(0, Math.round(performance.now() - start));
      const entry = this.logStore.insert({
        source: meta.source,
        projectAlias: meta.projectAlias,
        toolName: meta.toolName,
        targetSummary: meta.targetSummary,
        argsJson,
        resultSummary: outcome.resultSummary,
        diffText: truncateNullable(outcome.diffText),
        commandOutput: truncateNullable(outcome.commandOutput),
        exitCode: outcome.exitCode ?? null,
        durationMs,
        status: 'success',
        errorCode: null,
        sessionId: meta.sessionId ?? null,
      });

      this.eventBus.emit({
        type: 'activity_log',
        timestamp: entry.timestamp,
        data: entry,
      });

      return outcome.value;
    } catch (err: unknown) {
      const durationMs = Math.max(0, Math.round(performance.now() - start));
      const classified = classifyError(err);
      const entry = this.logStore.insert({
        source: meta.source,
        projectAlias: meta.projectAlias,
        toolName: meta.toolName,
        targetSummary: meta.targetSummary,
        argsJson,
        resultSummary: classified.message,
        diffText: null,
        commandOutput: classified.commandOutput,
        exitCode: classified.exitCode,
        durationMs,
        status: classified.status,
        errorCode: classified.errorCode,
        sessionId: meta.sessionId ?? null,
      });

      this.eventBus.emit({
        type: 'activity_log',
        timestamp: entry.timestamp,
        data: entry,
      });

      throw err;
    }
  }
}
