import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { createCanvas } from '@napi-rs/canvas';
import { afterEach, describe, expect, it } from 'vitest';
import {
  BATCH_EXECUTION_IDENTITY_VERSION,
  BATCH_HARDWARE_MEMORY_MIB,
  BATCH_LOCK_FILE,
  BATCH_MAX_CONCURRENCY,
  BATCH_MAX_JOBS,
  BATCH_MAX_OUTPUTS_PER_JOB,
  BATCH_MEMORY_RESERVE_MIB,
  BATCH_SOFTWARE_MEMORY_MIB,
  BatchConflictError,
  BatchValidationError,
  classifyBatchExportError,
  estimateExportMemoryMiB,
  parseBatchSpec,
  planBatchConcurrency,
  readBatchSpec,
  runBatch,
  type BatchExportOptions,
  type BatchExporter,
  type BatchManifest,
  type BatchProgressEvent,
} from './batch.js';

const hasFfmpeg =
  spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0 &&
  spawnSync('ffprobe', ['-version'], { stdio: 'ignore' }).status === 0;

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'journey-batch-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function writeSpec(dir: string, spec: unknown, name = 'batch.json'): string {
  const path = join(dir, name);
  writeFileSync(path, JSON.stringify(spec, null, 2));
  return path;
}

interface SmallRunOptions {
  width?: number;
  height?: number;
  fps?: number;
  endedAtMs?: number;
  frames?: number[];
}

/** A small stored Journey run with real JPEG frames and presentation. */
function makeSmallRun(runDir: string, options: SmallRunOptions = {}): string {
  const width = options.width ?? 640;
  const height = options.height ?? 360;
  const fps = options.fps ?? 10;
  const frameTimes = options.frames ?? [0, 100];
  const endedAtMs = options.endedAtMs ?? 150;
  mkdirSync(join(runDir, 'frames'), { recursive: true });
  const frames = frameTimes.map((tMs, index) => {
    const canvas = createCanvas(width, height);
    const context = canvas.getContext('2d');
    context.fillStyle = index % 2 === 0 ? '#0f172a' : '#334155';
    context.fillRect(0, 0, width, height);
    context.fillStyle = '#f8fafc';
    context.font = '600 24px sans-serif';
    context.fillText(`Frame ${index + 1}`, 48, 64);
    const file = `${String(index + 1).padStart(5, '0')}.jpg`;
    writeFileSync(join(runDir, 'frames', file), canvas.toBuffer('image/jpeg', 88));
    return { file, tMs: tMs + 5, presentedAtMs: tMs, width, height };
  });
  writeFileSync(join(runDir, 'frames.json'), JSON.stringify(frames));
  writeFileSync(
    join(runDir, 'timeline.json'),
    JSON.stringify({
      viewport: { width, height },
      endedAtMs,
      events: [{ type: 'navigate', tMs: 0, url: 'http://localhost:3000' }],
    }),
  );
  writeFileSync(
    join(runDir, 'demo.journey.json'),
    JSON.stringify({
      schemaVersion: 1,
      name: 'Batch core test',
      target: { url: 'http://localhost:3000' },
      presentation: { width, height, fps, theme: 'dark', motion: 'smooth' },
      steps: [{ id: 'step-001', action: 'navigate', url: 'http://localhost:3000' }],
    }),
  );
  writeFileSync(
    join(runDir, 'run.json'),
    JSON.stringify({
      schemaVersion: 1,
      id: basename(runDir),
      createdAt: '2026-01-01T00:00:00.000Z',
      status: 'captured',
      project: 'demo.journey.json',
      video: null,
      durationMs: null,
      frames: frames.length,
      viewport: { width, height },
    }),
  );
  return runDir;
}

/** Minimal run directory for tests with an injected exporter (no images needed). */
function makeFakeRun(runDir: string, marker = 'one'): string {
  mkdirSync(join(runDir, 'frames'), { recursive: true });
  writeFileSync(
    join(runDir, 'timeline.json'),
    JSON.stringify({ viewport: { width: 640, height: 360 }, endedAtMs: 100, events: [], marker }),
  );
  writeFileSync(join(runDir, 'frames.json'), JSON.stringify([]));
  writeFileSync(
    join(runDir, 'run.json'),
    JSON.stringify({
      schemaVersion: 1,
      id: basename(runDir),
      createdAt: '2026-01-01T00:00:00.000Z',
      status: 'captured',
      browserEngine: 'chromium',
      browserEngineRequested: 'chromium',
      browserEngineReason: 'Chromium is the default engine',
    }),
  );
  return runDir;
}

function fileExporter(calls?: string[]): BatchExporter {
  return async (runDir: string, options: BatchExportOptions) => {
    const outputPath = options.outputPath;
    if (!outputPath) throw new Error('The batch exporter always receives an output path.');
    mkdirSync(dirname(outputPath), { recursive: true });
    writeFileSync(outputPath, `fake video for ${basename(runDir)}`);
    calls?.push(outputPath);
    return outputPath;
  };
}

function outputProbe(file: string): {
  codec?: string;
  width?: number;
  height?: number;
  frames?: number;
} {
  const result = spawnSync(
    'ffprobe',
    [
      '-v',
      'error',
      '-select_streams',
      'v:0',
      '-show_entries',
      'stream=codec_name,width,height,nb_frames',
      '-of',
      'json',
      file,
    ],
    { encoding: 'utf8' },
  );
  expect(result.status, result.stderr).toBe(0);
  const parsed = JSON.parse(result.stdout) as {
    streams?: Array<{ codec_name?: string; width?: number; height?: number; nb_frames?: string }>;
  };
  const stream = parsed.streams?.[0] ?? {};
  return {
    ...(stream.codec_name === undefined ? {} : { codec: stream.codec_name }),
    ...(stream.width === undefined ? {} : { width: stream.width }),
    ...(stream.height === undefined ? {} : { height: stream.height }),
    ...(stream.nb_frames === undefined ? {} : { frames: Number(stream.nb_frames) }),
  };
}

describe('batch spec validation', () => {
  const validOutput = { name: 'landscape', format: 'mp4', width: 1_920, height: 1_080 };

  it('accepts defaults, job outputs and objective-independent export fields', () => {
    const spec = parseBatchSpec({
      schemaVersion: 1,
      outputDir: 'out',
      defaults: {
        theme: 'light',
        quality: 'draft',
        workers: 'auto',
        outputs: [validOutput],
      },
      jobs: [
        { id: 'onboarding', runDir: 'runs/onboarding' },
        {
          id: 'checkout',
          runDir: 'runs/checkout',
          outputs: [{ name: 'portrait', format: 'webm', width: 1_080, height: 1_920, fps: 24 }],
        },
      ],
    });
    expect(spec.schemaVersion).toBe(1);
    expect(spec.jobs).toHaveLength(2);
    expect(spec.jobs[1]?.outputs?.[0]?.format).toBe('webm');
  });

  it('rejects unknown fields, bad schema versions and malformed values', () => {
    expect(() => parseBatchSpec(null)).toThrow(BatchValidationError);
    expect(() => parseBatchSpec({ schemaVersion: 2, jobs: [] })).toThrow(/schemaVersion/);
    expect(() =>
      parseBatchSpec({
        schemaVersion: 1,
        extra: true,
        jobs: [{ id: 'one', runDir: 'run', outputs: [validOutput] }],
      }),
    ).toThrow(/extra|Unrecognized/i);
    expect(() =>
      parseBatchSpec({
        schemaVersion: 1,
        jobs: [
          {
            id: 'one',
            runDir: 'run',
            shell: 'rm -rf /',
            outputs: [{ ...validOutput, extra: 1 }],
          },
        ],
      }),
    ).toThrow(BatchValidationError);
    expect(() =>
      parseBatchSpec({
        schemaVersion: 1,
        jobs: [{ id: 'one', runDir: 'run', outputs: [{ ...validOutput, width: 100 }] }],
      }),
    ).toThrow(/width/i);
    expect(() =>
      parseBatchSpec({
        schemaVersion: 1,
        jobs: [{ id: 'one', runDir: 'run', outputs: [{ ...validOutput, workers: 9 }] }],
      }),
    ).toThrow(BatchValidationError);
    expect(() =>
      parseBatchSpec({
        schemaVersion: 1,
        jobs: [
          {
            id: 'one',
            runDir: 'run',
            outputs: [{ name: 'landscape', format: 'mp4', width: 1_280 }],
          },
        ],
      }),
    ).toThrow(/width and height must be given together/);
  });

  it('rejects path-unsafe ids, duplicate ids, duplicate output names and missing outputs', () => {
    expect(() =>
      parseBatchSpec({
        schemaVersion: 1,
        jobs: [{ id: '../escape', runDir: 'run', outputs: [validOutput] }],
      }),
    ).toThrow(/id/i);
    expect(() =>
      parseBatchSpec({
        schemaVersion: 1,
        jobs: [
          { id: 'same', runDir: 'a', outputs: [validOutput] },
          { id: 'same', runDir: 'b', outputs: [validOutput] },
        ],
      }),
    ).toThrow(/duplicate job id/);
    expect(() =>
      parseBatchSpec({
        schemaVersion: 1,
        jobs: [
          {
            id: 'one',
            runDir: 'run',
            outputs: [validOutput, { ...validOutput, format: 'webm' }],
          },
        ],
      }),
    ).toThrow(/duplicate output name/);
    expect(() =>
      parseBatchSpec({
        schemaVersion: 1,
        jobs: [{ id: 'one', runDir: 'run' }],
      }),
    ).toThrow(/at least one output is required/);
  });

  it('enforces bounded counts and GIF limits', () => {
    const jobs = Array.from({ length: BATCH_MAX_JOBS + 1 }, (_, index) => ({
      id: `job-${index}`,
      runDir: 'run',
      outputs: [validOutput],
    }));
    expect(() => parseBatchSpec({ schemaVersion: 1, jobs })).toThrow(BatchValidationError);
    const tooManyOutputs = Array.from({ length: BATCH_MAX_OUTPUTS_PER_JOB + 1 }, (_, index) => ({
      ...validOutput,
      name: `out-${index}`,
    }));
    expect(() =>
      parseBatchSpec({
        schemaVersion: 1,
        jobs: [{ id: 'one', runDir: 'run', outputs: tooManyOutputs }],
      }),
    ).toThrow(BatchValidationError);
    expect(() =>
      parseBatchSpec({
        schemaVersion: 1,
        jobs: [
          {
            id: 'one',
            runDir: 'run',
            outputs: [{ name: 'loop', format: 'gif', width: 1_920, height: 1_080 }],
          },
        ],
      }),
    ).toThrow(/GIF width is limited/);
    expect(() =>
      parseBatchSpec({
        schemaVersion: 1,
        jobs: [
          {
            id: 'one',
            runDir: 'run',
            outputs: [{ name: 'loop', format: 'gif', width: 640, height: 360, fps: 30 }],
          },
        ],
      }),
    ).toThrow(/GIF fps is limited/);
    expect(() =>
      parseBatchSpec({
        schemaVersion: 1,
        jobs: [{ id: 'one', runDir: 'run', outputs: [validOutput] }],
        defaults: { outputs: [validOutput, { ...validOutput, name: 'other' }] },
      }),
    ).not.toThrow();
  });

  it('reads spec files and reports unreadable or invalid JSON clearly', () => {
    const dir = tempDir();
    const path = writeSpec(dir, {
      schemaVersion: 1,
      jobs: [{ id: 'one', runDir: 'run', outputs: [validOutput] }],
    });
    expect(readBatchSpec(path).jobs[0]?.id).toBe('one');
    expect(() => readBatchSpec(join(dir, 'missing.json'))).toThrow(/not found or unreadable/);
    const broken = join(dir, 'broken.json');
    writeFileSync(broken, '{not json');
    expect(() => readBatchSpec(broken)).toThrow(/not valid JSON/);
    const invalid = writeSpec(dir, { schemaVersion: 1, jobs: [] });
    expect(() => readBatchSpec(invalid)).toThrow(BatchValidationError);
  });
});

describe('batch execution', () => {
  it('rejects invalid concurrency before reading any run', async () => {
    const dir = tempDir();
    const exporter = fileExporter();
    await expect(
      runBatch(
        {
          schemaVersion: 1,
          jobs: [{ id: 'one', runDir: 'run', outputs: [{ name: 'a', format: 'mp4' }] }],
        },
        { baseDir: dir, concurrency: 0, exporter },
      ),
    ).rejects.toThrow(/between 1 and 4/);
    expect(
      parseBatchSpec({
        schemaVersion: 1,
        jobs: [{ id: 'one', runDir: 'run', outputs: [{ name: 'a', format: 'mp4' }] }],
      }).jobs[0]?.id,
    ).toBe('one');
    expect(BATCH_MAX_CONCURRENCY).toBe(4);
  });

  it('exports landscape, portrait, square and GIF outputs from one stored run', async () => {
    if (!hasFfmpeg) return;
    const dir = tempDir();
    makeSmallRun(join(dir, 'run'));
    const specPath = writeSpec(dir, {
      schemaVersion: 1,
      outputDir: 'out',
      defaults: {
        theme: 'dark',
        quality: 'draft',
        outputs: [
          { name: 'landscape', format: 'mp4', width: 640, height: 360, fps: 10 },
          { name: 'portrait', format: 'mp4', width: 360, height: 640, fps: 10 },
          { name: 'square', format: 'mp4', width: 480, height: 480, fps: 10 },
          { name: 'loop', format: 'gif', width: 640, height: 360, fps: 10 },
        ],
      },
      jobs: [{ id: 'showcase', runDir: 'run' }],
    });
    const manifest = await runBatch(specPath, { concurrency: 2 });
    expect(manifest.status).toBe('completed');
    expect(manifest.totalOutputs).toBe(4);
    expect(manifest.completedOutputs).toBe(4);
    expect(manifest.failedOutputs).toBe(0);
    expect(manifest.outputDir).toBe(resolve(dir, 'out'));
    const job = manifest.jobs[0]!;
    expect(job.status).toBe('completed');
    expect(job.outputs.map((output) => output.name)).toEqual([
      'landscape',
      'portrait',
      'square',
      'loop',
    ]);
    for (const output of job.outputs) {
      expect(output.status).toBe('completed');
      expect(output.resumed).toBe(false);
      expect(output.failureKind).toBeUndefined();
      expect(output.bytes).toBeGreaterThan(0);
      expect(output.outputPath.startsWith(resolve(dir, 'out'))).toBe(true);
      expect(existsSync(output.outputPath)).toBe(true);
      expect(statSync(output.outputPath).size).toBe(output.bytes);
      expect(output.fingerprint).toMatch(/^[a-f0-9]{64}$/);
      expect(output.elapsedMs).toBeGreaterThanOrEqual(0);
    }
    const byName = Object.fromEntries(job.outputs.map((output) => [output.name, output]));
    expect(byName.landscape?.stage).toEqual({ width: 640, height: 360 });
    expect(byName.portrait?.stage).toEqual({ width: 360, height: 640 });
    expect(byName.square?.stage).toEqual({ width: 480, height: 480 });
    expect(byName.loop?.stage).toEqual({ width: 640, height: 360 });
    expect(byName.portrait?.quality).toBe('draft');
    expect(byName.portrait?.theme).toBe('dark');
    expect(byName.loop?.format).toBe('gif');

    expect(outputProbe(byName.landscape!.outputPath)).toMatchObject({
      codec: 'h264',
      width: 640,
      height: 360,
    });
    expect(outputProbe(byName.portrait!.outputPath)).toMatchObject({
      width: 360,
      height: 640,
    });
    expect(outputProbe(byName.square!.outputPath)).toMatchObject({
      width: 480,
      height: 480,
    });
    expect(outputProbe(byName.loop!.outputPath)).toMatchObject({ codec: 'gif', width: 640 });
    // The on-disk manifest matches the returned manifest exactly.
    const persisted = JSON.parse(
      readFileSync(join(dir, 'out', 'manifest.json'), 'utf8'),
    ) as BatchManifest;
    expect(persisted).toEqual(manifest);
    expect(existsSync(join(dir, 'out', 'showcase-landscape.mp4'))).toBe(true);
    expect(existsSync(join(dir, 'out', 'showcase-loop.gif'))).toBe(true);
  }, 180_000);

  it('honors an explicit outputDir override and keeps outputs inside it', async () => {
    const dir = tempDir();
    makeFakeRun(join(dir, 'run'));
    const manifest = await runBatch(
      {
        schemaVersion: 1,
        outputDir: 'from-spec',
        jobs: [{ id: 'job', runDir: 'run', outputs: [{ name: 'out', format: 'mp4' }] }],
      },
      { baseDir: dir, outputDir: 'override', exporter: fileExporter() },
    );
    expect(manifest.outputDir).toBe(resolve(dir, 'override'));
    expect(manifest.manifestPath).toBe(resolve(dir, 'override', 'manifest.json'));
    expect(manifest.jobs[0]?.outputs[0]?.outputPath).toBe(resolve(dir, 'override', 'job-out.mp4'));
    expect(existsSync(resolve(dir, 'override', 'manifest.json'))).toBe(true);
    expect(existsSync(resolve(dir, 'from-spec', 'manifest.json'))).toBe(false);
  });

  it('bounds concurrency, serializes jobs that share a run and keeps spec order', async () => {
    const dir = tempDir();
    for (const id of ['a', 'b', 'c', 'd']) makeFakeRun(join(dir, id), id);
    makeFakeRun(join(dir, 'shared'), 'shared');
    const delays: Record<string, number> = { a: 70, b: 45, c: 20, d: 5 };
    const activeRuns = new Map<string, number>();
    let active = 0;
    let maxActive = 0;
    let sharedActive = 0;
    let sharedMax = 0;
    const exporter: BatchExporter = async (runDir, options) => {
      const name = basename(runDir);
      active += 1;
      maxActive = Math.max(maxActive, active);
      if (name === 'shared') {
        sharedActive += 1;
        sharedMax = Math.max(sharedMax, sharedActive);
      }
      activeRuns.set(name, (activeRuns.get(name) ?? 0) + 1);
      await new Promise((resolveDelay) => setTimeout(resolveDelay, delays[name] ?? 20));
      const outputPath = options.outputPath!;
      writeFileSync(outputPath, 'video');
      active -= 1;
      if (name === 'shared') sharedActive -= 1;
      return outputPath;
    };
    const manifest = await runBatch(
      {
        schemaVersion: 1,
        jobs: [
          ...['a', 'b', 'c', 'd'].map((id) => ({
            id,
            runDir: id,
            outputs: [{ name: 'main', format: 'mp4' as const }],
          })),
          { id: 'shared-1', runDir: 'shared', outputs: [{ name: 'one', format: 'mp4' as const }] },
          { id: 'shared-2', runDir: 'shared', outputs: [{ name: 'two', format: 'mp4' as const }] },
        ],
      },
      {
        baseDir: dir,
        concurrency: 2,
        resourceHost: { freeMemoryMiB: 8_192, totalMemoryMiB: 16_384 },
        exporter,
      },
    );
    expect(manifest.status).toBe('completed');
    expect(manifest.jobs.map((job) => job.id)).toEqual([
      'a',
      'b',
      'c',
      'd',
      'shared-1',
      'shared-2',
    ]);
    expect(maxActive).toBe(2);
    expect(sharedMax).toBe(1);
    expect(active).toBe(0);
  });

  it('reports progress events with a monotonic overall fraction and ordered manifest', async () => {
    const dir = tempDir();
    makeFakeRun(join(dir, 'one'));
    makeFakeRun(join(dir, 'two'));
    const events: BatchProgressEvent[] = [];
    const progressExporter: BatchExporter = async (runDir, options) => {
      const outputPath = options.outputPath!;
      options.onProgress?.(0.5);
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 5));
      writeFileSync(outputPath, 'video');
      options.onProgress?.(1);
      return outputPath;
    };
    const manifest = await runBatch(
      {
        schemaVersion: 1,
        jobs: [
          { id: 'one', runDir: 'one', outputs: [{ name: 'a', format: 'mp4' }] },
          { id: 'two', runDir: 'two', outputs: [{ name: 'b', format: 'webm' }] },
        ],
      },
      {
        baseDir: dir,
        concurrency: 1,
        exporter: progressExporter,
        onProgress: (event) => events.push(event),
      },
    );
    expect(manifest.status).toBe('completed');
    expect(events[0]?.type).toBe('job-start');
    expect(events.at(-1)?.type).toBe('batch-complete');
    const overall = events
      .filter(
        (event): event is Extract<BatchProgressEvent, { type: 'output-progress' }> =>
          event.type === 'output-progress',
      )
      .map((event) => event.overall);
    expect(overall.length).toBe(4);
    expect(overall.at(-1)).toBe(1);
    for (let index = 1; index < overall.length; index += 1) {
      expect(overall[index]!).toBeGreaterThanOrEqual(overall[index - 1]!);
    }
    // A throwing listener cannot break the export.
    const tolerant = await runBatch(
      {
        schemaVersion: 1,
        jobs: [{ id: 'one', runDir: 'one', outputs: [{ name: 'c', format: 'mp4' }] }],
      },
      {
        baseDir: dir,
        exporter: fileExporter(),
        onProgress: () => {
          throw new Error('listener failure');
        },
      },
    );
    expect(tolerant.status).toBe('completed');
  });

  it('cancels queued and running jobs, propagates the signal and writes the manifest', async () => {
    const dir = tempDir();
    for (const id of ['a', 'b', 'c', 'd']) makeFakeRun(join(dir, id));
    const started: string[] = [];
    const exporter: BatchExporter = async (runDir, options) => {
      started.push(basename(runDir));
      const outputPath = options.outputPath!;
      return new Promise<string>((resolveOutput, rejectOutput) => {
        const timer = setTimeout(() => {
          writeFileSync(outputPath, 'video');
          resolveOutput(outputPath);
        }, 500);
        options.signal?.addEventListener(
          'abort',
          () => {
            clearTimeout(timer);
            rejectOutput(new Error('Export cancelled.'));
          },
          { once: true },
        );
        if (options.signal?.aborted) {
          clearTimeout(timer);
          rejectOutput(new Error('Export cancelled.'));
        }
      });
    };
    const controller = new AbortController();
    const promise = runBatch(
      {
        schemaVersion: 1,
        jobs: ['a', 'b', 'c', 'd'].map((id) => ({
          id,
          runDir: id,
          outputs: [{ name: 'main', format: 'mp4' as const }],
        })),
      },
      {
        baseDir: dir,
        concurrency: 2,
        resourceHost: { freeMemoryMiB: 8_192, totalMemoryMiB: 16_384 },
        signal: controller.signal,
        exporter,
      },
    );
    setTimeout(() => controller.abort(), 25);
    const manifest = await promise;
    expect(manifest.status).toBe('cancelled');
    expect(started).toHaveLength(2);
    expect(manifest.completedOutputs).toBe(0);
    expect(manifest.cancelledOutputs).toBe(4);
    expect(manifest.failedOutputs).toBe(0);
    for (const job of manifest.jobs) {
      expect(job.status).toBe('cancelled');
      expect(job.outputs[0]?.status).toBe('cancelled');
      expect(job.outputs[0]?.failureKind).toBe('cancelled');
    }
    expect(existsSync(resolve(dir, 'artifacts', 'batch', 'manifest.json'))).toBe(true);

    // A pre-aborted signal never calls the exporter.
    const calls: string[] = [];
    const preAborted = new AbortController();
    preAborted.abort();
    const cancelled = await runBatch(
      {
        schemaVersion: 1,
        jobs: [{ id: 'a', runDir: 'a', outputs: [{ name: 'main', format: 'mp4' }] }],
      },
      { baseDir: dir, signal: preAborted.signal, exporter: fileExporter(calls) },
    );
    expect(cancelled.status).toBe('cancelled');
    expect(calls).toEqual([]);
    expect(cancelled.jobs[0]?.outputs[0]?.status).toBe('cancelled');
  });

  it('classifies missing runs, export failures, validation and timeouts without retrying', async () => {
    const dir = tempDir();
    makeFakeRun(join(dir, 'ok'));
    const manifest = await runBatch(
      {
        schemaVersion: 1,
        jobs: [
          {
            id: 'missing',
            runDir: 'does-not-exist',
            outputs: [
              { name: 'a', format: 'mp4' },
              { name: 'b', format: 'webm' },
            ],
          },
          {
            id: 'mixed',
            runDir: 'ok',
            outputs: [
              { name: 'bad', format: 'mp4' },
              { name: 'good', format: 'mp4' },
            ],
          },
        ],
      },
      {
        baseDir: dir,
        exporter: async (runDir, options) => {
          const outputPath = options.outputPath!;
          if (outputPath.endsWith('-bad.mp4')) throw new Error('FFmpeg exited with code 1');
          writeFileSync(outputPath, 'video');
          return outputPath;
        },
      },
    );
    expect(manifest.status).toBe('failed');
    const missing = manifest.jobs[0]!;
    expect(missing.status).toBe('failed');
    expect(missing.failureKind).toBe('missing-run');
    expect(missing.outputs.every((output) => output.failureKind === 'missing-run')).toBe(true);
    const mixed = manifest.jobs[1]!;
    expect(mixed.status).toBe('failed');
    expect(mixed.failureKind).toBe('export');
    expect(mixed.outputs[0]?.status).toBe('failed');
    expect(mixed.outputs[0]?.error).toContain('FFmpeg exited with code 1');
    expect(mixed.outputs[1]?.status).toBe('completed');
    expect(manifest.failedOutputs).toBe(3);
    expect(manifest.completedOutputs).toBe(1);

    expect(classifyBatchExportError(new Error('GIF export is limited to 1280x720'), false)).toBe(
      'validation',
    );
    expect(
      classifyBatchExportError(new Error('Composition workers must be a whole number'), false),
    ).toBe('validation');
    expect(classifyBatchExportError(new Error('FFmpeg exited with code 1'), false)).toBe('export');
    expect(classifyBatchExportError(new Error('something'), true)).toBe('cancelled');
    expect(classifyBatchExportError(new Error('Export cancelled.'), false)).toBe('cancelled');
    expect(classifyBatchExportError(new Error('Composition frame timed out'), false)).toBe(
      'timeout',
    );
    expect(
      classifyBatchExportError(
        new Error('"x" is not a Journey run (missing timeline.json)'),
        false,
      ),
    ).toBe('missing-run');
  });

  it('resume skips only matching completed outputs and invalidates on spec, output or input changes', async () => {
    const dir = tempDir();
    makeFakeRun(join(dir, 'run'));
    const calls: string[] = [];
    const spec = {
      schemaVersion: 1 as const,
      outputDir: 'out',
      jobs: [
        {
          id: 'job',
          runDir: 'run',
          outputs: [{ name: 'main', format: 'mp4' as const, quality: 'draft' as const }],
        },
      ],
    };
    const specPath = writeSpec(dir, spec);
    const first = await runBatch(specPath, { resume: true, exporter: fileExporter(calls) });
    expect(first.status).toBe('completed');
    expect(calls).toHaveLength(1);
    const outputPath = resolve(dir, 'out', 'job-main.mp4');
    expect(first.jobs[0]?.outputs[0]?.fingerprint).toMatch(/^[a-f0-9]{64}$/);

    // Exporting updates only output fields in run.json; that must not
    // invalidate a resumed output.
    const runJsonPath = join(dir, 'run', 'run.json');
    const runJson = JSON.parse(readFileSync(runJsonPath, 'utf8')) as Record<string, unknown>;
    writeFileSync(
      runJsonPath,
      JSON.stringify({
        ...runJson,
        status: 'completed',
        video: 'job-main.mp4',
        durationMs: 1_000,
        output: { width: 640, height: 360, fps: 10, frames: 10 },
      }),
    );
    const second = await runBatch(specPath, { resume: true, exporter: fileExporter(calls) });
    expect(calls).toHaveLength(1);
    expect(second.status).toBe('completed');
    expect(second.jobs[0]?.outputs[0]?.resumed).toBe(true);
    expect(second.jobs[0]?.outputs[0]?.status).toBe('completed');
    expect(second.jobs[0]?.outputs[0]?.bytes).toBeGreaterThan(0);

    // A changed spec setting invalidates the fingerprint.
    const changedSpec = writeSpec(
      dir,
      {
        ...spec,
        jobs: [
          {
            id: 'job',
            runDir: 'run',
            outputs: [{ name: 'main', format: 'mp4' as const, quality: 'high' as const }],
          },
        ],
      },
      'changed.json',
    );
    const changed = await runBatch(changedSpec, { resume: true, exporter: fileExporter(calls) });
    expect(calls).toHaveLength(2);
    expect(changed.jobs[0]?.outputs[0]?.resumed).toBe(false);

    // A deleted output is re-exported.
    rmSync(outputPath);
    const afterDelete = await runBatch(specPath, {
      resume: true,
      exporter: fileExporter(calls),
    });
    expect(calls).toHaveLength(3);
    expect(afterDelete.jobs[0]?.outputs[0]?.resumed).toBe(false);

    // A changed stored input invalidates the fingerprint.
    const timelinePath = join(dir, 'run', 'timeline.json');
    const timeline = JSON.parse(readFileSync(timelinePath, 'utf8')) as Record<string, unknown>;
    writeFileSync(timelinePath, JSON.stringify({ ...timeline, endedAtMs: 200 }));
    const afterInput = await runBatch(specPath, {
      resume: true,
      exporter: fileExporter(calls),
    });
    expect(calls).toHaveLength(4);
    expect(afterInput.jobs[0]?.outputs[0]?.resumed).toBe(false);

    // A corrupt manifest is ignored, never trusted.
    writeFileSync(join(dir, 'out', 'manifest.json'), '{broken');
    const afterCorrupt = await runBatch(specPath, {
      resume: true,
      exporter: fileExporter(calls),
    });
    expect(calls).toHaveLength(5);
    expect(afterCorrupt.jobs[0]?.outputs[0]?.resumed).toBe(false);
    expect(JSON.parse(readFileSync(join(dir, 'out', 'manifest.json'), 'utf8'))).toMatchObject({
      status: 'completed',
    });
  });
});

describe('batch containment and reliability', () => {
  const singleJob = {
    schemaVersion: 1 as const,
    outputDir: 'out',
    jobs: [{ id: 'job', runDir: 'run', outputs: [{ name: 'main', format: 'mp4' as const }] }],
  };

  it('rejects traversal, absolute external paths and junction escapes', async () => {
    const dir = tempDir();
    const outside = tempDir();
    makeFakeRun(join(dir, 'run'));
    makeFakeRun(join(outside, 'run'));
    const exporter = fileExporter();
    const relativeEscape = `../${basename(outside)}/run`;
    await expect(
      runBatch(
        { ...singleJob, jobs: [{ ...singleJob.jobs[0]!, runDir: relativeEscape }] },
        { baseDir: dir, exporter },
      ),
    ).rejects.toThrow(/base directory/);
    await expect(
      runBatch(
        {
          ...singleJob,
          jobs: [{ ...singleJob.jobs[0]!, runDir: join(outside, 'run') }],
        },
        { baseDir: dir, exporter },
      ),
    ).rejects.toThrow(/base directory/);
    await expect(
      runBatch({ ...singleJob, outputDir: join(outside, 'out') }, { baseDir: dir, exporter }),
    ).rejects.toThrow(/base directory/);
    await expect(
      runBatch({ ...singleJob, outputDir: '../escaped-out' }, { baseDir: dir, exporter }),
    ).rejects.toThrow(/base directory/);
    if (process.platform === 'win32') {
      await expect(
        runBatch(
          {
            ...singleJob,
            jobs: [{ ...singleJob.jobs[0]!, runDir: '..\\' + basename(outside) + '\\run' }],
          },
          { baseDir: dir, exporter },
        ),
      ).rejects.toThrow(/base directory/);
    }

    let createdLink = false;
    try {
      symlinkSync(join(outside, 'run'), join(dir, 'linked-run'), 'junction');
      createdLink = true;
    } catch {
      // Junction creation may be unavailable without privileges on some hosts.
    }
    if (createdLink) {
      await expect(
        runBatch(
          { ...singleJob, jobs: [{ ...singleJob.jobs[0]!, runDir: 'linked-run' }] },
          { baseDir: dir, exporter },
        ),
      ).rejects.toThrow(/escapes/);
      try {
        symlinkSync(join(outside, 'out'), join(dir, 'linked-out'), 'junction');
        await expect(
          runBatch({ ...singleJob, outputDir: 'linked-out' }, { baseDir: dir, exporter }),
        ).rejects.toThrow(/escapes/);
      } catch {
        // Output junction setup was unavailable; the lexical cases above still ran.
      }
    }
  });

  it('refuses to overwrite existing unrelated output files unless a batch manifest owns them', async () => {
    const dir = tempDir();
    makeFakeRun(join(dir, 'run'));
    const out = join(dir, 'out');
    mkdirSync(out);
    const target = join(out, 'job-main.mp4');
    writeFileSync(target, 'unrelated user file');
    await expect(runBatch(singleJob, { baseDir: dir, exporter: fileExporter() })).rejects.toThrow(
      /not owned by this batch/,
    );
    expect(readFileSync(target, 'utf8')).toBe('unrelated user file');

    // A valid prior manifest owns only the paths it recorded.
    rmSync(target);
    const other = await runBatch(
      {
        schemaVersion: 1,
        outputDir: 'out',
        jobs: [{ id: 'other', runDir: 'run', outputs: [{ name: 'main', format: 'mp4' }] }],
      },
      { baseDir: dir, exporter: fileExporter() },
    );
    expect(other.status).toBe('completed');
    writeFileSync(target, 'new unrelated file');
    await expect(runBatch(singleJob, { baseDir: dir, exporter: fileExporter() })).rejects.toThrow(
      /not owned by this batch/,
    );
    expect(readFileSync(target, 'utf8')).toBe('new unrelated file');
  });

  it('reports a live owner, reclaims a stale lock and leaves no lock behind', async () => {
    const dir = tempDir();
    makeFakeRun(join(dir, 'run'));
    const lockPath = join(dir, 'out', BATCH_LOCK_FILE);
    let releaseExporter: () => void = () => {};
    const gate = new Promise<void>((resolveGate) => {
      releaseExporter = resolveGate;
    });
    const first = runBatch(singleJob, {
      baseDir: dir,
      exporter: async (_runDir, options) => {
        await gate;
        writeFileSync(options.outputPath!, 'video');
        return options.outputPath!;
      },
    });
    for (let attempt = 0; attempt < 100 && !existsSync(lockPath); attempt += 1) {
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 10));
    }
    expect(existsSync(lockPath)).toBe(true);
    await expect(runBatch(singleJob, { baseDir: dir, exporter: fileExporter() })).rejects.toThrow(
      BatchConflictError,
    );
    releaseExporter();
    const completed = await first;
    expect(completed.status).toBe('completed');
    expect(existsSync(lockPath)).toBe(false);

    // A lock naming a dead local PID is stale and reclaimed automatically.
    writeFileSync(
      lockPath,
      JSON.stringify({
        pid: 2_147_000_000,
        hostname: hostname(),
        token: 'stale-owner',
        startedAt: new Date(Date.now() - 60_000).toISOString(),
      }),
    );
    const recovered = await runBatch(singleJob, { baseDir: dir, exporter: fileExporter() });
    expect(recovered.status).toBe('completed');
    expect(existsSync(lockPath)).toBe(false);
    expect(BATCH_EXECUTION_IDENTITY_VERSION).toBe(1);
  });

  it('cleans partial outputs after a failed export', async () => {
    const dir = tempDir();
    makeFakeRun(join(dir, 'run'));
    const manifest = await runBatch(singleJob, {
      baseDir: dir,
      exporter: async (_runDir, options) => {
        writeFileSync(options.outputPath!, 'partial bytes');
        throw new Error('encoder crashed');
      },
    });
    expect(manifest.status).toBe('failed');
    expect(existsSync(join(dir, 'out', 'job-main.mp4'))).toBe(false);
    expect(manifest.jobs[0]?.outputs[0]?.failureKind).toBe('export');
  });

  it('invalidates resume when capture provenance or the recorded fingerprint changes', async () => {
    const dir = tempDir();
    makeFakeRun(join(dir, 'run'));
    const calls: string[] = [];
    const first = await runBatch(singleJob, {
      baseDir: dir,
      resume: true,
      exporter: fileExporter(calls),
    });
    expect(first.status).toBe('completed');
    expect(calls).toHaveLength(1);
    const runJsonPath = join(dir, 'run', 'run.json');
    const runJson = JSON.parse(readFileSync(runJsonPath, 'utf8')) as Record<string, unknown>;

    // Changing capture provenance (engine) invalidates the identity.
    writeFileSync(
      runJsonPath,
      JSON.stringify({ ...runJson, browserEngine: 'blood', browserEngineRequested: 'blood' }),
    );
    const afterEngine = await runBatch(singleJob, {
      baseDir: dir,
      resume: true,
      exporter: fileExporter(calls),
    });
    expect(afterEngine.jobs[0]?.outputs[0]?.resumed).toBe(false);
    expect(calls).toHaveLength(2);

    // A recorded fingerprint from another execution identity is not reused.
    const manifestPath = join(dir, 'out', 'manifest.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as BatchManifest;
    manifest.jobs[0]!.outputs[0]!.fingerprint = 'f'.repeat(64);
    writeFileSync(manifestPath, JSON.stringify(manifest));
    const afterTamper = await runBatch(singleJob, {
      baseDir: dir,
      resume: true,
      exporter: fileExporter(calls),
    });
    expect(afterTamper.jobs[0]?.outputs[0]?.resumed).toBe(false);
    expect(calls).toHaveLength(3);
  });
});

describe('batch encoder options and resource-aware scheduling', () => {
  it('validates encoder selection directly and through defaults', () => {
    const dir = tempDir();
    makeFakeRun(join(dir, 'run'));
    const base = {
      schemaVersion: 1 as const,
      jobs: [{ id: 'job', runDir: join(dir, 'run') }],
    };
    expect(
      parseBatchSpec({
        ...base,
        defaults: { encoder: 'qsv', outputs: [{ name: 'out', format: 'mp4' }] },
      }).defaults?.encoder,
    ).toBe('qsv');
    expect(() =>
      parseBatchSpec({
        ...base,
        jobs: [
          {
            id: 'job',
            runDir: join(dir, 'run'),
            outputs: [{ name: 'out', format: 'webm', encoder: 'qsv' }],
          },
        ],
      }),
    ).toThrow(/only available for MP4 exports/);
    expect(() =>
      parseBatchSpec({
        ...base,
        defaults: { encoder: 'nvenc' },
        jobs: [
          {
            id: 'job',
            runDir: join(dir, 'run'),
            outputs: [{ name: 'out', format: 'gif' }],
          },
        ],
      }),
    ).toThrow(/only available for MP4 exports/);
    expect(() =>
      parseBatchSpec({
        ...base,
        jobs: [
          {
            id: 'job',
            runDir: join(dir, 'run'),
            outputs: [{ name: 'out', format: 'mp4', encoder: 'magic' }],
          },
        ],
      }),
    ).toThrow();
  });

  it('estimates export memory and caps concurrency conservatively', () => {
    expect(estimateExportMemoryMiB('mp4', 'software')).toBe(BATCH_SOFTWARE_MEMORY_MIB);
    expect(estimateExportMemoryMiB('mp4', 'qsv')).toBe(BATCH_HARDWARE_MEMORY_MIB);
    expect(estimateExportMemoryMiB('mp4', 'nvenc')).toBe(BATCH_HARDWARE_MEMORY_MIB);
    // `auto` can fall back to libx264, so it budgets like software.
    expect(estimateExportMemoryMiB('mp4', 'auto')).toBe(BATCH_SOFTWARE_MEMORY_MIB);
    expect(estimateExportMemoryMiB('webm', 'qsv')).toBe(BATCH_SOFTWARE_MEMORY_MIB);

    const software = planBatchConcurrency(4, [{ format: 'mp4', encoder: 'software' }], {
      freeMemoryMiB: BATCH_MEMORY_RESERVE_MIB + BATCH_SOFTWARE_MEMORY_MIB + 100,
      totalMemoryMiB: 8_192,
    });
    expect(software.effectiveConcurrency).toBe(1);
    expect(software.memoryLimited).toBe(true);
    expect(software.reason).toMatch(/memory budget allowed 1/);
    expect(software.estimatedJobMemoryMiB).toBe(BATCH_SOFTWARE_MEMORY_MIB);
    expect(software.memoryBudgetMiB).toBeNull();

    const qsv = planBatchConcurrency(
      2,
      [
        { format: 'mp4', encoder: 'qsv' },
        { format: 'mp4', encoder: 'qsv' },
      ],
      {
        freeMemoryMiB: BATCH_MEMORY_RESERVE_MIB + 2 * BATCH_HARDWARE_MEMORY_MIB,
        totalMemoryMiB: 8_192,
      },
    );
    expect(qsv.effectiveConcurrency).toBe(2);
    expect(qsv.memoryLimited).toBe(false);

    const auto = planBatchConcurrency(2, [{ format: 'mp4', encoder: 'auto' }], {
      freeMemoryMiB: BATCH_MEMORY_RESERVE_MIB + BATCH_SOFTWARE_MEMORY_MIB + 100,
      totalMemoryMiB: 8_192,
    });
    expect(auto.effectiveConcurrency).toBe(1);
    expect(auto.estimatedJobMemoryMiB).toBe(BATCH_SOFTWARE_MEMORY_MIB);

    const low = planBatchConcurrency(3, [{ format: 'mp4', encoder: 'qsv' }], {
      freeMemoryMiB: 64,
      totalMemoryMiB: 8_192,
    });
    expect(low.effectiveConcurrency).toBe(1);
    expect(low.memoryLimited).toBe(true);

    const explicitBudget = planBatchConcurrency(
      2,
      [{ format: 'mp4', encoder: 'software' }],
      { freeMemoryMiB: 915, totalMemoryMiB: 15_915 },
      4_096,
    );
    expect(explicitBudget.effectiveConcurrency).toBe(2);
    expect(explicitBudget.memoryBudgetMiB).toBe(4_096);
    expect(explicitBudget.freeMemoryMiB).toBe(915);
    expect(explicitBudget.memoryLimited).toBe(false);
    expect(explicitBudget.reason).toMatch(/explicit memory budget/);
  });

  it('passes the encoder to exports, records scheduling and reduces auto workers', async () => {
    const dir = tempDir();
    makeFakeRun(join(dir, 'run-a'));
    makeFakeRun(join(dir, 'run-b'));
    const seen: BatchExportOptions[] = [];
    const exporter: BatchExporter = async (runDir, options) => {
      seen.push(options);
      mkdirSync(dirname(options.outputPath!), { recursive: true });
      writeFileSync(options.outputPath!, `video ${basename(runDir)}`);
      return options.outputPath!;
    };
    const manifest = await runBatch(
      {
        schemaVersion: 1,
        jobs: [
          {
            id: 'job-a',
            runDir: join(dir, 'run-a'),
            outputs: [{ name: 'main', format: 'mp4', encoder: 'qsv' }],
          },
          {
            id: 'job-b',
            runDir: join(dir, 'run-b'),
            outputs: [{ name: 'main', format: 'mp4', encoder: 'qsv' }],
          },
        ],
      },
      {
        baseDir: dir,
        concurrency: 2,
        resourceHost: {
          freeMemoryMiB: BATCH_MEMORY_RESERVE_MIB + 2 * BATCH_HARDWARE_MEMORY_MIB,
          totalMemoryMiB: 8_192,
        },
        exporter,
      },
    );
    expect(manifest.status).toBe('completed');
    expect(manifest.concurrency).toBe(2);
    expect(manifest.effectiveConcurrency).toBe(2);
    expect(manifest.scheduling).toMatchObject({
      requestedConcurrency: 2,
      effectiveConcurrency: 2,
      reserveMemoryMiB: BATCH_MEMORY_RESERVE_MIB,
      estimatedJobMemoryMiB: BATCH_HARDWARE_MEMORY_MIB,
      memoryLimited: false,
      autoWorkersReduced: true,
    });
    expect(seen).toHaveLength(2);
    for (const options of seen) {
      expect(options.encoder).toBe('qsv');
      expect(options.workers).toBe(1);
    }
    for (const job of manifest.jobs) {
      expect(job.outputs[0]?.encoder).toBe('qsv');
    }

    // A single job keeps the exporter's automatic worker choice.
    const singleSeen: BatchExportOptions[] = [];
    await runBatch(
      {
        schemaVersion: 1,
        jobs: [
          {
            id: 'job',
            runDir: join(dir, 'run-a'),
            outputs: [{ name: 'main', format: 'mp4' }],
          },
        ],
      },
      {
        baseDir: dir,
        outputDir: join(dir, 'out-single'),
        exporter: async (_runDir, options) => {
          singleSeen.push(options);
          mkdirSync(dirname(options.outputPath!), { recursive: true });
          writeFileSync(options.outputPath!, 'video');
          return options.outputPath!;
        },
      },
    );
    expect(singleSeen[0]?.workers).toBeUndefined();
    expect(singleSeen[0]?.encoder).toBeUndefined();
  });

  it('caps concurrent workers when free memory is low', async () => {
    const dir = tempDir();
    makeFakeRun(join(dir, 'run-a'));
    makeFakeRun(join(dir, 'run-b'));
    const manifest = await runBatch(
      {
        schemaVersion: 1,
        jobs: [
          { id: 'job-a', runDir: join(dir, 'run-a') },
          { id: 'job-b', runDir: join(dir, 'run-b') },
        ],
        defaults: { outputs: [{ name: 'main', format: 'mp4', encoder: 'software' }] },
      },
      {
        baseDir: dir,
        concurrency: 2,
        resourceHost: {
          freeMemoryMiB: BATCH_MEMORY_RESERVE_MIB + 100,
          totalMemoryMiB: 8_192,
        },
        exporter: fileExporter(),
      },
    );
    expect(manifest.status).toBe('completed');
    expect(manifest.effectiveConcurrency).toBe(1);
    expect(manifest.scheduling.memoryLimited).toBe(true);
    expect(manifest.scheduling.autoWorkersReduced).toBe(false);
    expect(manifest.scheduling.reason).toMatch(/memory budget/);
    expect(manifest.scheduling.memoryBudgetMiB).toBeNull();
  });

  it('honors an explicit memory budget override and rejects invalid budgets', async () => {
    const dir = tempDir();
    makeFakeRun(join(dir, 'run-a'));
    makeFakeRun(join(dir, 'run-b'));
    const manifest = await runBatch(
      {
        schemaVersion: 1,
        jobs: [
          { id: 'job-a', runDir: join(dir, 'run-a') },
          { id: 'job-b', runDir: join(dir, 'run-b') },
        ],
        defaults: { outputs: [{ name: 'main', format: 'mp4', encoder: 'software' }] },
      },
      {
        baseDir: dir,
        concurrency: 2,
        memoryBudgetMiB: 4_096,
        resourceHost: { freeMemoryMiB: 915, totalMemoryMiB: 15_915 },
        exporter: fileExporter(),
      },
    );
    expect(manifest.effectiveConcurrency).toBe(2);
    expect(manifest.scheduling.memoryLimited).toBe(false);
    expect(manifest.scheduling.memoryBudgetMiB).toBe(4_096);
    expect(manifest.scheduling.freeMemoryMiB).toBe(915);
    await expect(
      runBatch(
        {
          schemaVersion: 1,
          jobs: [{ id: 'job', runDir: join(dir, 'run-a') }],
          defaults: { outputs: [{ name: 'main', format: 'mp4' }] },
        },
        { baseDir: dir, memoryBudgetMiB: 0, exporter: fileExporter() },
      ),
    ).rejects.toThrow(/memoryBudgetMiB must be a positive integer/);
  });

  it('invalidates resume when the encoder changes', async () => {
    const dir = tempDir();
    makeFakeRun(join(dir, 'run'));
    const calls: string[] = [];
    const spec = (encoder: 'software' | 'qsv') => ({
      schemaVersion: 1 as const,
      jobs: [
        {
          id: 'job',
          runDir: join(dir, 'run'),
          outputs: [{ name: 'main', format: 'mp4' as const, encoder }],
        },
      ],
    });
    const first = await runBatch(spec('qsv'), {
      baseDir: dir,
      resume: true,
      exporter: fileExporter(calls),
    });
    expect(first.status).toBe('completed');
    expect(calls).toHaveLength(1);
    const same = await runBatch(spec('qsv'), {
      baseDir: dir,
      resume: true,
      exporter: fileExporter(calls),
    });
    expect(same.jobs[0]?.outputs[0]?.resumed).toBe(true);
    expect(calls).toHaveLength(1);
    const changed = await runBatch(spec('software'), {
      baseDir: dir,
      resume: true,
      exporter: fileExporter(calls),
    });
    expect(changed.jobs[0]?.outputs[0]?.resumed).toBe(false);
    expect(calls).toHaveLength(2);
    const qsvFingerprint = first.jobs[0]?.outputs[0]?.fingerprint;
    expect(changed.jobs[0]?.outputs[0]?.fingerprint).not.toBe(qsvFingerprint);
  });
});
