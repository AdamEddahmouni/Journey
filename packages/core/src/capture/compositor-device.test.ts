import { createCanvas, loadImage } from '@napi-rs/canvas';
import { describe, expect, it } from 'vitest';
import {
  applyKeyframeMotion,
  planCamera,
  planCursor,
  DEFAULT_MOTION_PROFILE,
} from '../motion/index.js';
import { devicePreset } from '@journey/protocol';
import { drawStage, THEMES, type DrawState } from './compositor.js';
import { stageLayout } from './layout.js';

async function render(deviceFrame: boolean | undefined): Promise<{
  context: ReturnType<ReturnType<typeof createCanvas>['getContext']>;
  layout: ReturnType<typeof stageLayout>;
}> {
  const preset = devicePreset('iphone-15')!;
  const viewport = preset.viewport;
  const stage = preset.stage;
  const layout = stageLayout(stage, viewport);
  const imageCanvas = createCanvas(viewport.width, viewport.height);
  const imageContext = imageCanvas.getContext('2d');
  imageContext.fillStyle = '#ff0000';
  imageContext.fillRect(0, 0, viewport.width, viewport.height);
  const profile = DEFAULT_MOTION_PROFILE;
  const state: DrawState = {
    image: await loadImage(imageCanvas.toBuffer('image/png')),
    layout,
    viewport,
    tMs: 0,
    theme: THEMES.dark,
    caption: 'example.test',
    profile,
    cameraKeyframes: applyKeyframeMotion(
      [],
      planCamera([], viewport, profile),
      planCursor([], viewport, profile),
      viewport,
      profile,
    ).camera,
    cursorPlan: planCursor([], viewport, profile),
    ripples: [],
    ...(deviceFrame === undefined ? {} : { appearance: { deviceFrame } }),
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

function sameFrame(
  first: ReturnType<ReturnType<typeof createCanvas>['getContext']>,
  second: ReturnType<ReturnType<typeof createCanvas>['getContext']>,
): boolean {
  const a = first.getImageData(0, 0, 1_080, 1_920).data;
  const b = second.getImageData(0, 0, 1_080, 1_920).data;
  for (let index = 0; index < a.length; index += 1) {
    if (a[index] !== b[index]) return false;
  }
  return true;
}

describe('device frame rendering', () => {
  it('leaves the frame off by default and draws a bezel when enabled', async () => {
    const plain = await render(undefined);
    const explicitOff = await render(false);
    const framed = await render(true);

    expect(sameFrame(plain.context, explicitOff.context)).toBe(true);
    expect(sameFrame(plain.context, framed.context)).toBe(false);

    const bezel = Math.max(3, Math.round(10 * framed.layout.scale));
    const rimX = framed.layout.page.x - Math.floor(bezel / 2);
    const rimY = framed.layout.page.y + Math.round(framed.layout.page.height / 2);
    expect(rimX).toBeGreaterThanOrEqual(0);
    expect(pixel(plain.context, rimX, rimY)).not.toEqual(pixel(framed.context, rimX, rimY));
  });

  it('keeps the page interior unchanged inside the bezel', async () => {
    const plain = await render(false);
    const framed = await render(true);
    const center = {
      x: plain.layout.page.x + plain.layout.page.width / 2,
      y: plain.layout.page.y + plain.layout.page.height / 2,
    };
    expect(pixel(plain.context, center.x, center.y)).toEqual(
      pixel(framed.context, center.x, center.y),
    );
  });
});
