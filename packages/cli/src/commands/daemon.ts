import type { Command } from 'commander';
import {
  DaemonApiClient,
  checkDaemonHealth,
  ensureDaemonRunning,
  probeRunningDaemon,
} from '../client/index.js';
import { formatKeyValue, printJsonOrText } from '../formatters/output.js';
import { isJsonOutput } from './context.js';

const STOP_WAIT_INTERVAL_MS = 120;
const STOP_WAIT_TIMEOUT_MS = 3_000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolveTimer) => {
    setTimeout(resolveTimer, ms);
  });
}

async function waitForDaemonExit(port: number, token: string): Promise<boolean> {
  const deadline = Date.now() + STOP_WAIT_TIMEOUT_MS;
  while (Date.now() < deadline) {
    await sleep(STOP_WAIT_INTERVAL_MS);
    const alive = await checkDaemonHealth(port, token);
    if (alive === null) {
      return true;
    }
  }
  return false;
}

export function registerDaemonCommand(program: Command): void {
  const daemon = program.command('daemon').description('管理本地后台守护进程');

  daemon
    .command('status')
    .description('查看本地守护进程运行状态')
    .action(async (_options: unknown, command: Command) => {
      const asJson = isJsonOutput(command);
      const running = await probeRunningDaemon();

      if (running === null) {
        printJsonOrText({ running: false }, asJson, () => formatKeyValue([['状态', '未运行']]));
        return;
      }

      const payload = {
        running: true,
        ...running.info,
        baseUrl: running.baseUrl,
        wsUrl: running.wsUrl,
      };
      printJsonOrText(payload, asJson, () =>
        formatKeyValue([
          ['状态', '运行中'],
          ['PID', String(running.info.pid)],
          ['内部控制地址', running.baseUrl],
          ['公网编程端口', String(running.info.publicPort)],
          ['版本', running.info.version],
          ['启动时间', running.info.startedAt],
        ]),
      );
    });

  daemon
    .command('start')
    .description('启动后台守护进程（若已运行则直接返回状态）')
    .action(async (_options: unknown, command: Command) => {
      const asJson = isJsonOutput(command);
      const alreadyRunning = (await probeRunningDaemon()) !== null;
      const connection = await ensureDaemonRunning({ autoStart: true });

      const payload = {
        running: true,
        alreadyRunning,
        ...connection.info,
        baseUrl: connection.baseUrl,
        wsUrl: connection.wsUrl,
      };
      printJsonOrText(payload, asJson, () =>
        formatKeyValue([
          ['状态', alreadyRunning ? '已在运行' : '已启动'],
          ['PID', String(connection.info.pid)],
          ['内部控制地址', connection.baseUrl],
          ['公网编程端口', String(connection.info.publicPort)],
          ['版本', connection.info.version],
          ['启动时间', connection.info.startedAt],
        ]),
      );
    });

  daemon
    .command('stop')
    .description('优雅停止后台守护进程')
    .action(async (_options: unknown, command: Command) => {
      const asJson = isJsonOutput(command);
      const running = await probeRunningDaemon();

      if (running === null) {
        printJsonOrText(
          { stopped: true, alreadyStopped: true },
          asJson,
          () => '后台守护进程未运行',
        );
        return;
      }

      const client = new DaemonApiClient(running);
      await client.shutdownDaemon();
      const exited = await waitForDaemonExit(running.info.internalPort, running.token);

      const payload = {
        stopped: exited,
        alreadyStopped: false,
        pid: running.info.pid,
      };
      printJsonOrText(payload, asJson, () =>
        exited
          ? `已停止后台守护进程 (PID ${running.info.pid})`
          : `已发送停机信号 (PID ${running.info.pid})，进程正在退出`,
      );
    });
}
