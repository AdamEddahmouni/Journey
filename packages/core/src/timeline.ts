/** Shared runtime types for a recorded Journey run. */

import type { MotionKeyframe } from '@journey/protocol';

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ViewportSize {
  width: number;
  height: number;
}

/**
 * The browser viewport every Journey run uses, in CSS pixels. Discovery,
 * preview, presentation and capture share it so the map a plan is built from
 * matches what the recording actually shows.
 */
export const APPLICATION_VIEWPORT: ViewportSize = { width: 1_920, height: 1_080 };

/** Per-step presentation overrides carried from the project into the timeline. */
export interface PointerMotion {
  zoom?: number | undefined;
  durationMs?: number | undefined;
  /** Optional per-step motion keyframes (ADR 0004). */
  keyframes?: MotionKeyframe[] | undefined;
}

export interface PointerActionEvent {
  type: 'click' | 'hover' | 'type' | 'select' | 'focus';
  tMs: number;
  /**
   * When the browser actually delivered the trusted input event, on the run
   * clock. `tMs` is when the step was recorded, before dispatch; the gap is
   * tens to hundreds of milliseconds. Absent for legacy timelines and when
   * the event could not be observed (for example a click that navigated).
   */
  dispatchedAtMs?: number;
  /**
   * The viewport point where the browser delivered the input, when it could
   * be observed. Before dispatch this is the centre of the element's box; the
   * element can move during the actionability wait, so a consumer that marks
   * the input should trust these coordinates over the earlier box.
   */
  x: number;
  y: number;
  box: Box | null;
  /**
   * Visible context around the target, in viewport pixels: the open dialog
   * or the content region the target belongs to (header, main, form or the
   * content column band). Captured at interaction time; absent in legacy
   * timelines, where the camera frames the target box alone.
   */
  contextBox?: Box | null;
  label: string | null;
  motion?: PointerMotion;
}

export interface ScrollEvent {
  type: 'scroll';
  tMs: number;
  fromY: number;
  toY: number;
  durationMs: number;
}

export interface NavigateEvent {
  type: 'navigate';
  tMs: number;
  url: string;
}

export interface WaitEvent {
  type: 'wait';
  tMs: number;
  durationMs: number;
}

export type TimelineEvent = PointerActionEvent | ScrollEvent | NavigateEvent | WaitEvent;

export interface Timeline {
  viewport: ViewportSize;
  endedAtMs: number;
  events: TimelineEvent[];
}

export function centerOf(box: Box): { x: number; y: number } {
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}
