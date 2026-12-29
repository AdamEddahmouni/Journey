/**
 * Frame timing - which captured frame represents a moment.
 *
 * The screencast is damage-driven: frames arrive only when the page changes,
 * at irregular intervals. Composition runs at a fixed output rate, so every
 * output frame asks the same question: what did the page look like at time t?
 * The answer must be causal - the newest frame captured at or before t, never
 * a later one - while a static page legitimately reuses its last frame.
 */

import type { CapturedFrame } from './index.js';

/**
 * Longest usable frame time. It matches the persisted timeline bound: a run is
 * limited to one hour, so a frame stamped later cannot be real and must not be
 * able to extend composition indefinitely.
 */
export const MAX_FRAME_TIME_MS = 60 * 60 * 1_000;

/** Frame names are one plain path segment: letters, digits, dot, dash, underscore. */
const FRAME_FILE_PATTERN = /^(?!.*\.\.)[A-Za-z0-9][A-Za-z0-9._-]*$/;
const MAX_FRAME_FILE_LENGTH = 255;

/**
 * Validate a frame file name before joining it under the run's frames directory.
 *
 * `frames.json` is untrusted input. Callers that read source frames must validate
 * at the filesystem boundary as well as when parsing the manifest, so a stored
 * or composed frame descriptor cannot escape the run's frames directory.
 */
/** True when `file` is a plain frame file name safe to join under frames/. */
export function isSafeFrameFileName(file: unknown): file is string {
  return (
    typeof file === 'string' &&
    file.length > 0 &&
    file.length <= MAX_FRAME_FILE_LENGTH &&
    FRAME_FILE_PATTERN.test(file)
  );
}

export function assertSafeFrameFileName(file: string): string {
  if (!isSafeFrameFileName(file)) {
    throw new Error(`Unsafe frame file name: ${JSON.stringify(file)}`);
  }
  return file;
}

/**
 * Presentation time of a frame on the run clock.
 *
 * New captures record the browser's own capture timestamp; legacy frame
 * manifests only have the arrival time, which is slightly later and still
 * causal for composition. Times are used as recorded (never clamped forward,
 * which would turn a later frame into an earlier one): a negative value is
 * simply before the run origin. NaN marks a frame whose time is unusable.
 */
export function framePresentationMs(frame: CapturedFrame): number {
  const time = frame.presentedAtMs ?? frame.tMs;
  return Number.isFinite(time) ? time : Number.NaN;
}

/**
 * Frames in presentation order, ready for `sourceFrameAt`.
 *
 * Sorting repairs out-of-order delivery (frames can arrive out of capture
 * order) and the stable sort keeps arrival order for equal timestamps, so the
 * last delivered of two identical instants is the one selected. Frames with an
 * unusable timestamp are left out of composition; they stay in the manifest.
 */
export function orderFramesForComposition(frames: readonly CapturedFrame[]): CapturedFrame[] {
  return frames
    .filter((frame) => Number.isFinite(framePresentationMs(frame)))
    .slice()
    .sort((a, b) => framePresentationMs(a) - framePresentationMs(b));
}

/**
 * Frames that can belong to the application: a frame presented before the
 * first navigation is the browser's blank or pre-application paint. New runs
 * no longer store it, but older runs might, and composition must not show it.
 * A timeline with no navigation, or one that would leave nothing, keeps every
 * frame.
 */
export function applicationFrames(
  frames: readonly CapturedFrame[],
  timeline: { events: readonly { type: string; tMs: number }[] },
): CapturedFrame[] {
  const firstNavigate = timeline.events.find((event) => event.type === 'navigate');
  if (!firstNavigate) return [...frames];
  const application = frames.filter((frame) => framePresentationMs(frame) >= firstNavigate.tMs);
  return application.length > 0 ? application : [...frames];
}

/**
 * The frame that was on screen at `tMs`: the newest frame at or before it, or
 * `undefined` before the first frame. Never returns a frame from the future.
 */
export function sourceFrameAt(
  ordered: readonly CapturedFrame[],
  tMs: number,
): CapturedFrame | undefined {
  let low = 0;
  let high = ordered.length - 1;
  let found = -1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (framePresentationMs(ordered[middle]!) <= tMs) {
      found = middle;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  return found >= 0 ? ordered[found] : undefined;
}
