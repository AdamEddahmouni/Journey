import { estimateStepDurationMs, type JourneyStep } from '@journey/protocol';

/** Empty space after the last step, so the playhead can sit past the final hold. */
export const TIMELINE_TAIL_MS = 300;

/**
 * One step's estimated place on the timeline, in milliseconds. The shared
 * protocol estimate (the same one the engine budgets with) is clamped to a
 * positive span so a zero-length wait still has a clickable block.
 */
export function stepDuration(step: JourneyStep): number {
  return Math.max(1, estimateStepDurationMs(step));
}

export function stepDurations(steps: JourneyStep[]): number[] {
  return steps.map(stepDuration);
}

/** The start time of each step, from the durations. */
export function stepStarts(durations: number[]): number[] {
  const starts: number[] = [];
  let at = 0;
  for (const duration of durations) {
    starts.push(at);
    at += duration;
  }
  return starts;
}

/** The whole track's length, including the tail. */
export function timelineTotalMs(durations: number[]): number {
  return Math.max(1, durations.reduce((sum, value) => sum + value, 0) + TIMELINE_TAIL_MS);
}

/** The step under the playhead, or null for an empty timeline. */
export function activeStepIndex(
  starts: number[],
  playheadMs: number,
  stepCount: number,
): number | null {
  if (stepCount === 0) return null;
  const index = starts.findLastIndex((start) => start <= playheadMs);
  return index === -1 ? 0 : index;
}

/** Map a pointer position on the track to a time, clamped to the track. */
export function seekMs(
  clientX: number,
  track: { left: number; width: number },
  totalMs: number,
): number {
  const ratio = Math.min(1, Math.max(0, (clientX - track.left) / Math.max(1, track.width)));
  return ratio * totalMs;
}

/** Where a keyframe marker sits on its step block, as a percentage. */
export function keyframeLeftPercent(atMs: number, spanMs: number): number {
  return Math.min(100, (atMs / Math.max(1, spanMs)) * 100);
}

/** Where a keyframe marker sits on the whole track, as a percentage. */
export function keyframeTrackPercent(
  starts: number[],
  stepIndex: number,
  atMs: number,
  totalMs: number,
): number {
  const start = starts[stepIndex] ?? 0;
  return Math.min(100, Math.max(0, ((start + atMs) / Math.max(1, totalMs)) * 100));
}

/**
 * Snap a time to the nearest grid line inside a step span. The edges are
 * exact: a drag can reach the start or the end of the span but not pass it.
 */
export function snapTimelineMs(value: number, spanMs: number, gridMs = 50): number {
  const bounded = Math.min(spanMs, Math.max(0, value));
  const snapped = Math.round(bounded / gridMs) * gridMs;
  if (snapped <= 0) return 0;
  if (snapped >= spanMs) return spanMs;
  return snapped;
}

/**
 * The new keyframe time for a horizontal drag: pixels become milliseconds
 * against the same track the pointer is on, then snap inside the span.
 */
export function keyframeMsFromDrag(
  startMs: number,
  deltaPx: number,
  trackWidthPx: number,
  totalMs: number,
  spanMs: number,
  gridMs = 50,
): number {
  const deltaMs = (deltaPx / Math.max(1, trackWidthPx)) * totalMs;
  return snapTimelineMs(startMs + deltaMs, spanMs, gridMs);
}

/** Zoom levels the timeline cycles through; 1 shows the whole track. */
export const TIMELINE_ZOOM_LEVELS = [1, 1.5, 2, 3, 4] as const;

/** The next zoom level in a direction, bounded at both ends. */
export function nextZoom(current: number, direction: 1 | -1): number {
  const index = TIMELINE_ZOOM_LEVELS.findIndex((level) => level >= current - 0.001);
  const next = (index === -1 ? TIMELINE_ZOOM_LEVELS.length - 1 : index) + direction;
  return TIMELINE_ZOOM_LEVELS[Math.min(TIMELINE_ZOOM_LEVELS.length - 1, Math.max(0, next))]!;
}

/** What a timeline key press asks the editor to do. */
export type TimelineCommand =
  | { type: 'select'; index: number }
  | { type: 'seek'; ms: number }
  | { type: 'toggle-play' }
  | { type: 'adjust-hold'; index: number; deltaMs: number };

export interface TimelineKeyContext {
  stepCount: number;
  selectedIndex: number | null;
  activeIndex: number | null;
  totalMs: number;
}

/**
 * The keyboard contract of the timeline track, as data: arrows select, Home
 * and End seek to the edges, Space toggles playback and plus/minus adjust the
 * selected step's hold. Returns no commands for a key it does not own, so
 * typing inside the track is never swallowed.
 */
export function timelineKeyCommands(key: string, context: TimelineKeyContext): TimelineCommand[] {
  if (context.stepCount === 0) return [];
  const current = context.selectedIndex ?? context.activeIndex ?? 0;
  switch (key) {
    case 'ArrowRight':
      return [{ type: 'select', index: Math.min(context.stepCount - 1, current + 1) }];
    case 'ArrowLeft':
      return [{ type: 'select', index: Math.max(0, current - 1) }];
    case 'Home':
      return [
        { type: 'select', index: 0 },
        { type: 'seek', ms: 0 },
      ];
    case 'End':
      return [
        { type: 'select', index: context.stepCount - 1 },
        { type: 'seek', ms: context.totalMs },
      ];
    case ' ':
      return [{ type: 'toggle-play' }];
    case '+':
    case '=':
      return context.selectedIndex === null
        ? []
        : [{ type: 'adjust-hold', index: current, deltaMs: 100 }];
    case '-':
      return context.selectedIndex === null
        ? []
        : [{ type: 'adjust-hold', index: current, deltaMs: -100 }];
    default:
      return [];
  }
}

/** Format milliseconds as minutes:seconds.tenths, rounded before splitting. */
export function formatTime(ms: number): string {
  const tenths = Math.round(ms / 100);
  const minutes = Math.floor(tenths / 600);
  const seconds = (tenths - minutes * 600) / 10;
  return `${minutes}:${seconds.toFixed(1).padStart(4, '0')}`;
}

/**
 * A stable colour per scene name, so the same scene keeps its identity between
 * renders. Lightness is bounded so the white block labels keep a readable
 * contrast ratio on every hue.
 */
export function sceneColor(scene: string | undefined): string {
  if (!scene) return 'var(--journey-timeline-neutral, #525252)';
  let hash = 0;
  for (const character of scene) hash = (hash * 31 + character.charCodeAt(0)) % 360;
  return `hsl(${hash} 55% 28%)`;
}
