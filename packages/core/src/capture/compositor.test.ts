import { createCanvas, loadImage } from '@napi-rs/canvas';
import { describe, expect, it } from 'vitest';
import {
  applyKeyframeMotion,
  cameraAt,
  DEFAULT_MOTION_PROFILE,
  planCamera,
  planCursor,
  type CursorPlan,
} from '../motion/index.js';
import type { TimelineEvent } from '../timeline.js';
import {
  drawStage,
  encoderSettings,
  gifPaletteStrategy,
  GIF_TWO_PASS_THRESHOLD_BYTES,
  stagePoint,
  stageTransform,
  THEMES,
  wrapText,
  type DrawState,
  type StageAppearance,
  type StageTransition,
} from './compositor.js';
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

  it('bounds zoom upscaling so a framed target stays legible', () => {
    // Zoom magnifies the captured frame. At the protocol maximum (1.5) the
    // reference stage magnifies by at most ~1.4x, which keeps UI text crisp;
    // this test pins that bound so a future layout change cannot silently
    // make zoom blurrier than documented.
    const at = (zoom: number) => stageTransform(viewport, { zoom, cx: 960, cy: 540 }, page);
    expect(at(1).scale).toBeLessThan(1);
    expect(at(1.5).scale).toBeGreaterThan(1);
    expect(at(1.5).scale).toBeLessThanOrEqual(1.4 + 1e-9);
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

/**
 * A high-frequency page (fine stripes), used where the metric is "did the
 * pixels change": a solid-colour image only changes at its edges, which makes
 * the count depend on where its boundaries happen to land.
 */
async function detailImage(): Promise<Awaited<ReturnType<typeof loadImage>>> {
  const canvas = createCanvas(1_920, 1_080);
  const context = canvas.getContext('2d');
  context.fillStyle = '#101010';
  context.fillRect(0, 0, 1_920, 1_080);
  for (let x = 0; x < 1_920; x += 8) {
    context.fillStyle = x % 16 === 0 ? '#e0e0e0' : '#3050a0';
    context.fillRect(x, 0, 4, 1_080);
  }
  for (let y = 0; y < 1_080; y += 8) {
    context.fillStyle = '#a03050';
    context.fillRect(0, y, 1_920, 2);
  }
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

describe('scene transition rendering', () => {
  const stage = { width: 640, height: 360 };
  const solid = async (color: string) => {
    const canvas = createCanvas(64, 36);
    const context = canvas.getContext('2d');
    context.fillStyle = color;
    context.fillRect(0, 0, 64, 36);
    return loadImage(canvas.toBuffer('image/png'));
  };
  const renderTransition = async (
    transition: Omit<StageTransition, 'previousImage'> & {
      previousImage: Awaited<ReturnType<typeof loadImage>> | null;
    },
  ) => {
    const layout = stageLayout(stage, viewport);
    const profile = DEFAULT_MOTION_PROFILE;
    const canvas = createCanvas(stage.width, stage.height);
    const context = canvas.getContext('2d');
    drawStage(context, {
      image: await solid('#e02020'),
      layout,
      viewport,
      tMs: 0,
      theme: THEMES.dark,
      caption: 'example.test',
      profile,
      cameraKeyframes: planCamera([], viewport, profile),
      cursorPlan: planCursor([], viewport, profile),
      ripples: [],
      transition,
    });
    return { context, layout };
  };

  it('fades from the previous scene snapshot into the current frame', async () => {
    const previous = await solid('#2040e0');
    const start = await renderTransition({ kind: 'fade', progress: 0, previousImage: previous });
    const middle = await renderTransition({ kind: 'fade', progress: 0.5, previousImage: previous });
    const end = await renderTransition({ kind: 'fade', progress: 1, previousImage: previous });
    const at = (result: Awaited<ReturnType<typeof renderTransition>>) =>
      pixel(
        result.context,
        result.layout.page.x + result.layout.page.width / 2,
        result.layout.page.y + result.layout.page.height / 2,
      );
    expectColor(at(start), [32, 64, 224]);
    const blend = at(middle);
    expect(blend[0]).toBeGreaterThan(100);
    expect(blend[2]).toBeGreaterThan(100);
    expectColor(at(end), [224, 32, 32]);
  });

  it('wipes the previous scene away toward the left edge', async () => {
    const previous = await solid('#2040e0');
    const middle = await renderTransition({ kind: 'wipe', progress: 0.5, previousImage: previous });
    const y = middle.layout.page.y + middle.layout.page.height / 2;
    const left = pixel(middle.context, middle.layout.page.x + middle.layout.page.width * 0.25, y);
    const right = pixel(middle.context, middle.layout.page.x + middle.layout.page.width * 0.75, y);
    expectColor(left, [32, 64, 224]);
    expectColor(right, [224, 32, 32]);
  });

  it('dips through the page backdrop at the midpoint', async () => {
    const start = await renderTransition({ kind: 'dip', progress: 0, previousImage: null });
    const middle = await renderTransition({ kind: 'dip', progress: 0.5, previousImage: null });
    const at = (result: Awaited<ReturnType<typeof renderTransition>>) =>
      pixel(
        result.context,
        result.layout.page.x + result.layout.page.width / 2,
        result.layout.page.y + result.layout.page.height / 2,
      );
    expectColor(at(start), [224, 32, 32]);
    // The overlay is opaque at the midpoint, matching the dark page backdrop.
    expect(at(middle)).toEqual([15, 20, 27]);
  });
});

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

  it('draws the click ripple exactly at the projected click point', async () => {
    // The indicator must sit on the pixels it annotates, at any stage scale:
    // render twice (with and without one ripple) and locate the difference.
    const render = (ripples: Array<{ tMs: number; x: number; y: number; box: null }>) => {
      const layout = stageLayout({ width: 1_920, height: 1_080 }, viewport);
      const profile = DEFAULT_MOTION_PROFILE;
      const canvas = createCanvas(1_920, 1_080);
      const context = canvas.getContext('2d');
      drawStage(context, {
        image: null,
        layout,
        viewport,
        tMs: 100,
        theme: THEMES.dark,
        caption: 'example.test',
        profile,
        cameraKeyframes: planCamera([], viewport, profile),
        cursorPlan: planCursor([], viewport, profile),
        ripples,
      });
      return { context, layout };
    };
    const base = render([]);
    const withRipple = render([{ tMs: 80, x: 1_000, y: 400, box: null }]);
    const before = base.context.getImageData(0, 0, 1_920, 1_080).data;
    const after = withRipple.context.getImageData(0, 0, 1_920, 1_080).data;
    let minX = 1_920;
    let minY = 1_080;
    let maxX = -1;
    let maxY = -1;
    let changed = 0;
    for (let y = 0; y < 1_080; y += 1) {
      for (let x = 0; x < 1_920; x += 1) {
        const index = (y * 1_920 + x) * 4;
        const delta =
          Math.abs(before[index]! - after[index]!) +
          Math.abs(before[index + 1]! - after[index + 1]!) +
          Math.abs(before[index + 2]! - after[index + 2]!);
        if (delta > 12) {
          changed += 1;
          minX = Math.min(minX, x);
          minY = Math.min(minY, y);
          maxX = Math.max(maxX, x);
          maxY = Math.max(maxY, y);
        }
      }
    }
    expect(changed).toBeGreaterThan(0);
    const transform = stageTransform(viewport, { zoom: 1, cx: 960, cy: 540 }, base.layout.page);
    const point = stagePoint(transform, base.layout.page, 1_000, 400);
    // The ring's bounding box is centred on the click within a pixel of
    // rasterization error (anti-aliasing makes the edge threshold asymmetric).
    expect(Math.abs((minX + maxX) / 2 - point.x)).toBeLessThanOrEqual(1.5);
    expect(Math.abs((minY + maxY) / 2 - point.y)).toBeLessThanOrEqual(1.5);
  });

  it('rasterizes per-step keyframe zoom into the frame', async () => {
    // A keyframe that only exists in the plan is not evidence: render the same
    // instant with and without it and require the pixels to differ.
    const events: TimelineEvent[] = [
      { type: 'navigate', tMs: 0, url: 'http://example.test/' },
      {
        type: 'click',
        tMs: 1_000,
        x: 700,
        y: 450,
        box: { x: 100, y: 100, width: 1_200, height: 700 },
        label: 'Open',
        motion: { durationMs: 800, keyframes: [{ atMs: 400, zoom: 1.5 }] },
      },
    ];
    const profile = DEFAULT_MOTION_PROFILE;
    const baseCamera = planCamera(events, viewport, profile);
    const cursor = planCursor(events, viewport, profile);
    const keyedCamera = applyKeyframeMotion(events, baseCamera, cursor, viewport, profile).camera;

    const render = async (cameraKeyframes: typeof baseCamera) => {
      const layout = stageLayout({ width: 1_920, height: 1_080 }, viewport);
      const canvas = createCanvas(1_920, 1_080);
      const context = canvas.getContext('2d');
      drawStage(context, {
        image: await detailImage(),
        layout,
        viewport,
        tMs: 1_400,
        theme: THEMES.dark,
        caption: 'example.test',
        profile,
        cameraKeyframes,
        cursorPlan: cursor,
        ripples: [],
      });
      return context.getImageData(0, 0, 1_920, 1_080).data;
    };

    const before = await render(baseCamera);
    const after = await render(keyedCamera);
    let changed = 0;
    for (let index = 0; index < before.length; index += 4) {
      if (Math.abs(before[index]! - after[index]!) > 12) changed += 1;
    }
    // The plan itself carries the zoom, and the render applies it.
    expect(cameraAt(baseCamera, 1_400).zoom).toBeCloseTo(1, 5);
    expect(cameraAt(keyedCamera, 1_400).zoom).toBeCloseTo(1.5, 5);
    // The zoom magnifies the page, so a large part of it moves.
    expect(changed).toBeGreaterThan(10_000);
  });

  it('rasterizes an image logo mark alone and beside logo text', async () => {
    const layout = stageLayout({ width: 640, height: 360 }, viewport);
    const base = {
      image: null,
      layout,
      viewport,
      tMs: 0,
      theme: THEMES.dark,
      caption: 'example.test',
      profile: DEFAULT_MOTION_PROFILE,
      cameraKeyframes: planCamera([], viewport),
      cursorPlan: planCursor([], viewport),
      ripples: [],
    } satisfies DrawState;
    const render = (
      brand?: DrawState['brand'],
      brandLogo?: DrawState['brandLogo'],
    ): Uint8ClampedArray => {
      const canvas = createCanvas(640, 360);
      const context = canvas.getContext('2d');
      drawStage(context, {
        ...base,
        ...(brand ? { brand } : {}),
        ...(brandLogo ? { brandLogo } : {}),
      });
      return context.getImageData(0, 0, 640, 360).data;
    };
    const plain = render();
    const changedPixels = (other: Uint8ClampedArray): number => {
      let changed = 0;
      for (let index = 0; index < other.length; index += 4) {
        const delta =
          Math.abs(other[index]! - plain[index]!) +
          Math.abs(other[index + 1]! - plain[index + 1]!) +
          Math.abs(other[index + 2]! - plain[index + 2]!);
        if (delta > 12) changed += 1;
      }
      return changed;
    };
    const logoCanvas = createCanvas(48, 24);
    const logoContext = logoCanvas.getContext('2d');
    logoContext.fillStyle = '#ff00ff';
    logoContext.fillRect(0, 0, 48, 24);
    logoContext.fillStyle = '#00ffff';
    logoContext.fillRect(24, 0, 24, 24);
    const logoBuffer = logoCanvas.toBuffer('image/png');
    const logoImage = await loadImage(logoBuffer);
    const logoUrl = `data:image/png;base64,${logoBuffer.toString('base64')}`;
    expect(() => render({ name: 'Atlas', logo: { image: logoUrl, position: 'top-left' } })).toThrow(
      'Brand logo image was not prepared',
    );
    expect(
      changedPixels(
        render({ name: 'Atlas', logo: { image: logoUrl, position: 'bottom-left' } }, logoImage),
      ),
    ).toBeGreaterThan(100);
    expect(
      changedPixels(
        render(
          {
            name: 'Atlas',
            logo: { text: 'Atlas', image: logoUrl, position: 'top-left' },
          },
          logoImage,
        ),
      ),
    ).toBeGreaterThan(100);
  });

  it('rasterizes every presentation element kind and the brand mark', async () => {
    const layout = stageLayout({ width: 640, height: 360 }, viewport);
    const events: TimelineEvent[] = [];
    const base = {
      image: null,
      layout,
      viewport,
      tMs: 1_000,
      theme: THEMES.dark,
      caption: 'example.test',
      profile: DEFAULT_MOTION_PROFILE,
      cameraKeyframes: planCamera(events, viewport),
      cursorPlan: planCursor(events, viewport),
      ripples: [],
    };
    const render = (
      elements?: DrawState['elements'],
      brand?: DrawState['brand'],
      brandLogo?: DrawState['brandLogo'],
    ): Uint8ClampedArray => {
      const canvas = createCanvas(640, 360);
      const context = canvas.getContext('2d');
      drawStage(context, {
        ...base,
        ...(elements ? { elements } : {}),
        ...(brand ? { brand } : {}),
        ...(brandLogo ? { brandLogo } : {}),
      });
      return context.getImageData(0, 0, 640, 360).data;
    };
    const plain = render();
    const changedPixels = (other: Uint8ClampedArray): number => {
      let changed = 0;
      for (let index = 0; index < other.length; index += 4) {
        // Full colour distance: a green- or blue-only change counts too.
        const delta =
          Math.abs(other[index]! - plain[index]!) +
          Math.abs(other[index + 1]! - plain[index + 1]!) +
          Math.abs(other[index + 2]! - plain[index + 2]!);
        if (delta > 12) changed += 1;
      }
      return changed;
    };
    const window = { startMs: 0, endMs: 2_000 };
    const cases: Array<[string, DrawState['elements'], number]> = [
      [
        'title',
        [{ id: 't', kind: 'title', text: 'Atlas', subtitle: 'A tour', ...window }],
        100_000,
      ],
      ['end', [{ id: 'e', kind: 'end', text: 'Thanks', ...window }], 100_000],
      ['chapter', [{ id: 'c', kind: 'chapter', text: 'Getting started', ...window }], 200],
      ['caption', [{ id: 'cap', kind: 'caption', text: 'A manual caption', ...window }], 200],
      [
        'lower-third',
        [{ id: 'lt', kind: 'lower-third', text: 'Atlas', subtitle: 'Workspace tour', ...window }],
        200,
      ],
      [
        'callout',
        [
          {
            id: 'co',
            kind: 'callout',
            text: 'Look here',
            region: { x: 900, y: 400, width: 200, height: 100 },
            ...window,
          },
        ],
        200,
      ],
      [
        'highlight',
        [
          {
            id: 'hl',
            kind: 'highlight',
            region: { x: 900, y: 400, width: 200, height: 100 },
            ...window,
          },
        ],
        500,
      ],
      ['step', [{ id: 'st', kind: 'step', index: 2, text: 'Invite a member', ...window }], 200],
    ];
    for (const [kind, elements, minimum] of cases) {
      expect(changedPixels(render(elements)), kind).toBeGreaterThan(minimum);
    }
    const branded = render(undefined, {
      name: 'Atlas',
      accent: '#ff8800',
      logo: { text: 'Atlas', position: 'top-right' },
    });
    expect(changedPixels(branded)).toBeGreaterThan(20);

    const logoCanvas = createCanvas(48, 24);
    const logoContext = logoCanvas.getContext('2d');
    logoContext.fillStyle = '#ff00ff';
    logoContext.fillRect(0, 0, 48, 24);
    logoContext.fillStyle = '#00ffff';
    logoContext.fillRect(24, 0, 24, 24);
    const logoBuffer = logoCanvas.toBuffer('image/png');
    const logoImage = await loadImage(logoBuffer);
    const logoUrl = `data:image/png;base64,${logoBuffer.toString('base64')}`;
    const imageOnly = render(
      undefined,
      { name: 'Atlas', accent: '#ff8800', logo: { image: logoUrl, position: 'bottom-left' } },
      logoImage,
    );
    expect(changedPixels(imageOnly)).toBeGreaterThan(100);
    const imageWithText = render(
      undefined,
      {
        name: 'Atlas',
        accent: '#ff8800',
        logo: { text: 'Atlas', image: logoUrl, position: 'top-left' },
      },
      logoImage,
    );
    expect(changedPixels(imageWithText)).toBeGreaterThan(100);
  });

  it('maps export quality to documented encoder settings', () => {
    expect(encoderSettings('mp4')).toEqual({ preset: 'medium', crf: 18 });
    expect(encoderSettings('mp4', 'draft')).toEqual({ preset: 'veryfast', crf: 26 });
    expect(encoderSettings('mp4', 'high')).toEqual({ preset: 'slow', crf: 16 });
    expect(encoderSettings('webm', 'draft').crf).toBeGreaterThan(encoderSettings('webm').crf);
    expect(encoderSettings('webm', 'high').crf).toBeLessThan(encoderSettings('webm').crf);
  });

  it('wraps a long overlay title instead of cutting it after one line', () => {
    const measure = (text: string): number => text.length * 10;
    expect(wrapText(measure, 'Short', 200, 2)).toEqual(['Short']);
    const lines = wrapText(measure, 'A title that needs two lines', 120, 2);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe('A title that');
    expect(lines[1]!.endsWith('…')).toBe(true);
    // An unbreakable word is ellipsized rather than drawn off stage.
    expect(wrapText(measure, 'supercalifragilistic', 50, 2)).toEqual(['supe…']);
  });

  it('chooses the GIF palette path by memory, never by quality', () => {
    // Below the bound the one-pass graph is kept; above it the two-pass path
    // avoids buffering the whole clip. Both were measured to produce identical
    // bytes, so this is purely a resource decision.
    expect(gifPaletteStrategy(0)).toBe('single-pass');
    expect(gifPaletteStrategy(GIF_TWO_PASS_THRESHOLD_BYTES)).toBe('single-pass');
    expect(gifPaletteStrategy(GIF_TWO_PASS_THRESHOLD_BYTES + 1)).toBe('two-pass');
    // An explicit request always wins.
    expect(gifPaletteStrategy(0, 'two-pass')).toBe('two-pass');
    expect(gifPaletteStrategy(Number.MAX_SAFE_INTEGER, 'single-pass')).toBe('single-pass');
  });

  it('draws the requested stage background and cursor style', () => {
    const layout = stageLayout({ width: 640, height: 360 }, viewport);
    const events: TimelineEvent[] = [
      {
        type: 'click',
        tMs: 500,
        x: 900,
        y: 500,
        box: { x: 800, y: 450, width: 200, height: 100 },
        label: null,
      },
    ];
    const render = (appearance?: StageAppearance) => {
      const canvas = createCanvas(640, 360);
      const context = canvas.getContext('2d');
      drawStage(context, {
        image: null,
        layout,
        viewport,
        tMs: 500,
        theme: THEMES.dark,
        caption: 'example.test',
        profile: DEFAULT_MOTION_PROFILE,
        cameraKeyframes: planCamera(events, viewport),
        cursorPlan: planCursor(events, viewport),
        ripples: [],
        ...(appearance ? { appearance } : {}),
      });
      return context.getImageData(0, 0, 640, 360).data;
    };
    const theme = render();
    const light = render({ background: 'light' });
    expect(light[0]).not.toBe(theme[0]);

    const grid = render({ background: 'grid' });
    let gridChanged = 0;
    for (let index = 0; index < grid.length; index += 4) {
      if (grid[index] !== theme[index]) gridChanged += 1;
    }
    expect(gridChanged).toBeGreaterThan(100);

    const dot = render({ cursor: 'dot' });
    let cursorChanged = 0;
    for (let index = 0; index < dot.length; index += 4) {
      if (dot[index] !== theme[index]) cursorChanged += 1;
    }
    expect(cursorChanged).toBeGreaterThan(10);
  });

  it('keeps the resting cursor at its last target instead of the next move', async () => {
    const layout = stageLayout({ width: 1_920, height: 1_080 }, viewport);
    const profile = DEFAULT_MOTION_PROFILE;
    const events: TimelineEvent[] = [
      { type: 'navigate', tMs: 0, url: 'http://localhost:3000' },
      {
        type: 'click',
        tMs: 1_000,
        x: 200,
        y: 200,
        box: { x: 160, y: 180, width: 80, height: 40 },
        label: null,
      },
      {
        type: 'click',
        tMs: 2_000,
        x: 900,
        y: 500,
        box: { x: 860, y: 480, width: 80, height: 40 },
        label: null,
      },
      { type: 'navigate', tMs: 3_000, url: 'http://localhost:3001' },
      {
        type: 'click',
        tMs: 5_000,
        x: 1_800,
        y: 1_000,
        box: { x: 1_760, y: 980, width: 80, height: 40 },
        label: null,
      },
    ];
    const at = 2_500;
    const render = (cursorPlan: CursorPlan) => {
      const canvas = createCanvas(1_920, 1_080);
      const context = canvas.getContext('2d');
      drawStage(context, {
        image: null,
        layout,
        viewport,
        tMs: at,
        theme: THEMES.dark,
        caption: 'example.test',
        profile,
        cameraKeyframes: planCamera(events, viewport, profile),
        cursorPlan,
        ripples: [],
      });
      return context;
    };
    const before = render({ moves: [], hidden: [] }).getImageData(0, 0, 1_920, 1_080).data;
    const after = render(planCursor(events, viewport, profile)).getImageData(0, 0, 1_920, 1_080);
    let minX = 1_920;
    let minY = 1_080;
    let changed = 0;
    for (let y = 0; y < 1_080; y += 1) {
      for (let x = 0; x < 1_920; x += 1) {
        const index = (y * 1_920 + x) * 4;
        const delta =
          Math.abs(before[index]! - after.data[index]!) +
          Math.abs(before[index + 1]! - after.data[index + 1]!) +
          Math.abs(before[index + 2]! - after.data[index + 2]!);
        // The white pointer fill, not its faint shadow.
        if (delta > 60) {
          changed += 1;
          minX = Math.min(minX, x);
          minY = Math.min(minY, y);
        }
      }
    }
    // The cursor is visible while it rests, and its tip is on the second
    // target - not on the approach point of the move after the page change.
    expect(changed).toBeGreaterThan(0);
    const transform = stageTransform(
      viewport,
      cameraAt(planCamera(events, viewport), at),
      layout.page,
    );
    const resting = stagePoint(transform, layout.page, 900, 500);
    expect(Math.abs(minX - resting.x)).toBeLessThanOrEqual(3);
    expect(Math.abs(minY - resting.y)).toBeLessThanOrEqual(3);
  });
});

describe('vertical stage safe areas', () => {
  it.each([
    { name: 'portrait', width: 1_080, height: 1_920 },
    { name: 'square', width: 1_080, height: 1_080 },
  ])(
    'keeps captions in title-safe and brand marks in action-safe on $name',
    ({ width, height }) => {
      const verticalViewport = { width, height };
      const layout = stageLayout({ width, height }, verticalViewport);
      const events: TimelineEvent[] = [];
      const base: DrawState = {
        image: null,
        layout,
        viewport: verticalViewport,
        tMs: 1_000,
        theme: THEMES.dark,
        caption: 'example.test',
        profile: DEFAULT_MOTION_PROFILE,
        cameraKeyframes: planCamera(events, verticalViewport),
        cursorPlan: planCursor(events, verticalViewport),
        ripples: [],
      };
      const render = (extra: Partial<DrawState>): Uint8ClampedArray => {
        const canvas = createCanvas(width, height);
        const context = canvas.getContext('2d');
        drawStage(context, { ...base, ...extra });
        return context.getImageData(0, 0, width, height).data;
      };
      const plain = render({});
      const changedBounds = (
        other: Uint8ClampedArray,
      ): { minX: number; minY: number; maxX: number; maxY: number } | null => {
        let minX = width;
        let minY = height;
        let maxX = -1;
        let maxY = -1;
        for (let y = 0; y < height; y += 1) {
          for (let x = 0; x < width; x += 1) {
            const index = (y * width + x) * 4;
            const delta =
              Math.abs(other[index]! - plain[index]!) +
              Math.abs(other[index + 1]! - plain[index + 1]!) +
              Math.abs(other[index + 2]! - plain[index + 2]!);
            if (delta > 12) {
              minX = Math.min(minX, x);
              minY = Math.min(minY, y);
              maxX = Math.max(maxX, x);
              maxY = Math.max(maxY, y);
            }
          }
        }
        return maxX < 0 ? null : { minX, minY, maxX, maxY };
      };

      const window = { startMs: 0, endMs: 2_000 };
      const caption = changedBounds(
        render({
          elements: [
            {
              id: 'cap',
              kind: 'caption',
              text: 'A readable caption for vertical video',
              ...window,
            },
          ],
        }),
      );
      expect(caption).not.toBeNull();
      expect(caption!.minX).toBeGreaterThanOrEqual(layout.titleSafeArea.x - 1);
      expect(caption!.maxX).toBeLessThanOrEqual(
        layout.titleSafeArea.x + layout.titleSafeArea.width + 1,
      );
      expect(caption!.minY).toBeGreaterThanOrEqual(layout.titleSafeArea.y - 1);
      expect(caption!.maxY).toBeLessThanOrEqual(
        layout.titleSafeArea.y + layout.titleSafeArea.height + 1,
      );

      const brand = changedBounds(
        render({ brand: { name: 'Atlas', logo: { text: 'Atlas', position: 'top-right' } } }),
      );
      expect(brand).not.toBeNull();
      expect(brand!.minX).toBeGreaterThanOrEqual(layout.safeArea.x - 1);
      expect(brand!.maxX).toBeLessThanOrEqual(layout.safeArea.x + layout.safeArea.width + 1);
      expect(brand!.minY).toBeGreaterThanOrEqual(layout.safeArea.y - 1);
      expect(brand!.maxY).toBeLessThanOrEqual(layout.safeArea.y + layout.safeArea.height + 1);
    },
  );
});
