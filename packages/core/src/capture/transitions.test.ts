import { describe, expect, it } from 'vitest';
import type { TimelineEvent } from '../timeline.js';
import {
  activeSceneTransition,
  resolveSceneTransition,
  sceneTransitionBoundaries,
  sceneTransitionWindows,
} from './transitions.js';

const event = (type: 'wait' | 'click', tMs: number, scene?: string | null): TimelineEvent =>
  type === 'wait'
    ? { type, tMs, durationMs: 500, ...(scene === undefined ? {} : { scene }) }
    : {
        type,
        tMs,
        x: 100,
        y: 100,
        box: { x: 80, y: 80, width: 40, height: 40 },
        label: 'Save',
        ...(scene === undefined ? {} : { scene }),
      };

describe('scene transitions', () => {
  it('resolves cut and absent transitions to no visual blend', () => {
    expect(resolveSceneTransition(undefined)).toBeNull();
    expect(resolveSceneTransition({ kind: 'cut', durationMs: 400 })).toBeNull();
  });

  it('applies defaults and clamps transition durations', () => {
    expect(resolveSceneTransition({ kind: 'fade' })).toEqual({ kind: 'fade', durationMs: 500 });
    expect(resolveSceneTransition({ kind: 'wipe', durationMs: 20 })).toEqual({
      kind: 'wipe',
      durationMs: 100,
    });
    expect(resolveSceneTransition({ kind: 'dip', durationMs: 9_000 })).toEqual({
      kind: 'dip',
      durationMs: 2_000,
    });
  });

  it('finds boundaries only where the recorded scene label changes', () => {
    const boundaries = sceneTransitionBoundaries([
      { type: 'navigate', tMs: 100, url: 'http://app.test/', scene: 'Intro' },
      event('click', 500, 'Intro'),
      event('wait', 800, 'Details'),
      event('click', 1_400, 'Details'),
      event('wait', 1_800),
    ]);
    expect(boundaries).toEqual([
      { atMs: 800, scene: 'Details' },
      { atMs: 1_800, scene: null },
    ]);
  });

  it('ignores timelines without scene labels', () => {
    expect(sceneTransitionBoundaries([event('wait', 100), event('click', 500)])).toEqual([]);
    expect(
      sceneTransitionWindows([event('wait', 100), event('click', 500)], { kind: 'fade' }),
    ).toEqual([]);
  });

  it('keeps transition windows inside the gap to the next boundary', () => {
    const windows = sceneTransitionWindows(
      [
        event('wait', 100, 'Intro'),
        event('click', 1_000, 'Details'),
        event('click', 1_200, 'Closing'),
      ],
      { kind: 'fade', durationMs: 500 },
    );
    expect(windows).toEqual([
      { startMs: 1_000, endMs: 1_200, scene: 'Details' },
      { startMs: 1_200, endMs: 1_700, scene: 'Closing' },
    ]);
  });

  it('reports bounded linear progress for the active window only', () => {
    const windows = [{ startMs: 1_000, endMs: 1_500, scene: 'Details' }];
    expect(activeSceneTransition(windows, 900)).toBeNull();
    expect(activeSceneTransition(windows, 1_000)?.progress).toBe(0);
    expect(activeSceneTransition(windows, 1_250)?.progress).toBeCloseTo(0.5, 6);
    expect(activeSceneTransition(windows, 1_500)).toBeNull();
  });
});
