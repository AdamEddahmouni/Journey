/**
 * Recording clock - one time domain for a run.
 *
 * A run mixes timestamps from two sources: Node records interactions with a
 * monotonic elapsed clock, while the browser reports screencast frames with a
 * wall-clock timestamp (epoch milliseconds). Both are converted here onto the
 * same monotonic run clock, so a frame and the interaction that caused it can
 * be compared directly. The conversion is one offset, not a clock framework:
 * the browser and Node run on the same host, so their wall clocks agree.
 */

export interface RunClock {
  /** Monotonic elapsed milliseconds since the run started. */
  now: () => number;
  /** Map a browser wall-clock timestamp (epoch ms) onto the run clock. */
  fromBrowserWallTime: (epochMs: number) => number;
}

/**
 * Create the run clock. `monotonicNow` must not jump backwards (the default
 * `performance.now()` is process-relative and monotonic); `wallNow` is the
 * system clock, shared with the browser.
 */
export function createRunClock(
  monotonicNow: () => number = () => performance.now(),
  wallNow: () => number = () => Date.now(),
): RunClock {
  const origin = monotonicNow();
  // Wall-clock value of the run's zero: any epoch timestamp minus this is
  // the same instant on the monotonic run clock.
  const wallOrigin = wallNow();
  return {
    now: () => monotonicNow() - origin,
    fromBrowserWallTime: (epochMs) => epochMs - wallOrigin,
  };
}
