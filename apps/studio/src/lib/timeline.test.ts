import { stepSchema, type JourneyStep } from '@journey/protocol';
import { describe, expect, it } from 'vitest';
import {
  activeStepIndex,
  formatTime,
  keyframeLeftPercent,
  keyframeMsFromDrag,
  keyframeTrackPercent,
  nextZoom,
  sceneColor,
  seekMs,
  snapTimelineMs,
  stepDurations,
  stepStarts,
  timelineKeyCommands,
  timelineTotalMs,
} from './timeline.js';

const step = (raw: Record<string, unknown>): JourneyStep =>
  stepSchema.parse({ id: 'step-1', ...raw });
const click: JourneyStep = step({
  action: 'click',
  target: { strategy: 'role', role: 'button', name: 'Save' },
});

describe('timeline layout', () => {
  it('lays steps out from the shared durations plus a tail', () => {
    const steps = [click, step({ action: 'wait', durationMs: 1_000 })];
    const durations = stepDurations(steps);
    // The click span is the shared estimate (@journey/protocol duration.ts).
    expect(durations).toEqual([1_100, 1_000]);
    expect(stepStarts(durations)).toEqual([0, 1_100]);
    expect(timelineTotalMs(durations)).toBe(2_400);
  });

  it('clamps zero-length steps to a clickable block', () => {
    expect(stepDurations([step({ action: 'wait', durationMs: 0 })])).toEqual([1]);
  });

  it('finds the step under the playhead', () => {
    const starts = [0, 800, 1_800];
    expect(activeStepIndex(starts, 0, 3)).toBe(0);
    expect(activeStepIndex(starts, 900, 3)).toBe(1);
    expect(activeStepIndex(starts, 5_000, 3)).toBe(2);
    expect(activeStepIndex([], 0, 0)).toBeNull();
  });

  it('maps a pointer position to a clamped time', () => {
    const track = { left: 100, width: 200 };
    expect(seekMs(100, track, 1_000)).toBe(0);
    expect(seekMs(200, track, 1_000)).toBe(500);
    expect(seekMs(50, track, 1_000)).toBe(0);
    expect(seekMs(400, track, 1_000)).toBe(1_000);
  });

  it('positions keyframes inside their span', () => {
    expect(keyframeLeftPercent(0, 800)).toBe(0);
    expect(keyframeLeftPercent(400, 800)).toBe(50);
    expect(keyframeLeftPercent(2_000, 800)).toBe(100);
    expect(keyframeLeftPercent(10, 0)).toBe(100);
  });

  it('formats and colours deterministically', () => {
    expect(formatTime(0)).toBe('0:00.0');
    expect(formatTime(65_400)).toBe('1:05.4');
    // Rounded to tenths before splitting, so this is not "0:60.0".
    expect(formatTime(59_960)).toBe('1:00.0');
    expect(sceneColor('opening')).toBe(sceneColor('opening'));
    expect(sceneColor('opening')).not.toBe(sceneColor('conclusion'));
    expect(sceneColor(undefined)).toContain('timeline-neutral');
  });

  it('places a keyframe on the whole track, not just its block', () => {
    const starts = [0, 800, 1_800];
    expect(keyframeTrackPercent(starts, 1, 400, 2_100)).toBeCloseTo((1_200 / 2_100) * 100);
    expect(keyframeTrackPercent(starts, 2, 10_000, 2_100)).toBe(100);
  });

  it('snaps a dragged keyframe to the grid inside its span', () => {
    expect(snapTimelineMs(-40, 800)).toBe(0);
    expect(snapTimelineMs(404, 800)).toBe(400);
    expect(snapTimelineMs(424, 800)).toBe(400);
    expect(snapTimelineMs(426, 800)).toBe(450);
    expect(snapTimelineMs(790, 800)).toBe(800);
    expect(snapTimelineMs(900, 800)).toBe(800);
    // 100 px of a 500 px track over 2 000 ms is 400 ms.
    expect(keyframeMsFromDrag(100, 100, 500, 2_000, 800)).toBe(500);
  });

  it('cycles zoom levels within their bounds', () => {
    expect(nextZoom(1, 1)).toBe(1.5);
    expect(nextZoom(1, -1)).toBe(1);
    expect(nextZoom(4, 1)).toBe(4);
    expect(nextZoom(2, -1)).toBe(1.5);
  });
});

describe('timeline keyboard contract', () => {
  const context = { stepCount: 3, selectedIndex: null, activeIndex: 1, totalMs: 5_000 };

  it('moves selection from the active step when nothing is selected', () => {
    expect(timelineKeyCommands('ArrowRight', context)).toEqual([{ type: 'select', index: 2 }]);
    expect(timelineKeyCommands('ArrowLeft', context)).toEqual([{ type: 'select', index: 0 }]);
  });

  it('bounds the selection at both ends', () => {
    expect(timelineKeyCommands('ArrowRight', { ...context, selectedIndex: 2 })).toEqual([
      { type: 'select', index: 2 },
    ]);
    expect(timelineKeyCommands('ArrowLeft', { ...context, selectedIndex: 0 })).toEqual([
      { type: 'select', index: 0 },
    ]);
  });

  it('seeks to the edges with Home and End', () => {
    expect(timelineKeyCommands('Home', context)).toEqual([
      { type: 'select', index: 0 },
      { type: 'seek', ms: 0 },
    ]);
    expect(timelineKeyCommands('End', context)).toEqual([
      { type: 'select', index: 2 },
      { type: 'seek', ms: 5_000 },
    ]);
  });

  it('toggles playback and adjusts only the selected hold', () => {
    expect(timelineKeyCommands(' ', context)).toEqual([{ type: 'toggle-play' }]);
    expect(timelineKeyCommands('+', context)).toEqual([]);
    expect(timelineKeyCommands('-', { ...context, selectedIndex: 1 })).toEqual([
      { type: 'adjust-hold', index: 1, deltaMs: -100 },
    ]);
  });

  it('ignores keys it does not own and an empty timeline', () => {
    expect(timelineKeyCommands('a', context)).toEqual([]);
    expect(timelineKeyCommands('Enter', context)).toEqual([]);
    expect(timelineKeyCommands('ArrowRight', { ...context, stepCount: 0 })).toEqual([]);
  });
});
