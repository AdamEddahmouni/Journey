import { describe, expect, it } from 'vitest';
import type { CapturedFrame } from './index.js';
import { framePresentationMs, orderFramesForComposition, sourceFrameAt } from './frames.js';

const frame = (file: string, tMs: number, presentedAtMs?: number): CapturedFrame => ({
  file,
  tMs,
  ...(presentedAtMs === undefined ? {} : { presentedAtMs }),
  width: 1_920,
  height: 1_080,
});

describe('frame presentation time', () => {
  it('prefers the browser timestamp and falls back to arrival time', () => {
    expect(framePresentationMs(frame('a.jpg', 120, 100))).toBe(100);
    expect(framePresentationMs(frame('a.jpg', 120))).toBe(120);
  });

  it('clamps a negative timestamp to zero and rejects a non-finite one', () => {
    expect(framePresentationMs(frame('a.jpg', 0, -8))).toBe(0);
    expect(framePresentationMs(frame('a.jpg', Number.NaN))).toBeNaN();
  });
});

describe('frame ordering', () => {
  it('sorts by presentation time, repairing out-of-order delivery', () => {
    const frames = [frame('a.jpg', 30, 30), frame('b.jpg', 12, 12), frame('c.jpg', 40, 40)];
    expect(orderFramesForComposition(frames).map((entry) => entry.file)).toEqual([
      'b.jpg',
      'a.jpg',
      'c.jpg',
    ]);
  });

  it('keeps arrival order for duplicate timestamps so the newest content wins', () => {
    const frames = [frame('first.jpg', 10), frame('second.jpg', 10)];
    const ordered = orderFramesForComposition(frames);
    expect(ordered.map((entry) => entry.file)).toEqual(['first.jpg', 'second.jpg']);
    expect(sourceFrameAt(ordered, 10)?.file).toBe('second.jpg');
  });

  it('drops frames without a usable timestamp from composition only', () => {
    const frames = [frame('bad.jpg', Number.NaN), frame('good.jpg', 5)];
    expect(orderFramesForComposition(frames).map((entry) => entry.file)).toEqual(['good.jpg']);
  });
});

describe('source frame selection', () => {
  const ordered = orderFramesForComposition([
    frame('a.jpg', 100),
    frame('b.jpg', 200),
    frame('c.jpg', 350, 300),
  ]);

  it('has no source before the first frame', () => {
    expect(sourceFrameAt(ordered, 0)).toBeUndefined();
    expect(sourceFrameAt(ordered, 99.9)).toBeUndefined();
  });

  it('selects a frame exactly at its timestamp', () => {
    expect(sourceFrameAt(ordered, 100)?.file).toBe('a.jpg');
    expect(sourceFrameAt(ordered, 300)?.file).toBe('c.jpg');
  });

  it('holds the newest earlier frame across a capture gap', () => {
    expect(sourceFrameAt(ordered, 299)?.file).toBe('b.jpg');
    expect(sourceFrameAt(ordered, 10_000)?.file).toBe('c.jpg');
  });

  it('never selects a frame from the future', () => {
    for (let t = 0; t <= 420; t += 7) {
      const selected = sourceFrameAt(ordered, t);
      if (selected) expect(framePresentationMs(selected)).toBeLessThanOrEqual(t);
    }
  });
});
