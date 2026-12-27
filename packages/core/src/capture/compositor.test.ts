import { createCanvas, loadImage } from '@napi-rs/canvas';
import { describe, expect, it } from 'vitest';
import {
  applyKeyframeMotion,
  cameraAt,
  clickRipples,
  DEFAULT_MOTION_PROFILE,
  planCamera,
  planCursor,
  type CursorPlan,
} from '../motion/index.js';
import type { TimelineEvent } from '../timeline.js';
import {
  createStageLayers,
  drawStage,
  encoderArgs,
  encoderSettings,
  frameStateSignature,
  probeHardwareEncoder,
  selectExportEncoder,
  validateExportEncoder,
  gifPaletteStrategy,
  GIF_TWO_PASS_THRESHOLD_BYTES,
  resolveComposeWorkers,
  stagePoint,
  stageTransform,
  THEMES,
  wrapText,
  type DrawState,
  type PreparedCompose,
  type StageAppearance,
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

  it('rasterizes every presentation element kind and the brand mark', () => {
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
    ): Uint8ClampedArray => {
      const canvas = createCanvas(640, 360);
      const context = canvas.getContext('2d');
      drawStage(context, {
        ...base,
        ...(elements ? { elements } : {}),
        ...(brand ? { brand } : {}),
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
  });

  it('keeps a lower-left callout bubble inside the stage frame', () => {
    const width = 640;
    const height = 360;
    const viewport = { width: 1_920, height: 1_080 };
    const layout = stageLayout({ width, height }, viewport);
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
    const render = (elements?: DrawState['elements']): Uint8ClampedArray => {
      const canvas = createCanvas(width, height);
      const context = canvas.getContext('2d');
      drawStage(context, { ...base, ...(elements ? { elements } : {}) });
      return context.getImageData(0, 0, width, height).data;
    };
    const plain = render();
    const withCallout = render([
      {
        id: 'lower-left',
        kind: 'callout',
        text: 'Lower-left callout note',
        region: { x: 60, y: 880, width: 240, height: 100 },
        x: 0,
        y: 1,
        startMs: 0,
        endMs: 2_000,
      },
    ]);
    let edgeChanges = 0;
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        if (x >= 2 && x < width - 2 && y >= 2 && y < height - 2) continue;
        const index = (y * width + x) * 4;
        const delta =
          Math.abs(withCallout[index]! - plain[index]!) +
          Math.abs(withCallout[index + 1]! - plain[index + 1]!) +
          Math.abs(withCallout[index + 2]! - plain[index + 2]!);
        if (delta > 12) edgeChanges += 1;
      }
    }
    expect(edgeChanges).toBe(0);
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

  it('matches drawing directly when the static stage chrome is pre-rendered', () => {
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
    const appearance: StageAppearance = { background: 'grid', cursor: 'dot' };
    const layers = createStageLayers(layout, THEMES.light, appearance);
    const render = (cached: boolean): Uint8ClampedArray => {
      const canvas = createCanvas(640, 360);
      const context = canvas.getContext('2d');
      drawStage(context, {
        image: null,
        layout,
        viewport,
        tMs: 500,
        theme: THEMES.light,
        caption: 'example.test',
        profile: DEFAULT_MOTION_PROFILE,
        cameraKeyframes: planCamera(events, viewport),
        cursorPlan: planCursor(events, viewport),
        ripples: clickRipples(events),
        appearance,
        ...(cached ? { layers } : {}),
      });
      return context.getImageData(0, 0, 640, 360).data;
    };
    expect(Buffer.from(render(true)).equals(Buffer.from(render(false)))).toBe(true);
  });

  it('reuses a frame only when every visible input is unchanged', () => {
    const events: TimelineEvent[] = [
      { type: 'navigate', tMs: 0, url: 'http://localhost:3000' },
      {
        type: 'click',
        tMs: 1_000,
        x: 900,
        y: 500,
        box: { x: 820, y: 460, width: 160, height: 80 },
        label: null,
      },
    ];
    const layout = stageLayout({ width: 640, height: 360 }, viewport);
    const planned = applyKeyframeMotion(
      events,
      planCamera(events, viewport),
      planCursor(events, viewport),
      viewport,
      DEFAULT_MOTION_PROFILE,
    );
    const prepared: PreparedCompose = {
      runDir: '.',
      frames: [{ file: '00001.jpg', tMs: 0, presentedAtMs: 0, width: 1_920, height: 1_080 }],
      viewport,
      layout,
      theme: THEMES.dark,
      caption: 'example.test',
      profile: DEFAULT_MOTION_PROFILE,
      cameraKeyframes: planned.camera,
      cursorPlan: planned.cursor,
      ripples: clickRipples(events),
      elements: [],
    };
    // A settled overview is identical from one output frame to the next.
    expect(frameStateSignature(prepared, 2_600)).toBe(frameStateSignature(prepared, 2_633));
    // Cursor travel and the camera move change the frame.
    expect(frameStateSignature(prepared, 700)).not.toBe(frameStateSignature(prepared, 733));
    // The click ripple changes it while it is visible.
    expect(frameStateSignature(prepared, 1_010)).not.toBe(frameStateSignature(prepared, 1_043));
    // A different source frame always changes the frame.
    const withSecondFrame: PreparedCompose = {
      ...prepared,
      frames: [
        ...prepared.frames,
        { file: '00002.jpg', tMs: 800, presentedAtMs: 800, width: 1_920, height: 1_080 },
      ],
    };
    expect(frameStateSignature(withSecondFrame, 900)).not.toBe(
      frameStateSignature(withSecondFrame, 100),
    );
    // An overlay changes the frame while it fades, and stops changing it at full opacity.
    const overlaid: PreparedCompose = {
      ...prepared,
      elements: [{ id: 'caption', kind: 'caption', text: 'Overlay', startMs: 2_500, endMs: 3_500 }],
    };
    expect(frameStateSignature(overlaid, 2_560)).not.toBe(frameStateSignature(overlaid, 2_593));
    expect(frameStateSignature(overlaid, 2_900)).toBe(frameStateSignature(overlaid, 2_933));
  });

  it('resolves composition worker counts from policy, never from guesswork', () => {
    const environment = {
      workerAvailable: true,
      parallelism: 8,
      totalMemoryBytes: 16 * 1024 * 1024 * 1024,
      freeMemoryBytes: 8 * 1024 * 1024 * 1024,
      stage: { width: 1_920, height: 1_080 },
      format: 'mp4' as const,
      quality: 'balanced' as const,
    };
    expect(resolveComposeWorkers('auto', 500, environment)).toBe(2);
    expect(resolveComposeWorkers(undefined, 500, environment)).toBe(2);
    // Conservative default: short exports, low memory, large stages, slow or
    // non-MP4 encoders and few cores stay on the calling thread.
    expect(resolveComposeWorkers('auto', 119, environment)).toBe(1);
    expect(resolveComposeWorkers('auto', 30, environment)).toBe(1);
    expect(resolveComposeWorkers('auto', 500, { ...environment, parallelism: 2 })).toBe(1);
    expect(resolveComposeWorkers('auto', 500, { ...environment, workerAvailable: false })).toBe(1);
    expect(
      resolveComposeWorkers('auto', 500, { ...environment, freeMemoryBytes: 1_100 * 1024 * 1024 }),
    ).toBe(1);
    expect(
      resolveComposeWorkers('auto', 500, { ...environment, totalMemoryBytes: 4 * 1024 ** 3 }),
    ).toBe(1);
    expect(
      resolveComposeWorkers('auto', 500, {
        ...environment,
        stage: { width: 3_840, height: 2_160 },
      }),
    ).toBe(1);
    expect(resolveComposeWorkers('auto', 500, { ...environment, quality: 'high' })).toBe(1);
    expect(resolveComposeWorkers('auto', 500, { ...environment, quality: 'draft' })).toBe(2);
    expect(resolveComposeWorkers('auto', 500, { ...environment, format: 'webm' })).toBe(1);
    expect(resolveComposeWorkers('auto', 500, { ...environment, format: 'gif' })).toBe(1);
    // Explicit counts are honored; a missing compiled worker fails loudly.
    expect(resolveComposeWorkers(1, 500, environment)).toBe(1);
    expect(resolveComposeWorkers(4, 500, environment)).toBe(4);
    expect(resolveComposeWorkers(4, 2, environment)).toBe(2);
    expect(resolveComposeWorkers(2, 500, { ...environment, quality: 'high' })).toBe(2);
    expect(() => resolveComposeWorkers(2, 500, { ...environment, workerAvailable: false })).toThrow(
      /compose-worker\.js/,
    );
    expect(() => resolveComposeWorkers(0, 500, environment)).toThrow(/between 1 and 8/);
    expect(() => resolveComposeWorkers(9, 500, environment)).toThrow(/between 1 and 8/);
    expect(() => resolveComposeWorkers(1.5, 500, environment)).toThrow(/whole number/);
    expect(() => resolveComposeWorkers('many', 500, environment)).toThrow(/Unknown/);
  });

  it('keeps software as the default encoder and builds hardware arguments', () => {
    expect(encoderArgs('mp4', 'balanced')).toContain('libx264');
    expect(encoderArgs('mp4', 'balanced', 'software')).toContain('libx264');
    expect(encoderArgs('mp4', 'balanced', 'qsv')).toEqual(
      expect.arrayContaining(['h264_qsv', '-global_quality', '18', '-pix_fmt', 'nv12']),
    );
    expect(encoderArgs('mp4', 'draft', 'qsv')).toEqual(
      expect.arrayContaining(['-global_quality', '26']),
    );
    expect(encoderArgs('mp4', 'high', 'qsv')).toEqual(
      expect.arrayContaining(['-global_quality', '16']),
    );
    expect(encoderArgs('mp4', 'balanced', 'nvenc')).toEqual(
      expect.arrayContaining(['h264_nvenc', '-cq', '21']),
    );
    expect(encoderArgs('webm', 'balanced')).toContain('libvpx-vp9');
    expect(
      encoderArgs('gif', 'balanced').some((arg) => arg.includes('palettegen=stats_mode=diff')),
    ).toBe(true);
  });

  it('selects encoders from probes, falls back only for auto and fails explicit hardware', () => {
    const probed: string[] = [];
    const probe = (encoder: 'qsv' | 'nvenc') => {
      probed.push(encoder);
      return encoder === 'qsv'
        ? { available: true }
        : { available: false, reason: 'no NVIDIA device' };
    };
    expect(selectExportEncoder(undefined, 'mp4', { probe })).toEqual({ encoder: 'software' });
    expect(selectExportEncoder('software', 'mp4', { probe })).toEqual({ encoder: 'software' });
    expect(probed).toEqual([]);
    expect(selectExportEncoder('qsv', 'mp4', { probe })).toEqual({ encoder: 'qsv' });
    expect(() =>
      selectExportEncoder('nvenc', 'mp4', {
        probe: () => ({ available: false, reason: 'no device' }),
      }),
    ).toThrow(/NVIDIA NVENC.*no device/);
    expect(selectExportEncoder('auto', 'mp4', { probe })).toEqual({ encoder: 'qsv' });
  });

  it('auto tries NVENC after QSV and otherwise falls back to software with reasons', () => {
    const nvencOnly = selectExportEncoder('auto', 'mp4', {
      probe: (encoder) =>
        encoder === 'nvenc' ? { available: true } : { available: false, reason: 'no QSV' },
    });
    expect(nvencOnly.encoder).toBe('nvenc');
    const none = selectExportEncoder('auto', 'mp4', {
      probe: (encoder) => ({ available: false, reason: `missing ${encoder}` }),
    });
    expect(none.encoder).toBe('software');
    expect(none.fallbackReason).toMatch(/Intel Quick Sync.*missing qsv/);
    expect(none.fallbackReason).toMatch(/NVIDIA NVENC.*missing nvenc/);
  });

  it('rejects unknown encoders and hardware encoders for non-MP4 formats', () => {
    expect(() => validateExportEncoder('bogus', 'mp4')).toThrow(/Unknown export encoder/);
    expect(() => validateExportEncoder('qsv', 'webm')).toThrow(/only available for MP4/);
    expect(() => selectExportEncoder('qsv', 'gif')).toThrow(/only available for MP4/);
    expect(selectExportEncoder('auto', 'webm')).toEqual({ encoder: 'software' });
  });

  it('probes hardware encoders with a tiny encode and reports the failure reason', () => {
    const failed = probeHardwareEncoder('qsv', {
      run: () => ({ status: 1, stderr: 'Error initializing an MFX session\n' }),
    });
    expect(failed.available).toBe(false);
    expect(failed.reason).toMatch(/MFX session/);
    const missing = probeHardwareEncoder('nvenc', {
      run: () => ({ status: null, error: new Error('ffmpeg not found') }),
    });
    expect(missing.available).toBe(false);
    expect(missing.reason).toMatch(/ffmpeg not found/);
    const ok = probeHardwareEncoder('qsv', { run: () => ({ status: 0 }) });
    expect(ok.available).toBe(true);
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
