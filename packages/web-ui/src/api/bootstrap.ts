import { DEFAULT_BIND_HOST, DEFAULT_INTERNAL_PORT } from '@wmc/shared';
import type { DaemonConnectionConfig } from './types';

interface TauriInternals {
  readonly invoke?: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
}

interface WindowWithTauri extends Window {
  readonly __TAURI_INTERNALS__?: TauriInternals;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function readNonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function readPortNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 65535) {
    return value;
  }
  return null;
}

function getDefaultBaseUrl(): string {
  if (typeof window !== 'undefined' && window.location.origin.startsWith('http')) {
    return window.location.origin;
  }
  return `http://${DEFAULT_BIND_HOST}:${DEFAULT_INTERNAL_PORT}`;
}

function normalizeBaseUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (trimmed.length === 0) {
    return getDefaultBaseUrl();
  }
  return trimmed;
}

function deriveWsUrl(baseUrl: string): string {
  try {
    const parsed = new URL(baseUrl);
    const protocol = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${protocol}//${parsed.host}/ws`;
  } catch {
    return `ws://${DEFAULT_BIND_HOST}:${DEFAULT_INTERNAL_PORT}/ws`;
  }
}

export function isTauriRuntime(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }
  const tauri = (window as WindowWithTauri).__TAURI_INTERNALS__;
  return typeof tauri?.invoke === 'function';
}

async function invokeTauriCommand(
  command: string,
  args?: Record<string, unknown>,
): Promise<unknown> {
  if (typeof window === 'undefined') {
    return null;
  }
  const invoke = (window as WindowWithTauri).__TAURI_INTERNALS__?.invoke;
  if (typeof invoke !== 'function') {
    return null;
  }
  return args !== undefined ? invoke(command, args) : invoke(command);
}

async function tryResolveFromTauri(): Promise<DaemonConnectionConfig | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  try {
    const raw = await invokeTauriCommand('get_daemon_connection');
    if (!isRecord(raw)) {
      return null;
    }

    const explicitBase = readNonEmptyString(raw.baseUrl);
    const port = readPortNumber(raw.internalPort) ?? readPortNumber(raw.port);
    const baseUrl =
      explicitBase !== null
        ? normalizeBaseUrl(explicitBase)
        : `http://${DEFAULT_BIND_HOST}:${port ?? DEFAULT_INTERNAL_PORT}`;
    const wsUrl = readNonEmptyString(raw.wsUrl) ?? deriveWsUrl(baseUrl);

    return { baseUrl, wsUrl };
  } catch {
    return null;
  }
}

export function getDefaultDaemonConnection(): DaemonConnectionConfig {
  const baseUrl = getDefaultBaseUrl();
  return {
    baseUrl,
    wsUrl: deriveWsUrl(baseUrl),
  };
}

/**
 * 解析本机回环守护进程地址：Tauri 桌面壳内优先调用原生探活命令，浏览器直连默认同源免密直达。
 */
export async function resolveDaemonConnection(): Promise<DaemonConnectionConfig> {
  const fromTauri = await tryResolveFromTauri();
  if (fromTauri !== null) {
    return fromTauri;
  }
  return getDefaultDaemonConnection();
}

export async function pickNativeDirectory(): Promise<string | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  try {
    const result = await invokeTauriCommand('pick_directory');
    return readNonEmptyString(result);
  } catch {
    return null;
  }
}
