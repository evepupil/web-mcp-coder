import { WmcError } from '@wmc/shared';
import type { Command } from 'commander';
import {
  DaemonApiClient,
  type DaemonConnectionInfo,
  type EnsureDaemonOptions,
  ensureDaemonRunning,
} from '../client/index.js';

export interface ConnectedDaemon {
  readonly client: DaemonApiClient;
  readonly connection: DaemonConnectionInfo;
}

/**
 * 从当前命令及其父级链路读取全局 `--json` 开关，兼容根级与子命令级两种写法。
 */
export function isJsonOutput(command: Command): boolean {
  let current: Command | null = command;
  while (current !== null) {
    const opts = current.opts<{ json?: boolean }>();
    if (opts.json === true) {
      return true;
    }
    current = current.parent;
  }
  return false;
}

/**
 * 仅当用户在命令行显式传入 `--<flag>` 或 `--no-<flag>` 时返回布尔值，
 * 避免 Commander 对 `--no-*` 自动填充默认 `true` 误覆盖未指定的字段。
 */
export function readExplicitBooleanOption(command: Command, key: string): boolean | undefined {
  if (command.getOptionValueSource(key) !== 'cli') {
    return undefined;
  }
  const value: unknown = command.getOptionValue(key);
  return typeof value === 'boolean' ? value : undefined;
}

export function parsePositiveIntOption(
  raw: string,
  optionName: string,
  bounds?: { readonly min?: number | undefined; readonly max?: number | undefined },
): number {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new WmcError('INVALID_ARGUMENT', `参数 ${optionName} 必须是正整数: ${raw}`);
  }
  const value = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(value)) {
    throw new WmcError('INVALID_ARGUMENT', `参数 ${optionName} 超出安全整数范围: ${raw}`);
  }
  const min = bounds?.min ?? 1;
  if (value < min) {
    throw new WmcError('INVALID_ARGUMENT', `参数 ${optionName} 不能小于 ${min}`);
  }
  if (bounds?.max !== undefined && value > bounds.max) {
    throw new WmcError('INVALID_ARGUMENT', `参数 ${optionName} 不能大于 ${bounds.max}`);
  }
  return value;
}

export async function connectDaemon(options?: EnsureDaemonOptions): Promise<ConnectedDaemon> {
  const connection = await ensureDaemonRunning(options);
  const client = new DaemonApiClient(connection);
  return { client, connection };
}
