/**
 * Native capture formats for multi-aspect recording.
 *
 * Presentation size and browser viewport stay separate (ADR 0003). A readable
 * 9:16, 1:1 or 4:5 film records the application at a matching CSS viewport so
 * the layout reflows, then scales that capture into the stage. Fitting a
 * landscape recording into a taller stage only letterboxes it.
 */

import { APPLICATION_VIEWPORT, type ViewportSize } from '../timeline.js';

export const CAPTURE_FORMAT_IDS = ['16:9', '9:16', '1:1', '4:5'] as const;
export type CaptureFormatId = (typeof CAPTURE_FORMAT_IDS)[number];

export interface CaptureFormat {
  id: CaptureFormatId;
  /** Browser viewport in CSS pixels. Chromium stores frames at this size. */
  viewport: ViewportSize;
  /** Encoded presentation stage. */
  presentation: ViewportSize;
  deviceScaleFactor: number;
}

/** Qualified landscape default: 1920x1080 capture and stage. */
export const LANDSCAPE_CAPTURE_FORMAT: CaptureFormat = {
  id: '16:9',
  viewport: APPLICATION_VIEWPORT,
  presentation: { width: 1_920, height: 1_080 },
  deviceScaleFactor: 2,
};

/**
 * Native multi-format capture presets. Portrait 9:16 keeps the pass-2
 * 450x800 mobile viewport. Square and 4:5 use matching CSS viewports that
 * stay inside the 320-3840 capture bounds and trigger the same responsive
 * reflow as the portrait fixtures.
 */
export const CAPTURE_FORMATS: Readonly<Record<CaptureFormatId, CaptureFormat>> = {
  '16:9': LANDSCAPE_CAPTURE_FORMAT,
  '9:16': {
    id: '9:16',
    viewport: { width: 450, height: 800 },
    presentation: { width: 1_080, height: 1_920 },
    deviceScaleFactor: 2,
  },
  '1:1': {
    id: '1:1',
    viewport: { width: 800, height: 800 },
    presentation: { width: 1_080, height: 1_080 },
    deviceScaleFactor: 2,
  },
  '4:5': {
    id: '4:5',
    viewport: { width: 720, height: 900 },
    presentation: { width: 1_080, height: 1_350 },
    deviceScaleFactor: 2,
  },
};

const ASPECT_TOLERANCE = 0.02;

export function isCaptureFormatId(value: string): value is CaptureFormatId {
  return (CAPTURE_FORMAT_IDS as readonly string[]).includes(value);
}

export function captureFormat(id: CaptureFormatId): CaptureFormat {
  return CAPTURE_FORMATS[id];
}

export function aspectRatio(size: ViewportSize): number {
  return size.width / size.height;
}

/** True when two sizes share an aspect ratio within a small relative tolerance. */
export function aspectsMatch(
  left: ViewportSize,
  right: ViewportSize,
  tolerance = ASPECT_TOLERANCE,
): boolean {
  const a = aspectRatio(left);
  const b = aspectRatio(right);
  if (!(a > 0) || !(b > 0) || !Number.isFinite(a) || !Number.isFinite(b)) return false;
  return Math.abs(a - b) / Math.max(a, b) <= tolerance;
}

/**
 * Match a presentation stage to a native capture format. Unknown sizes return
 * null so callers can keep an explicit viewport instead of guessing.
 */
export function captureFormatForPresentation(stage: ViewportSize): CaptureFormat | null {
  for (const format of Object.values(CAPTURE_FORMATS)) {
    if (aspectsMatch(stage, format.presentation)) return format;
  }
  return null;
}

/**
 * Refuse a stage whose aspect ratio does not match the recorded viewport.
 * Letterboxing a landscape capture into 9:16, 1:1 or 4:5 is not native
 * multi-format capture.
 */
export function assertNativeCaptureForStage(viewport: ViewportSize, stage: ViewportSize): void {
  if (aspectsMatch(viewport, stage)) return;
  throw new Error(
    `Capture viewport ${viewport.width}x${viewport.height} does not match presentation stage ${stage.width}x${stage.height}: native ${formatHint(stage)} recording is required; letterboxing or center-cropping a mismatched capture is not supported.`,
  );
}

function formatHint(stage: ViewportSize): string {
  return captureFormatForPresentation(stage)?.id ?? 'matching-aspect';
}
