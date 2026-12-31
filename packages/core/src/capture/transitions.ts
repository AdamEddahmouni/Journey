/**
 * Scene transitions - blend the previous scene into the next at recorded
 * scene boundaries.
 *
 * A boundary is the first timeline event whose recorded scene label differs
 * from the previous event's label. Actor events carry their step's `scene`
 * label for new recordings; timelines without scene labels produce no windows
 * and render exactly as before. Transitions start at the boundary and never
 * overlap the next one.
 */

import type { SceneTransition } from '@journey/protocol';
import type { TimelineEvent } from '../timeline.js';

export type VisualSceneTransitionKind = 'fade' | 'wipe' | 'dip';

export interface ResolvedSceneTransition {
  kind: VisualSceneTransitionKind;
  durationMs: number;
}

export interface SceneTransitionWindow {
  startMs: number;
  endMs: number;
  scene: string | null;
}

export interface ActiveSceneTransition extends SceneTransitionWindow {
  /** Linear progress in [0, 1); the compositor eases it for drawing. */
  progress: number;
}

export const DEFAULT_SCENE_TRANSITION_MS = 500;
export const MIN_SCENE_TRANSITION_MS = 100;
export const MAX_SCENE_TRANSITION_MS = 2_000;

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

/** Resolve a presentation transition; `cut` or absence means no visual blend. */
export function resolveSceneTransition(
  transition: SceneTransition | undefined,
): ResolvedSceneTransition | null {
  if (!transition || transition.kind === 'cut') return null;
  const duration = transition.durationMs ?? DEFAULT_SCENE_TRANSITION_MS;
  return {
    kind: transition.kind,
    durationMs: Math.round(
      clamp(
        Number.isFinite(duration) ? duration : DEFAULT_SCENE_TRANSITION_MS,
        MIN_SCENE_TRANSITION_MS,
        MAX_SCENE_TRANSITION_MS,
      ),
    ),
  };
}

function sceneOf(event: TimelineEvent): string | null {
  const value = typeof event.scene === 'string' ? event.scene.trim() : '';
  return value.length > 0 ? value : null;
}

/** Points where the recorded scene label changes, on the run clock. */
export function sceneTransitionBoundaries(events: readonly TimelineEvent[]): Array<{
  atMs: number;
  scene: string | null;
}> {
  const boundaries: Array<{ atMs: number; scene: string | null }> = [];
  let started = false;
  let previous: string | null = null;
  for (const event of events) {
    const scene = sceneOf(event);
    if (!started) {
      started = true;
      previous = scene;
      continue;
    }
    if (scene === previous) continue;
    previous = scene;
    if (Number.isFinite(event.tMs) && event.tMs >= 0) {
      boundaries.push({ atMs: event.tMs, scene });
    }
  }
  return boundaries;
}

/** Non-overlapping blend windows for a persisted timeline and transition. */
export function sceneTransitionWindows(
  events: readonly TimelineEvent[],
  transition: SceneTransition | undefined,
): SceneTransitionWindow[] {
  const resolved = resolveSceneTransition(transition);
  if (!resolved) return [];
  const boundaries = sceneTransitionBoundaries(events);
  const windows: SceneTransitionWindow[] = [];
  boundaries.forEach((boundary, index) => {
    const nextAt = boundaries[index + 1]?.atMs ?? Number.POSITIVE_INFINITY;
    const endMs = Math.min(boundary.atMs + resolved.durationMs, nextAt);
    if (endMs > boundary.atMs) {
      windows.push({ startMs: boundary.atMs, endMs, scene: boundary.scene });
    }
  });
  return windows;
}

/** The transition blend active at `tMs`, if any. */
export function activeSceneTransition(
  windows: readonly SceneTransitionWindow[],
  tMs: number,
): ActiveSceneTransition | null {
  for (const window of windows) {
    if (tMs < window.startMs) return null;
    if (tMs < window.endMs) {
      return {
        ...window,
        progress: (tMs - window.startMs) / (window.endMs - window.startMs),
      };
    }
  }
  return null;
}
