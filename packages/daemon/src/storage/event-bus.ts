import type { DaemonWsEvent } from '@wmc/shared';

export type DaemonEventListener = (event: DaemonWsEvent) => void;

export class DaemonEventBus {
  private readonly listeners = new Set<DaemonEventListener>();

  public subscribe(listener: DaemonEventListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public emit(event: DaemonWsEvent): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(event);
      } catch {
        // 单个订阅方异常不能影响其他订阅方接收事件
      }
    }
  }

  public get listenerCount(): number {
    return this.listeners.size;
  }

  public clear(): void {
    this.listeners.clear();
  }
}
