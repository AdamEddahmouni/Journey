import type { CapturedFrame } from '../capture/index.js';
import { describe, expect, it } from 'vitest';
import { alignRun, describeStep } from './align.js';
import type { DriftProjectStep, DriftStepOutcome, DriftTimelineInput } from './types.js';

const frame = (file: string, time: number, extra: Partial<CapturedFrame> = {}): CapturedFrame => ({
  file,
  tMs: time,
  presentedAtMs: time,
  width: 64,
  height: 36,
  ...extra,
});

const timeline: DriftTimelineInput = {
  viewport: { width: 64, height: 36 },
  endedAtMs: 2_500,
  events: [
    { type: 'navigate', tMs: 0, url: 'http://app.test/' },
    {
      type: 'click',
      tMs: 1_000,
      x: 10,
      y: 10,
      box: null,
      label: 'Show',
    },
    { type: 'wait', tMs: 1_500, durationMs: 500 },
  ],
};

const steps: DriftProjectStep[] = [
  { id: 'nav', action: 'navigate', url: 'http://app.test/' },
  {
    id: 'scroll-skipped',
    action: 'scroll',
    target: { strategy: 'heading', name: 'Details' },
  },
  {
    id: 'show',
    action: 'click',
    target: { strategy: 'role', role: 'button', name: 'Show' },
  },
  {
    id: 'assert-visible',
    action: 'assert',
    target: { strategy: 'role', role: 'button', name: 'Show' },
    state: 'visible',
  },
  { id: 'wait', action: 'wait', durationMs: 500 },
];

const frames = [
  frame('001.png', 100),
  frame('002.png', 900),
  frame('003.png', 1_200),
  frame('004.png', 2_000),
  frame('005.png', 2_400),
];

describe('semantic step alignment', () => {
  it('selects the settled frame before the next step starts, not by time proximity', () => {
    const result = alignRun({ steps, timeline, frames });
    expect(result.steps.map((step) => [step.stepId, step.frame?.file ?? null])).toEqual([
      // Navigate settles just before the click at 1000 ms -> frame at 900 ms.
      ['nav', '002.png'],
      // A suppressed scroll records no event and shares the preceding settled state.
      ['scroll-skipped', '002.png'],
      // Click settles just before the wait at 1500 ms -> frame at 1200 ms.
      ['show', '003.png'],
      // An assert has no event; it observes the state after the click.
      ['assert-visible', '003.png'],
      // The final step settles at the end of the run.
      ['wait', '005.png'],
    ]);
  });

  it('records step start and settled times deterministically', () => {
    const result = alignRun({ steps, timeline, frames });
    expect(result.steps.map((step) => [step.stepId, step.startMs, step.settledAtMs])).toEqual([
      ['nav', 0, 999],
      ['scroll-skipped', 0, 999],
      ['show', 1_000, 1_499],
      ['assert-visible', 1_000, 1_499],
      ['wait', 1_500, 2_500],
    ]);
    expect(result.frameMissingStepIds).toEqual([]);
    expect(result.steps.every((step) => step.frameSource === 'timeline')).toBe(true);
  });

  it('never picks a frame from the future', () => {
    const futureOnly = [frame('late.png', 5_000)];
    const result = alignRun({
      steps: [steps[0]!],
      timeline: {
        endedAtMs: 2_000,
        events: [{ type: 'navigate', tMs: 0, url: 'http://app.test/' }],
      },
      frames: futureOnly,
    });
    // The pre-navigation frame logic keeps the only frame when nothing else
    // exists, but it is later than the run end, so no settled state exists.
    // applicationFrames removes nothing before a navigation at 0 when the
    // frame is later, so verify the selected frame is never after the end:
    expect(result.steps[0]!.settledAtMs).toBe(2_000);
    const picked = result.steps[0]!.frame;
    if (picked !== null) {
      expect(picked.presentedAtMs ?? picked.tMs).toBeLessThanOrEqual(2_000);
    } else {
      expect(result.frameMissingStepIds).toEqual(['nav']);
    }
  });

  it('reports steps with no settled frame instead of borrowing a later one', () => {
    const result = alignRun({
      steps: [steps[0]!, steps[2]!],
      timeline,
      frames: [frame('before.png', 100), frame('after-end.png', 9_000)],
      // The frame after the run end cannot settle either step.
    });
    // The navigation at 0 keeps the 100 ms frame for nav (settled at 999);
    // the click settles at 1600? No: click has no later event, settled at
    // endedAtMs 2500, and the 9000 ms frame is in the future.
    expect(result.steps[0]!.frame?.file).toBe('before.png');
    expect(result.steps[1]!.frame?.file).toBe('before.png');
    expect(result.frameMissingStepIds).toEqual([]);

    const missing = alignRun({
      steps: [steps[0]!],
      timeline: {
        endedAtMs: 500,
        events: [{ type: 'navigate', tMs: 0, url: 'http://app.test/' }],
      },
      // The only frame arrives after the run end: no frame can settle step one.
      frames: [frame('future.png', 1_500)],
    });
    expect(missing.steps[0]!.frame).toBeNull();
    expect(missing.steps[0]!.frameSource).toBe('none');
    expect(missing.frameMissingStepIds).toEqual(['nav']);
  });

  it('prefers tagged step frames (desktop recordings) with the after phase', () => {
    const desktopSteps: DriftProjectStep[] = [
      {
        id: 'a1',
        action: 'desktop',
        desktop: { kind: 'pointer', id: 'a1', gesture: { type: 'click' } },
      },
      {
        id: 'a2',
        action: 'desktop',
        desktop: { kind: 'keys', id: 'a2', input: { type: 'text', text: 'x' } },
      },
    ];
    const taggedFrames = [
      frame('001.png', 100, { stepId: 'a1', phase: 'before' }),
      frame('002.png', 200, { stepId: 'a1', phase: 'after' }),
      frame('003.png', 300, { stepId: 'a2', phase: 'after' }),
      frame('004.png', 400),
    ];
    const result = alignRun({
      steps: desktopSteps,
      timeline: { endedAtMs: 500, events: [{ type: 'navigate', tMs: 0, url: 'http://app.test/' }] },
      frames: taggedFrames,
    });
    expect(result.steps[0]).toMatchObject({
      stepId: 'a1',
      frame: { file: '002.png' },
      frameSource: 'tagged',
    });
    expect(result.steps[1]).toMatchObject({
      stepId: 'a2',
      frame: { file: '003.png' },
      frameSource: 'tagged',
    });
  });

  it('attaches outcomes to matching steps and reports orphan outcomes', () => {
    const outcomes: DriftStepOutcome[] = [
      { stepId: 'show', status: 'failed', code: 'wrong-outcome', reason: 'counter stayed 0' },
      { stepId: 'ghost', status: 'missing' },
    ];
    const result = alignRun({ steps, timeline, frames, outcomes });
    expect(result.steps.find((step) => step.stepId === 'show')?.outcome).toEqual(outcomes[0]);
    expect(result.orphanOutcomeStepIds).toEqual(['ghost']);
    expect(result.steps.find((step) => step.stepId === 'nav')?.outcome).toBeNull();
  });

  it('does not repeat a control already matched and skips unrelated events', () => {
    const twoClicks: DriftProjectStep[] = [
      { id: 'first', action: 'click', target: { strategy: 'text', text: 'One' } },
      { id: 'second', action: 'click', target: { strategy: 'text', text: 'Two' } },
    ];
    const clickEvents = [
      { type: 'click' as const, tMs: 100, x: 1, y: 1, box: null, label: 'One' },
      { type: 'navigate' as const, tMs: 150, url: 'http://app.test/next' },
      { type: 'click' as const, tMs: 600, x: 2, y: 2, box: null, label: 'Two' },
    ];
    const result = alignRun({
      steps: twoClicks,
      timeline: { endedAtMs: 900, events: clickEvents },
      frames: [frame('a.png', 50), frame('b.png', 400), frame('c.png', 800)],
    });
    expect(result.steps.map((step) => [step.stepId, step.startMs, step.frame?.file])).toEqual([
      ['first', 100, 'b.png'],
      ['second', 600, 'c.png'],
    ]);
  });

  it('describes steps from their targets and actions', () => {
    expect(describeStep({ id: 'n', action: 'navigate', url: 'http://app.test/' })).toBe(
      'navigate http://app.test/',
    );
    expect(describeStep({ id: 'w', action: 'wait', durationMs: 250 })).toBe('wait 250 ms');
    expect(describeStep(steps[2]!)).toBe('click button "Show"');
    expect(
      describeStep({ id: 'x', action: 'hover', target: { strategy: 'label', name: 'Menu' } }),
    ).toBe('hover label "Menu"');
    expect(
      describeStep({ id: 't', action: 'type', target: { strategy: 'testId', value: 'q' } }),
    ).toBe('type test id "q"');
    expect(
      describeStep({ id: 'c', action: 'click', target: { strategy: 'css', selector: '#go' } }),
    ).toBe('click css "#go"');
    expect(describeStep({ id: 'd', action: 'desktop', desktop: { kind: 'pointer' } })).toBe(
      'desktop pointer',
    );
  });
});
