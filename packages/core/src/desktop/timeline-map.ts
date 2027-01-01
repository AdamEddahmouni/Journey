import type { DesktopAction } from '@journey/protocol';
import type { TimelineEvent } from '../timeline.js';
import type { FrameGeometry } from './surface.js';

/** Clamp a frame point into the captured image bounds. */
export function screenPointToFrame(
  point: { x: number; y: number },
  geometry: FrameGeometry,
): { x: number; y: number } {
  const x = (point.x - geometry.bounds.x) / geometry.scale;
  const y = (point.y - geometry.bounds.y) / geometry.scale;
  return {
    x: Math.min(geometry.frame.width, Math.max(0, x)),
    y: Math.min(geometry.frame.height, Math.max(0, y)),
  };
}

/**
 * Turn one desktop action into presentation timeline events. Coordinates are
 * in captured-frame pixels (the timeline viewport), never physical desktop
 * coordinates, so the compositor can render the cursor on the stored frame.
 * Typed text is deliberately never copied into a timeline event.
 */
export function desktopActionTimelineEvents(input: {
  action: DesktopAction;
  atMs: number;
  durationMs: number;
  geometry: FrameGeometry;
  /** Last known frame point, used for keyboard events. */
  cursor?: { x: number; y: number } | undefined;
}): TimelineEvent[] {
  const { action, atMs, durationMs, geometry } = input;
  const center = { x: geometry.frame.width / 2, y: geometry.frame.height / 2 };
  const cursor = input.cursor ?? center;

  if (action.kind === 'pointer') {
    const gesture = action.gesture;
    switch (gesture.type) {
      case 'move': {
        const point = screenPointToFrame(gesture.point, geometry);
        return [{ type: 'hover', tMs: atMs, x: point.x, y: point.y, box: null, label: 'move' }];
      }
      case 'click':
      case 'doubleClick': {
        const point = screenPointToFrame(gesture.point, geometry);
        return [
          {
            type: 'click',
            tMs: atMs,
            x: point.x,
            y: point.y,
            box: null,
            label: gesture.type === 'doubleClick' ? 'double-click' : 'click',
          },
        ];
      }
      case 'drag': {
        const from = screenPointToFrame(gesture.from, geometry);
        const to = screenPointToFrame(gesture.to, geometry);
        return [
          { type: 'click', tMs: atMs, x: from.x, y: from.y, box: null, label: 'drag' },
          {
            type: 'hover',
            tMs: atMs + Math.min(600, Math.max(120, Math.round(durationMs / 2))),
            x: to.x,
            y: to.y,
            box: null,
            label: 'drop',
          },
        ];
      }
      case 'scroll': {
        const point = screenPointToFrame(gesture.point, geometry);
        return [{ type: 'hover', tMs: atMs, x: point.x, y: point.y, box: null, label: 'scroll' }];
      }
    }
  }

  if (action.kind === 'keys') {
    return [
      {
        type: action.input.type === 'text' ? 'type' : 'hover',
        tMs: atMs,
        x: cursor.x,
        y: cursor.y,
        box: null,
        label: action.input.type === 'text' ? 'text input' : 'key press',
      },
    ];
  }

  return [{ type: 'wait', tMs: atMs, durationMs: Math.max(0, Math.round(durationMs)) }];
}
