import { createCanvas, loadImage } from '@napi-rs/canvas';
import { describe, expect, it } from 'vitest';
import { DEFAULT_MOTION_PROFILE, planCamera, planCursor } from '../motion/index.js';
import { drawStage, stagePoint, stageTransform, THEMES, type DrawState } from './compositor.js';
import { stageLayout } from './layout.js';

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

/**
 * Direct rendering regression: draw a known image through the production
 * compositor and read pixels back. The page is four coloured quadrants, so a
 * coordinate error shows up as the wrong colour at a computed point instead of
 * as a brittle full-frame snapshot.
 */
async function quadrantImage(): Promise<Awaited<ReturnType<typeof loadImage>>> {
  const canvas = createCanvas(1_920, 1_080);
  const context = canvas.getContext('2d');
  context.fillStyle = '#ff0000';
  context.fillRect(0, 0, 960, 540);
  context.fillStyle = '#00ff00';
  context.fillRect(960, 0, 960, 540);
  context.fillStyle = '#0000ff';
  context.fillRect(0, 540, 960, 540);
  context.fillStyle = '#ffff00';
  context.fillRect(960, 540, 960, 540);
  return loadImage(canvas.toBuffer('image/png'));
}

async function draw(stage: { width: number; height: number }): Promise<{
  context: ReturnType<ReturnType<typeof createCanvas>['getContext']>;
  layout: ReturnType<typeof stageLayout>;
}> {
  const layout = stageLayout(stage, viewport);
  const profile = DEFAULT_MOTION_PROFILE;
  const state: DrawState = {
    image: await quadrantImage(),
    layout,
    viewport,
    tMs: 0,
    theme: THEMES.dark,
    caption: 'example.test',
    profile,
    cameraKeyframes: planCamera([], viewport, profile),
    cursorPlan: planCursor([], viewport, profile),
    ripples: [],
  };
  const canvas = createCanvas(stage.width, stage.height);
  const context = canvas.getContext('2d');
  drawStage(context, state);
  return { context, layout };
}

function pixel(
  context: ReturnType<ReturnType<typeof createCanvas>['getContext']>,
  x: number,
  y: number,
): [number, number, number] {
  const data = context.getImageData(Math.round(x), Math.round(y), 1, 1).data;
  return [data[0]!, data[1]!, data[2]!];
}

function expectColor(actual: [number, number, number], expected: [number, number, number]): void {
  for (let channel = 0; channel < 3; channel += 1) {
    expect(actual[channel]).toBeCloseTo(expected[channel]!, -1);
  }
}

describe('compositor rendering', () => {
  it('draws each viewport quadrant at its projected stage position', async () => {
    const { context, layout } = await draw({ width: 1_920, height: 1_080 });
    const transform = stageTransform(viewport, { zoom: 1, cx: 960, cy: 540 }, layout.page);
    const at = (x: number, y: number) => {
      const point = stagePoint(transform, layout.page, x, y);
      return pixel(context, point.x, point.y);
    };
    expectColor(at(480, 270), [255, 0, 0]);
    expectColor(at(1_440, 270), [0, 255, 0]);
    expectColor(at(480, 810), [0, 0, 255]);
    expectColor(at(1_440, 810), [255, 255, 0]);
  });

  it('keeps the same picture when the stage is scaled down', async () => {
    const { context, layout } = await draw({ width: 1_280, height: 720 });
    const transform = stageTransform(viewport, { zoom: 1, cx: 960, cy: 540 }, layout.page);
    const point = stagePoint(transform, layout.page, 480, 270);
    expectColor(pixel(context, point.x, point.y), [255, 0, 0]);
  });

  it('leaves the margin outside the page as stage background', async () => {
    const { context } = await draw({ width: 1_920, height: 1_080 });
    const corner = pixel(context, 4, 4);
    // The dark stage gradient, never the bright page quadrants.
    expect(corner[0]).toBeLessThan(40);
    expect(corner[1]).toBeLessThan(40);
    expect(corner[2]).toBeLessThan(40);
  });

  it('shows the backdrop, not invented page content, before the first frame', async () => {
    const layout = stageLayout({ width: 1_920, height: 1_080 }, viewport);
    const profile = DEFAULT_MOTION_PROFILE;
    const canvas = createCanvas(1_920, 1_080);
    const context = canvas.getContext('2d');
    drawStage(context, {
      image: null,
      layout,
      viewport,
      tMs: 0,
      theme: THEMES.dark,
      caption: 'example.test',
      profile,
      cameraKeyframes: planCamera([], viewport, profile),
      cursorPlan: planCursor([], viewport, profile),
      ripples: [],
    });
    const center = pixel(context, 960, 540);
    expect(center[0]).toBeLessThan(40);
    expect(center[1]).toBeLessThan(40);
    expect(center[2]).toBeLessThan(40);
  });
});
