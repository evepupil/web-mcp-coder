import { Server as HttpServer, type IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import type { ServerType } from '@hono/node-server';
import { type DaemonWsEvent, WmcError } from '@wmc/shared';
import { WebSocket, WebSocketServer } from 'ws';
import { timingSafeEqualString } from '../auth/index.js';
import type { DaemonEventBus } from '../storage/index.js';
import { isAllowedLocalOrigin } from './routes/helpers.js';

const DEFAULT_WS_PATH = '/ws';
const DEFAULT_HEARTBEAT_INTERVAL_MS = 25_000;
const BEARER_HEADER_REGEX = /^Bearer\s+(\S+)$/i;

export interface DaemonWsHubOptions {
  readonly daemonToken: string;
  readonly eventBus: DaemonEventBus;
  readonly path?: string | undefined;
  readonly heartbeatIntervalMs?: number | undefined;
}

function readSingleHeader(header: string | string[] | undefined): string | null {
  if (typeof header === 'string') {
    const trimmed = header.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (Array.isArray(header) && header.length > 0) {
    const first = header[0]?.trim();
    return first !== undefined && first.length > 0 ? first : null;
  }
  return null;
}

function extractUpgradeToken(req: IncomingMessage, url: URL): string | null {
  const queryToken = url.searchParams.get('token')?.trim();
  if (queryToken !== undefined && queryToken.length > 0) {
    return queryToken;
  }

  const headerToken = readSingleHeader(req.headers['x-wmc-token']);
  if (headerToken !== null) {
    return headerToken;
  }

  const authHeader = readSingleHeader(req.headers.authorization);
  if (authHeader !== null) {
    const match = BEARER_HEADER_REGEX.exec(authHeader);
    const bearer = match?.[1];
    if (bearer !== undefined && bearer.length > 0) {
      return bearer;
    }
  }

  return null;
}

function rejectUpgrade(socket: Duplex, statusLine: string, body: string): void {
  if (socket.destroyed) {
    return;
  }
  const lines = [
    `HTTP/1.1 ${statusLine}`,
    'Content-Type: text/plain; charset=utf-8',
    'Connection: close',
    `Content-Length: ${Buffer.byteLength(body, 'utf8')}`,
    '',
    body,
  ];
  socket.write(lines.join('\r\n'));
  socket.destroy();
}

/**
 * 内部控制端口 WebSocket 实时事件中心：
 * 在 HTTP Upgrade 握手阶段使用常量时间比对校验本机 daemon.token，并向所有已授权客户端广播 DaemonEventBus 事件与周期心跳。
 */
export class DaemonWsHub {
  private readonly daemonToken: string;
  private readonly eventBus: DaemonEventBus;
  private readonly path: string;
  private readonly heartbeatIntervalMs: number;
  private readonly wss: WebSocketServer;
  private readonly aliveClients = new WeakMap<WebSocket, boolean>();

  private attachedServer: HttpServer | null = null;
  private unsubscribeBus: (() => void) | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private closed = false;

  private readonly handleUpgradeBound = (
    req: IncomingMessage,
    socket: Duplex,
    head: Buffer,
  ): void => {
    this.handleUpgrade(req, socket, head);
  };

  public constructor(options: DaemonWsHubOptions) {
    this.daemonToken = options.daemonToken;
    this.eventBus = options.eventBus;
    this.path = options.path ?? DEFAULT_WS_PATH;
    this.heartbeatIntervalMs = options.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS;
    this.wss = new WebSocketServer({ noServer: true });
  }

  public get clientCount(): number {
    return this.wss.clients.size;
  }

  public attach(server: ServerType): void {
    if (this.closed) {
      throw new WmcError('INTERNAL_ERROR', 'DaemonWsHub 已关闭，无法重新挂载');
    }
    if (!(server instanceof HttpServer)) {
      throw new WmcError('INTERNAL_ERROR', 'DaemonWsHub 仅支持挂载到 Node HTTP/1.1 服务实例');
    }
    if (this.attachedServer !== null) {
      return;
    }

    this.attachedServer = server;
    server.on('upgrade', this.handleUpgradeBound);
    this.unsubscribeBus = this.eventBus.subscribe((event) => {
      this.broadcast(event);
    });
    this.startHeartbeat();
  }

  public broadcast(event: DaemonWsEvent): void {
    if (this.closed || this.wss.clients.size === 0) {
      return;
    }

    const payload = JSON.stringify(event);
    for (const client of this.wss.clients) {
      if (client.readyState !== WebSocket.OPEN) {
        continue;
      }
      client.send(payload, (error) => {
        if (error !== undefined) {
          client.terminate();
        }
      });
    }
  }

  public async close(): Promise<void> {
    if (this.closed) {
      return;
    }
    this.closed = true;

    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }

    if (this.unsubscribeBus !== null) {
      this.unsubscribeBus();
      this.unsubscribeBus = null;
    }

    if (this.attachedServer !== null) {
      this.attachedServer.off('upgrade', this.handleUpgradeBound);
      this.attachedServer = null;
    }

    for (const client of this.wss.clients) {
      try {
        client.terminate();
      } catch {
        // 忽略已经断连的客户端关闭异常
      }
    }

    await new Promise<void>((resolve) => {
      this.wss.close(() => resolve());
    });
  }

  private handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    if (this.closed) {
      rejectUpgrade(socket, '503 Service Unavailable', 'Daemon shutting down');
      return;
    }

    let parsedUrl: URL;
    try {
      parsedUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
    } catch {
      rejectUpgrade(socket, '400 Bad Request', 'Invalid request URL');
      return;
    }

    if (parsedUrl.pathname !== this.path) {
      rejectUpgrade(socket, '404 Not Found', 'WebSocket endpoint not found');
      return;
    }

    const origin = readSingleHeader(req.headers.origin);
    if (origin !== null && !isAllowedLocalOrigin(origin)) {
      rejectUpgrade(socket, '403 Forbidden', 'Origin not allowed');
      return;
    }

    const candidateToken = extractUpgradeToken(req, parsedUrl);
    if (
      candidateToken === null ||
      this.daemonToken.length === 0 ||
      !timingSafeEqualString(candidateToken, this.daemonToken)
    ) {
      rejectUpgrade(socket, '401 Unauthorized', 'Unauthorized');
      return;
    }

    this.wss.handleUpgrade(req, socket, head, (ws) => {
      this.registerClient(ws);
    });
  }

  private registerClient(ws: WebSocket): void {
    this.aliveClients.set(ws, true);

    ws.on('pong', () => {
      this.aliveClients.set(ws, true);
    });

    ws.on('message', () => {
      this.aliveClients.set(ws, true);
    });

    ws.on('error', () => {
      try {
        ws.terminate();
      } catch {
        // 忽略客户端异常关闭时的二次错误
      }
    });
  }

  private startHeartbeat(): void {
    this.heartbeatTimer = setInterval(() => {
      if (this.closed || this.wss.clients.size === 0) {
        return;
      }

      const heartbeatPayload = JSON.stringify({
        type: 'heartbeat',
        timestamp: new Date().toISOString(),
      } satisfies DaemonWsEvent);

      for (const client of this.wss.clients) {
        if (client.readyState !== WebSocket.OPEN) {
          client.terminate();
          continue;
        }

        if (this.aliveClients.get(client) === false) {
          client.terminate();
          continue;
        }

        this.aliveClients.set(client, false);
        try {
          client.ping();
        } catch {
          client.terminate();
          continue;
        }

        client.send(heartbeatPayload, (error) => {
          if (error !== undefined) {
            client.terminate();
          }
        });
      }
    }, this.heartbeatIntervalMs);

    this.heartbeatTimer.unref?.();
  }
}
