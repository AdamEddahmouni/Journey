/** Shared runtime types for a recorded Journey run. */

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

export interface CursorEvent {
  type: 'cursor';
  tMs: number;
  x: number;
  y: number;
}

export interface PointerActionEvent {
  type: 'click' | 'hover' | 'type' | 'select' | 'focus';
  tMs: number;
  x: number;
  y: number;
  box: Box | null;
  label: string | null;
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

export type TimelineEvent =
  CursorEvent | PointerActionEvent | ScrollEvent | NavigateEvent | WaitEvent;

export interface Timeline {
  viewport: ViewportSize;
  startedAtMs: number;
  endedAtMs: number;
  events: TimelineEvent[];
}

export function centerOf(box: Box): { x: number; y: number } {
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}
