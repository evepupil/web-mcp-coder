import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

export type TunnelProcessLineListener = (line: string) => void;
export type TunnelProcessExitListener = (
  code: number | null,
  signal: NodeJS.Signals | null,
) => void;
export type TunnelProcessErrorListener = (error: Error) => void;

/**
 * 抽象的隧道子进程句柄，方便业务托管层与具体操作系统进程创建解耦。
 */
export interface TunnelProcessHandle {
  readonly pid?: number | undefined;
  onStdoutLine(listener: TunnelProcessLineListener): void;
  onStderrLine(listener: TunnelProcessLineListener): void;
  onExit(listener: TunnelProcessExitListener): void;
  onError(listener: TunnelProcessErrorListener): void;
  kill(signal?: NodeJS.Signals): void;
}

export type TunnelProcessSpawner = (
  command: string,
  args: readonly string[],
) => TunnelProcessHandle;

export const spawnNodeTunnelProcess: TunnelProcessSpawner = (command, args) => {
  const child = spawn(command, [...args], {
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  const stdoutReader =
    child.stdout !== null
      ? createInterface({ input: child.stdout, crlfDelay: Number.POSITIVE_INFINITY })
      : null;
  const stderrReader =
    child.stderr !== null
      ? createInterface({ input: child.stderr, crlfDelay: Number.POSITIVE_INFINITY })
      : null;

  const closeReaders = (): void => {
    stdoutReader?.close();
    stderrReader?.close();
  };

  // 使用 close 事件确保 stdout/stderr 末尾错误日志行在退出回调之前完成派发
  child.once('close', () => {
    closeReaders();
  });
  child.once('error', () => {
    if (child.pid === undefined) {
      closeReaders();
    }
  });

  return {
    get pid(): number | undefined {
      return child.pid;
    },
    onStdoutLine(listener: TunnelProcessLineListener): void {
      stdoutReader?.on('line', listener);
    },
    onStderrLine(listener: TunnelProcessLineListener): void {
      stderrReader?.on('line', listener);
    },
    onExit(listener: TunnelProcessExitListener): void {
      child.once('close', (code, signal) => {
        listener(code, signal);
      });
    },
    onError(listener: TunnelProcessErrorListener): void {
      child.on('error', listener);
    },
    kill(signal?: NodeJS.Signals): void {
      try {
        if (!child.killed && child.exitCode === null) {
          if (signal !== undefined) {
            child.kill(signal);
          } else {
            child.kill();
          }
        }
      } catch {
        // 进程可能已在竞态中退出，忽略重复终止异常
      }
    },
  };
};
