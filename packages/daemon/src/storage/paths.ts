import { mkdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  APP_DIR_NAME,
  CONFIG_FILE_NAME,
  DAEMON_INFO_FILE_NAME,
  DAEMON_TOKEN_FILE_NAME,
  ENV_WMC_HOME,
  SQLITE_FILE_NAME,
} from '@wmc/shared';

export interface WmcPaths {
  homeDir: string;
  configFile: string;
  sqliteFile: string;
  daemonInfoFile: string;
  daemonTokenFile: string;
  binDir: string;
  profilesDir: string;
}

export function resolveWmcPaths(overrideHomeDir?: string): WmcPaths {
  const rawOverride = overrideHomeDir?.trim();
  const rawEnv = process.env[ENV_WMC_HOME]?.trim();
  const homeDir = rawOverride
    ? resolve(rawOverride)
    : rawEnv
      ? resolve(rawEnv)
      : join(homedir(), APP_DIR_NAME);

  return {
    homeDir,
    configFile: join(homeDir, CONFIG_FILE_NAME),
    sqliteFile: join(homeDir, SQLITE_FILE_NAME),
    daemonInfoFile: join(homeDir, DAEMON_INFO_FILE_NAME),
    daemonTokenFile: join(homeDir, DAEMON_TOKEN_FILE_NAME),
    binDir: join(homeDir, 'bin'),
    profilesDir: join(homeDir, 'profiles'),
  };
}

export async function ensureWmcDirectories(paths: WmcPaths): Promise<void> {
  // 数据目录默认限制为仅当前用户可访问（POSIX 生效，Windows 忽略 mode）
  await mkdir(paths.homeDir, { recursive: true, mode: 0o700 });
  await mkdir(paths.binDir, { recursive: true });
  await mkdir(paths.profilesDir, { recursive: true });
}
