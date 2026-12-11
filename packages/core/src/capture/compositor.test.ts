import { describe, expect, it } from 'vitest';
import { stagePoint, stageTransform } from './compositor.js';

/**
 * The compositor mixes browser viewport coordinates with stage coordinates.
 * These tests pin the mapping down so an overlay (cursor, ripple, highlight)
 * can never drift from the page pixels it annotates.
 */
const viewport = { width: 1_920, height: 1_080 };
const page = { x: 64, y: 36, width: 1_792, height: 1_008 };

describe('stage coordinates', () => {
  it('maps the viewport centre to the page centre at the overview', () => {
    const transform = stageTransform(viewport, { zoom: 1, cx: 960, cy: 540 }, page);
    const point = stagePoint(transform, page, 960, 540);
    expect(point.x).toBeCloseTo(page.x + page.width / 2, 5);
    expect(point.y).toBeCloseTo(page.y + page.height / 2, 5);
  });

  it('keeps a framed target at the page centre when zoomed in', () => {
    const transform = stageTransform(viewport, { zoom: 2, cx: 480, cy: 270 }, page);
    const point = stagePoint(transform, page, 480, 270);
    expect(point.x).toBeCloseTo(page.x + page.width / 2, 5);
    expect(point.y).toBeCloseTo(page.y + page.height / 2, 5);
  });

  it('maps viewport edges to page edges when the camera is clamped', () => {
    // A camera cannot show content outside the viewport: request an
    // impossible centre and it clamps to the edge.
    const transform = stageTransform(viewport, { zoom: 1.5, cx: -500, cy: -500 }, page);
    const topLeft = stagePoint(transform, page, 0, 0);
    expect(topLeft.x).toBeCloseTo(page.x, 5);
    expect(topLeft.y).toBeCloseTo(page.y, 5);
  });

  it('keeps a target box inside the page area', () => {
    const camera = { zoom: 1.5, cx: 960, cy: 540 };
    const transform = stageTransform(viewport, camera, page);
    const box = { x: 900, y: 500, width: 120, height: 44 };
    const corners = [
      stagePoint(transform, page, box.x, box.y),
      stagePoint(transform, page, box.x + box.width, box.y + box.height),
    ];
    for (const corner of corners) {
      expect(corner.x).toBeGreaterThanOrEqual(page.x - 0.001);
      expect(corner.y).toBeGreaterThanOrEqual(page.y - 0.001);
      expect(corner.x).toBeLessThanOrEqual(page.x + page.width + 0.001);
      expect(corner.y).toBeLessThanOrEqual(page.y + page.height + 0.001);
    }
  });

  it('scales the page to the stage independently of the stage aspect', () => {
    const transform = stageTransform(viewport, { zoom: 1, cx: 960, cy: 540 }, page);
    expect(transform.scale).toBeCloseTo(page.width / viewport.width, 6);
  });
});
