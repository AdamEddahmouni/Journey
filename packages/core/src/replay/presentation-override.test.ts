import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Presentation } from '@journey/protocol';
import { afterAll, describe, expect, it } from 'vitest';
import { makeRun, TEST_PRESENTATION } from '../drift/test-helpers.js';
import { motionProfileForMode } from '../motion/index.js';
import { exportRun, recordComposeDirection, resolveExportPresentation } from './index.js';

const stored: Presentation = {
  width: 640,
  height: 360,
  fps: 10,
  theme: 'dark',
  motion: 'smooth',
  stage: { background: 'light', radius: 12 },
  cursor: 'arrow',
  elements: [{ id: 'stored-title', kind: 'title', text: 'Stored' }],
  brand: { name: 'Stored', accent: '#112233' },
};

describe('resolveExportPresentation', () => {
  it('uses defaults when nothing is stored', () => {
    expect(resolveExportPresentation(null)).toEqual({
      theme: 'dark',
      fps: 30,
      motion: 'smooth',
      stage: { width: 1_920, height: 1_080 },
      appearance: {},
      elements: undefined,
      brand: undefined,
    });
  });

  it('returns the stored presentation when no override is supplied', () => {
    expect(resolveExportPresentation(stored)).toEqual({
      theme: 'dark',
      fps: 10,
      motion: 'smooth',
      stage: { width: 640, height: 360 },
      appearance: { background: 'light', radius: 12, cursor: 'arrow' },
      elements: stored.elements,
      brand: stored.brand,
    });
  });

  it('replaces every presentation field with a complete override', () => {
    const override: Presentation = {
      width: 1_080,
      height: 1_920,
      fps: 24,
      theme: 'light',
      motion: 'none',
      stage: { background: 'grid', radius: 32 },
      cursor: 'dot',
      elements: [{ id: 'override-title', kind: 'title', text: 'Override' }],
      brand: { name: 'Override', accent: '#abcdef', font: 'mono' },
    };
    expect(resolveExportPresentation(stored, { presentation: override })).toEqual({
      theme: 'light',
      fps: 24,
      motion: 'none',
      stage: { width: 1_080, height: 1_920 },
      appearance: { background: 'grid', radius: 32, cursor: 'dot' },
      elements: override.elements,
      brand: override.brand,
    });
  });

  it('keeps explicit single-field options ahead of the override', () => {
    const override: Presentation = {
      ...TEST_PRESENTATION,
      theme: 'light',
      motion: 'none',
      stage: { background: 'grid' },
      cursor: 'dot',
      elements: [{ id: 'override-title', kind: 'title', text: 'Override' }],
    };
    expect(
      resolveExportPresentation(stored, {
        presentation: override,
        theme: 'dark',
        fps: 15,
        motion: 'smooth',
        stage: { width: 1_280, height: 720 },
      }),
    ).toMatchObject({
      theme: 'dark',
      fps: 15,
      motion: 'smooth',
      stage: { width: 1_280, height: 720 },
      appearance: { background: 'grid', cursor: 'dot' },
      elements: override.elements,
    });
  });

  it('carries scene transition and pacing overrides', () => {
    const override: Presentation = {
      ...stored,
      sceneTransition: { kind: 'wipe', durationMs: 650 },
      pacing: { camera: 'subject', cursor: 'snappy' },
    };
    expect(resolveExportPresentation(stored, { presentation: override })).toMatchObject({
      sceneTransition: { kind: 'wipe', durationMs: 650 },
      pacing: { camera: 'subject', cursor: 'snappy' },
    });
  });

  it('maps record-time presentation direction to compositor options', () => {
    const direction = recordComposeDirection(
      {
        ...stored,
        sceneTransition: { kind: 'fade', durationMs: 600 },
        pacing: { camera: 'subject', cursor: 'deliberate' },
      },
      'normal',
    );
    expect(direction.transition).toEqual({ kind: 'fade', durationMs: 600 });
    expect(direction.profile.cameraFraming).toBe('subject');
    expect(direction.profile.cursorMinMs).toBeGreaterThan(
      motionProfileForMode('normal', 'smooth').cursorMinMs,
    );
    // A project without direction fields keeps the default cut/natural path.
    const plain = recordComposeDirection(stored, 'normal');
    expect(plain.transition).toBeUndefined();
    expect(plain.profile.cameraFraming).toBe('adaptive');
  });

  it('rejects an invalid presentation override', () => {
    expect(() =>
      resolveExportPresentation(stored, {
        presentation: { ...stored, width: 'wide' } as never,
      }),
    ).toThrow(/Presentation override is invalid/);
    expect(() =>
      resolveExportPresentation(stored, {
        presentation: { ...stored, sceneTransition: { kind: 'spin' } } as never,
      }),
    ).toThrow(/Presentation override is invalid/);
  });
});

const hasFfmpeg = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0;
const workspace = mkdtempSync(join(tmpdir(), 'journey-presentation-override-'));

afterAll(() => {
  rmSync(workspace, { recursive: true, force: true });
});

function digest(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

describe.skipIf(!hasFfmpeg)('exportRun presentation override', () => {
  it('renders with the override, separates the cache key and reuses only identical presentations', async () => {
    const runDir = join(workspace, 'run');
    makeRun(runDir, {
      steps: [
        { id: 'step-001', action: 'navigate', url: 'http://app.test/' },
        { id: 'step-002', action: 'wait', durationMs: 400 },
      ],
      events: [{ type: 'navigate', tMs: 100, url: 'http://app.test/' }],
      endedAtMs: 600,
      frames: [
        { file: '001.png', tMs: 100, presentedAtMs: 100, paint: [10, 20, 30] },
        { file: '002.png', tMs: 400, presentedAtMs: 400, paint: [30, 40, 50] },
      ],
      presentation: TEST_PRESENTATION,
    });
    const basePath = join(runDir, 'base.mp4');
    const overridePath = join(runDir, 'override.mp4');
    const overrideAgainPath = join(runDir, 'override-again.mp4');
    const override: Presentation = {
      ...TEST_PRESENTATION,
      theme: 'light',
      stage: { background: 'grid', radius: 18 },
      cursor: 'dot',
      elements: [
        {
          id: 'override-title',
          kind: 'title',
          text: 'Presentation override',
          fromMs: 0,
          durationMs: 500,
        },
      ],
      brand: { name: 'Journey', accent: '#38bdf8', logo: { text: 'Journey' } },
    };

    const baseHits: boolean[] = [];
    await exportRun(runDir, {
      outputPath: basePath,
      format: 'mp4',
      quality: 'draft',
      cache: true,
      onCache: (hit) => baseHits.push(hit),
    });
    expect(baseHits).toEqual([false]);
    expect(existsSync(basePath)).toBe(true);

    const overrideHits: boolean[] = [];
    await exportRun(runDir, {
      outputPath: overridePath,
      format: 'mp4',
      quality: 'draft',
      cache: true,
      presentation: override,
      onCache: (hit) => overrideHits.push(hit),
    });
    expect(overrideHits).toEqual([false]);
    expect(digest(overridePath)).not.toBe(digest(basePath));

    const againHits: boolean[] = [];
    await exportRun(runDir, {
      outputPath: overrideAgainPath,
      format: 'mp4',
      quality: 'draft',
      cache: true,
      presentation: override,
      onCache: (hit) => againHits.push(hit),
    });
    expect(againHits).toEqual([true]);
    expect(digest(overrideAgainPath)).toBe(digest(overridePath));
  }, 60_000);

  it('renders scene transitions and keeps the transition in the cache key', async () => {
    const runDir = join(workspace, 'transition-run');
    makeRun(runDir, {
      steps: [
        { id: 'step-001', action: 'navigate', url: 'http://app.test/' },
        { id: 'step-002', action: 'wait', durationMs: 500, scene: 'Details' },
      ],
      events: [
        { type: 'wait', tMs: 100, durationMs: 500, scene: 'Intro' },
        { type: 'wait', tMs: 700, durationMs: 500, scene: 'Details' },
      ],
      endedAtMs: 1_600,
      frames: [
        { file: '001.png', tMs: 100, presentedAtMs: 100, paint: [20, 40, 200] },
        { file: '002.png', tMs: 700, presentedAtMs: 700, paint: [220, 40, 20] },
      ],
      presentation: TEST_PRESENTATION,
    });
    const cutPath = join(runDir, 'cut.mp4');
    const fadePath = join(runDir, 'fade.mp4');
    const fadeAgainPath = join(runDir, 'fade-again.mp4');
    const fade: Presentation = {
      ...TEST_PRESENTATION,
      sceneTransition: { kind: 'fade', durationMs: 600 },
      pacing: { camera: 'subject', cursor: 'snappy' },
    };
    await exportRun(runDir, {
      outputPath: cutPath,
      format: 'mp4',
      quality: 'draft',
      cache: false,
    });
    const firstFade: boolean[] = [];
    await exportRun(runDir, {
      outputPath: fadePath,
      format: 'mp4',
      quality: 'draft',
      presentation: fade,
      cache: true,
      onCache: (hit) => firstFade.push(hit),
    });
    expect(firstFade).toEqual([false]);
    expect(digest(fadePath)).not.toBe(digest(cutPath));

    const secondFade: boolean[] = [];
    await exportRun(runDir, {
      outputPath: fadeAgainPath,
      format: 'mp4',
      quality: 'draft',
      presentation: fade,
      cache: true,
      onCache: (hit) => secondFade.push(hit),
    });
    expect(secondFade).toEqual([true]);
    expect(digest(fadeAgainPath)).toBe(digest(fadePath));
  }, 60_000);

  it('rejects an unsupported override stage before starting the encoder', async () => {
    const runDir = join(workspace, 'odd-stage');
    makeRun(runDir, {
      steps: [{ id: 'step-001', action: 'navigate', url: 'http://app.test/' }],
      events: [],
      endedAtMs: 300,
      frames: [{ file: '001.png', tMs: 0, paint: [1, 2, 3] }],
      presentation: TEST_PRESENTATION,
    });
    await expect(
      exportRun(runDir, {
        presentation: { ...TEST_PRESENTATION, width: 641, height: 360 },
      }),
    ).rejects.toThrow(/even/);
  });
});
