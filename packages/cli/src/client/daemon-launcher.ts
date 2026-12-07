import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  APP_DIR_NAME,
  DAEMON_INFO_FILE_NAME,
  DAEMON_TOKEN_FILE_NAME,
  DEFAULT_BIND_HOST,
  DEFAULT_INTERNAL_PORT,
  type DaemonRuntimeInfo,
  DaemonRuntimeInfoSchema,
  ENV_WMC_HOME,
  WmcError,
} from '@wmc/shared';

const HEALTH_TIMEOUT_MS = 1_500;
const DEFAULT_POLL_INTERVAL_MS = 150;
const DEFAULT_START_TIMEOUT_MS = 6_000;
const INTERNAL_WS_PATH = '/ws';

export interface CliWmcPaths {
  readonly homeDir: string;
  readonly daemonInfoFile: string;
  readonly daemonTokenFile: string;
}

export interface DaemonConnectionInfo {
  readonly baseUrl: string;
  readonly wsUrl: string;
  readonly token: string;
  readonly info: DaemonRuntimeInfo;
}

export interface EnsureDaemonOptions {
  readonly autoStart?: boolean | undefined;
  readonly homeDir?: string | undefined;
  readonly pollIntervalMs?: number | undefined;
  readonly startTimeoutMs?: number | undefined;
}

function isEnoentError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'ENOENT'
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolveTimer) => {
    setTimeout(resolveTimer, ms);
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function extractDaemonRuntimeInfo(payload: unknown): DaemonRuntimeInfo | null {
  const direct = DaemonRuntimeInfoSchema.safeParse(payload);
  if (direct.success) {
    return direct.data;
  }
  if (!isRecord(payload)) {
    return null;
  }
  for (const key of ['daemon', 'info', 'runtime', 'data'] as const) {
    const nested = DaemonRuntimeInfoSchema.safeParse(payload[key]);
    if (nested.success) {
      return nested.data;
    }
  }
  return null;
}

export function resolveCliWmcPaths(overrideHomeDir?: string): CliWmcPaths {
  const rawOverride = overrideHomeDir?.trim();
  const rawEnv = process.env[ENV_WMC_HOME]?.trim();
  const homeDir = rawOverride
    ? resolve(rawOverride)
    : rawEnv
      ? resolve(rawEnv)
      : join(homedir(), APP_DIR_NAME);

  return {
    homeDir,
    daemonInfoFile: join(homeDir, DAEMON_INFO_FILE_NAME),
    daemonTokenFile: join(homeDir, DAEMON_TOKEN_FILE_NAME),
  };
}

export async function readDaemonInfoFile(infoFile: string): Promise<DaemonRuntimeInfo | null> {
  let raw: string;
  try {
    raw = await readFile(infoFile, 'utf8');
  } catch (error: unknown) {
    if (isEnoentError(error)) {
      return null;
    }
    throw error;
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(raw);
  } catch {
    return null;
  }

  const parsed = DaemonRuntimeInfoSchema.safeParse(parsedJson);
  return parsed.success ? parsed.data : null;
}

export async function readDaemonTokenFile(tokenFile: string): Promise<string | null> {
  try {
    const token = (await readFile(tokenFile, 'utf8')).trim();
    return token.length > 0 ? token : null;
  } catch (error: unknown) {
    if (isEnoentError(error)) {
      return null;
    }
    throw error;
  }
}

export function buildDaemonConnectionInfo(
  info: DaemonRuntimeInfo,
  token: string,
): DaemonConnectionInfo {
  const baseUrl = `http://${DEFAULT_BIND_HOST}:${info.internalPort}`;
  const wsUrl = `ws://${DEFAULT_BIND_HOST}:${info.internalPort}${INTERNAL_WS_PATH}`;
  return { baseUrl, wsUrl, token, info };
}

export async function checkDaemonHealth(
  port: number,
  token?: string,
): Promise<DaemonRuntimeInfo | null> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
  };
  if (token !== undefined && token.length > 0) {
    headers['X-Wmc-Token'] = token;
  }

  try {
    const response = await fetch(`http://${DEFAULT_BIND_HOST}:${port}/api/health`, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
    });
    if (!response.ok) {
      return null;
    }
    const payload: unknown = await response.json();
    return extractDaemonRuntimeInfo(payload);
  } catch {
    return null;
  }
}

/**
 * 探测当前数据目录对应的守护进程是否已在运行且可正常响应健康检查。
 */
export async function probeRunningDaemon(homeDir?: string): Promise<DaemonConnectionInfo | null> {
  const paths = resolveCliWmcPaths(homeDir);
  const [fileInfo, token] = await Promise.all([
    readDaemonInfoFile(paths.daemonInfoFile),
    readDaemonTokenFile(paths.daemonTokenFile),
  ]);

  if (token === null) {
    return null;
  }

  const targetPort = fileInfo?.internalPort ?? DEFAULT_INTERNAL_PORT;
  const healthyInfo = await checkDaemonHealth(targetPort, token);
  if (healthyInfo === null) {
    return null;
  }
  return buildDaemonConnectionInfo(healthyInfo, token);
}

/**
 * 通过 ESM 解析定位 @wmc/daemon 包内的后台入口 dist/bin.js。
 */
export function resolveDaemonBinPath(): string {
  const resolvedUrl = import.meta.resolve('@wmc/daemon');
  const indexPath = fileURLToPath(resolvedUrl);
  return join(dirname(indexPath), 'bin.js');
}

function spawnDetachedDaemon(homeDir?: string): void {
  const binPath = resolveDaemonBinPath();
  const env: NodeJS.ProcessEnv = { ...process.env };
  if (homeDir !== undefined && homeDir.trim().length > 0) {
    env[ENV_WMC_HOME] = resolve(homeDir.trim());
  }

  const child = spawn(process.execPath, [binPath], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    env,
  });
  child.unref();
}

/**
 * 确保本地守护进程已就绪并返回控制面连接信息；若未启动且允许自拉起，则以脱离终端方式后台启动并轮询探活。
 */
export async function ensureDaemonRunning(
  options?: EnsureDaemonOptions,
): Promise<DaemonConnectionInfo> {
  const existing = await probeRunningDaemon(options?.homeDir);
  if (existing !== null) {
    return existing;
  }

  if (options?.autoStart === false) {
    throw new WmcError('INTERNAL_ERROR', '后台守护进程未运行，请先执行 wmc daemon start');
  }

  try {
    spawnDetachedDaemon(options?.homeDir);
  } catch (error: unknown) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new WmcError('INTERNAL_ERROR', `拉起后台守护进程失败: ${reason}`, { cause: error });
  }

  const pollIntervalMs = options?.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const startTimeoutMs = options?.startTimeoutMs ?? DEFAULT_START_TIMEOUT_MS;
  const deadline = Date.now() + startTimeoutMs;

  while (Date.now() < deadline) {
    await sleep(pollIntervalMs);
    const ready = await probeRunningDaemon(options?.homeDir);
    if (ready !== null) {
      return ready;
    }
  }

  throw new WmcError(
    'INTERNAL_ERROR',
    `后台守护进程启动超时（${Math.round(startTimeoutMs / 1000)} 秒内未就绪），请检查端口占用或配置`,
  );
}
