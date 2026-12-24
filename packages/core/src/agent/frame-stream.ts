/** One captured frame, already encoded (PNG or JPEG). */
export interface StreamFrame {
  data: Buffer;
  capturedAt: number;
}

export interface FrameStreamOptions {
  /** Byte budget per second sent to the model. Default 2 MB. */
  maxBytesPerSecond?: number;
  now?: () => number;
}

/**
 * Keeps the newest frame inside a byte budget. Old frames are dropped rather
 * than queued: a model must never be fed stale screen state, and the budget
 * keeps a large monitor from flooding the context.
 */
export class FrameStream {
  private readonly maxBytesPerSecond: number;
  private readonly now: () => number;
  private windowStart: number;
  private bytesInWindow = 0;
  private latest: StreamFrame | undefined;
  private received = 0;
  private kept = 0;
  private dropped = 0;

  constructor(options: FrameStreamOptions = {}) {
    this.maxBytesPerSecond = options.maxBytesPerSecond ?? 2 * 1024 * 1024;
    this.now = options.now ?? Date.now;
    this.windowStart = this.now();
  }

  /** Returns false when the newest frame itself was too large for the budget. */
  push(frame: StreamFrame): boolean {
    this.received++;
    const now = this.now();
    if (now - this.windowStart >= 1000) {
      this.windowStart = now;
      this.bytesInWindow = 0;
    }
    // A kept but untaken frame was never sent: replacing it refunds its bytes,
    // so the newest frame always wins over an older pending one.
    if (this.latest !== undefined) {
      this.bytesInWindow -= this.latest.data.length;
      this.dropped++;
    }
    if (this.bytesInWindow + frame.data.length > this.maxBytesPerSecond) {
      this.dropped++;
      this.latest = undefined;
      return false;
    }
    this.bytesInWindow += frame.data.length;
    this.latest = frame;
    this.kept++;
    return true;
  }

  /** Returns the newest kept frame and clears it. */
  take(): StreamFrame | undefined {
    const frame = this.latest;
    this.latest = undefined;
    return frame;
  }

  stats(): { received: number; kept: number; dropped: number } {
    return { received: this.received, kept: this.kept, dropped: this.dropped };
  }

  /**
   * Back off the capture rate when the budget is nearly exhausted. The caller
   * owns the timer; this only suggests an interval.
   */
  suggestedIntervalMs(baseIntervalMs = 100): number {
    const utilization = this.bytesInWindow / this.maxBytesPerSecond;
    if (utilization > 0.8) return baseIntervalMs * 3;
    if (utilization > 0.5) return baseIntervalMs * 2;
    return baseIntervalMs;
  }
}
