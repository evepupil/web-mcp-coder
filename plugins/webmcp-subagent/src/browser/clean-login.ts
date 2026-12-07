import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { WmcError } from '@wmc/shared';

export interface CleanLoginLaunchOptions {
  readonly executablePath: string;
  readonly profileDir: string;
  readonly startUrl: string;
}

export interface CleanLoginLaunchResult {
  readonly pid: number | null;
  readonly profileDir: string;
  readonly startUrl: string;
}

/**
 * 以零自动化标记的原生浏览器子进程打开登录页，绕过 Google 登录风控并在关闭后将登录态持久化至 profileDir。
 */
export async function launchCleanLoginBrowser(
  options: CleanLoginLaunchOptions,
): Promise<CleanLoginLaunchResult> {
  const executablePath = options.executablePath.trim();
  const profileDir = options.profileDir.trim();
  const startUrl = options.startUrl.trim();

  if (executablePath.length === 0) {
    throw new WmcError('INVALID_ARGUMENT', '浏览器可执行文件路径不能为空。');
  }
  if (profileDir.length === 0) {
    throw new WmcError('INVALID_ARGUMENT', '浏览器用户数据目录不能为空。');
  }
  if (startUrl.length === 0) {
    throw new WmcError('INVALID_ARGUMENT', '登录起始地址不能为空。');
  }

  await mkdir(profileDir, { recursive: true });

  // 严禁挂载任何 WebDriver、远程调试或自动化标记参数，保持与手动打开浏览器完全一致
  const args = [
    `--user-data-dir=${profileDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    startUrl,
  ];

  return await new Promise<CleanLoginLaunchResult>((resolve, reject) => {
    const child = spawn(executablePath, args, {
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
    });

    let settled = false;

    child.once('error', (error: Error) => {
      if (settled) {
        return;
      }
      settled = true;
      reject(
        new WmcError('SUBAGENT_ERROR', `启动原生登录浏览器失败: ${error.message}`, {
          cause: error,
          details: { executablePath, profileDir },
        }),
      );
    });

    child.once('spawn', () => {
      if (settled) {
        return;
      }
      settled = true;
      child.unref();
      resolve({
        pid: child.pid ?? null,
        profileDir,
        startUrl,
      });
    });
  });
}
