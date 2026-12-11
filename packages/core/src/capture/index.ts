/**
 * Capture - recording.
 *
 * Records actual browser rendering through Playwright's screencast API as
 * JPEG frames with timestamps. The frames and the interaction timeline are
 * stored separately from the composed video, so styling can be re-exported
 * without repeating every browser interaction.
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from 'playwright';
import type { RunClock } from './clock.js';

export interface CapturedFrame {
  /** File name inside the frames directory. */
  file: string;
  /**
   * Arrival time on the run clock, in milliseconds. This is the only
   * timestamp legacy frame manifests have.
   */
  tMs: number;
  /**
   * Browser capture time on the same run clock, when the browser reported
   * one. It precedes arrival by the transport delay, so composition prefers
   * it; see frames.ts.
   */
  presentedAtMs?: number;
  width: number;
  height: number;
}

export interface FrameCapture {
  frames: CapturedFrame[];
  stop: () => Promise<void>;
  /** The first failure while storing a frame, if any. */
  error: () => Error | null;
}

export interface CaptureSettings {
  quality: number;
  fps: number;
}

export const DEFAULT_CAPTURE_SETTINGS: CaptureSettings = {
  quality: 92,
  fps: 30,
};

/**
 * Start capturing frames from `page`. Frames are written to `framesDir` as
 * they arrive; the returned `frames` array is filled in place.
 *
 * The browser delivers frames on change with its own capture timestamp. That
 * timestamp, not the arrival time, is what composition should trust, so both
 * are recorded and the clock maps the browser's wall clock onto the run clock.
 */
export async function startFrameCapture(
  page: Page,
  framesDir: string,
  clock: RunClock,
  settings: CaptureSettings = DEFAULT_CAPTURE_SETTINGS,
): Promise<FrameCapture> {
  mkdirSync(framesDir, { recursive: true });
  const frames: CapturedFrame[] = [];
  const viewport = page.viewportSize() ?? { width: 1_280, height: 720 };
  let index = 0;
  let captureError: Error | null = null;

  await page.screencast.start({
    fps: settings.fps,
    quality: settings.quality,
    // Capture at the full CSS viewport; Chromium caps screencast output here.
    size: viewport,
    onFrame: (frame) => {
      // A throwing callback would leave the browser frame unacknowledged and
      // surface as an unhandled rejection: record the first failure instead,
      // stop storing frames, and let the run report it after the actor
      // finishes. The callback still returns normally so the browser is
      // acknowledged and cannot stall.
      if (captureError) return;
      try {
        index += 1;
        const file = `${String(index).padStart(5, '0')}.jpg`;
        writeFileSync(join(framesDir, file), frame.data);
        // Floor, never round up: a stored time must not be later than the
        // browser's own timestamp.
        const presentedAtMs = Math.floor(clock.fromBrowserWallTime(frame.timestamp));
        frames.push({
          file,
          tMs: Math.round(clock.now()),
          ...(Number.isFinite(presentedAtMs) ? { presentedAtMs } : {}),
          width: frame.viewportWidth,
          height: frame.viewportHeight,
        });
      } catch (error) {
        captureError ??= error instanceof Error ? error : new Error(String(error));
      }
    },
  });

  return {
    frames,
    stop: async () => {
      await page.screencast.stop();
    },
    error: () => captureError,
  };
}
