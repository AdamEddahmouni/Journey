import { describe, expect, it } from 'vitest';
import {
  clampKeyframesToSpan,
  effectiveHoldMs,
  estimateStepDurationMs,
  minimumReadingHoldMs,
  stepTimeline,
} from './duration.js';
import { stepSchema } from './schema.js';

const step = (raw: Record<string, unknown>) => stepSchema.parse({ id: 'step-001', ...raw });

describe('shared step duration', () => {
  it('uses the action defaults', () => {
    expect(estimateStepDurationMs(step({ action: 'navigate', url: 'http://localhost:3000' }))).toBe(
      900,
    );
    expect(
      estimateStepDurationMs(
        step({ action: 'click', target: { strategy: 'role', role: 'button', name: 'Save' } }),
      ),
    ).toBe(1_100);
    expect(
      estimateStepDurationMs(
        step({
          action: 'type',
          target: { strategy: 'role', role: 'textbox', name: 'Email' },
          text: 'hello',
        }),
      ),
    ).toBe(700 + 5 * 45 + (750 - 450));
  });

  it('keeps a minimum reading hold for target and typed text', () => {
    const save = step({
      action: 'click',
      target: { strategy: 'role', role: 'button', name: 'Save' },
    });
    expect(minimumReadingHoldMs(save)).toBe(500);
    expect(effectiveHoldMs(save)).toBe(862);
    const long = step({
      action: 'click',
      target: { strategy: 'role', role: 'button', name: 'Publish the quarterly revenue report' },
    });
    // 250 ms base + 5 words * 250 ms beats the 862 ms click hold.
    expect(minimumReadingHoldMs(long)).toBe(1_500);
    expect(effectiveHoldMs(long)).toBe(1_500);
    expect(estimateStepDurationMs(long)).toBe(238 + 1_500);
    // The floor survives a fast or reduced-motion pace base.
    expect(effectiveHoldMs(long, 0)).toBe(1_500);
    const huge = step({
      action: 'click',
      target: { strategy: 'role', role: 'button', name: Array(40).fill('word').join(' ') },
    });
    expect(minimumReadingHoldMs(huge)).toBe(5_000);
    expect(minimumReadingHoldMs(step({ action: 'navigate', url: 'http://localhost:3000' }))).toBe(
      0,
    );
  });

  it('lets an explicit motion duration replace the reading floor', () => {
    const long = step({
      action: 'type',
      target: { strategy: 'label', name: 'Workspace name' },
      text: 'Acme',
      motion: { durationMs: 100 },
    });
    // Explicit motion.durationMs is an intentional override, not a reading floor.
    expect(estimateStepDurationMs(long)).toBe(250 + 4 * 45 + 100);
  });

  it('uses an explicit wait, and a zero wait stays zero', () => {
    expect(estimateStepDurationMs(step({ action: 'wait', durationMs: 1_500 }))).toBe(1_500);
    expect(estimateStepDurationMs(step({ action: 'wait', durationMs: 0 }))).toBe(0);
  });

  it('lets a motion override replace the hold, not the action time', () => {
    expect(
      estimateStepDurationMs(
        step({
          action: 'click',
          target: { strategy: 'role', role: 'button', name: 'Save' },
          motion: { durationMs: 2_000 },
        }),
      ),
    ).toBe(238 + 2_000);
    // A wait is its own span: the Actor applies no extra hold to it.
    expect(
      estimateStepDurationMs(
        step({ action: 'wait', durationMs: 1_500, motion: { durationMs: 400 } }),
      ),
    ).toBe(1_500);
  });

  it('lays steps out from the same estimate', () => {
    const steps = [
      step({ action: 'navigate', url: 'http://localhost:3000' }),
      step({ action: 'wait', durationMs: 1_000 }),
      step({ action: 'wait', durationMs: 0 }),
      step({ action: 'wait', durationMs: 250 }),
    ];
    expect(stepTimeline(steps)).toEqual({ starts: [0, 900, 1_900, 1_900], totalMs: 2_150 });
  });
});

describe('keyframe span consistency', () => {
  it('clamps keyframes past the span and preserves order and fields', () => {
    const keyframes = [
      { atMs: 100, zoom: 1.1 },
      { atMs: 900, cursorX: 10, cursorY: 20 },
      { atMs: 1_200, easing: 'cubic' as const },
    ];
    expect(clampKeyframesToSpan(keyframes, 600)).toEqual([
      { atMs: 100, zoom: 1.1 },
      { atMs: 600, cursorX: 10, cursorY: 20 },
      { atMs: 600, easing: 'cubic' },
    ]);
  });

  it('returns the same array when nothing is out of span', () => {
    const keyframes = [{ atMs: 0, zoom: 1.2 }];
    expect(clampKeyframesToSpan(keyframes, 400)).toBe(keyframes);
  });
});
