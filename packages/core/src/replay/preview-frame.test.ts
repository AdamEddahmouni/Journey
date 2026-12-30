import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import type { Presentation } from '@journey/protocol';
import { afterAll, describe, expect, it } from 'vitest';
import { makeRun, TEST_PRESENTATION } from '../drift/test-helpers.js';
import {
  compareRunExportSettings,
  exportRun,
  renderExportPreviewFrame,
  renderExportPreviewFrames,
} from './index.js';

const hasFfmpeg = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0;

const workspace = mkdtempSync(join(tmpdir(), 'journey-preview-frame-'));
afterAll(() => {
  rmSync(workspace, { recursive: true, force: true });
});

const JPEG_SIGNATURE = [0xff, 0xd8];

async function decode(image: Buffer) {
  const loaded = await loadImage(image);
  const canvas = createCanvas(loaded.width, loaded.height);
  const context = canvas.getContext('2d');
  context.drawImage(loaded, 0, 0);
  return {
    width: loaded.width,
    height: loaded.height,
    data: context.getImageData(0, 0, loaded.width, loaded.height).data,
  };
}

function meanAbsDiff(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
  let sum = 0;
  for (let index = 0; index < Math.min(a.length, b.length); index += 4) {
    sum +=
      (Math.abs(a[index]! - b[index]!) +
        Math.abs(a[index + 1]! - b[index + 1]!) +
        Math.abs(a[index + 2]! - b[index + 2]!)) /
      3;
  }
  return sum / (Math.min(a.length, b.length) / 4);
}

const basePresentation: Presentation = {
  ...TEST_PRESENTATION,
  width: 640,
  height: 360,
};

function previewRun(name: string, overrides: Parameters<typeof makeRun>[1]): string {
  const runDir = join(workspace, name);
  makeRun(runDir, {
    width: 640,
    height: 360,
    presentation: TEST_PRESENTATION,
    ...overrides,
  });
  return runDir;
}

describe('renderExportPreviewFrame', () => {
  it('renders the current caption and scene transition with metadata', async () => {
    const runDir = previewRun('transition', {
      steps: [
        { id: 'step-001', action: 'navigate', url: 'http://app.test/' },
        { id: 'step-002', action: 'wait', durationMs: 500, scene: 'Details' },
      ],
      events: [
        { type: 'navigate', tMs: 100, url: 'http://app.test/', scene: 'Intro' },
        { type: 'wait', tMs: 800, durationMs: 400, scene: 'Details' },
      ],
      endedAtMs: 1_200,
      frames: [
        { file: '001.png', tMs: 100, paint: [20, 40, 200] },
        { file: '002.png', tMs: 800, paint: [220, 40, 20] },
      ],
    });
    const caption = {
      id: 'cap-1',
      kind: 'caption' as const,
      text: 'Hello preview',
      fromMs: 700,
      durationMs: 800,
    };
    const fade: Presentation = {
      ...basePresentation,
      sceneTransition: { kind: 'fade', durationMs: 400 },
      elements: [caption],
    };
    const composed = await renderExportPreviewFrame(runDir, { tMs: 1_000, presentation: fade });
    expect(composed.contentType).toBe('image/jpeg');
    expect([...composed.image.subarray(0, 2)]).toEqual(JPEG_SIGNATURE);
    expect(composed.width).toBe(640);
    expect(composed.height).toBe(360);
    expect(composed.durationMs).toBe(2_400);
    expect(composed.tMs).toBe(1_000);
    expect(composed.transition).toEqual({ kind: 'fade', progress: 0.5 });
    expect(composed.elements).toEqual([{ id: 'cap-1', kind: 'caption', text: 'Hello preview' }]);

    const cut = await renderExportPreviewFrame(runDir, {
      tMs: 1_000,
      presentation: { ...basePresentation, elements: [caption] },
    });
    expect(cut.transition).toBeNull();
    const fadePixels = await decode(composed.image);
    const cutPixels = await decode(cut.image);
    const center = (Math.floor(360 / 2) * 640 + Math.floor(640 / 2)) * 4;
    // The fade blends the blue previous scene over the red incoming scene.
    expect(cutPixels.data[center]! - fadePixels.data[center]!).toBeGreaterThan(40);
    expect(fadePixels.data[center + 2]! - cutPixels.data[center + 2]!).toBeGreaterThan(30);

    const withoutCaption = await renderExportPreviewFrame(runDir, {
      tMs: 1_000,
      presentation: { ...basePresentation, sceneTransition: { kind: 'fade', durationMs: 400 } },
    });
    const plainPixels = await decode(withoutCaption.image);
    // Compare the caption band so a small overlay is not diluted by the page.
    let captionDiff = 0;
    let captionPixels = 0;
    for (let y = Math.floor(360 * 0.75); y < Math.floor(360 * 0.95); y += 1) {
      for (let x = Math.floor(640 * 0.25); x < Math.floor(640 * 0.75); x += 1) {
        const index = (y * 640 + x) * 4;
        captionDiff +=
          (Math.abs(fadePixels.data[index]! - plainPixels.data[index]!) +
            Math.abs(fadePixels.data[index + 1]! - plainPixels.data[index + 1]!) +
            Math.abs(fadePixels.data[index + 2]! - plainPixels.data[index + 2]!)) /
          3;
        captionPixels += 1;
      }
    }
    expect(captionDiff / captionPixels).toBeGreaterThan(1);

    const beforeCaption = await renderExportPreviewFrame(runDir, {
      tMs: 400,
      presentation: fade,
    });
    expect(beforeCaption.elements).toEqual([]);
    expect(beforeCaption.transition).toBeNull();
  });

  it('does not claim a caption at a time outside its window', async () => {
    const runDir = previewRun('captions', {
      steps: [{ id: 'step-001', action: 'navigate', url: 'http://app.test/' }],
      events: [{ type: 'navigate', tMs: 100, url: 'http://app.test/', scene: 'Intro' }],
      endedAtMs: 1_000,
      frames: [{ file: '001.png', tMs: 100, paint: [30, 60, 90] }],
    });
    const withCaption = await renderExportPreviewFrame(runDir, {
      tMs: 1_500,
      presentation: {
        ...basePresentation,
        elements: [
          { id: 'cap', kind: 'caption', text: 'Visible later', fromMs: 1_400, durationMs: 500 },
        ],
      },
    });
    expect(withCaption.elements.map((element) => element.id)).toEqual(['cap']);
    const after = await renderExportPreviewFrame(runDir, {
      tMs: 2_200,
      presentation: {
        ...basePresentation,
        elements: [
          { id: 'cap', kind: 'caption', text: 'Visible later', fromMs: 1_400, durationMs: 500 },
        ],
      },
    });
    expect(after.elements).toEqual([]);
  });

  it('applies camera framing pacing and keeps reduced motion authoritative', async () => {
    const runDir = previewRun('camera', {
      steps: [
        { id: 'step-001', action: 'navigate', url: 'http://app.test/' },
        { id: 'step-002', action: 'click', scene: 'Intro' },
      ],
      events: [
        { type: 'navigate', tMs: 0, url: 'http://app.test/', scene: 'Intro' },
        {
          type: 'click',
          tMs: 900,
          x: 320,
          y: 160,
          box: { x: 260, y: 130, width: 120, height: 60 },
          label: 'Go',
          scene: 'Intro',
        },
      ],
      endedAtMs: 1_400,
      frames: [
        {
          file: '001.png',
          tMs: 100,
          paint: (x, y, width, height) => [
            Math.round((x / width) * 255),
            Math.round((y / height) * 255),
            (x + y) % 2 === 0 ? 210 : 40,
          ],
        },
      ],
    });
    const at = async (presentation: Presentation) =>
      renderExportPreviewFrame(runDir, { tMs: 900, presentation });

    const subject = await at({ ...basePresentation, pacing: { camera: 'subject' } });
    const adaptive = await at({ ...basePresentation, pacing: { camera: 'adaptive' } });
    const wide = await at({ ...basePresentation, pacing: { camera: 'wide' } });
    const reduced = await at({
      ...basePresentation,
      motion: 'none',
      pacing: { camera: 'subject' },
    });
    expect(subject.camera.zoom).toBeCloseTo(1.8, 5);
    expect(adaptive.camera.zoom).toBeCloseTo(1.5, 5);
    expect(wide.camera.zoom).toBeCloseTo(1.3, 5);
    expect(reduced.camera.zoom).toBeCloseTo(1, 5);
    // The framing change is rasterized, not only reported as metadata.
    const subjectPixels = await decode(subject.image);
    const widePixels = await decode(wide.image);
    expect(meanAbsDiff(subjectPixels.data, widePixels.data)).toBeGreaterThan(2);
  });

  it('applies cursor pacing to the preview cursor position', async () => {
    const runDir = previewRun('cursor', {
      steps: [
        { id: 'step-001', action: 'navigate', url: 'http://app.test/' },
        { id: 'step-002', action: 'click' },
        { id: 'step-003', action: 'click' },
      ],
      events: [
        { type: 'navigate', tMs: 0, url: 'http://app.test/', scene: 'Intro' },
        {
          type: 'click',
          tMs: 400,
          x: 80,
          y: 80,
          box: { x: 60, y: 60, width: 40, height: 40 },
          label: 'First',
          scene: 'Intro',
        },
        {
          type: 'click',
          tMs: 1_400,
          x: 560,
          y: 300,
          box: { x: 540, y: 280, width: 40, height: 40 },
          label: 'Second',
          scene: 'Intro',
        },
      ],
      endedAtMs: 1_800,
      frames: [{ file: '001.png', tMs: 100, paint: [30, 60, 90] }],
    });
    const at = async (cursor: 'snappy' | 'natural' | 'deliberate') =>
      renderExportPreviewFrame(runDir, {
        tMs: 950,
        presentation: { ...basePresentation, pacing: { cursor } },
      });
    const snappy = await at('snappy');
    const natural = await at('natural');
    const deliberate = await at('deliberate');
    expect(snappy.cursor.x).toBeLessThan(natural.cursor.x);
    expect(natural.cursor.x).toBeLessThan(deliberate.cursor.x);
    expect(snappy.cursor.opacity).toBe(1);
  });

  it('downscales large stages while keeping the composition size', async () => {
    const runDir = previewRun('downscale', {
      steps: [{ id: 'step-001', action: 'navigate', url: 'http://app.test/' }],
      events: [{ type: 'navigate', tMs: 100, url: 'http://app.test/', scene: 'Intro' }],
      endedAtMs: 600,
      frames: [{ file: '001.png', tMs: 100, paint: [30, 60, 90] }],
    });
    const frame = await renderExportPreviewFrame(runDir, {
      tMs: 300,
      presentation: { ...basePresentation, width: 1_920, height: 1_080 },
    });
    expect(frame.stage).toEqual({ width: 1_920, height: 1_080 });
    expect(frame.width).toBe(960);
    expect(frame.height).toBe(540);
    const decoded = await decode(frame.image);
    expect(decoded.width).toBe(960);
    expect(decoded.height).toBe(540);
  });

  it('uses the stored presentation when no override is supplied', async () => {
    const runDir = previewRun('stored', {
      steps: [{ id: 'step-001', action: 'navigate', url: 'http://app.test/' }],
      events: [{ type: 'navigate', tMs: 100, url: 'http://app.test/', scene: 'Intro' }],
      endedAtMs: 1_000,
      frames: [{ file: '001.png', tMs: 100, paint: [30, 60, 90] }],
    });
    const projectPath = join(runDir, 'demo.journey.json');
    const stored = JSON.parse(readFileSync(projectPath, 'utf8')) as {
      presentation: Presentation;
    };
    stored.presentation = {
      ...stored.presentation,
      elements: [
        { id: 'stored-cap', kind: 'caption', text: 'Stored caption', fromMs: 300, durationMs: 600 },
      ],
    };
    writeFileSync(projectPath, JSON.stringify(stored));
    const storedFrame = await renderExportPreviewFrame(runDir, { tMs: 500 });
    expect(storedFrame.elements.map((element) => element.id)).toEqual(['stored-cap']);
    const overrideFrame = await renderExportPreviewFrame(runDir, {
      tMs: 500,
      presentation: basePresentation,
    });
    expect(overrideFrame.elements).toEqual([]);
  });

  it('rejects invalid overrides, times, stages and missing run files', async () => {
    const runDir = previewRun('invalid', {
      steps: [{ id: 'step-001', action: 'navigate', url: 'http://app.test/' }],
      events: [{ type: 'navigate', tMs: 100, url: 'http://app.test/', scene: 'Intro' }],
      endedAtMs: 600,
      frames: [{ file: '001.png', tMs: 100, paint: [30, 60, 90] }],
    });
    await expect(
      renderExportPreviewFrame(runDir, {
        tMs: 300,
        presentation: { ...basePresentation, sceneTransition: { kind: 'spin' } } as never,
      }),
    ).rejects.toThrow(/Presentation override is invalid/);
    await expect(renderExportPreviewFrame(runDir, { tMs: -1 })).rejects.toThrow(
      /outside the run bound/,
    );
    await expect(
      renderExportPreviewFrame(runDir, {
        tMs: 300,
        presentation: { ...basePresentation, width: 641, height: 360 },
      }),
    ).rejects.toThrow(/even/);
    await expect(
      renderExportPreviewFrame(join(workspace, 'missing-run'), { tMs: 300 }),
    ).rejects.toThrow(/no recorded timeline or frames/);
  });

  it('renders a prefetch batch with one pipeline and reports caption fit checks', async () => {
    const runDir = previewRun('caption-checks', {
      steps: [
        { id: 'step-001', action: 'navigate', url: 'http://app.test/' },
        { id: 'step-002', action: 'wait', durationMs: 500 },
      ],
      events: [
        { type: 'navigate', tMs: 100, url: 'http://app.test/', scene: 'Intro' },
        { type: 'wait', tMs: 800, durationMs: 400, scene: 'Details' },
      ],
      endedAtMs: 1_200,
      frames: [{ file: '001.png', tMs: 100, paint: [20, 40, 200] }],
    });
    const longCaption = {
      id: 'long-cap',
      kind: 'caption' as const,
      text: 'A very long caption that cannot fit on one line '.repeat(4).trim(),
      fromMs: 0,
      durationMs: 2_000,
    };
    const fitsCaption = {
      id: 'fits-cap',
      kind: 'caption' as const,
      text: 'Fits nicely',
      fromMs: 600,
      durationMs: 600,
    };
    const lowCaption = {
      id: 'low-cap',
      kind: 'caption' as const,
      text: 'Low caption',
      fromMs: 600,
      durationMs: 600,
      y: 0.99,
    };
    const presentation: Presentation = {
      ...basePresentation,
      elements: [longCaption, fitsCaption, lowCaption],
    };
    const batch = await renderExportPreviewFrames(runDir, {
      timesMs: [400, 1_000],
      presentation,
    });
    expect(batch.map((frame) => frame.tMs)).toEqual([400, 1_000]);
    expect(batch[0]!.captions.map((caption) => caption.id)).toEqual(['long-cap']);
    const both = batch[1]!;
    const single = await renderExportPreviewFrame(runDir, { tMs: 1_000, presentation });
    expect(both.transition).toEqual(single.transition);
    expect(both.elements).toEqual(single.elements);
    expect(both.captions).toEqual(single.captions);
    const batchPixels = await decode(both.image);
    const singlePixels = await decode(single.image);
    expect(meanAbsDiff(batchPixels.data, singlePixels.data)).toBeLessThan(1);

    const longCheck = both.captions.find((caption) => caption.id === 'long-cap');
    expect(longCheck?.fits).toBe(false);
    expect(longCheck?.renderedText.endsWith('…')).toBe(true);
    // A caption that spans the full 86% width reaches past the 80% title-safe area.
    expect(longCheck?.insideTitleSafe).toBe(false);
    const fitsCheck = both.captions.find((caption) => caption.id === 'fits-cap');
    expect(fitsCheck?.fits).toBe(true);
    expect(fitsCheck?.insideTitleSafe).toBe(true);
    const lowCheck = both.captions.find((caption) => caption.id === 'low-cap');
    expect(lowCheck?.fits).toBe(true);
    expect(lowCheck?.insideTitleSafe).toBe(false);
  });

  it('rejects empty, oversized and out-of-range prefetch batches', async () => {
    const runDir = previewRun('invalid-batch', {
      steps: [{ id: 'step-001', action: 'navigate', url: 'http://app.test/' }],
      events: [{ type: 'navigate', tMs: 100, url: 'http://app.test/', scene: 'Intro' }],
      endedAtMs: 600,
      frames: [{ file: '001.png', tMs: 100, paint: [30, 60, 90] }],
    });
    await expect(renderExportPreviewFrames(runDir, { timesMs: [] })).rejects.toThrow(
      /At least one preview time/,
    );
    await expect(
      renderExportPreviewFrames(runDir, {
        timesMs: Array.from({ length: 25 }, (_, index) => index * 10),
      }),
    ).rejects.toThrow(/At most 24 preview frames/);
    await expect(renderExportPreviewFrames(runDir, { timesMs: [100, -1] })).rejects.toThrow(
      /outside the run bound/,
    );
    await expect(renderExportPreviewFrames(runDir, { timesMs: [Number.NaN] })).rejects.toThrow(
      /outside the run bound/,
    );
  });

  it.skipIf(!hasFfmpeg)(
    'exports a clip span without replacing the main export and tracks the last export settings',
    async () => {
      const runDir = previewRun('clip-export', {
        steps: [{ id: 'step-001', action: 'navigate', url: 'http://app.test/' }],
        events: [{ type: 'navigate', tMs: 100, url: 'http://app.test/', scene: 'Intro' }],
        endedAtMs: 1_000,
        frames: [
          { file: '001.png', tMs: 100, paint: [20, 40, 200] },
          { file: '002.png', tMs: 800, paint: [200, 40, 20] },
        ],
      });
      const manifestPath = join(runDir, 'run.json');
      const clipPath = join(runDir, 'clip-test.mp4');
      await expect(
        exportRun(runDir, {
          outputPath: clipPath,
          format: 'mp4',
          fps: 10,
          presentation: basePresentation,
          clip: { startMs: 1_200, endMs: 1_800 },
        }),
      ).resolves.toBe(clipPath);
      const afterClip = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
        video: string | null;
        lastExport?: { format: string };
      };
      expect(afterClip.video).toBeNull();
      expect(afterClip.lastExport).toBeUndefined();
      // The clip holds only the 0.6 s span at 10 fps, not the full run.
      const decoded = spawnSync(
        'ffmpeg',
        ['-v', 'error', '-i', clipPath, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'],
        { maxBuffer: 64 * 1024 * 1024 },
      );
      expect(decoded.status).toBe(0);
      const frameCount =
        decoded.stdout.length / (basePresentation.width * basePresentation.height * 3);
      expect(frameCount).toBeGreaterThanOrEqual(5);
      expect(frameCount).toBeLessThanOrEqual(7);
      expect(
        compareRunExportSettings(runDir, { presentation: basePresentation, format: 'mp4' }),
      ).toEqual({ lastExport: null, matches: false, changes: [] });

      await exportRun(runDir, {
        outputPath: join(runDir, 'demo.mp4'),
        format: 'mp4',
        fps: 10,
        presentation: basePresentation,
      });
      const afterFull = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
        video: string | null;
        lastExport?: { format: string; signature: string };
      };
      expect(afterFull.video).toBe('demo.mp4');
      expect(afterFull.lastExport?.format).toBe('mp4');
      expect(afterFull.lastExport?.signature).toMatch(/^[a-f0-9]{64}$/);
      const same = compareRunExportSettings(runDir, {
        presentation: basePresentation,
        format: 'mp4',
      });
      expect(same.matches).toBe(true);
      expect(same.changes).toEqual([]);
      expect(same.lastExport?.width).toBe(640);

      const changed = compareRunExportSettings(runDir, {
        presentation: {
          ...basePresentation,
          sceneTransition: { kind: 'fade', durationMs: 300 },
          elements: [{ id: 'cap', kind: 'caption', text: 'Hello', fromMs: 0, durationMs: 500 }],
        },
        format: 'webm',
      });
      expect(changed.matches).toBe(false);
      expect(changed.changes).toEqual(expect.arrayContaining(['format', 'transition', 'captions']));
      expect(changed.changes).not.toContain('size');
    },
  );

  it('rejects an invalid clip span before starting an encoder', async () => {
    const runDir = previewRun('invalid-clip', {
      steps: [{ id: 'step-001', action: 'navigate', url: 'http://app.test/' }],
      events: [{ type: 'navigate', tMs: 100, url: 'http://app.test/', scene: 'Intro' }],
      endedAtMs: 600,
      frames: [{ file: '001.png', tMs: 100, paint: [30, 60, 90] }],
    });
    await expect(
      exportRun(runDir, {
        outputPath: join(runDir, 'bad.mp4'),
        clip: { startMs: 500, endMs: 500 },
      }),
    ).rejects.toThrow(/later end/);
    await expect(
      exportRun(runDir, {
        outputPath: join(runDir, 'bad.mp4'),
        clip: { startMs: 99_000, endMs: 100_000 },
      }),
    ).rejects.toThrow(/outside the composition/);
  });
});
