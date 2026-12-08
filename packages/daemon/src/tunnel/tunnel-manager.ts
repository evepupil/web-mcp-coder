import {
  type TunnelMode,
  type TunnelProtocol,
  type TunnelRuntimeStatus,
  WmcError,
} from '@wmc/shared';
import type { ConfigStore, DaemonEventBus } from '../storage/index.js';
import { type CloudflaredBinaryInfo, locateCloudflared } from './binary-locator.js';
import {
  type TunnelAccessEndpoints,
  buildTunnelAccessEndpoints,
  buildTunnelArgs,
  formatUnexpectedExitReason,
} from './endpoints.js';
import {
  detectTunnelConnectionReady,
  extractQuickTunnelUrl,
  extractTunnelError,
  extractTunnelStartupWarning,
  normalizePublicBaseUrl,
} from './output-parser.js';
import {
  type TunnelProcessHandle,
  type TunnelProcessSpawner,
  spawnNodeTunnelProcess,
} from './process-spawner.js';
import { BackoffReconnectController, DEFAULT_RECONNECT_DELAYS_MS } from './reconnect-controller.js';

export const CLOUDFLARED_MISSING_MESSAGE =
  '未检测到 cloudflared，请安装并加入 PATH 或放入 ~/.web-mcp-coder/bin/';

const NAMED_TOKEN_MISSING_MESSAGE = '固定域名模式缺少 Tunnel Token，请先配置 tunnel.namedToken';
const FORCE_KILL_TIMEOUT_MS = 3_000;

export { DEFAULT_RECONNECT_DELAYS_MS };

export interface TunnelManagerOptions {
  readonly configStore: ConfigStore;
  readonly eventBus: DaemonEventBus;
  readonly binDir: string;
  readonly spawner?: TunnelProcessSpawner | undefined;
  readonly locateBinary?: ((binDir: string) => Promise<CloudflaredBinaryInfo | null>) | undefined;
  readonly reconnectDelaysMs?: readonly number[] | undefined;
}

interface LaunchContext {
  readonly mode: TunnelMode;
  readonly protocol: TunnelProtocol;
  readonly binaryPath: string;
  readonly publicPort: number;
  readonly namedToken: string;
}

export class TunnelManager {
  private readonly configStore: ConfigStore;
  private readonly eventBus: DaemonEventBus;
  private readonly binDir: string;
  private readonly spawner: TunnelProcessSpawner;
  private readonly locateBinary: (binDir: string) => Promise<CloudflaredBinaryInfo | null>;
  private readonly reconnect: BackoffReconnectController;

  private status: TunnelRuntimeStatus;
  private activeProcess: TunnelProcessHandle | null = null;
  private pendingStart: Promise<TunnelRuntimeStatus> | null = null;
  private stopRequested = false;
  // 每次启停递增代数，隔离旧子进程延迟回调对当前运行态的干扰
  private generation = 0;

  public constructor(options: TunnelManagerOptions) {
    this.configStore = options.configStore;
    this.eventBus = options.eventBus;
    this.binDir = options.binDir;
    this.spawner = options.spawner ?? spawnNodeTunnelProcess;
    this.locateBinary = options.locateBinary ?? locateCloudflared;
    this.reconnect = new BackoffReconnectController(
      options.reconnectDelaysMs ?? DEFAULT_RECONNECT_DELAYS_MS,
    );

    this.status = {
      state: 'stopped',
      mode: this.readConfiguredMode(),
      publicUrl: null,
      startedAt: null,
      lastError: null,
      cloudflaredPath: null,
      cloudflaredVersion: null,
    };
  }

  public getStatus(): TunnelRuntimeStatus {
    return { ...this.status };
  }

  public getPublicUrl(): string | null {
    return this.status.publicUrl;
  }

  public async detectBinary(): Promise<CloudflaredBinaryInfo | null> {
    const info = await this.locateBinary(this.binDir);
    const nextPath = info?.path ?? null;
    const nextVersion = info?.version ?? null;
    const changed =
      this.status.cloudflaredPath !== nextPath || this.status.cloudflaredVersion !== nextVersion;

    this.status = {
      ...this.status,
      cloudflaredPath: nextPath,
      cloudflaredVersion: nextVersion,
    };
    if (changed) {
      this.emitStatus();
    }
    return info;
  }

  public start(overrideMode?: TunnelMode): Promise<TunnelRuntimeStatus> {
    if (this.status.state === 'starting' || this.status.state === 'running') {
      return Promise.resolve(this.getStatus());
    }
    if (this.pendingStart !== null) {
      return this.pendingStart;
    }

    const task = this.performStart(overrideMode).finally(() => {
      this.pendingStart = null;
    });
    this.pendingStart = task;
    return task;
  }

  public async stop(): Promise<TunnelRuntimeStatus> {
    this.stopRequested = true;
    this.generation += 1;
    this.reconnect.reset();

    const proc = this.activeProcess;
    this.activeProcess = null;
    if (proc !== null) {
      proc.kill('SIGTERM');
      if (proc.pid !== undefined) {
        const forceKillTimer = setTimeout(() => {
          proc.kill('SIGKILL');
        }, FORCE_KILL_TIMEOUT_MS);
        forceKillTimer.unref?.();
        proc.onExit(() => {
          clearTimeout(forceKillTimer);
        });
      }
    }

    this.updateStatus({ state: 'stopped', publicUrl: null, startedAt: null, lastError: null });
    return this.getStatus();
  }

  public getAccessEndpoints(): TunnelAccessEndpoints {
    const config = this.configStore.get();
    return buildTunnelAccessEndpoints({
      publicUrl: this.status.publicUrl,
      publicPort: config.publicPort,
      publicAuth: config.publicAuth,
    });
  }

  private async performStart(overrideMode?: TunnelMode): Promise<TunnelRuntimeStatus> {
    this.stopRequested = false;
    this.reconnect.reset();
    const generation = ++this.generation;
    const mode: TunnelMode = overrideMode ?? this.configStore.get().tunnel.mode;

    const launch = await this.resolveLaunchContext(generation, mode);
    if (launch === null) {
      return this.getStatus();
    }
    this.spawnAndWatch(generation, launch);
    return this.getStatus();
  }

  private async resolveLaunchContext(
    generation: number,
    mode: TunnelMode,
  ): Promise<LaunchContext | null> {
    const binary = await this.detectBinary();
    if (this.stopRequested || generation !== this.generation) {
      return null;
    }
    if (binary === null) {
      this.transitionToError(mode, CLOUDFLARED_MISSING_MESSAGE);
      throw new WmcError('TUNNEL_ERROR', CLOUDFLARED_MISSING_MESSAGE);
    }

    const config = this.configStore.get();
    const namedToken = config.tunnel.namedToken.trim();
    if (mode === 'named' && namedToken.length === 0) {
      this.transitionToError(mode, NAMED_TOKEN_MISSING_MESSAGE);
      throw new WmcError('TUNNEL_ERROR', NAMED_TOKEN_MISSING_MESSAGE);
    }

    return {
      mode,
      protocol: config.tunnel.protocol,
      binaryPath: binary.path,
      publicPort: config.publicPort,
      namedToken,
    };
  }

  private spawnAndWatch(generation: number, launch: LaunchContext): void {
    const args = buildTunnelArgs(
      launch.mode,
      launch.publicPort,
      launch.namedToken,
      launch.protocol,
    );
    this.updateStatus({
      state: 'starting',
      mode: launch.mode,
      publicUrl: null,
      startedAt: null,
      lastError: null,
    });

    let proc: TunnelProcessHandle;
    try {
      proc = this.spawner(launch.binaryPath, args);
    } catch (error: unknown) {
      const reason = error instanceof Error ? error.message : String(error);
      this.transitionToError(launch.mode, `启动 cloudflared 失败: ${reason}`);
      throw new WmcError('TUNNEL_ERROR', `启动 cloudflared 失败: ${reason}`, { cause: error });
    }

    this.activeProcess = proc;
    let terminationHandled = false;

    const onLine = (line: string): void => {
      if (!this.stopRequested && generation === this.generation) {
        this.processLogLine(launch.mode, line);
      }
    };

    proc.onStdoutLine(onLine);
    proc.onStderrLine(onLine);

    proc.onError((error) => {
      if (this.stopRequested || generation !== this.generation) {
        return;
      }
      this.updateStatus({ lastError: error.message });
      if (proc.pid === undefined && !terminationHandled) {
        terminationHandled = true;
        this.handleUnexpectedExit(generation, launch.mode, null, null);
      }
    });

    proc.onExit((code, signal) => {
      if (terminationHandled || this.stopRequested || generation !== this.generation) {
        return;
      }
      terminationHandled = true;
      this.handleUnexpectedExit(generation, launch.mode, code, signal);
    });
  }

  private processLogLine(mode: TunnelMode, line: string): void {
    const detectedError = extractTunnelError(line);
    if (detectedError !== null) {
      if (this.status.lastError !== detectedError) {
        this.updateStatus({ lastError: detectedError });
      }
    } else if (this.status.state === 'starting' || this.status.state === 'reconnecting') {
      const startupWarning = extractTunnelStartupWarning(line);
      if (startupWarning !== null && this.status.lastError !== startupWarning) {
        this.updateStatus({ lastError: startupWarning });
      }
    }

    if (mode === 'quick') {
      const quickUrl = extractQuickTunnelUrl(line);
      if (quickUrl !== null) {
        // 先记录分配到的公网地址，待边缘节点完成连接注册后再切换为 running，避免 1033 竞态
        this.updateStatus({ publicUrl: quickUrl });
        return;
      }
      if (detectTunnelConnectionReady(line) && this.status.publicUrl !== null) {
        this.markRunning(this.status.publicUrl);
      }
      return;
    }

    if (detectTunnelConnectionReady(line)) {
      const publicUrl = normalizePublicBaseUrl(this.configStore.get().tunnel.publicHostname);
      this.markRunning(publicUrl);
    }
  }

  private markRunning(publicUrl: string | null): void {
    if (
      this.status.state === 'running' &&
      this.status.publicUrl === publicUrl &&
      this.status.lastError === null
    ) {
      return;
    }

    this.reconnect.reset();
    this.updateStatus({
      state: 'running',
      publicUrl,
      startedAt: this.status.startedAt ?? new Date().toISOString(),
      lastError: null,
    });
  }

  private handleUnexpectedExit(
    generation: number,
    mode: TunnelMode,
    code: number | null,
    signal: NodeJS.Signals | null,
  ): void {
    this.activeProcess = null;
    const reason = this.status.lastError ?? formatUnexpectedExitReason(code, signal);

    // 遇到 429 限流或鉴权/Token 致命错误时停止高频重试，避免加剧 Cloudflare 1015 封禁
    if (/429|1015|invalid.*token|unauthorized/i.test(reason)) {
      const friendlyReason = /429|1015/i.test(reason)
        ? 'trycloudflare.com 临时隧道触发 Cloudflare 限流 (429/1015)，请稍后重试或切换为固定域名 (Token) 模式'
        : reason;
      this.transitionToError(mode, friendlyReason);
      return;
    }

    const delayMs = this.reconnect.schedule(() => {
      void this.executeReconnect(generation, mode);
    });
    if (delayMs === null) {
      this.transitionToError(mode, `${reason}（已达最大重连次数 ${this.reconnect.maxRetries} 次）`);
      return;
    }

    this.updateStatus({
      state: 'reconnecting',
      mode,
      publicUrl: null,
      startedAt: null,
      lastError: reason,
    });
  }

  private async executeReconnect(generation: number, mode: TunnelMode): Promise<void> {
    if (this.stopRequested || generation !== this.generation) {
      return;
    }
    try {
      const launch = await this.resolveLaunchContext(generation, mode);
      if (launch !== null) {
        this.spawnAndWatch(generation, launch);
      }
    } catch {
      // resolveLaunchContext 与 spawnAndWatch 已写入 error 状态并广播事件
    }
  }

  private transitionToError(mode: TunnelMode, message: string): void {
    this.updateStatus({
      state: 'error',
      mode,
      publicUrl: null,
      startedAt: null,
      lastError: message,
    });
  }

  private updateStatus(patch: Partial<TunnelRuntimeStatus>): void {
    this.status = { ...this.status, ...patch };
    this.emitStatus();
  }

  private readConfiguredMode(): TunnelMode {
    try {
      return this.configStore.get().tunnel.mode;
    } catch {
      return 'quick';
    }
  }

  private emitStatus(): void {
    this.eventBus.emit({
      type: 'tunnel_status',
      timestamp: new Date().toISOString(),
      data: this.getStatus(),
    });
  }
}
