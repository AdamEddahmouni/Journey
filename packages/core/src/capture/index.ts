/**
 * Capture - recording.
 *
 * Records actual browser rendering through Playwright's screencast API as
 * JPEG frames with timestamps. The frames and the interaction timeline are
 * stored separately from the composed video, so styling can be re-exported
 * without repeating every browser interaction.
 */

import { mkdirSync, statfsSync, writeFileSync } from 'node:fs';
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
  /** Desktop recordings attach the action id and capture phase at action boundaries. */
  stepId?: string;
  phase?: 'before' | 'after';
}

export interface FrameCapture {
  frames: CapturedFrame[];
  stop: () => Promise<void>;
  /** The first failure while storing a frame, if any. */
  error: () => Error | null;
  /** Total JPEG bytes stored on disk for this run. */
  bytes: () => number;
}

/**
 * Stop storing frames below this much free space. The encode writes its video
 * to the same volume, and a half-written run is worse than a clear failure.
 * This is a technical safety floor, not a product limit on recording length.
 */
export const MIN_FREE_DISK_BYTES = 512 * 1024 * 1024;

function freeDiskBytes(path: string): number | null {
  try {
    const stats = statfsSync(path);
    return stats.bavail * stats.bsize;
  } catch {
    // A filesystem that cannot report free space must not block recording.
    return null;
  }
}

/**
 * The storage-limit failure, as a pure decision: an unreadable volume never
 * blocks, and a volume below the floor stops the capture with a clear reason.
 */
export function diskBudgetError(freeBytes: number | null): Error | null {
  if (freeBytes === null || freeBytes >= MIN_FREE_DISK_BYTES) return null;
  return new Error(
    `Recording stopped storing frames: only ${Math.round(freeBytes / (1024 * 1024))} MB free on disk.`,
  );
}

export interface CaptureSettings {
  quality: number;
  fps: number;
  /**
   * Store only frames for which this returns true. Used to skip the initial
   * about:blank stage before the application has been navigated to. It
   * receives the frame's own presentation time on the run clock (undefined
   * when the browser timestamp cannot be mapped), so a frame captured before
   * the application was ready is dropped even if it is delivered later.
   * Defaults to storing every frame.
   */
  shouldStoreFrame?: ((presentedAtMs: number | undefined) => boolean) | undefined;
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
  let bytesWritten = 0;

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
        // Floor, never round up: a stored time must not be later than the
        // browser's own timestamp.
        const presentedAtMs = Math.floor(clock.fromBrowserWallTime(frame.timestamp));
        const presented = Number.isFinite(presentedAtMs) ? presentedAtMs : undefined;
        if (settings.shouldStoreFrame && !settings.shouldStoreFrame(presented)) return;
        index += 1;
        // Check the volume periodically rather than on every frame: a full
        // disk must become a clear run failure, not a cryptic write error or
        // a truncated frame file.
        if (index === 1 || index % 30 === 0) {
          const budgetError = diskBudgetError(freeDiskBytes(framesDir));
          if (budgetError) throw budgetError;
        }
        const file = `${String(index).padStart(5, '0')}.jpg`;
        writeFileSync(join(framesDir, file), frame.data);
        bytesWritten += frame.data.length;
        frames.push({
          file,
          tMs: Math.round(clock.now()),
          ...(presented === undefined ? {} : { presentedAtMs: presented }),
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
    bytes: () => bytesWritten,
  };
}
