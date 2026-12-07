import { DEFAULT_BIND_HOST, DEFAULT_INTERNAL_PORT } from '@wmc/shared';
import type { DaemonConnectionConfig } from './types';

const SESSION_TOKEN_KEY = 'wmc_daemon_session_token';
const LOCAL_TOKEN_KEY = 'wmc_daemon_token';
const LOCAL_BASE_URL_KEY = 'wmc_daemon_base_url';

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

function safeReadStorage(storage: Storage, key: string): string | null {
  try {
    return readNonEmptyString(storage.getItem(key));
  } catch {
    return null;
  }
}

function safeWriteStorage(storage: Storage, key: string, value: string): void {
  try {
    storage.setItem(key, value);
  } catch {
    // 忽略隐私模式或受限容器下的存储异常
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

    const token = readNonEmptyString(raw.token);
    if (token === null) {
      return null;
    }

    const explicitBase = readNonEmptyString(raw.baseUrl);
    const port = readPortNumber(raw.internalPort) ?? readPortNumber(raw.port);
    const baseUrl =
      explicitBase !== null
        ? normalizeBaseUrl(explicitBase)
        : `http://${DEFAULT_BIND_HOST}:${port ?? DEFAULT_INTERNAL_PORT}`;
    const wsUrl = readNonEmptyString(raw.wsUrl) ?? deriveWsUrl(baseUrl);

    return { baseUrl, wsUrl, token };
  } catch {
    return null;
  }
}

function tryResolveFromUrlQuery(): DaemonConnectionConfig | null {
  if (typeof window === 'undefined') {
    return null;
  }
  const url = new URL(window.location.href);
  const token = readNonEmptyString(url.searchParams.get('token'));
  if (token === null) {
    return null;
  }

  const baseUrlParam = readNonEmptyString(url.searchParams.get('baseUrl'));
  const baseUrl = normalizeBaseUrl(baseUrlParam ?? getDefaultBaseUrl());

  safeWriteStorage(window.sessionStorage, SESSION_TOKEN_KEY, token);
  url.searchParams.delete('token');
  const nextUrl = `${url.pathname}${url.search}${url.hash}`;
  window.history.replaceState(null, '', nextUrl);

  return {
    baseUrl,
    wsUrl: deriveWsUrl(baseUrl),
    token,
  };
}

async function tryResolveFromLocalUiConfig(): Promise<DaemonConnectionConfig | null> {
  if (typeof window === 'undefined') {
    return null;
  }
  try {
    const response = await fetch('/ui-config.json', {
      method: 'GET',
      headers: { Accept: 'application/json' },
      cache: 'no-store',
    });
    if (!response.ok) {
      return null;
    }
    const raw: unknown = await response.json();
    if (!isRecord(raw)) {
      return null;
    }
    const token = readNonEmptyString(raw.token);
    if (token === null) {
      return null;
    }

    // 优先沿用当前同源地址，使 Vite 开发代理与静态托管模式免 CORS 预检
    const baseUrl = getDefaultBaseUrl();
    return {
      baseUrl,
      wsUrl: deriveWsUrl(baseUrl),
      token,
    };
  } catch {
    return null;
  }
}

export async function resolveDaemonConnection(): Promise<DaemonConnectionConfig | null> {
  const fromTauri = await tryResolveFromTauri();
  if (fromTauri !== null) {
    return fromTauri;
  }

  const fromQuery = tryResolveFromUrlQuery();
  if (fromQuery !== null) {
    return fromQuery;
  }

  const fromLocalConfig = await tryResolveFromLocalUiConfig();
  if (fromLocalConfig !== null) {
    return fromLocalConfig;
  }

  if (typeof window !== 'undefined') {
    const sessionToken = safeReadStorage(window.sessionStorage, SESSION_TOKEN_KEY);
    if (sessionToken !== null) {
      const baseUrl = getDefaultBaseUrl();
      return {
        baseUrl,
        wsUrl: deriveWsUrl(baseUrl),
        token: sessionToken,
      };
    }

    const localToken = safeReadStorage(window.localStorage, LOCAL_TOKEN_KEY);
    if (localToken !== null) {
      const storedBase = safeReadStorage(window.localStorage, LOCAL_BASE_URL_KEY);
      const baseUrl = normalizeBaseUrl(storedBase ?? getDefaultBaseUrl());
      return {
        baseUrl,
        wsUrl: deriveWsUrl(baseUrl),
        token: localToken,
      };
    }
  }

  return null;
}

export function saveManualDaemonConnection(baseUrl: string, token: string): DaemonConnectionConfig {
  const normalizedBaseUrl = normalizeBaseUrl(baseUrl);
  const trimmedToken = token.trim();

  if (typeof window !== 'undefined') {
    safeWriteStorage(window.localStorage, LOCAL_BASE_URL_KEY, normalizedBaseUrl);
    safeWriteStorage(window.localStorage, LOCAL_TOKEN_KEY, trimmedToken);
  }

  return {
    baseUrl: normalizedBaseUrl,
    wsUrl: deriveWsUrl(normalizedBaseUrl),
    token: trimmedToken,
  };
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
