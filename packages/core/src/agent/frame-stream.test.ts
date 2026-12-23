import { describe, expect, it } from 'vitest';
import { FrameStream } from './frame-stream.js';

function clock(start = 0) {
  const state = { now: start };
  return { state, now: () => state.now };
}

const frame = (bytes: number) => ({ data: Buffer.alloc(bytes), capturedAt: 0 });

describe('FrameStream', () => {
  it('keeps the newest frame and drops the older one', () => {
    const stream = new FrameStream({ maxBytesPerSecond: 1000, now: clock().now });
    expect(stream.push(frame(400))).toBe(true);
    expect(stream.push(frame(400))).toBe(true);
    expect(stream.take()?.data.length).toBe(400);
    expect(stream.take()).toBeUndefined();
    expect(stream.stats()).toEqual({ received: 2, kept: 2, dropped: 0 });
  });

  it('drops frames over the byte budget', () => {
    const stream = new FrameStream({ maxBytesPerSecond: 1000, now: clock().now });
    expect(stream.push(frame(600))).toBe(true);
    expect(stream.push(frame(600))).toBe(false);
    expect(stream.stats()).toMatchObject({ kept: 1, dropped: 1 });
  });

  it('resets the budget every second', () => {
    const c = clock();
    const stream = new FrameStream({ maxBytesPerSecond: 1000, now: c.now });
    expect(stream.push(frame(900))).toBe(true);
    expect(stream.push(frame(900))).toBe(false);
    c.state.now += 1000;
    expect(stream.push(frame(900))).toBe(true);
  });

  it('suggests a slower interval as the budget fills', () => {
    const stream = new FrameStream({ maxBytesPerSecond: 1000, now: clock().now });
    expect(stream.suggestedIntervalMs(100)).toBe(100);
    stream.push(frame(600));
    expect(stream.suggestedIntervalMs(100)).toBe(200);
    stream.push(frame(250));
    expect(stream.suggestedIntervalMs(100)).toBe(300);
  });
});
