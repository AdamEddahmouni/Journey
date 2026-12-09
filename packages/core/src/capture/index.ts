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

export interface CapturedFrame {
  /** File name inside the frames directory. */
  file: string;
  tMs: number;
  width: number;
  height: number;
}

export interface FrameCapture {
  frames: CapturedFrame[];
  stop: () => Promise<void>;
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
 */
export async function startFrameCapture(
  page: Page,
  framesDir: string,
  now: () => number,
  settings: CaptureSettings = DEFAULT_CAPTURE_SETTINGS,
): Promise<FrameCapture> {
  mkdirSync(framesDir, { recursive: true });
  const frames: CapturedFrame[] = [];
  const viewport = page.viewportSize() ?? { width: 1_280, height: 720 };
  let index = 0;

  await page.screencast.start({
    fps: settings.fps,
    quality: settings.quality,
    // Capture at the full CSS viewport; Chromium caps screencast output here.
    size: viewport,
    onFrame: (frame) => {
      index += 1;
      const file = `${String(index).padStart(5, '0')}.jpg`;
      writeFileSync(join(framesDir, file), frame.data);
      frames.push({
        file,
        tMs: Math.round(now()),
        width: frame.viewportWidth,
        height: frame.viewportHeight,
      });
    },
  });

  return {
    frames,
    stop: async () => {
      await page.screencast.stop();
    },
  };
}
