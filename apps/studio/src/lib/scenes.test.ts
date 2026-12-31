import {
  effectiveHoldMs,
  estimateStepDurationMs,
  stepSchema,
  type JourneyStep,
} from '@journey/protocol';
import { describe, expect, it } from 'vitest';
import {
  MAX_STEP_HOLD_MS,
  SCENE_TRIM_STEP_MS,
  UNASSIGNED_SCENE_LABEL,
  groupScenes,
  moveScene,
  sceneHoldMs,
  sceneLabel,
  stepHoldMs,
  trimSceneHold,
} from './scenes.js';
import { stepDurations } from './timeline.js';

const step = (raw: Record<string, unknown>): JourneyStep =>
  stepSchema.parse({ id: 'step-1', ...raw });

const steps: JourneyStep[] = [
  step({ id: 'open-1', action: 'wait', durationMs: 500, scene: 'opening' }),
  step({ id: 'open-2', action: 'wait', durationMs: 250, scene: 'opening' }),
  step({ id: 'demo-1', action: 'wait', durationMs: 400, scene: 'demo' }),
  step({ id: 'none-1', action: 'wait', durationMs: 100 }),
  step({ id: 'none-2', action: 'wait', durationMs: 200, scene: '   ' }),
  step({ id: 'close-1', action: 'wait', durationMs: 300, scene: 'closing' }),
];

describe('scene grouping', () => {
  it('groups consecutive steps by trimmed scene name and includes unassigned steps', () => {
    const groups = groupScenes(steps);
    expect(groups.map((group) => [group.label, group.startIndex, group.endIndex])).toEqual([
      ['opening', 0, 1],
      ['demo', 2, 2],
      [UNASSIGNED_SCENE_LABEL, 3, 4],
      ['closing', 5, 5],
    ]);
    expect(sceneLabel(null)).toBe(UNASSIGNED_SCENE_LABEL);
    expect(sceneLabel('intro')).toBe('intro');
  });

  it('uses the shared step durations and cumulative starts for each group', () => {
    const durations = stepDurations(steps);
    const groups = groupScenes(steps);
    expect(groups[0]).toMatchObject({
      startMs: 0,
      durationMs: durations[0]! + durations[1]!,
      endMs: durations[0]! + durations[1]!,
    });
    expect(groups[1]!.startMs).toBe(durations[0]! + durations[1]!);
    expect(groups[1]!.durationMs).toBe(durations[2]!);
    expect(groups[2]!.startMs).toBe(durations[0]! + durations[1]! + durations[2]!);
    expect(groups[3]!.endMs).toBe(durations.reduce((sum, value) => sum + value, 0));
  });

  it('returns no groups for an empty sequence', () => {
    expect(groupScenes([])).toEqual([]);
  });
});

describe('scene reordering', () => {
  it('moves a whole scene group later while preserving step order inside it', () => {
    const moved = moveScene(steps, 0, 1);
    expect(moved.map((item) => item.id)).toEqual([
      'demo-1',
      'open-1',
      'open-2',
      'none-1',
      'none-2',
      'close-1',
    ]);
    expect(moved[1]).toBe(steps[0]);
    expect(moved[2]).toBe(steps[1]);
    expect(groupScenes(moved).map((group) => group.label)).toEqual([
      'demo',
      'opening',
      UNASSIGNED_SCENE_LABEL,
      'closing',
    ]);
  });

  it('moves unassigned groups and supports multi-position moves', () => {
    const moved = moveScene(steps, 2, -1);
    expect(moved.map((item) => item.id)).toEqual([
      'open-1',
      'open-2',
      'none-1',
      'none-2',
      'demo-1',
      'close-1',
    ]);
    expect(
      moveScene(steps, 0, 2)
        .map((item) => item.id)
        .slice(0, 4),
    ).toEqual(['demo-1', 'none-1', 'none-2', 'open-1']);
  });

  it('returns the original array at boundaries and for invalid requests', () => {
    expect(moveScene(steps, 0, -1)).toBe(steps);
    expect(moveScene(steps, 3, 1)).toBe(steps);
    expect(moveScene(steps, 0, 0)).toBe(steps);
    expect(moveScene(steps, -1, 1)).toBe(steps);
    expect(moveScene(steps, 1.5, 1)).toBe(steps);
    expect(moveScene(steps, 0, 9)).toBe(steps);
  });
});

describe('safe scene trimming', () => {
  it('reads the trailing hold of a scene', () => {
    expect(sceneHoldMs(steps, 0)).toBe(250);
    expect(sceneHoldMs(steps, 2)).toBe(200);
    expect(sceneHoldMs(steps, 4)).toBeNull();
    expect(sceneHoldMs(steps, -1)).toBeNull();
  });

  it('extends a wait step by changing only the last step duration', () => {
    const trimmed = trimSceneHold(steps, 0, SCENE_TRIM_STEP_MS);
    expect(trimmed).not.toBe(steps);
    expect(trimmed[1]).not.toBe(steps[1]);
    expect((trimmed[1] as Extract<JourneyStep, { action: 'wait' }>).durationMs).toBe(500);
    expect(trimmed[0]).toBe(steps[0]);
    expect(trimmed[2]).toBe(steps[2]);
    expect(steps[1]).toBe(steps[1]);
  });

  it('clamps trims to the 0..5000 ms hold bounds and skips no-op trims', () => {
    const floor = trimSceneHold(steps, 1, -10_000);
    expect((floor[2] as Extract<JourneyStep, { action: 'wait' }>).durationMs).toBe(0);
    const short = trimSceneHold([step({ action: 'wait', durationMs: 100, scene: 'a' })], 0, -250);
    expect((short[0] as Extract<JourneyStep, { action: 'wait' }>).durationMs).toBe(0);
    const long = trimSceneHold([step({ action: 'wait', durationMs: 4_900, scene: 'a' })], 0, 250);
    expect((long[0] as Extract<JourneyStep, { action: 'wait' }>).durationMs).toBe(MAX_STEP_HOLD_MS);
    expect(trimSceneHold(steps, 0, 0)).toBe(steps);
    expect(trimSceneHold(steps, 99, 250)).toBe(steps);
    const atFloor = [step({ action: 'wait', durationMs: 0, scene: 'a' })];
    expect(trimSceneHold(atFloor, 0, -250)).toBe(atFloor);
  });

  it('stores non-wait holds as a motion override and clamps keyframes to the new span', () => {
    const click = step({
      id: 'click',
      action: 'click',
      scene: 'detail',
      target: { strategy: 'role', role: 'button', name: 'Save' },
      motion: {
        zoom: 1.2,
        durationMs: 600,
        keyframes: [
          { atMs: 200, zoom: 1.1 },
          { atMs: 500, zoom: 1.3 },
        ],
      },
    });
    expect(stepHoldMs(click)).toBe(600);
    const trimmed = trimSceneHold([click], 0, -250);
    const motion = trimmed[0]!.motion;
    expect(motion?.durationMs).toBe(350);
    expect(motion?.zoom).toBe(1.2);
    expect(motion?.keyframes?.map((keyframe) => keyframe.atMs)).toEqual([200, 350]);
    // The original step and its keyframes are untouched.
    expect(click.motion?.durationMs).toBe(600);
    expect(click.motion?.keyframes?.map((keyframe) => keyframe.atMs)).toEqual([200, 500]);
  });

  it('changes a non-wait step by the requested trim when no hold is explicit', () => {
    const click = step({
      action: 'click',
      scene: 'detail',
      target: { strategy: 'role', role: 'button', name: 'Save' },
    });
    const before = estimateStepDurationMs(click);
    expect(stepHoldMs(click)).toBe(effectiveHoldMs(click));
    const extended = trimSceneHold([click], 0, SCENE_TRIM_STEP_MS);
    expect(extended[0]!.motion?.durationMs).toBe(effectiveHoldMs(click) + SCENE_TRIM_STEP_MS);
    expect(estimateStepDurationMs(extended[0]!)).toBe(before + SCENE_TRIM_STEP_MS);
    const shortened = trimSceneHold([click], 0, -SCENE_TRIM_STEP_MS);
    expect(estimateStepDurationMs(shortened[0]!)).toBe(before - SCENE_TRIM_STEP_MS);

    const scroll = step({
      action: 'scroll',
      scene: 'detail',
      target: { strategy: 'role', role: 'button', name: 'Feed' },
    });
    const scrollBefore = estimateStepDurationMs(scroll);
    const scrollShort = trimSceneHold([scroll], 0, -SCENE_TRIM_STEP_MS);
    expect(estimateStepDurationMs(scrollShort[0]!)).toBe(scrollBefore - SCENE_TRIM_STEP_MS);
  });
});
