#!/usr/bin/env node
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createWebMcpSubagentPlugin } from '@wmc/plugin-webmcp-subagent';
import { DEFAULT_BIND_HOST } from '@wmc/shared';
import { type DaemonStartOptions, startDaemon } from './runtime/index.js';

function parseOptionalEnvPort(envName: string): number | undefined {
  const raw = process.env[envName]?.trim();
  if (raw === undefined || raw.length === 0) {
    return undefined;
  }
  if (!/^\d+$/.test(raw)) {
    throw new Error(`环境变量 ${envName} 必须是有效端口号: ${raw}`);
  }
  const parsed = Number.parseInt(raw, 10);
  if (parsed < 0 || parsed > 65535) {
    throw new Error(`环境变量 ${envName} 超出合法端口范围 (0-65535): ${raw}`);
  }
  return parsed;
}

function resolveDefaultWebUiDistDir(): string | undefined {
  const explicit = process.env.WMC_WEB_UI_DIST_DIR?.trim();
  if (explicit !== undefined && explicit.length > 0) {
    return explicit;
  }
  // 自动探测同仓打包好的 packages/web-ui/dist，启动守护进程即可直接打开工作台界面
  const currentDir = dirname(fileURLToPath(import.meta.url));
  const candidate = resolve(currentDir, '..', '..', 'web-ui', 'dist');
  if (existsSync(resolve(candidate, 'index.html'))) {
    return candidate;
  }
  return undefined;
}

async function main(): Promise<void> {
  const webUiDistDir = resolveDefaultWebUiDistDir();
  const exposeLocalUiBootstrap =
    process.env.WMC_LOCAL_UI_BOOTSTRAP !== undefined
      ? process.env.WMC_LOCAL_UI_BOOTSTRAP === '1'
      : webUiDistDir !== undefined;

  const options: DaemonStartOptions = {
    internalPort: parseOptionalEnvPort('WMC_INTERNAL_PORT'),
    publicPort: parseOptionalEnvPort('WMC_PUBLIC_PORT'),
    webUiDistDir,
    exposeLocalUiBootstrap,
    plugins: [createWebMcpSubagentPlugin()],
  };

  const daemon = await startDaemon(options);
  const { pid, internalPort, publicPort, version } = daemon.runtimeInfo;

  const internalUrl = `http://${DEFAULT_BIND_HOST}:${internalPort}`;
  const publicUrl = `http://${DEFAULT_BIND_HOST}:${publicPort}`;
  process.stderr.write(
    `[wmc-daemon] v${version} ready (pid=${pid}) internal=${internalUrl} public=${publicUrl}\n`,
  );

  let exiting = false;
  const handleSignal = (signal: NodeJS.Signals): void => {
    if (exiting) {
      return;
    }
    exiting = true;
    process.stderr.write(`[wmc-daemon] received ${signal}, shutting down...\n`);
    void daemon
      .stop()
      .then(() => {
        process.exit(0);
      })
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        process.stderr.write(`[wmc-daemon] shutdown error: ${message}\n`);
        process.exit(1);
      });
  };

  process.on('SIGINT', () => handleSignal('SIGINT'));
  process.on('SIGTERM', () => handleSignal('SIGTERM'));
}

void main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`[wmc-daemon] failed to start: ${message}\n`);
  process.exitCode = 1;
});
