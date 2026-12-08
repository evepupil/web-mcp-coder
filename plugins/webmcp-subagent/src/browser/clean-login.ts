import { execFile, spawn } from 'node:child_process';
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
 * Windows 后台守护进程通常以隐藏窗口（SW_HIDE）运行；直接 spawn GUI 浏览器会继承隐藏标记导致窗口不可见。
 * 通过 PowerShell Start-Process -WindowStyle Normal（底层 ShellExecuteEx SW_SHOWNORMAL）并经环境变量传参，
 * 既保证弹出前台可见浏览器窗口，又完全规避命令行引号转义与注入风险。
 */
async function launchVisibleBrowserOnWindows(
  executablePath: string,
  args: readonly string[],
): Promise<number | null> {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    WMC_LOGIN_BROWSER_EXE: executablePath,
    WMC_LOGIN_BROWSER_ARGS_JSON: JSON.stringify(args),
  };

  const script = [
    '$exe = $env:WMC_LOGIN_BROWSER_EXE',
    '$argList = [string[]](ConvertFrom-Json -InputObject $env:WMC_LOGIN_BROWSER_ARGS_JSON)',
    '$proc = Start-Process -FilePath $exe -ArgumentList $argList -WindowStyle Normal -PassThru',
    'if ($null -ne $proc) { Write-Output $proc.Id }',
  ].join('; ');

  return await new Promise<number | null>((resolve, reject) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', script],
      { env, timeout: 15_000, windowsHide: true },
      (error, stdout, stderr) => {
        if (error !== null) {
          const detail = stderr.trim() || error.message;
          reject(
            new WmcError('SUBAGENT_ERROR', `启动原生登录浏览器失败: ${detail}`, {
              cause: error,
              details: { executablePath },
            }),
          );
          return;
        }
        const trimmed = stdout.trim();
        const parsedPid = /^\d+$/.test(trimmed) ? Number.parseInt(trimmed, 10) : null;
        resolve(parsedPid);
      },
    );
  });
}

async function launchDetachedBrowserPosix(
  executablePath: string,
  args: readonly string[],
): Promise<number | null> {
  return await new Promise<number | null>((resolve, reject) => {
    const child = spawn(executablePath, [...args], {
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
          details: { executablePath },
        }),
      );
    });

    child.once('spawn', () => {
      if (settled) {
        return;
      }
      settled = true;
      child.unref();
      resolve(child.pid ?? null);
    });
  });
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
    '--new-window',
    startUrl,
  ];

  const pid =
    process.platform === 'win32'
      ? await launchVisibleBrowserOnWindows(executablePath, args)
      : await launchDetachedBrowserPosix(executablePath, args);

  return {
    pid,
    profileDir,
    startUrl,
  };
}
