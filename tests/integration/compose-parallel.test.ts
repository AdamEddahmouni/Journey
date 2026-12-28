import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

/**
 * Parallel composition is exercised against the built packages, because the
 * worker is a real Node worker loading the compiled `compose-worker.js`. The
 * test is skipped when the build or FFmpeg is absent; `pnpm verify` builds
 * before it runs tests.
 *
 * The contract: worker threads may change wall time and memory, never output.
 * Both exports are decoded with FFmpeg and compared frame by frame.
 */
const root = fileURLToPath(new URL('../..', import.meta.url));
const distEntry = join(root, 'packages', 'core', 'dist', 'index.js');
const distWorker = join(root, 'packages', 'core', 'dist', 'capture', 'compose-worker.js');
const hasFfmpeg =
  spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0 &&
  spawnSync('ffprobe', ['-version'], { stdio: 'ignore' }).status === 0;
const built = existsSync(distEntry) && existsSync(distWorker);
const requireFromCore = createRequire(join(root, 'packages', 'core', 'package.json'));
const { createCanvas } = requireFromCore('@napi-rs/canvas') as {
  createCanvas: (
    width: number,
    height: number,
  ) => {
    getContext: (type: '2d') => {
      fillStyle: string;
      font: string;
      fillRect: (x: number, y: number, width: number, height: number) => void;
      fillText: (text: string, x: number, y: number) => void;
    };
    toBuffer: (mime: 'image/jpeg', quality?: number) => Buffer;
  };
};

type CoreModule = typeof import('../../packages/core/src/index.js');
type ComposeStats = import('../../packages/core/src/capture/compositor.js').ComposeStats;

async function loadCore(): Promise<CoreModule> {
  return (await import(/* @vite-ignore */ pathToFileURL(distEntry).href)) as CoreModule;
}

const directory = mkdtempSync(join(tmpdir(), 'journey-compose-parallel-'));
afterAll(() => {
  rmSync(directory, { recursive: true, force: true });
});

/** A small run with motion, a click, a scroll and a static tail. */
function makeRun(): string {
  const runDir = join(directory, 'run');
  const framesDir = join(runDir, 'frames');
  mkdirSync(framesDir, { recursive: true });
  const frames = [];
  for (let index = 0; index < 24; index += 1) {
    const tMs = Math.round(index * 40);
    const canvas = createCanvas(1_920, 1_080);
    const context = canvas.getContext('2d');
    context.fillStyle = '#0f172a';
    context.fillRect(0, 0, 1_920, 1_080);
    context.fillStyle = `hsl(${index * 15}, 70%, 55%)`;
    context.fillRect(120 + index * 50, 240 + (index % 5) * 60, 380, 260);
    context.fillStyle = '#f8fafc';
    context.font = '600 36px sans-serif';
    context.fillText(`Frame ${index + 1}`, 120, 120);
    const file = `${String(index + 1).padStart(5, '0')}.jpg`;
    writeFileSync(join(framesDir, file), canvas.toBuffer('image/jpeg', 88));
    frames.push({ file, tMs: tMs + 5, presentedAtMs: tMs, width: 1_920, height: 1_080 });
  }
  writeFileSync(join(runDir, 'frames.json'), JSON.stringify(frames));
  writeFileSync(
    join(runDir, 'timeline.json'),
    JSON.stringify({
      viewport: { width: 1_920, height: 1_080 },
      endedAtMs: 960,
      events: [
        { type: 'navigate', tMs: 120, url: 'http://localhost:3000' },
        {
          type: 'click',
          tMs: 420,
          x: 520,
          y: 380,
          box: { x: 470, y: 350, width: 180, height: 60 },
          label: 'Open',
        },
        { type: 'scroll', tMs: 560, fromY: 0, toY: 300, durationMs: 240 },
      ],
    }),
  );
  writeFileSync(
    join(runDir, 'demo.journey.json'),
    JSON.stringify({
      schemaVersion: 1,
      name: 'Parallel composition test',
      target: { url: 'http://localhost:3000' },
      presentation: { width: 1_280, height: 720, fps: 30, theme: 'dark', motion: 'smooth' },
      steps: [{ id: 'step-001', action: 'navigate', url: 'http://localhost:3000' }],
    }),
  );
  writeFileSync(
    join(runDir, 'run.json'),
    JSON.stringify({
      schemaVersion: 1,
      id: 'parallel',
      createdAt: '2026-01-01T00:00:00.000Z',
      status: 'captured',
      project: 'demo.journey.json',
      video: null,
      durationMs: null,
      frames: frames.length,
      viewport: { width: 1_920, height: 1_080 },
    }),
  );
  return runDir;
}

/** Decoded per-frame checksums: equal lines mean equal pixels, not equal bytes. */
function frameChecksums(video: string): string[] {
  const result = spawnSync('ffmpeg', ['-v', 'error', '-i', video, '-f', 'framemd5', '-'], {
    encoding: 'utf8',
  });
  expect(result.status, result.stderr).toBe(0);
  return result.stdout.split(/\r?\n/).filter((line) => line.length > 0 && !line.startsWith('#'));
}

describe.skipIf(!hasFfmpeg || !built)('parallel composition', () => {
  it('produces identical pixels, ordering and reuse counts to single-thread composition', async () => {
    const core = await loadCore();
    const runDir = makeRun();
    const singlePath = join(directory, 'single.mp4');
    const parallelPath = join(directory, 'parallel.mp4');
    let single: ComposeStats | undefined;
    let parallel: ComposeStats | undefined;
    await core.exportRun(runDir, {
      cache: false,
      outputPath: singlePath,
      workers: 1,
      onStats: (stats) => {
        single = stats;
      },
    });
    await core.exportRun(runDir, {
      cache: false,
      outputPath: parallelPath,
      workers: 2,
      onStats: (stats) => {
        parallel = stats;
      },
    });
    expect(single?.workers).toBe(1);
    expect(parallel?.workers).toBe(2);
    expect(parallel?.outputFrames).toBe(single?.outputFrames);
    expect(parallel?.framesRendered).toBe(single?.framesRendered);
    expect(parallel?.framesReused).toBe(single?.framesReused);
    expect((parallel?.framesReused ?? 0) + (parallel?.framesRendered ?? 0)).toBe(
      parallel?.outputFrames,
    );
    const singleFrames = frameChecksums(singlePath);
    const parallelFrames = frameChecksums(parallelPath);
    expect(singleFrames.length).toBe(single?.outputFrames);
    expect(parallelFrames).toEqual(singleFrames);
  }, 120_000);

  it('surfaces a worker frame failure and leaves no output behind', async () => {
    const core = await loadCore();
    const runDir = makeRun();
    // This frame is selected by composition; without it the worker decode fails.
    rmSync(join(runDir, 'frames', '00008.jpg'));
    const outputPath = join(directory, 'broken.mp4');
    await expect(
      core.exportRun(runDir, { cache: false, outputPath, workers: 2 }),
    ).rejects.toThrow();
    expect(existsSync(outputPath)).toBe(false);
    expect(existsSync(`${outputPath}.part.mp4`)).toBe(false);
  }, 120_000);

  it('cancels a running worker export without hanging or leaving output', async () => {
    const core = await loadCore();
    const runDir = makeRun();
    // A longer timeline keeps frames in flight long enough to abort midway.
    const timelinePath = join(runDir, 'timeline.json');
    const timeline = JSON.parse(readFileSync(timelinePath, 'utf8')) as Record<string, unknown>;
    writeFileSync(timelinePath, JSON.stringify({ ...timeline, endedAtMs: 6_000 }));
    const outputPath = join(directory, 'cancelled-parallel.mp4');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 60);
    try {
      await expect(
        core.exportRun(runDir, {
          cache: false,
          outputPath,
          workers: 2,
          signal: controller.signal,
        }),
      ).rejects.toThrow(/cancelled/i);
    } finally {
      clearTimeout(timer);
    }
    expect(existsSync(outputPath)).toBe(false);
    expect(existsSync(`${outputPath}.part.mp4`)).toBe(false);
  }, 120_000);

  it('rejects an invalid worker count before a cached export can hide it', async () => {
    const core = await loadCore();
    const runDir = makeRun();
    const outputPath = join(directory, 'cached.mp4');
    await core.exportRun(runDir, { cache: true, outputPath, workers: 1 });
    const againPath = join(directory, 'cached-again.mp4');
    await expect(
      core.exportRun(runDir, { cache: true, outputPath: againPath, workers: 99 }),
    ).rejects.toThrow(/between 1 and 8/);
    expect(existsSync(againPath)).toBe(false);
  }, 120_000);
});
