import { clampKeyframesToSpan, effectiveHoldMs, type JourneyStep } from '@journey/protocol';
import { stepDuration, stepDurations, stepStarts } from './timeline.js';

/** The same hold bounds the timeline inspector uses, in milliseconds. */
export const MAX_STEP_HOLD_MS = 5_000;
/** One safe scene trim step: it changes only the last step's trailing hold. */
export const SCENE_TRIM_STEP_MS = 250;
export const UNASSIGNED_SCENE_LABEL = 'Unassigned';

/** A contiguous run of steps that share a scene name (or have none). */
export interface SceneGroup {
  /** Trimmed scene name, or null for steps without a scene. */
  scene: string | null;
  label: string;
  /** Inclusive zero-based step indexes. */
  startIndex: number;
  endIndex: number;
  /** Estimated placement on the same clock as the step blocks. */
  startMs: number;
  endMs: number;
  durationMs: number;
}

function sceneName(step: JourneyStep): string | null {
  const name = step.scene?.trim();
  return name ? name : null;
}

export function sceneLabel(scene: string | null): string {
  return scene ?? UNASSIGNED_SCENE_LABEL;
}

/**
 * Group consecutive steps by scene. Steps without a scene form an explicit
 * "Unassigned" group so the scene lane still covers the whole step track and
 * the group can be moved or trimmed like any other contiguous block.
 */
export function groupScenes(steps: JourneyStep[]): SceneGroup[] {
  if (steps.length === 0) return [];
  const durations = stepDurations(steps);
  const starts = stepStarts(durations);
  const groups: SceneGroup[] = [];
  let groupStart = 0;
  let groupScene = sceneName(steps[0]!);
  let durationMs = 0;
  const pushGroup = (endIndex: number) => {
    const startMs = starts[groupStart] ?? 0;
    groups.push({
      scene: groupScene,
      label: sceneLabel(groupScene),
      startIndex: groupStart,
      endIndex,
      startMs,
      endMs: startMs + durationMs,
      durationMs,
    });
  };
  for (let index = 0; index < steps.length; index += 1) {
    const key = sceneName(steps[index]!);
    if (index > 0 && key !== groupScene) {
      pushGroup(index - 1);
      groupStart = index;
      groupScene = key;
      durationMs = 0;
    }
    durationMs += durations[index]!;
  }
  pushGroup(steps.length - 1);
  return groups;
}

/**
 * Move a whole contiguous scene group earlier or later by `delta` positions.
 * Steps inside the group keep their order and identity. An out-of-range move
 * returns the original array, so callers can skip an undo entry.
 */
export function moveScene(
  steps: JourneyStep[],
  scenePosition: number,
  delta: number,
): JourneyStep[] {
  if (!Number.isInteger(scenePosition) || !Number.isInteger(delta) || delta === 0) return steps;
  const groups = groupScenes(steps);
  const target = scenePosition + delta;
  if (scenePosition < 0 || scenePosition >= groups.length) return steps;
  if (target < 0 || target >= groups.length) return steps;
  const slices = groups.map((group) => steps.slice(group.startIndex, group.endIndex + 1));
  const [moved] = slices.splice(scenePosition, 1);
  if (!moved) return steps;
  slices.splice(target, 0, moved);
  return slices.flat();
}

/** The editable trailing hold of one step: wait duration or explicit/effective hold. */
export function stepHoldMs(step: JourneyStep): number {
  return step.action === 'wait'
    ? step.durationMs
    : (step.motion?.durationMs ?? effectiveHoldMs(step));
}

/** The trailing hold of a scene's last step, or null for an invalid position. */
export function sceneHoldMs(steps: JourneyStep[], scenePosition: number): number | null {
  const group = groupScenes(steps)[scenePosition];
  const last = group ? steps[group.endIndex] : undefined;
  return last ? stepHoldMs(last) : null;
}

/**
 * Safely trim a scene's end: only the last step's trailing hold changes, in
 * the same 0..5000 ms range as the inspector. Wait steps use `durationMs`;
 * other steps store a motion override, and keyframes that would fall past the
 * shorter span are clamped. Earlier steps and their timing never change.
 */
export function trimSceneHold(
  steps: JourneyStep[],
  scenePosition: number,
  deltaMs: number,
): JourneyStep[] {
  if (!Number.isInteger(scenePosition) || !Number.isFinite(deltaMs) || deltaMs === 0) return steps;
  const group = groupScenes(steps)[scenePosition];
  if (!group) return steps;
  const lastIndex = group.endIndex;
  const last = steps[lastIndex];
  if (!last) return steps;
  const current = stepHoldMs(last);
  const next = Math.min(MAX_STEP_HOLD_MS, Math.max(0, Math.round(current + deltaMs)));
  if (next === current) return steps;
  let updated: JourneyStep;
  if (last.action === 'wait') {
    updated = { ...last, durationMs: next } as JourneyStep;
  } else {
    const motion = last.motion ?? {};
    const keyframes = motion.keyframes ? clampKeyframesToSpan(motion.keyframes, next) : undefined;
    updated = {
      ...last,
      motion: {
        ...motion,
        durationMs: next,
        ...(keyframes === undefined ? {} : { keyframes }),
      },
    } as JourneyStep;
  }
  return steps.map((step, index) => (index === lastIndex ? updated : step));
}
