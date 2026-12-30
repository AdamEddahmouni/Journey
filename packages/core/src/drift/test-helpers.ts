/** Shared fixtures for drift tests - not a test file itself. */

import { mkdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { createCanvas, ImageData } from '@napi-rs/canvas';
import type { RgbImage } from './types.js';

export type Paint =
  | [number, number, number]
  | ((x: number, y: number, width: number, height: number) => [number, number, number]);

export function paintRgb(width: number, height: number, paint: Paint): RgbImage {
  const data = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const color = typeof paint === 'function' ? paint(x, y, width, height) : paint;
      const offset = (y * width + x) * 3;
      data[offset] = color[0];
      data[offset + 1] = color[1];
      data[offset + 2] = color[2];
    }
  }
  return { width, height, data };
}

export function encodePng(image: RgbImage): Buffer {
  const canvas = createCanvas(image.width, image.height);
  const context = canvas.getContext('2d');
  const rgba = new Uint8ClampedArray(image.width * image.height * 4);
  for (let pixel = 0; pixel < image.width * image.height; pixel += 1) {
    rgba[pixel * 4] = image.data[pixel * 3]!;
    rgba[pixel * 4 + 1] = image.data[pixel * 3 + 1]!;
    rgba[pixel * 4 + 2] = image.data[pixel * 3 + 2]!;
    rgba[pixel * 4 + 3] = 255;
  }
  context.putImageData(new ImageData(rgba, image.width, image.height), 0, 0);
  return canvas.toBuffer('image/png');
}

export interface RunSpecFrame {
  file: string;
  tMs: number;
  presentedAtMs?: number | undefined;
  width?: number | undefined;
  height?: number | undefined;
  paint: Paint;
  stepId?: string | undefined;
  phase?: 'before' | 'after' | undefined;
}

export interface RunSpec {
  name?: string | undefined;
  steps: Array<Record<string, unknown> & { id: string; action: string }>;
  events: Array<Record<string, unknown> & { type: string; tMs: number }>;
  endedAtMs: number;
  frames: RunSpecFrame[];
  width?: number | undefined;
  height?: number | undefined;
  presentation?:
    | { width: number; height: number; fps: number; theme: string; motion: 'smooth' | 'none' }
    | undefined;
  outcomes?: unknown;
  presentationExtra?: Record<string, unknown> | undefined;
  manifestExtra?: Record<string, unknown> | undefined;
  runId?: string | undefined;
}

export const TEST_PRESENTATION = {
  width: 640,
  height: 360,
  fps: 10,
  theme: 'dark',
  motion: 'smooth' as const,
};

/** Write a complete synthetic Journey run directory with real PNG frames. */
export function makeRun(runDir: string, spec: RunSpec): void {
  const width = spec.width ?? 64;
  const height = spec.height ?? 36;
  const framesDir = join(runDir, 'frames');
  mkdirSync(framesDir, { recursive: true });
  const frames = spec.frames.map((frame) => {
    const frameWidth = frame.width ?? width;
    const frameHeight = frame.height ?? height;
    const image = paintRgb(frameWidth, frameHeight, frame.paint);
    writeFileSync(join(framesDir, frame.file), encodePng(image));
    return {
      file: frame.file,
      tMs: frame.tMs,
      ...(frame.presentedAtMs === undefined ? {} : { presentedAtMs: frame.presentedAtMs }),
      width: frameWidth,
      height: frameHeight,
      ...(frame.stepId === undefined ? {} : { stepId: frame.stepId }),
      ...(frame.phase === undefined ? {} : { phase: frame.phase }),
    };
  });
  writeFileSync(
    join(runDir, 'demo.journey.json'),
    `${JSON.stringify(
      {
        schemaVersion: 1,
        name: spec.name ?? 'Drift fixture',
        target: { url: 'http://app.test/' },
        presentation: spec.presentation ?? TEST_PRESENTATION,
        steps: spec.steps,
      },
      null,
      2,
    )}\n`,
  );
  writeFileSync(
    join(runDir, 'timeline.json'),
    `${JSON.stringify(
      { viewport: { width, height }, endedAtMs: spec.endedAtMs, events: spec.events },
      null,
      2,
    )}\n`,
  );
  writeFileSync(join(runDir, 'frames.json'), `${JSON.stringify(frames, null, 2)}\n`);
  writeFileSync(
    join(runDir, 'run.json'),
    `${JSON.stringify(
      {
        schemaVersion: 1,
        id: spec.runId ?? basename(runDir),
        createdAt: '2026-12-28T00:00:00.000Z',
        status: 'completed',
        project: 'demo.journey.json',
        video: null,
        durationMs: null,
        frames: frames.length,
        viewport: { width, height },
        ...(spec.manifestExtra ?? {}),
      },
      null,
      2,
    )}\n`,
  );
  if (spec.outcomes !== undefined) {
    writeFileSync(join(runDir, 'outcomes.json'), `${JSON.stringify(spec.outcomes, null, 2)}\n`);
  }
}

export const NAV_STEP = { id: 'step-001', action: 'navigate', url: 'http://app.test/' };
export const CLICK_STEP = {
  id: 'step-002',
  action: 'click',
  target: { strategy: 'role', role: 'button', name: 'Show result' },
};
export const WAIT_STEP = { id: 'step-003', action: 'wait', durationMs: 500 };

export const BASE_COLORS = {
  page: [20, 40, 60] as [number, number, number],
  navSettled: [30, 50, 70] as [number, number, number],
  clickSettled: [200, 100, 50] as [number, number, number],
};

/** Two-step browser run: navigate settles at frame 2, click at frame 3. */
export function baseRunSpec(overrides: Partial<RunSpec> = {}): RunSpec {
  return {
    name: 'Synthetic app',
    steps: [NAV_STEP, CLICK_STEP],
    events: [
      { type: 'navigate', tMs: 0, url: 'http://app.test/' },
      {
        type: 'click',
        tMs: 1_000,
        x: 10,
        y: 10,
        box: null,
        label: 'Show result',
      },
    ],
    endedAtMs: 1_600,
    frames: [
      { file: '001.png', tMs: 100, presentedAtMs: 100, paint: BASE_COLORS.page },
      { file: '002.png', tMs: 700, presentedAtMs: 700, paint: BASE_COLORS.navSettled },
      { file: '003.png', tMs: 1_400, presentedAtMs: 1_400, paint: BASE_COLORS.clickSettled },
    ],
    ...overrides,
  };
}
