export const DEFAULT_RECONNECT_DELAYS_MS: readonly number[] = [2_000, 4_000, 8_000, 16_000, 30_000];

/**
 * 封装指数退避重连计数与定时器生命周期，确保主动停止时能立即取消所有待执行重试。
 */
export class BackoffReconnectController {
  private readonly delaysMs: readonly number[];
  private attempt = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;

  public constructor(delaysMs: readonly number[] = DEFAULT_RECONNECT_DELAYS_MS) {
    this.delaysMs = delaysMs;
  }

  public get maxRetries(): number {
    return this.delaysMs.length;
  }

  public reset(): void {
    this.attempt = 0;
    this.cancel();
  }

  public cancel(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  /**
   * 尝试按指数退避排期下一次重连；已达到最大重试次数时返回 null。
   */
  public schedule(task: () => void): number | null {
    if (this.attempt >= this.delaysMs.length) {
      return null;
    }
    const delayMs = this.delaysMs[this.attempt] ?? 30_000;
    this.attempt += 1;
    this.cancel();
    this.timer = setTimeout(() => {
      this.timer = null;
      task();
    }, delayMs);
    return delayMs;
  }
}
