import { describe, expect, it } from 'vitest';
import type { CapturedFrame } from './index.js';
import {
  applicationFrames,
  assertSafeFrameFileName,
  framePresentationMs,
  isSafeFrameFileName,
  orderFramesForComposition,
  sourceFrameAt,
} from './frames.js';

const frame = (file: string, tMs: number, presentedAtMs?: number): CapturedFrame => ({
  file,
  tMs,
  ...(presentedAtMs === undefined ? {} : { presentedAtMs }),
  width: 1_920,
  height: 1_080,
});

describe('frame file containment', () => {
  it.each(['0001.png', 'frame-001.jpg', 'frame.1.webp', 'A_b-2.png'])(
    'accepts plain name %j',
    (file) => {
      expect(isSafeFrameFileName(file)).toBe(true);
      expect(assertSafeFrameFileName(file)).toBe(file);
    },
  );

  it.each([
    '',
    '.',
    '..',
    '../secret.png',
    '..\\secret.png',
    'nested/frame.png',
    'nested\\frame.png',
    'frame..png',
    '/etc/passwd',
    'C:secret.png',
    '\\\\server\\share\\frame.png',
    '.hidden.png',
    'frame\u0000.png',
    `${'a'.repeat(256)}.png`,
  ])('rejects unsafe frame name %j', (file) => {
    expect(isSafeFrameFileName(file)).toBe(false);
    expect(() => assertSafeFrameFileName(file)).toThrow('Unsafe frame file name');
  });

  it('rejects non-string values in manifests without throwing', () => {
    expect(isSafeFrameFileName(42)).toBe(false);
    expect(isSafeFrameFileName(null)).toBe(false);
    expect(isSafeFrameFileName(undefined)).toBe(false);
  });
});

describe('frame presentation time', () => {
  it('prefers the browser timestamp and falls back to arrival time', () => {
    expect(framePresentationMs(frame('a.jpg', 120, 100))).toBe(100);
    expect(framePresentationMs(frame('a.jpg', 120))).toBe(120);
  });

  it('keeps a negative timestamp as a time before the run origin', () => {
    expect(framePresentationMs(frame('a.jpg', 0, -8))).toBe(-8);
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

describe('application frame filtering', () => {
  const timeline = {
    events: [
      { type: 'navigate', tMs: 400 },
      { type: 'click', tMs: 900 },
    ],
  };

  it('drops a blank opening frame stored before the first navigation', () => {
    const frames = [frame('blank.jpg', 60), frame('app.jpg', 450), frame('later.jpg', 950)];
    expect(
      applicationFrames(orderFramesForComposition(frames), timeline).map((f) => f.file),
    ).toEqual(['app.jpg', 'later.jpg']);
  });

  it('compares the presentation time, not the late arrival time', () => {
    // Captured on the blank page at 60 ms, delivered after the navigation:
    // its arrival time is late but it must still be dropped.
    const frames = [frame('blank.jpg', 800, 60), frame('app.jpg', 450)];
    expect(
      applicationFrames(orderFramesForComposition(frames), timeline).map((f) => f.file),
    ).toEqual(['app.jpg']);
  });

  it('keeps every frame when there is no navigation to compare with', () => {
    const frames = [frame('a.jpg', 0), frame('b.jpg', 100)];
    expect(applicationFrames(frames, { events: [] })).toHaveLength(2);
  });

  it('keeps every frame rather than dropping all of them', () => {
    const frames = [frame('only.jpg', 10)];
    expect(applicationFrames(frames, timeline).map((f) => f.file)).toEqual(['only.jpg']);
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
