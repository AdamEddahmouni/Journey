import { describe, expect, it } from 'vitest';
import type { TimelineEvent } from '../timeline.js';
import {
  cameraAt,
  cameraForBox,
  clickRipples,
  cursorAt,
  easeInOutCubic,
  planCamera,
  planCursor,
} from './index.js';

const viewport = { width: 1600, height: 900 };

const events: TimelineEvent[] = [
  { type: 'navigate', tMs: 0, url: 'http://localhost:3000' },
  {
    type: 'click',
    tMs: 1_000,
    x: 400,
    y: 300,
    box: { x: 300, y: 250, width: 200, height: 100 },
    label: 'Get started',
  },
  { type: 'scroll', tMs: 1_800, fromY: 0, toY: 500, durationMs: 800 },
  {
    type: 'focus',
    tMs: 3_000,
    x: 1_200,
    y: 600,
    box: { x: 1_100, y: 500, width: 200, height: 200 },
    label: 'Pricing',
  },
];

describe('motion math', () => {
  it('eases from 0 to 1 with fixed endpoints', () => {
    expect(easeInOutCubic(0)).toBe(0);
    expect(easeInOutCubic(1)).toBe(1);
    expect(easeInOutCubic(0.5)).toBe(0.5);
    expect(easeInOutCubic(0.25)).toBeLessThan(0.25);
  });

  it('zooms in on a small target and clamps its center to the viewport', () => {
    const edge = cameraForBox({ x: 0, y: 0, width: 50, height: 50 }, viewport);
    expect(edge.zoom).toBeGreaterThan(1);
    expect(edge.cx).toBeGreaterThanOrEqual(viewport.width / (2 * edge.zoom));
    expect(edge.cy).toBeGreaterThanOrEqual(viewport.height / (2 * edge.zoom));
  });

  it('settles the camera at the target exactly when the action happens', () => {
    const keyframes = planCamera(events, viewport);
    const atClick = cameraAt(keyframes, 1_000);
    const target = cameraForBox({ x: 300, y: 250, width: 200, height: 100 }, viewport);
    expect(atClick.zoom).toBeCloseTo(target.zoom, 5);
    expect(atClick.cx).toBeCloseTo(target.cx, 5);
    expect(atClick.cy).toBeCloseTo(target.cy, 5);
  });

  it('returns to a held state between interactions', () => {
    const keyframes = planCamera(events, viewport);
    const atStart = cameraAt(keyframes, 0);
    expect(atStart.zoom).toBe(1);
    const later = cameraAt(keyframes, 2_400);
    expect(later.zoom).toBeGreaterThan(1);
  });

  it('moves the cursor to a target by the time it is clicked', () => {
    const keyframes = planCursor(events, viewport);
    const atClick = cursorAt(keyframes, 1_000);
    expect(atClick.x).toBeCloseTo(400, 5);
    expect(atClick.y).toBeCloseTo(300, 5);
    const midway = cursorAt(keyframes, 700);
    expect(midway.x).toBeLessThan(viewport.width / 2);
    expect(midway.x).toBeGreaterThan(400);
  });

  it('keeps the cursor still until it is time to travel', () => {
    const keyframes = planCursor(events, viewport);
    const beforeSecond = cursorAt(keyframes, 1_500);
    expect(beforeSecond.x).toBeCloseTo(400, 5);
    expect(beforeSecond.y).toBeCloseTo(300, 5);
  });

  it('emits one ripple per click', () => {
    expect(clickRipples(events)).toHaveLength(1);
    expect(clickRipples(events)[0]?.tMs).toBe(1_000);
  });
});
