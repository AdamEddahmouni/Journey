import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from 'playwright';
import { describe, expect, it } from 'vitest';
import { diskBudgetError, MIN_FREE_DISK_BYTES, startFrameCapture } from './index.js';

/**
 * Storage limits are a safety floor, not a recording-length limit: below it
 * the capture must fail clearly instead of filling the volume.
 */
describe('capture storage budget', () => {
  it('never blocks when the volume cannot be read', () => {
    expect(diskBudgetError(null)).toBeNull();
  });

  it('allows a volume with room to spare', () => {
    expect(diskBudgetError(MIN_FREE_DISK_BYTES)).toBeNull();
    expect(diskBudgetError(MIN_FREE_DISK_BYTES * 10)).toBeNull();
  });

  it('stops the capture below the floor and reports the actual free space', () => {
    const error = diskBudgetError(100 * 1024 * 1024);
    expect(error?.message).toContain('stopped storing frames');
    expect(error?.message).toContain('100 MB');
  });
});

describe('capture frame filtering', () => {
  it('can skip frames until the application page is ready', async () => {
    const framesDir = mkdtempSync(join(tmpdir(), 'journey-capture-'));
    let url = 'about:blank';
    type Frame = {
      data: Buffer;
      timestamp: number;
      viewportWidth: number;
      viewportHeight: number;
    };
    let deliver: ((frame: Frame) => void) | undefined;
    const page = {
      viewportSize: () => ({ width: 1_280, height: 720 }),
      url: () => url,
      screencast: {
        start: async (options: { onFrame: (frame: Frame) => void }) => {
          deliver = options.onFrame;
        },
        stop: async () => {},
      },
    } as unknown as Page;
    const clock = { now: () => 100, fromBrowserWallTime: (ms: number) => ms };
    try {
      const capture = await startFrameCapture(page, framesDir, clock, {
        quality: 90,
        fps: 30,
        shouldStoreFrame: () => page.url() !== 'about:blank',
      });
      const frame: Frame = {
        data: Buffer.from([1, 2, 3]),
        timestamp: 100,
        viewportWidth: 1_280,
        viewportHeight: 720,
      };
      deliver?.(frame);
      expect(capture.frames).toHaveLength(0);
      url = 'http://127.0.0.1:3000/';
      deliver?.(frame);
      expect(capture.frames).toHaveLength(1);
      await capture.stop();
    } finally {
      rmSync(framesDir, { recursive: true, force: true });
    }
  });

  it('drops frames captured before the floor even when they are delivered later', async () => {
    const framesDir = mkdtempSync(join(tmpdir(), 'journey-capture-'));
    type Frame = {
      data: Buffer;
      timestamp: number;
      viewportWidth: number;
      viewportHeight: number;
    };
    let deliver: ((frame: Frame) => void) | undefined;
    const page = {
      viewportSize: () => ({ width: 1_280, height: 720 }),
      url: () => 'http://127.0.0.1:3000/',
      screencast: {
        start: async (options: { onFrame: (frame: Frame) => void }) => {
          deliver = options.onFrame;
        },
        stop: async () => {},
      },
    } as unknown as Page;
    const clock = { now: () => 900, fromBrowserWallTime: (ms: number) => ms };
    try {
      const capture = await startFrameCapture(page, framesDir, clock, {
        quality: 90,
        fps: 30,
        // The replay floors on the first navigation: a queued blank frame keeps
        // its old timestamp and is refused although it arrives afterwards.
        shouldStoreFrame: (presentedAtMs) => (presentedAtMs ?? 0) >= 500,
      });
      const frame = (timestamp: number): Frame => ({
        data: Buffer.from([1, 2, 3]),
        timestamp,
        viewportWidth: 1_280,
        viewportHeight: 720,
      });
      deliver?.(frame(120));
      expect(capture.frames).toHaveLength(0);
      deliver?.(frame(620));
      expect(capture.frames).toHaveLength(1);
      expect(capture.frames[0]?.presentedAtMs).toBe(620);
      await capture.stop();
    } finally {
      rmSync(framesDir, { recursive: true, force: true });
    }
  });
});
