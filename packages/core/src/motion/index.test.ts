import { describe, expect, it } from 'vitest';
import type { Box, TimelineEvent } from '../timeline.js';
import {
  applyKeyframeMotion,
  cameraAt,
  cameraForBox,
  clickRipples,
  cursorAt,
  DEFAULT_MOTION_PROFILE,
  easeInOutCubic,
  fittsDurationMs,
  minimumJerk,
  motionProfileForMode,
  planCamera,
  planCursor,
} from './index.js';

const viewport = { width: 1600, height: 900 };

const box = (x: number, y: number, width: number, height: number): Box => ({
  x,
  y,
  width,
  height,
});

const pointer = (
  type: 'click' | 'hover' | 'type' | 'select' | 'focus',
  tMs: number,
  target: Box,
  motion?: { zoom?: number; durationMs?: number },
): TimelineEvent => ({
  type,
  tMs,
  x: target.x + target.width / 2,
  y: target.y + target.height / 2,
  box: target,
  label: null,
  ...(motion ? { motion } : {}),
});

const events: TimelineEvent[] = [
  { type: 'navigate', tMs: 0, url: 'http://localhost:3000' },
  pointer('click', 1_000, box(300, 250, 200, 100)),
  { type: 'scroll', tMs: 1_800, fromY: 0, toY: 500, durationMs: 800 },
  pointer('focus', 3_000, box(1_100, 500, 200, 200)),
];

describe('motion math', () => {
  it('eases from 0 to 1 with fixed endpoints', () => {
    expect(easeInOutCubic(0)).toBe(0);
    expect(easeInOutCubic(1)).toBe(1);
    expect(easeInOutCubic(0.5)).toBe(0.5);
    expect(easeInOutCubic(0.25)).toBeLessThan(0.25);
  });

  it('minimum jerk keeps endpoints and a symmetric bell', () => {
    expect(minimumJerk(0)).toBe(0);
    expect(minimumJerk(1)).toBe(1);
    expect(minimumJerk(0.5)).toBeCloseTo(0.5, 6);
    expect(minimumJerk(0.2)).toBeLessThan(0.2);
    expect(minimumJerk(0.8)).toBeGreaterThan(0.8);
    let previous = 0;
    for (let t = 0.05; t <= 1; t += 0.05) {
      const value = minimumJerk(t);
      expect(value).toBeGreaterThanOrEqual(previous);
      previous = value;
    }
  });

  it('Fitts duration grows with distance and shrinks with target size', () => {
    const near = fittsDurationMs(100, 40);
    const far = fittsDurationMs(800, 40);
    const big = fittsDurationMs(800, 200);
    expect(far).toBeGreaterThan(near);
    expect(big).toBeLessThan(far);
    expect(far).toBeLessThanOrEqual(DEFAULT_MOTION_PROFILE.cursorMaxMs);
    expect(near).toBeGreaterThanOrEqual(DEFAULT_MOTION_PROFILE.cursorMinMs);
  });

  it('zooms in on a small target and clamps its center to the viewport', () => {
    const edge = cameraForBox(box(0, 0, 50, 50), viewport);
    expect(edge.zoom).toBeGreaterThan(1);
    expect(edge.cx).toBeGreaterThanOrEqual(viewport.width / (2 * edge.zoom));
    expect(edge.cy).toBeGreaterThanOrEqual(viewport.height / (2 * edge.zoom));
  });

  it('never zooms past the profile bounds or crops a large target', () => {
    const huge = cameraForBox(box(0, 0, 1_600, 900), viewport);
    expect(huge.zoom).toBe(1);
    const tiny = cameraForBox(box(700, 400, 8, 8), viewport);
    expect(tiny.zoom).toBe(DEFAULT_MOTION_PROFILE.zoomMax);
    // An explicit zoom is a cap: it cannot force a crop of a large target.
    const capped = cameraForBox(box(200, 100, 1_400, 700), viewport, DEFAULT_MOTION_PROFILE, 1.5);
    expect(capped.zoom).toBe(1);
    const halfWidth = viewport.width / (2 * capped.zoom);
    expect(capped.cx - halfWidth).toBeLessThanOrEqual(200);
    expect(capped.cx + halfWidth).toBeGreaterThanOrEqual(1_600);
  });

  it('honours an explicit zoom even when hysteresis would ignore it', () => {
    const two: TimelineEvent[] = [
      pointer('click', 1_000, box(100, 100, 40, 40)),
      pointer('click', 5_000, box(300, 200, 760, 300)),
    ];
    const withZoom: TimelineEvent[] = [
      two[0]!,
      pointer('click', 5_000, box(300, 200, 760, 300), { zoom: 1.42 }),
    ];
    const keyframes = planCamera(withZoom, viewport);
    expect(cameraAt(keyframes, 5_000).zoom).toBeCloseTo(1.42, 5);
    expect(cameraAt(planCamera(two, viewport), 5_000).zoom).toBe(DEFAULT_MOTION_PROFILE.zoomMax);
  });

  it('settles the camera at the target exactly when the action happens', () => {
    const keyframes = planCamera(events, viewport);
    const atClick = cameraAt(keyframes, 1_000);
    const target = cameraForBox(box(300, 250, 200, 100), viewport);
    expect(atClick.zoom).toBeCloseTo(target.zoom, 5);
    expect(atClick.cx).toBeCloseTo(target.cx, 5);
    expect(atClick.cy).toBeCloseTo(target.cy, 5);
  });

  it('keeps the target inside the framed viewport when it is framed', () => {
    const keyframes = planCamera(events, viewport);
    for (const event of events) {
      if (!('box' in event) || !event.box) continue;
      const camera = cameraAt(keyframes, event.tMs);
      const halfWidth = viewport.width / (2 * camera.zoom);
      const halfHeight = viewport.height / (2 * camera.zoom);
      expect(event.box.x).toBeGreaterThanOrEqual(camera.cx - halfWidth - 0.001);
      expect(event.box.y).toBeGreaterThanOrEqual(camera.cy - halfHeight - 0.001);
      expect(event.box.x + event.box.width).toBeLessThanOrEqual(camera.cx + halfWidth + 0.001);
      expect(event.box.y + event.box.height).toBeLessThanOrEqual(camera.cy + halfHeight + 0.001);
    }
  });

  it('returns to a held state between interactions', () => {
    const keyframes = planCamera(events, viewport);
    expect(cameraAt(keyframes, 0).zoom).toBe(1);
    expect(cameraAt(keyframes, 1_500).zoom).toBeGreaterThan(1);
  });

  it('frames a target together with its captured context region', () => {
    const viewport = { width: 1_920, height: 1_080 };
    // A top-right header button: target-only zoom used to crop the page title.
    const target = box(1_195, 25, 150, 33);
    const context = box(490, 0, 940, 85);
    const framed = cameraForBox(
      target,
      viewport,
      DEFAULT_MOTION_PROFILE,
      undefined,
      'follow',
      context,
    );
    const halfWidth = viewport.width / (2 * framed.zoom);
    const halfHeight = viewport.height / (2 * framed.zoom);
    expect(framed.cx - halfWidth).toBeLessThanOrEqual(context.x);
    expect(framed.cx + halfWidth).toBeGreaterThanOrEqual(context.x + context.width);
    expect(framed.cy - halfHeight).toBeLessThanOrEqual(context.y);
    expect(framed.cy + halfHeight).toBeGreaterThanOrEqual(context.y + context.height);
    expect(framed.zoom).toBeGreaterThan(1);
    // Without context the legacy target-only framing is unchanged.
    const legacy = cameraForBox(target, viewport);
    expect(legacy.zoom).toBeGreaterThan(framed.zoom);
    expect(legacy.cx).toBeGreaterThan(framed.cx);
  });

  it('keeps a target inside the frame when the context is larger than zoomMax', () => {
    const viewport = { width: 1_920, height: 1_080 };
    const target = box(1_700, 900, 100, 40);
    const context = box(0, 0, 1_920, 1_080);
    const framed = cameraForBox(
      target,
      viewport,
      DEFAULT_MOTION_PROFILE,
      undefined,
      'follow',
      context,
    );
    const halfWidth = viewport.width / (2 * framed.zoom);
    const halfHeight = viewport.height / (2 * framed.zoom);
    expect(framed.zoom).toBe(1);
    expect(target.x).toBeGreaterThanOrEqual(framed.cx - halfWidth);
    expect(target.x + target.width).toBeLessThanOrEqual(framed.cx + halfWidth);
    expect(target.y).toBeGreaterThanOrEqual(framed.cy - halfHeight);
    expect(target.y + target.height).toBeLessThanOrEqual(framed.cy + halfHeight);
  });

  it('does not merge dialog and page contexts when emphasis would collapse', () => {
    const viewport = { width: 1_920, height: 1_080 };
    const invite = {
      ...pointer('click', 1_000, box(593, 328, 118, 33)),
      contextBox: box(550, 0, 820, 497),
    } as TimelineEvent;
    const close = {
      ...pointer('click', 2_297, box(860, 597, 109, 35)),
      contextBox: box(730, 371, 460, 339),
    } as TimelineEvent;
    const camera = planCamera(
      [{ type: 'navigate', tMs: 301, url: 'http://localhost:3000' }, invite, close],
      viewport,
    );
    const inviteShot = cameraAt(camera, 1_000);
    const closeShot = cameraAt(camera, 2_297);
    expect(inviteShot.zoom).toBeGreaterThan(1.3);
    expect(closeShot.zoom).toBeGreaterThan(1.2);
    expect(closeShot.zoom).not.toBeCloseTo(inviteShot.zoom, 1);
  });

  it('does not flatten a dialog shot by unioning it with the page context', () => {
    const viewport = { width: 1_920, height: 1_080 };
    const invite = {
      ...pointer('click', 1_000, box(593, 328, 118, 33)),
      contextBox: box(550, 0, 820, 497),
    } as TimelineEvent;
    const close = {
      ...pointer('click', 2_297, box(860, 597, 109, 35)),
      contextBox: box(730, 371, 460, 339),
    } as TimelineEvent;
    const camera = planCamera(
      [{ type: 'navigate', tMs: 301, url: 'http://localhost:3000' }, invite, close],
      viewport,
    );
    const atInvite = cameraAt(camera, 1_000);
    const atClose = cameraAt(camera, 2_297);
    expect(atInvite.zoom).toBeGreaterThan(1.2);
    expect(atClose.zoom).toBeGreaterThan(1.3);
    const dialog = box(730, 371, 460, 339);
    const halfWidth = viewport.width / (2 * atClose.zoom);
    const halfHeight = viewport.height / (2 * atClose.zoom);
    expect(dialog.x).toBeGreaterThanOrEqual(atClose.cx - halfWidth - 0.5);
    expect(dialog.y).toBeGreaterThanOrEqual(atClose.cy - halfHeight - 0.5);
    expect(dialog.x + dialog.width).toBeLessThanOrEqual(atClose.cx + halfWidth + 0.5);
    expect(dialog.y + dialog.height).toBeLessThanOrEqual(atClose.cy + halfHeight + 0.5);
  });

  it('keeps one shot when nearby fields share the same form context', () => {
    const viewport = { width: 1_920, height: 1_080 };
    const context = box(600, 0, 720, 654);
    const typed = {
      ...pointer('type', 1_000, box(643, 338, 634, 44)),
      contextBox: context,
    } as TimelineEvent;
    const continued = {
      ...pointer('click', 2_100, box(643, 556, 90, 35)),
      contextBox: context,
    } as TimelineEvent;
    const camera = planCamera(
      [{ type: 'navigate', tMs: 300, url: 'http://localhost:3000' }, typed, continued],
      viewport,
    );
    expect(cameraAt(camera, 1_000).zoom).toBeCloseTo(cameraAt(camera, 2_100).zoom, 5);
    expect(cameraAt(camera, 1_000).zoom).toBeGreaterThan(1.1);
  });

  it('releases a dialog crop after the last interaction instead of a trailing wait', () => {
    const viewport = { width: 1_920, height: 1_080 };
    const camera = planCamera(
      [
        { type: 'navigate', tMs: 301, url: 'http://localhost:3000' },
        {
          ...pointer('click', 1_000, box(593, 328, 118, 33)),
          contextBox: box(550, 0, 820, 497),
        } as TimelineEvent,
        {
          ...pointer('click', 2_297, box(860, 597, 109, 35)),
          contextBox: box(730, 371, 460, 339),
        } as TimelineEvent,
        { type: 'wait', tMs: 3_565, durationMs: 400 },
      ],
      viewport,
    );
    expect(cameraAt(camera, 2_297).zoom).toBeGreaterThan(1.3);
    expect(cameraAt(camera, 3_400).zoom).toBe(1);
  });

  it('does not zoom in when a navigation would whip the camera back out', () => {
    const viewport = { width: 1_920, height: 1_080 };
    const events: TimelineEvent[] = [
      { type: 'navigate', tMs: 300, url: 'http://localhost:3000' },
      {
        ...pointer('click', 1_000, box(1_222, 20, 86, 40)),
        contextBox: box(490, 0, 940, 81),
      } as TimelineEvent,
      { type: 'navigate', tMs: 1_190, url: 'http://localhost:3000/reports' },
    ];
    const camera = planCamera(events, viewport);
    expect(cameraAt(camera, 1_000).zoom).toBe(1);
    expect(cameraAt(camera, 1_190).zoom).toBe(1);
  });

  it('uses a captured context box from timeline events in the planned camera', () => {
    const viewport = { width: 1_920, height: 1_080 };
    const event = {
      ...pointer('click', 1_000, box(1_195, 25, 150, 33)),
      contextBox: box(490, 0, 940, 85),
    } as TimelineEvent;
    const keyframes = planCamera([event], viewport);
    const atClick = cameraAt(keyframes, 1_000);
    const context = box(490, 0, 940, 85);
    const halfWidth = viewport.width / (2 * atClick.zoom);
    expect(atClick.cx - halfWidth).toBeLessThanOrEqual(context.x);
    expect(atClick.cx + halfWidth).toBeGreaterThanOrEqual(context.x + context.width);
  });

  it('shares one stable shot between nearby interactions', () => {
    const nearby: TimelineEvent[] = [
      pointer('type', 1_000, box(100, 100, 180, 36)),
      pointer('type', 2_000, box(320, 100, 180, 36)),
      pointer('type', 3_000, box(540, 100, 180, 36)),
    ];
    const keyframes = planCamera(nearby, viewport);
    const a = cameraAt(keyframes, 1_000);
    const b = cameraAt(keyframes, 2_000);
    const c = cameraAt(keyframes, 3_000);
    expect(b.zoom).toBeCloseTo(a.zoom, 6);
    expect(c.zoom).toBeCloseTo(a.zoom, 6);
    // One shot for three events: holds plus one zoomed target and the outro.
    expect(keyframes.length).toBeLessThanOrEqual(6);
  });

  it('resets to the overview after a navigation', () => {
    const keyframes = planCamera(events, viewport);
    const beforeNav: TimelineEvent[] = [
      pointer('click', 1_000, box(300, 250, 200, 100)),
      { type: 'navigate', tMs: 3_000, url: 'http://localhost:3001' },
      pointer('click', 6_000, box(1_200, 700, 120, 40)),
    ];
    const reset = planCamera(beforeNav, viewport);
    expect(cameraAt(reset, 3_000).zoom).toBe(1);
    expect(cameraAt(keyframes, 0).zoom).toBe(1);
  });

  it('releases an aggressive zoom during a long scroll', () => {
    const scrolled: TimelineEvent[] = [
      pointer('click', 1_000, box(300, 250, 200, 100)),
      { type: 'scroll', tMs: 3_000, fromY: 0, toY: 800, durationMs: 800 },
    ];
    const keyframes = planCamera(scrolled, viewport);
    expect(cameraAt(keyframes, 2_500).zoom).toBeGreaterThan(1);
    expect(cameraAt(keyframes, 4_000).zoom).toBe(1);
  });

  it('stays at the overview when the profile disables the camera', () => {
    const profile = motionProfileForMode('normal', 'none');
    const keyframes = planCamera(events, viewport, profile);
    expect(keyframes).toHaveLength(1);
    expect(cameraAt(keyframes, 3_000).zoom).toBe(1);
  });

  it('moves the cursor to a target by the time it is clicked', () => {
    const plan = planCursor(events, viewport);
    const atClick = cursorAt(plan, 1_000);
    expect(atClick.x).toBeCloseTo(400, 5);
    expect(atClick.y).toBeCloseTo(300, 5);
    expect(atClick.opacity).toBe(1);
  });

  it('arrives before the interaction and rests there', () => {
    const plan = planCursor(events, viewport);
    const settle = DEFAULT_MOTION_PROFILE.cursorSettleMs;
    const arrived = cursorAt(plan, 1_000 - settle);
    expect(arrived.x).toBeCloseTo(400, 5);
    expect(arrived.y).toBeCloseTo(300, 5);
  });

  it('keeps the cursor still until it is time to travel', () => {
    const plan = planCursor(events, viewport);
    const beforeSecond = cursorAt(plan, 2_400);
    expect(beforeSecond.x).toBeCloseTo(400, 5);
    expect(beforeSecond.y).toBeCloseTo(300, 5);
  });

  it('starts near the first target instead of the viewport centre', () => {
    const plan = planCursor(events, viewport);
    const first = plan.moves[0]!;
    const distance = Math.hypot(first.from.x - first.to.x, first.from.y - first.to.y);
    expect(distance).toBeGreaterThan(0);
    expect(distance).toBeLessThan(200);
  });

  it('hides the cursor before the first move and across navigation', () => {
    const plan = planCursor(
      [
        pointer('click', 1_000, box(300, 250, 200, 100)),
        { type: 'navigate', tMs: 2_000, url: 'http://localhost:3001' },
        pointer('click', 5_000, box(1_200, 700, 120, 40)),
      ],
      viewport,
    );
    expect(cursorAt(plan, 100).opacity).toBe(0);
    expect(cursorAt(plan, 2_500).opacity).toBe(0);
    expect(cursorAt(plan, 5_000).opacity).toBe(1);
  });

  it('keeps the resting cursor visible until the next move starts', () => {
    const plan = planCursor(
      [
        pointer('click', 1_000, box(100, 100, 80, 30)),
        pointer('click', 2_000, box(400, 300, 80, 30)),
        { type: 'navigate', tMs: 3_000, url: 'http://localhost:3001' },
        pointer('click', 5_000, box(1_200, 700, 120, 40)),
      ],
      viewport,
    );
    // Between the second interaction and the page change the cursor rests on
    // the second target. The next move's fade-in must not hide it early or
    // teleport it to the next approach point.
    const resting = cursorAt(plan, 2_500);
    expect(resting.opacity).toBe(1);
    expect(resting.x).toBeCloseTo(440, 5);
    expect(resting.y).toBeCloseTo(315, 5);
  });

  it('fades the cursor back in only when the next move starts', () => {
    const plan = planCursor(
      [
        pointer('click', 1_000, box(100, 100, 80, 30)),
        { type: 'navigate', tMs: 2_000, url: 'http://localhost:3001' },
        pointer('click', 4_000, box(1_200, 700, 120, 40)),
      ],
      viewport,
    );
    const next = plan.moves[1]!;
    const fade = DEFAULT_MOTION_PROFILE.cursorFadeMs;
    expect(cursorAt(plan, next.startAtMs).opacity).toBe(0);
    expect(cursorAt(plan, next.startAtMs + fade / 2).opacity).toBeCloseTo(0.5, 5);
    expect(cursorAt(plan, next.startAtMs + fade).opacity).toBe(1);
  });

  it('does not drag the cursor across a page change', () => {
    const plan = planCursor(
      [
        pointer('click', 1_000, box(100, 100, 80, 30)),
        { type: 'navigate', tMs: 2_000, url: 'http://localhost:3001' },
        pointer('click', 5_000, box(1_200, 700, 120, 40)),
      ],
      viewport,
    );
    const afterNav = plan.moves[1]!;
    expect(Math.hypot(afterNav.from.x - 1_260, afterNav.from.y - 720)).toBeLessThan(200);
  });

  it('curves the path but keeps both endpoints exact', () => {
    const plan = planCursor(events, viewport);
    const move = plan.moves[0]!;
    const middle = cursorAt(plan, move.startAtMs + move.travelMs / 2);
    const straight = {
      x: (move.from.x + move.to.x) / 2,
      y: (move.from.y + move.to.y) / 2,
    };
    const deviation = Math.hypot(middle.x - straight.x, middle.y - straight.y);
    expect(deviation).toBeGreaterThan(0.5);
    expect(deviation).toBeLessThan(10);
  });

  it('compresses travel when two interactions are close together', () => {
    const close: TimelineEvent[] = [
      pointer('click', 1_000, box(100, 100, 80, 30)),
      pointer('click', 1_120, box(600, 500, 80, 30)),
    ];
    const plan = planCursor(close, viewport);
    const second = plan.moves[1]!;
    expect(second.startAtMs).toBeGreaterThanOrEqual(1_060);
    expect(second.travelMs).toBeLessThanOrEqual(60);
  });

  it('snaps the cursor when animation is disabled', () => {
    const profile = motionProfileForMode('normal', 'none');
    const plan = planCursor(events, viewport, profile);
    expect(plan.moves.every((move) => move.travelMs === 0)).toBe(true);
    expect(cursorAt(plan, 1_000, profile).x).toBeCloseTo(400, 5);
  });

  it('keeps the resting cursor visible until the next move starts', () => {
    const plan = planCursor(
      [
        pointer('click', 1_000, box(100, 100, 80, 30)),
        pointer('click', 2_000, box(400, 300, 80, 30)),
        { type: 'navigate', tMs: 3_000, url: 'http://localhost:3001' },
        pointer('click', 5_000, box(1_200, 700, 120, 40)),
      ],
      viewport,
    );
    // Between the second interaction and the page change the cursor rests on
    // the second target. The next move's fade-in must not hide it early.
    const resting = cursorAt(plan, 2_500);
    expect(resting.opacity).toBe(1);
    expect(resting.x).toBeCloseTo(440, 5);
    expect(resting.y).toBeCloseTo(315, 5);
  });

  it('does not hide the cursor forever after a same-millisecond page change', () => {
    const plan = planCursor(
      [
        pointer('click', 1_000, box(100, 100, 80, 30)),
        { type: 'navigate', tMs: 2_000, url: 'http://localhost:3001' },
        pointer('click', 2_000, box(1_200, 700, 120, 40)),
      ],
      viewport,
    );
    expect(plan.hidden.every((interval) => interval.toMs !== Infinity)).toBe(true);
    expect(cursorAt(plan, 2_500).opacity).toBe(1);
  });

  it('shows the cursor at a page-change interaction with no travel room', () => {
    const plan = planCursor(
      [
        pointer('click', 1_000, box(100, 100, 80, 30)),
        { type: 'navigate', tMs: 2_000, url: 'http://localhost:3001' },
        pointer('click', 2_001, box(1_200, 700, 120, 40)),
      ],
      viewport,
    );
    expect(cursorAt(plan, 2_001).opacity).toBe(1);
  });

  it('starts a new shot after even a small scroll', () => {
    const scrolled: TimelineEvent[] = [
      pointer('click', 1_000, box(400, 420, 100, 50)),
      { type: 'scroll', tMs: 1_100, fromY: 0, toY: 20, durationMs: 200 },
      pointer('click', 1_300, box(400, 400, 100, 50)),
    ];
    const keyframes = planCamera(scrolled, viewport);
    const target = cameraForBox(box(400, 400, 100, 50), viewport);
    expect(cameraAt(keyframes, 1_300).cy).toBeCloseTo(target.cy, 5);
  });

  it('never drops a camera reset that lands right after a shot', () => {
    const scrolled: TimelineEvent[] = [
      pointer('click', 1_000, box(100, 100, 40, 40)),
      { type: 'scroll', tMs: 1_050, fromY: 0, toY: 800, durationMs: 400 },
    ];
    const keyframes = planCamera(scrolled, viewport);
    expect(cameraAt(keyframes, 1_050).zoom).toBe(1);
  });

  it('emits one ripple per click', () => {
    expect(clickRipples(events)).toHaveLength(1);
    expect(clickRipples(events)[0]?.tMs).toBe(1_000);
  });

  it('marks the click when the browser dispatched it, not when it was recorded', () => {
    const dispatched: TimelineEvent[] = [
      {
        type: 'click',
        tMs: 1_000,
        x: 120,
        y: 140,
        box: box(100, 100, 40, 40),
        label: null,
        dispatchedAtMs: 1_180,
      },
    ];
    expect(clickRipples(dispatched)[0]?.tMs).toBe(1_180);
    // Legacy timelines without the measurement keep the recorded time.
    expect(clickRipples([pointer('click', 1_000, box(100, 100, 40, 40))])[0]?.tMs).toBe(1_000);
  });

  it('places the click ripple where the cursor is at that instant', () => {
    const plan = planCursor(events, viewport);
    const ripple = clickRipples(events)[0]!;
    const cursor = cursorAt(plan, ripple.tMs);
    expect(cursor.x).toBeCloseTo(ripple.x, 5);
    expect(cursor.y).toBeCloseTo(ripple.y, 5);
    expect(cursor.opacity).toBe(1);
  });
});

describe('per-step motion keyframes (ADR 0004)', () => {
  const withKeyframes = (
    keyframes: Array<{
      atMs: number;
      zoom?: number;
      cursorX?: number;
      cursorY?: number;
      easing?: 'linear' | 'cubic' | 'minimum-jerk';
    }>,
    durationMs = 800,
  ): TimelineEvent[] => [
    { type: 'navigate', tMs: 0, url: 'http://localhost:3000' },
    {
      ...pointer('click', 1_000, box(300, 250, 200, 100), { durationMs }),
      motion: { durationMs, keyframes },
    },
  ];

  it('returns the planned motion untouched when there are no keyframes', () => {
    const camera = planCamera(events, viewport);
    const cursor = planCursor(events, viewport);
    const result = applyKeyframeMotion(events, camera, cursor, viewport);
    expect(result.camera).toBe(camera);
    expect(result.cursor).toBe(cursor);
  });

  it('drives the camera zoom at the keyframe time', () => {
    const keyframed = withKeyframes([
      { atMs: 0, zoom: 1.0 },
      { atMs: 400, zoom: 1.4, easing: 'cubic' },
      { atMs: 800, zoom: 1.1 },
    ]);
    const camera = planCamera(keyframed, viewport);
    const cursor = planCursor(keyframed, viewport);
    const result = applyKeyframeMotion(keyframed, camera, cursor, viewport);
    expect(cameraAt(result.camera, 1_400).zoom).toBeCloseTo(1.4, 5);
    expect(cameraAt(result.camera, 1_800).zoom).toBeCloseTo(1.1, 5);
    // Between keyframes the easing interpolates rather than jumping.
    const middle = cameraAt(result.camera, 1_200).zoom;
    expect(middle).toBeGreaterThan(1.0);
    expect(middle).toBeLessThan(1.4);
  });

  it('keeps the planned framing centre when only zoom is keyframed', () => {
    // A large target gets a modest planned zoom, leaving room for the
    // keyframe to raise it.
    const large: TimelineEvent[] = [
      { type: 'navigate', tMs: 0, url: 'http://localhost:3000' },
      {
        ...pointer('click', 1_000, box(100, 100, 1_200, 700), { durationMs: 800 }),
        motion: { durationMs: 800, keyframes: [{ atMs: 200, zoom: 1.4 }] },
      },
    ];
    const camera = planCamera(large, viewport);
    const result = applyKeyframeMotion(large, camera, planCursor(large, viewport), viewport);
    const before = cameraAt(camera, 1_200);
    const after = cameraAt(result.camera, 1_200);
    expect(after.cx).toBeCloseTo(before.cx, 5);
    expect(after.cy).toBeCloseTo(before.cy, 5);
    expect(after.zoom).toBeCloseTo(1.4, 5);
    expect(after.zoom).toBeGreaterThan(before.zoom);
  });

  it('moves the cursor through positioned keyframes with their easing', () => {
    const keyframed = withKeyframes([
      { atMs: 0, cursorX: 400, cursorY: 300 },
      { atMs: 400, cursorX: 800, cursorY: 600, easing: 'linear' },
    ]);
    const result = applyKeyframeMotion(
      keyframed,
      planCamera(keyframed, viewport),
      planCursor(keyframed, viewport),
      viewport,
    );
    const at = cursorAt(result.cursor, 1_200);
    // Linear midpoint between (400,300) and (800,600).
    expect(at.x).toBeCloseTo(600, 0);
    expect(at.y).toBeCloseTo(450, 0);
    const end = cursorAt(result.cursor, 1_400);
    expect(end.x).toBeCloseTo(800, 5);
    expect(end.y).toBeCloseTo(600, 5);
  });

  it('clamps keyframe times to the step span', () => {
    const keyframed = withKeyframes([{ atMs: 5_000, zoom: 1.5 }], 300);
    const camera = planCamera(keyframed, viewport);
    const result = applyKeyframeMotion(
      keyframed,
      camera,
      planCursor(keyframed, viewport),
      viewport,
    );
    expect(cameraAt(result.camera, 1_300).zoom).toBeCloseTo(1.5, 5);
  });

  it('resolves an equal-time conflict in favour of the explicit keyframe', () => {
    // The planned camera always has an overview keyframe at t=0; a keyframe at
    // the same time must win instead of being sorted away.
    const atZero: TimelineEvent[] = [
      {
        ...pointer('click', 0, box(300, 250, 200, 100), { durationMs: 800 }),
        motion: { durationMs: 800, keyframes: [{ atMs: 0, zoom: 1.45 }] },
      },
    ];
    const camera = planCamera(atZero, viewport);
    const result = applyKeyframeMotion(atZero, camera, planCursor(atZero, viewport), viewport);
    expect(cameraAt(result.camera, 0).zoom).toBeCloseTo(1.45, 5);
  });

  it('respects the reduced-motion profile', () => {
    const keyframed = withKeyframes([{ atMs: 200, zoom: 1.4, cursorX: 10, cursorY: 10 }]);
    const reduced = {
      ...DEFAULT_MOTION_PROFILE,
      cameraEnabled: false,
      cursorAnimated: false,
    };
    const camera = planCamera(keyframed, viewport, reduced);
    const cursor = planCursor(keyframed, viewport, reduced);
    const result = applyKeyframeMotion(keyframed, camera, cursor, viewport, reduced);
    expect(result.camera).toBe(camera);
    expect(result.cursor).toBe(cursor);
  });

  it('re-clamps the framing centre when a keyframe lowers the zoom', () => {
    // A target at the left edge frames with cx near the left clamp; lowering
    // the zoom must widen the clamp, not keep the old centre.
    const edge: TimelineEvent[] = [
      { type: 'navigate', tMs: 0, url: 'http://localhost:3000' },
      {
        ...pointer('click', 1_000, box(0, 400, 140, 40), { durationMs: 800 }),
        motion: { durationMs: 800, keyframes: [{ atMs: 400, zoom: 1.0 }] },
      },
    ];
    const result = applyKeyframeMotion(
      edge,
      planCamera(edge, viewport),
      planCursor(edge, viewport),
      viewport,
    );
    const camera = cameraAt(result.camera, 1_400);
    expect(camera.zoom).toBe(1);
    // At zoom 1 the whole viewport is visible, so the centre is the middle.
    expect(camera.cx).toBe(viewport.width / 2);
    expect(camera.cy).toBe(viewport.height / 2);
  });

  it('never lets a cursor keyframe overlap the next planned move', () => {
    const twoClicks: TimelineEvent[] = [
      { type: 'navigate', tMs: 0, url: 'http://localhost:3000' },
      {
        ...pointer('click', 1_000, box(200, 200, 100, 40), { durationMs: 800 }),
        motion: {
          durationMs: 800,
          keyframes: [{ atMs: 800, cursorX: 50, cursorY: 50 }],
        },
      },
      pointer('click', 1_900, box(1_200, 700, 120, 40)),
    ];
    const result = applyKeyframeMotion(
      twoClicks,
      planCamera(twoClicks, viewport),
      planCursor(twoClicks, viewport),
      viewport,
    );
    // The second click's arrival point wins over the stale keyframe.
    const atSecond = cursorAt(result.cursor, 1_900);
    expect(atSecond.x).toBeCloseTo(1_260, 0);
    expect(atSecond.y).toBeCloseTo(720, 0);
    // Moves stay ordered and non-overlapping, which cursorAt relies on.
    for (let index = 1; index < result.cursor.moves.length; index += 1) {
      expect(result.cursor.moves[index]!.atMs).toBeGreaterThanOrEqual(
        result.cursor.moves[index - 1]!.atMs,
      );
    }
  });
});

describe('cinematic scenarios', () => {
  const scenarios: Array<[string, Box]> = [
    ['a small target', box(900, 500, 24, 18)],
    ['a large section', box(100, 100, 1_400, 700)],
    ['a target at the left edge', box(0, 300, 120, 40)],
    ['a target at the right edge', box(1_480, 300, 120, 40)],
    ['a target at the top edge', box(600, 0, 200, 30)],
    ['a target at the bottom edge', box(600, 870, 200, 30)],
    ['a dense interface target', box(760, 420, 80, 24)],
  ];

  it.each(scenarios)('keeps %s fully inside the frame', (_name, target) => {
    const events: TimelineEvent[] = [
      { type: 'navigate', tMs: 0, url: 'http://localhost:3000' },
      pointer('click', 1_000, target),
    ];
    const state = cameraAt(planCamera(events, viewport), 1_000);
    const halfWidth = viewport.width / (2 * state.zoom);
    const halfHeight = viewport.height / (2 * state.zoom);
    const margin = 0.5;
    expect(target.x).toBeGreaterThanOrEqual(state.cx - halfWidth - margin);
    expect(target.y).toBeGreaterThanOrEqual(state.cy - halfHeight - margin);
    expect(target.x + target.width).toBeLessThanOrEqual(state.cx + halfWidth + margin);
    expect(target.y + target.height).toBeLessThanOrEqual(state.cy + halfHeight + margin);
    expect(state.zoom).toBeLessThanOrEqual(DEFAULT_MOTION_PROFILE.zoomMax + 1e-9);
    expect(state.zoom).toBeGreaterThanOrEqual(DEFAULT_MOTION_PROFILE.zoomMin - 1e-9);
  });

  it('returns to the overview across a page navigation', () => {
    const events: TimelineEvent[] = [
      { type: 'navigate', tMs: 0, url: 'http://localhost:3000' },
      pointer('click', 1_000, box(900, 500, 100, 40)),
      { type: 'navigate', tMs: 2_000, url: 'http://localhost:3000/next' },
      pointer('click', 3_000, box(300, 200, 100, 40)),
    ];
    const camera = planCamera(events, viewport);
    expect(cameraAt(camera, 2_000)).toMatchObject({ zoom: 1 });
  });

  it('produces no hard cuts in a mixed scenario', () => {
    const events: TimelineEvent[] = [
      { type: 'navigate', tMs: 0, url: 'http://localhost:3000' },
      pointer('type', 700, box(200, 200, 300, 40)),
      pointer('click', 1_400, box(1_200, 700, 80, 30)),
      { type: 'scroll', tMs: 2_000, fromY: 0, toY: 600, durationMs: 400 },
      pointer('click', 2_600, box(400, 100, 120, 40)),
      pointer('click', 2_700, box(1_300, 780, 60, 24)),
    ];
    const camera = planCamera(events, viewport);
    const profile = DEFAULT_MOTION_PROFILE;
    for (let index = 1; index < camera.length; index += 1) {
      const previous = camera[index - 1]!;
      const current = camera[index]!;
      const span = current.atMs - previous.atMs;
      if (span <= 0) continue;
      const centreSpeed = Math.hypot(current.cx - previous.cx, current.cy - previous.cy) / span;
      // A cut would move the centre a large share of the viewport in one frame.
      expect(centreSpeed * (1_000 / 30)).toBeLessThan(viewport.width * 0.08);
      expect(Math.abs(current.zoom - previous.zoom)).toBeLessThanOrEqual(profile.zoomMax);
    }
  });
});

describe('cinematic direction', () => {
  it('frames a form field tighter than an action and a page wider', () => {
    const target = box(400, 250, 700, 400);
    const focus = cameraForBox(target, viewport, DEFAULT_MOTION_PROFILE, undefined, 'focus');
    const follow = cameraForBox(target, viewport, DEFAULT_MOTION_PROFILE, undefined, 'follow');
    const establish = cameraForBox(
      target,
      viewport,
      DEFAULT_MOTION_PROFILE,
      undefined,
      'establish',
    );
    expect(focus.zoom).toBeGreaterThan(follow.zoom);
    expect(establish.zoom).toBeLessThan(follow.zoom);
    // Every kind still keeps the whole target inside the frame.
    for (const camera of [focus, follow, establish]) {
      const halfWidth = viewport.width / (2 * camera.zoom);
      const halfHeight = viewport.height / (2 * camera.zoom);
      expect(target.x).toBeGreaterThanOrEqual(camera.cx - halfWidth);
      expect(target.y).toBeGreaterThanOrEqual(camera.cy - halfHeight);
      expect(target.x + target.width).toBeLessThanOrEqual(camera.cx + halfWidth);
      expect(target.y + target.height).toBeLessThanOrEqual(camera.cy + halfHeight);
    }
  });

  it('does not recentre for a move the viewer cannot see', () => {
    const events: TimelineEvent[] = [
      { type: 'navigate', tMs: 0, url: 'http://localhost:3000' },
      pointer('click', 1_000, box(500, 300, 600, 300)),
      pointer('click', 2_000, box(510, 310, 600, 300)),
    ];
    const camera = planCamera(events, viewport);
    expect(cameraAt(camera, 1_000).cx).toBeCloseTo(cameraAt(camera, 2_000).cx, 5);
    expect(cameraAt(camera, 1_000).cy).toBeCloseTo(cameraAt(camera, 2_000).cy, 5);
  });

  it('keeps one readable frame when two interactions arrive too close together', () => {
    const events: TimelineEvent[] = [
      { type: 'navigate', tMs: 0, url: 'http://localhost:3000' },
      pointer('type', 1_000, box(300, 300, 400, 60)),
      pointer('type', 1_120, box(1_100, 650, 400, 60)),
    ];
    const camera = planCamera(events, viewport);
    // The second shot cannot settle in 120 ms; the camera holds the first.
    expect(cameraAt(camera, 1_120).cx).toBeCloseTo(cameraAt(camera, 1_000).cx, 5);
    expect(cameraAt(camera, 1_120).cy).toBeCloseTo(cameraAt(camera, 1_000).cy, 5);
  });

  const insideFrame = (target: Box, state: { zoom: number; cx: number; cy: number }): boolean => {
    const halfWidth = viewport.width / (2 * state.zoom);
    const halfHeight = viewport.height / (2 * state.zoom);
    return (
      target.x >= state.cx - halfWidth - 0.5 &&
      target.y >= state.cy - halfHeight - 0.5 &&
      target.x + target.width <= state.cx + halfWidth + 0.5 &&
      target.y + target.height <= state.cy + halfHeight + 0.5
    );
  };

  const sameState = (
    a: { zoom: number; cx: number; cy: number },
    b: { zoom: number; cx: number; cy: number },
  ): boolean =>
    Math.abs(a.zoom - b.zoom) < 0.002 && Math.abs(a.cx - b.cx) < 0.5 && Math.abs(a.cy - b.cy) < 0.5;

  it('frames far-apart interactions separately instead of drifting into one overview', () => {
    const first = box(200, 200, 260, 48);
    const second = box(1_200, 650, 180, 44);
    const camera = planCamera(
      [
        { type: 'navigate', tMs: 0, url: 'http://localhost:3000' },
        pointer('click', 1_000, first),
        pointer('click', 2_200, second),
      ],
      viewport,
    );
    const atFirst = cameraAt(camera, 1_000);
    const atSecond = cameraAt(camera, 2_200);
    // The old union-centre gate drifted across the page and framed both as
    // the overview; each target now gets its own framed shot.
    expect(atFirst.zoom).toBeGreaterThan(1.4);
    expect(atSecond.zoom).toBeGreaterThan(1.4);
    expect(insideFrame(first, atFirst)).toBe(true);
    expect(insideFrame(second, atSecond)).toBe(true);
  });

  it('keeps a quick cross-page pair in one multiple-target frame when the union fits', () => {
    const first = box(200, 300, 300, 48);
    const second = box(1_000, 360, 240, 48);
    const camera = planCamera(
      [
        { type: 'navigate', tMs: 0, url: 'http://localhost:3000' },
        pointer('click', 1_000, first),
        pointer('click', 1_500, second),
      ],
      viewport,
    );
    const atFirst = cameraAt(camera, 1_000);
    const atSecond = cameraAt(camera, 1_500);
    // One stable frame for the pair: both targets and their context fit.
    expect(sameState(atFirst, atSecond)).toBe(true);
    expect(insideFrame(first, atFirst)).toBe(true);
    expect(insideFrame(second, atSecond)).toBe(true);
    expect(atFirst.zoom).toBeLessThan(DEFAULT_MOTION_PROFILE.zoomMax);
  });

  it('holds a text-heavy shot longer before moving to the next target', () => {
    const labelled = (
      type: 'click' | 'type',
      tMs: number,
      target: Box,
      label: string,
    ): TimelineEvent => ({ ...pointer(type, tMs, target), label }) as TimelineEvent;
    const build = (label: string): TimelineEvent[] => [
      { type: 'navigate', tMs: 0, url: 'http://localhost:3000' },
      labelled('click', 1_000, box(200, 200, 260, 48), label),
      labelled('click', 2_200, box(1_200, 650, 180, 44), 'Continue'),
    ];
    const holdAfterFirstTarget = (camera: ReturnType<typeof planCamera>): number => {
      const arrivalIndex = camera.findIndex(
        (frame) => frame.atMs >= 800 && frame.atMs <= 1_000 && frame.atMs > 0,
      );
      if (arrivalIndex < 0) return 0;
      const arrived = camera[arrivalIndex]!;
      let departure = arrived.atMs;
      for (let index = arrivalIndex + 1; index < camera.length; index += 1) {
        const frame = camera[index]!;
        if (!sameState(frame, arrived)) break;
        departure = frame.atMs;
      }
      return departure - arrived.atMs;
    };
    const longLabel = 'Save and publish the workspace to all team members';
    const shortHold = holdAfterFirstTarget(planCamera(build('Save'), viewport));
    const longCamera = planCamera(build(longLabel), viewport);
    const longHold = holdAfterFirstTarget(longCamera);
    expect(longHold).toBeGreaterThan(shortHold + 200);
    // The longer read still settles both interactions on time.
    expect(insideFrame(box(200, 200, 260, 48), cameraAt(longCamera, 1_000))).toBe(true);
    expect(insideFrame(box(1_200, 650, 180, 44), cameraAt(longCamera, 2_200))).toBe(true);
  });

  it('gives a far camera move more transition time than the base pan', () => {
    const camera = planCamera(
      [
        { type: 'navigate', tMs: 0, url: 'http://localhost:3000' },
        pointer('click', 1_000, box(100, 100, 180, 48)),
        pointer('click', 5_000, box(1_300, 700, 180, 48)),
      ],
      viewport,
    );
    const arrivalIndex = camera.findIndex((frame) => Math.abs(frame.atMs - 4_880) < 1);
    expect(arrivalIndex).toBeGreaterThan(0);
    const arrival = camera[arrivalIndex]!;
    let previousIndex = arrivalIndex - 1;
    while (previousIndex > 0 && sameState(camera[previousIndex]!, arrival)) previousIndex -= 1;
    const transitionMs = arrival.atMs - camera[previousIndex]!.atMs;
    expect(transitionMs).toBeGreaterThan(DEFAULT_MOTION_PROFILE.zoomTransitionMs + 100);
    expect(insideFrame(box(1_300, 700, 180, 48), arrival)).toBe(true);
  });
});
