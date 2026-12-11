import { describe, expect, it } from 'vitest';
import { createRunClock } from './clock.js';

describe('run clock', () => {
  it('starts at zero and follows the monotonic clock', () => {
    let monotonic = 1_000;
    const clock = createRunClock(
      () => monotonic,
      () => 50_000,
    );
    expect(clock.now()).toBe(0);
    monotonic += 250;
    expect(clock.now()).toBe(250);
  });

  it('maps browser wall-clock timestamps onto the same run clock', () => {
    let monotonic = 1_000;
    let wall = 50_000;
    const clock = createRunClock(
      () => monotonic,
      () => wall,
    );
    // A browser frame captured 100 ms after the run started (wall clock).
    expect(clock.fromBrowserWallTime(50_100)).toBe(100);
    // The two clocks advance together.
    monotonic += 100;
    wall += 100;
    expect(clock.now()).toBe(100);
    expect(clock.fromBrowserWallTime(50_200)).toBe(200);
  });

  it('does not depend on the monotonic clock having a zero origin', () => {
    const clock = createRunClock(
      () => 9_999_000,
      () => 1_700_000_000_000,
    );
    expect(clock.now()).toBe(0);
    expect(clock.fromBrowserWallTime(1_700_000_000_500)).toBe(500);
  });
});
