/**
 * Motion - cinematic presentation.
 *
 * Converts raw interaction timing into camera keyframes: eased cursor
 * movement, click emphasis, smooth scrolling and intelligent zoom. The
 * exported video should look intentional rather than like a raw browser test.
 */

import type {
  Box,
  CursorEvent,
  PointerActionEvent,
  TimelineEvent,
  ViewportSize,
} from '../timeline.js';

export interface MotionProfile {
  cursorMinMs: number;
  cursorMaxMs: number;
  clickHighlightMs: number;
  scrollMinMs: number;
  scrollMaxMs: number;
  zoomMin: number;
  zoomMax: number;
  zoomTransitionMs: number;
  postInteractionHoldMs: number;
}

export const DEFAULT_MOTION_PROFILE: MotionProfile = {
  cursorMinMs: 300,
  cursorMaxMs: 900,
  clickHighlightMs: 350,
  scrollMinMs: 600,
  scrollMaxMs: 1_200,
  zoomMin: 1.0,
  zoomMax: 1.5,
  zoomTransitionMs: 500,
  postInteractionHoldMs: 750,
};

export interface CameraKeyframe {
  atMs: number;
  zoom: number;
  cx: number;
  cy: number;
}

export interface CursorKeyframe {
  atMs: number;
  x: number;
  y: number;
}

export interface ClickRipple {
  tMs: number;
  x: number;
  y: number;
  box: Box | null;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export type Pace = 'fast' | 'normal' | 'slow';

/** Scale the default motion profile for the selected demonstration pace. */
export function motionProfileForPace(pace: Pace): MotionProfile {
  const factor = pace === 'fast' ? 0.7 : pace === 'slow' ? 1.4 : 1;
  return {
    ...DEFAULT_MOTION_PROFILE,
    cursorMinMs: DEFAULT_MOTION_PROFILE.cursorMinMs * factor,
    cursorMaxMs: DEFAULT_MOTION_PROFILE.cursorMaxMs * factor,
    clickHighlightMs: DEFAULT_MOTION_PROFILE.clickHighlightMs * factor,
    scrollMinMs: DEFAULT_MOTION_PROFILE.scrollMinMs * factor,
    scrollMaxMs: DEFAULT_MOTION_PROFILE.scrollMaxMs * factor,
    zoomTransitionMs: DEFAULT_MOTION_PROFILE.zoomTransitionMs * factor,
    postInteractionHoldMs: DEFAULT_MOTION_PROFILE.postInteractionHoldMs * factor,
  };
}

export function lerp(from: number, to: number, progress: number): number {
  return from + (to - from) * progress;
}

export function easeInOutCubic(progress: number): number {
  const t = clamp(progress, 0, 1);
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

/** Choose a framing for a target box: small targets get more zoom. */
export function cameraForBox(
  box: Box,
  viewport: ViewportSize,
  profile: MotionProfile = DEFAULT_MOTION_PROFILE,
): { zoom: number; cx: number; cy: number } {
  const visibleWidth = Math.max(box.width * 1.8 + 240, viewport.width / profile.zoomMax);
  const zoom = clamp(viewport.width / visibleWidth, profile.zoomMin, profile.zoomMax);
  const halfWidth = viewport.width / (2 * zoom);
  const halfHeight = viewport.height / (2 * zoom);
  const cx = clamp(box.x + box.width / 2, halfWidth, viewport.width - halfWidth);
  const cy = clamp(box.y + box.height / 2, halfHeight, viewport.height - halfHeight);
  return { zoom, cx, cy };
}

/**
 * Plan camera moves. Each meaningful interaction gets a zoom-in that
 * settles exactly when the action happens, then holds until the next one.
 */
export function planCamera(
  events: TimelineEvent[],
  viewport: ViewportSize,
  profile: MotionProfile = DEFAULT_MOTION_PROFILE,
): CameraKeyframe[] {
  const keyframes: CameraKeyframe[] = [
    { atMs: 0, zoom: 1, cx: viewport.width / 2, cy: viewport.height / 2 },
  ];
  let last = keyframes[0]!;

  for (const event of events) {
    if (!isFramingEvent(event) || !event.box) continue;
    const target = cameraForBox(event.box, viewport, profile);
    const startAt = Math.max(last.atMs + 150, event.tMs - profile.zoomTransitionMs);
    if (event.tMs - startAt < 80) continue;

    keyframes.push({ atMs: startAt, zoom: last.zoom, cx: last.cx, cy: last.cy });
    keyframes.push({ atMs: event.tMs, ...target });
    last = { atMs: event.tMs, ...target };
  }

  return keyframes;
}

/** Camera state at a point in time, interpolated with a cinematic ease. */
export function cameraAt(
  keyframes: CameraKeyframe[],
  tMs: number,
): { zoom: number; cx: number; cy: number } {
  const first = keyframes[0];
  if (!first) return { zoom: 1, cx: 0, cy: 0 };

  let previous = first;
  for (let index = 1; index < keyframes.length; index += 1) {
    const next = keyframes[index]!;
    if (tMs < next.atMs) {
      const span = next.atMs - previous.atMs;
      const progress = span <= 0 ? 1 : easeInOutCubic((tMs - previous.atMs) / span);
      return {
        zoom: lerp(previous.zoom, next.zoom, progress),
        cx: lerp(previous.cx, next.cx, progress),
        cy: lerp(previous.cy, next.cy, progress),
      };
    }
    previous = next;
  }
  return { zoom: previous.zoom, cx: previous.cx, cy: previous.cy };
}

/**
 * Plan cursor positions. The cursor is an overlay: it is always at the last
 * interaction point when that interaction happens, and travels there with an
 * ease whose duration depends on distance.
 */
export function planCursor(events: TimelineEvent[], viewport: ViewportSize): CursorKeyframe[] {
  const keyframes: CursorKeyframe[] = [{ atMs: 0, x: viewport.width / 2, y: viewport.height / 2 }];

  for (const event of events) {
    if (!hasPoint(event)) continue;
    keyframes.push({ atMs: event.tMs, x: event.x, y: event.y });
  }

  return keyframes;
}

export function cursorAt(
  keyframes: CursorKeyframe[],
  tMs: number,
  profile: MotionProfile = DEFAULT_MOTION_PROFILE,
): { x: number; y: number } {
  const first = keyframes[0];
  if (!first) return { x: 0, y: 0 };

  let previous = first;
  for (let index = 1; index < keyframes.length; index += 1) {
    const next = keyframes[index]!;
    if (tMs < next.atMs) {
      const distance = Math.hypot(next.x - previous.x, next.y - previous.y);
      const travel = clamp(distance * 1.1, profile.cursorMinMs, profile.cursorMaxMs);
      const startAt = Math.max(previous.atMs + 60, next.atMs - travel);
      if (tMs <= startAt) return { x: previous.x, y: previous.y };
      const progress = easeInOutCubic((tMs - startAt) / (next.atMs - startAt));
      return {
        x: lerp(previous.x, next.x, progress),
        y: lerp(previous.y, next.y, progress),
      };
    }
    previous = next;
  }
  return { x: previous.x, y: previous.y };
}

export function clickRipples(events: TimelineEvent[]): ClickRipple[] {
  const ripples: ClickRipple[] = [];
  for (const event of events) {
    if (event.type === 'click') {
      ripples.push({ tMs: event.tMs, x: event.x, y: event.y, box: event.box });
    }
  }
  return ripples;
}

type FramingEvent = PointerActionEvent;

function isFramingEvent(event: TimelineEvent): event is FramingEvent {
  return (
    event.type === 'click' ||
    event.type === 'focus' ||
    event.type === 'type' ||
    event.type === 'select'
  );
}

function hasPoint(event: TimelineEvent): event is PointerActionEvent | CursorEvent {
  return (
    event.type === 'click' ||
    event.type === 'hover' ||
    event.type === 'type' ||
    event.type === 'select' ||
    event.type === 'focus' ||
    event.type === 'cursor'
  );
}
