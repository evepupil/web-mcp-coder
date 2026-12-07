import { type DaemonWsEvent, DaemonWsEventSchema } from '@wmc/shared';
import { useEffect, useRef, useState } from 'react';
import type { DaemonConnectionConfig } from './types';

const INITIAL_RECONNECT_DELAY_MS = 1_000;
const MAX_RECONNECT_DELAY_MS = 15_000;

function buildAuthenticatedWsUrl(wsUrl: string, token: string): string | null {
  try {
    const url = new URL(wsUrl);
    url.searchParams.set('token', token);
    return url.toString();
  } catch {
    return null;
  }
}

export function useDaemonWs(
  connection: DaemonConnectionConfig | null,
  onEvent: (event: DaemonWsEvent) => void,
): { readonly connected: boolean } {
  const [connected, setConnected] = useState(false);
  const onEventRef = useRef(onEvent);
  onEventRef.current = onEvent;

  const wsUrl = connection?.wsUrl ?? null;
  const token = connection?.token ?? null;

  useEffect(() => {
    if (wsUrl === null || token === null || token.length === 0) {
      setConnected(false);
      return;
    }

    const socketUrl = buildAuthenticatedWsUrl(wsUrl, token);
    if (socketUrl === null) {
      setConnected(false);
      return;
    }

    let disposed = false;
    let socket: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let attempt = 0;

    const scheduleReconnect = (): void => {
      if (disposed || reconnectTimer !== null) {
        return;
      }
      const delay = Math.min(INITIAL_RECONNECT_DELAY_MS * 2 ** attempt, MAX_RECONNECT_DELAY_MS);
      attempt += 1;
      reconnectTimer = window.setTimeout(() => {
        reconnectTimer = null;
        connect();
      }, delay);
    };

    const connect = (): void => {
      if (disposed) {
        return;
      }

      let nextSocket: WebSocket;
      try {
        nextSocket = new WebSocket(socketUrl);
      } catch {
        setConnected(false);
        scheduleReconnect();
        return;
      }

      socket = nextSocket;

      nextSocket.addEventListener('open', () => {
        if (disposed) {
          return;
        }
        attempt = 0;
        setConnected(true);
      });

      nextSocket.addEventListener('message', (messageEvent) => {
        if (disposed || typeof messageEvent.data !== 'string') {
          return;
        }
        try {
          const parsed: unknown = JSON.parse(messageEvent.data);
          const validated = DaemonWsEventSchema.safeParse(parsed);
          if (validated.success) {
            onEventRef.current(validated.data);
          }
        } catch {
          // 忽略无法解析的异常帧，保持长连接稳定
        }
      });

      nextSocket.addEventListener('error', () => {
        if (disposed) {
          return;
        }
        setConnected(false);
      });

      nextSocket.addEventListener('close', () => {
        if (disposed) {
          return;
        }
        setConnected(false);
        scheduleReconnect();
      });
    };

    connect();

    return () => {
      disposed = true;
      setConnected(false);
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (socket !== null) {
        try {
          socket.close();
        } catch {
          // 忽略关闭过程中的竞态错误
        }
        socket = null;
      }
    };
  }, [wsUrl, token]);

  return { connected };
}
