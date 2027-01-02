import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inflateSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildDriftSampleTimes,
  compareRunsForDrift,
  compareTimelinesForDrift,
  comparisonSize,
  DEFAULT_DRIFT_THRESHOLD,
  DriftInputError,
  encodeRgbPng,
  loadDriftRun,
  readDriftBaseline,
  runDriftCheck,
  saveDriftBaselineFromRun,
  writeDriftReport,
} from './index.js';

const hasFfmpeg = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0;
const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'journey-drift-core-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

type Rgb = [number, number, number];
const RED: Rgb = [220, 20, 20];
const BLUE: Rgb = [20, 20, 220];
const GREEN: Rgb = [20, 200, 20];

function writePpm(path: string, width: number, height: number, color: Rgb): void {
  const header = Buffer.from(`P6\n${width} ${height}\n255\n`, 'ascii');
  const pixels = Buffer.alloc(width * height * 3);
  for (let offset = 0; offset < pixels.length; offset += 3) {
    pixels[offset] = color[0];
    pixels[offset + 1] = color[1];
    pixels[offset + 2] = color[2];
  }
  writeFileSync(path, Buffer.concat([header, pixels]));
}

interface FixtureOptions {
  name?: string;
  colors?: [Rgb, Rgb];
  viewport?: { width: number; height: number };
  timeline?: {
    viewport?: { width: number; height: number };
    endedAtMs?: number;
    events?: Array<Record<string, unknown>>;
  };
  presentation?: Record<string, unknown>;
  status?: string;
}

const viewport = { width: 64, height: 48 };

function writeRun(root: string, options: FixtureOptions = {}): string {
  const runDir = join(root, options.name ?? 'run');
  const runViewport = options.viewport ?? viewport;
  const framesDir = join(runDir, 'frames');
  const colors = options.colors ?? [RED, GREEN];
  const timeline = {
    viewport: options.timeline?.viewport ?? runViewport,
    endedAtMs: options.timeline?.endedAtMs ?? 1_000,
    events: options.timeline?.events ?? [
      { type: 'navigate', tMs: 0, url: 'http://localhost:3000' },
      { type: 'wait', tMs: 100, durationMs: 900 },
    ],
  };
  const frames = [
    {
      file: '00001.ppm',
      tMs: 0,
      presentedAtMs: 0,
      width: runViewport.width,
      height: runViewport.height,
    },
    {
      file: '00002.ppm',
      tMs: 500,
      presentedAtMs: 500,
      width: runViewport.width,
      height: runViewport.height,
    },
  ];
  const project = {
    schemaVersion: 1,
    name: 'Drift Fixture',
    target: { url: 'http://localhost:3000' },
    presentation: {
      width: 1_920,
      height: 1_080,
      fps: 30,
      theme: 'dark',
      motion: 'smooth',
      ...options.presentation,
    },
    steps: [
      { id: 'step-001', action: 'navigate', url: 'http://localhost:3000' },
      { id: 'step-002', action: 'wait', durationMs: 1_000 },
    ],
  };
  const manifest = {
    schemaVersion: 1,
    id: options.name ?? 'run',
    createdAt: '2027-01-01T00:00:00.000Z',
    status: options.status ?? 'captured',
    project: 'demo.journey.json',
    video: null,
    durationMs: null,
    frames: frames.length,
    viewport: runViewport,
  };
  rmSync(runDir, { recursive: true, force: true });
  mkdirSync(framesDir, { recursive: true });
  writePpm(join(framesDir, frames[0]!.file), runViewport.width, runViewport.height, colors[0]);
  writePpm(join(framesDir, frames[1]!.file), runViewport.width, runViewport.height, colors[1]);
  writeFileSync(join(runDir, 'run.json'), JSON.stringify(manifest, null, 2));
  writeFileSync(join(runDir, 'timeline.json'), JSON.stringify(timeline, null, 2));
  writeFileSync(join(runDir, 'frames.json'), JSON.stringify(frames, null, 2));
  writeFileSync(join(runDir, 'demo.journey.json'), JSON.stringify(project, null, 2));
  return runDir;
}

/** Read PNG chunks for structural assertions. */
function pngChunks(png: Buffer): Array<{ type: string; data: Buffer }> {
  const chunks: Array<{ type: string; data: Buffer }> = [];
  let offset = 8;
  while (offset < png.length) {
    const length = png.readUInt32BE(offset);
    const type = png.subarray(offset + 4, offset + 8).toString('ascii');
    const data = png.subarray(offset + 8, offset + 8 + length);
    chunks.push({ type, data });
    offset += 12 + length;
  }
  return chunks;
}

describe('drift PNG encoder', () => {
  it('writes a valid RGB PNG with the expected scanlines', () => {
    const rgb = Uint8Array.from([255, 0, 0, 0, 255, 0, 0, 0, 255, 10, 20, 30]);
    const png = encodeRgbPng(2, 2, rgb);
    expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
    const chunks = pngChunks(png);
    expect(chunks.map((chunk) => chunk.type)).toEqual(['IHDR', 'IDAT', 'IEND']);
    expect(chunks[0]!.data.readUInt32BE(0)).toBe(2);
    expect(chunks[0]!.data.readUInt32BE(4)).toBe(2);
    expect(chunks[0]!.data[8]).toBe(8);
    expect(chunks[0]!.data[9]).toBe(2);
    const scanlines = inflateSync(chunks[1]!.data);
    expect([...scanlines]).toEqual([0, 255, 0, 0, 0, 255, 0, 0, 0, 0, 255, 10, 20, 30]);
    expect(chunks[2]!.data.length).toBe(0);
  });

  it('rejects wrong dimensions or byte lengths', () => {
    expect(() => encodeRgbPng(0, 2, new Uint8Array(0))).toThrow(/positive integers/);
    expect(() => encodeRgbPng(2, 2, new Uint8Array(11))).toThrow(/expects 12 RGB bytes/);
  });
});

describe('drift comparison geometry and sampling', () => {
  it('bounds comparison size to an even 640 px long side', () => {
    expect(comparisonSize({ width: 1_920, height: 1_080 })).toEqual({ width: 640, height: 360 });
    expect(comparisonSize({ width: 390, height: 844 })).toEqual({ width: 294, height: 640 });
    expect(comparisonSize({ width: 64, height: 48 })).toEqual({ width: 64, height: 48 });
    expect(comparisonSize({ width: 3, height: 3 })).toEqual({ width: 2, height: 2 });
  });

  it('builds sorted, deduplicated sample times', () => {
    expect(buildDriftSampleTimes(1_000, 5)).toEqual([0, 250, 500, 750, 1_000]);
    expect(buildDriftSampleTimes(0, 5)).toEqual([0]);
    expect(buildDriftSampleTimes(2, 12)).toEqual([0, 1, 2]);
    expect(buildDriftSampleTimes(1_000, 200)).toHaveLength(60);
  });
});

describe('drift timeline comparison', () => {
  const project = {
    schemaVersion: 1 as const,
    name: 'Fixture',
    target: { url: 'http://localhost:3000' },
    presentation: {
      width: 1_920,
      height: 1_080,
      fps: 30,
      theme: 'dark' as const,
      motion: 'smooth' as const,
    },
    steps: [],
  };
  // Presentation comparison only reads presentation and timeline; an empty
  // step list is enough for this pure helper.
  const timeline = {
    viewport: { width: 1_920, height: 1_080 },
    endedAtMs: 1_000,
    events: [
      { type: 'navigate' as const, tMs: 0, url: 'http://localhost:3000' },
      {
        type: 'click' as const,
        tMs: 100,
        x: 10,
        y: 10,
        box: null,
        label: 'Start',
        motion: { zoom: 1.2 },
      },
    ],
  };

  it('reports no issues for identical timelines and presentation', () => {
    expect(compareTimelinesForDrift({ project, timeline }, { project, timeline })).toEqual([]);
  });

  it('reports viewport, presentation, action, motion and duration changes', () => {
    const changed = {
      viewport: { width: 390, height: 844 },
      endedAtMs: 4_000,
      events: [
        { type: 'navigate' as const, tMs: 0, url: 'http://localhost:3000' },
        {
          type: 'click' as const,
          tMs: 100,
          x: 10,
          y: 10,
          box: null,
          label: 'Start now',
          motion: { zoom: 1.4 },
        },
      ],
    };
    const presentationProject = {
      ...project,
      presentation: { ...project.presentation, motion: 'none' as const, fps: 24 },
    };
    const issues = compareTimelinesForDrift(
      { project, timeline },
      { project: presentationProject, timeline: changed },
    );
    expect(issues.join('\n')).toMatch(/Viewport changed from 1920x1080 to 390x844/);
    expect(issues.join('\n')).toMatch(/Presentation settings changed: fps, motion/);
    expect(issues.join('\n')).toMatch(/Timeline actions changed/);
    expect(issues.join('\n')).toMatch(/Timeline motion settings changed/);
    expect(issues.join('\n')).toMatch(/Timeline duration changed/);
  });

  it('ignores small duration jitter within tolerance', () => {
    const slightlyLonger = { ...timeline, endedAtMs: 1_400 };
    expect(
      compareTimelinesForDrift({ project, timeline }, { project, timeline: slightlyLonger }),
    ).toEqual([]);
  });
});

describe('drift baseline validation', () => {
  it('saves, reads and replaces a baseline with content digests', () => {
    const root = tempDir();
    const run = writeRun(root);
    const baselineDir = join(root, 'baseline');
    const manifest = saveDriftBaselineFromRun(run, baselineDir);
    expect(manifest).toMatchObject({
      schemaVersion: 1,
      kind: 'journey-drift-baseline',
      run: 'run',
      projectName: 'Drift Fixture',
      frameCount: 2,
      viewport: { width: 64, height: 48 },
    });
    expect(existsSync(join(baselineDir, 'run', 'frames', '00001.ppm'))).toBe(true);
    const loaded = readDriftBaseline(baselineDir);
    expect(loaded.manifest).toEqual(manifest);

    expect(() => saveDriftBaselineFromRun(run, baselineDir)).toThrow(DriftInputError);
    expect(saveDriftBaselineFromRun(run, baselineDir, { replace: true }).frameCount).toBe(2);

    const notBaseline = join(root, 'plain');
    mkdirSync(notBaseline);
    writeFileSync(join(notBaseline, 'keep.txt'), 'keep');
    expect(() => saveDriftBaselineFromRun(run, notBaseline, { replace: true })).toThrow(
      /not a Journey drift baseline/,
    );
  });

  it('rejects a baseline whose files were changed after saving', () => {
    const root = tempDir();
    const run = writeRun(root);
    const baselineDir = join(root, 'baseline');
    saveDriftBaselineFromRun(run, baselineDir);
    const timelinePath = join(baselineDir, 'run', 'timeline.json');
    writeFileSync(timelinePath, `${readFileSync(timelinePath, 'utf8')}\n`);
    expect(() => readDriftBaseline(baselineDir)).toThrow(
      /does not match its baseline\.json manifest/,
    );
  });

  it('rejects unsafe frame names, missing frames and failed runs', () => {
    const root = tempDir();
    const unsafe = writeRun(join(root, 'unsafe'));
    const framesPath = join(unsafe, 'frames.json');
    const frames = JSON.parse(readFileSync(framesPath, 'utf8')) as Array<{ file: string }>;
    frames[0]!.file = '../escape.ppm';
    writeFileSync(framesPath, JSON.stringify(frames));
    expect(() => loadDriftRun(unsafe)).toThrow(/unsafe file name/);

    const missing = writeRun(join(root, 'missing'));
    rmSync(join(missing, 'frames', '00001.ppm'));
    expect(() => loadDriftRun(missing)).toThrow(/missing/);

    const failed = writeRun(join(root, 'failed'), { status: 'failed' });
    expect(() => loadDriftRun(failed)).toThrow(/status "failed"/);
  });
});

describe.skipIf(!hasFfmpeg)('drift frame comparison', () => {
  it.skipIf(process.platform === 'win32')(
    'rejects a symlinked frames directory and symlinked run files',
    () => {
      const root = tempDir();
      const symlinkedFrames = writeRun(join(root, 'frames-case'));
      const outsideFrames = join(root, 'outside-frames');
      mkdirSync(outsideFrames, { recursive: true });
      writePpm(join(outsideFrames, '00001.ppm'), viewport.width, viewport.height, RED);
      writePpm(join(outsideFrames, '00002.ppm'), viewport.width, viewport.height, BLUE);
      rmSync(join(symlinkedFrames, 'frames'), { recursive: true, force: true });
      symlinkSync(outsideFrames, join(symlinkedFrames, 'frames'), 'dir');
      expect(() => loadDriftRun(symlinkedFrames)).toThrow(
        /frames path must be a regular directory/i,
      );
      expect(() => saveDriftBaselineFromRun(symlinkedFrames, join(root, 'bad-baseline'))).toThrow(
        /frames path must be a regular directory/i,
      );

      const symlinkedManifest = writeRun(join(root, 'manifest-case'));
      const outsideManifest = join(root, 'outside-run.json');
      writeFileSync(outsideManifest, readFileSync(join(symlinkedManifest, 'run.json')));
      rmSync(join(symlinkedManifest, 'run.json'));
      symlinkSync(outsideManifest, join(symlinkedManifest, 'run.json'));
      expect(() => loadDriftRun(symlinkedManifest)).toThrow(/run manifest must be a regular file/i);
    },
  );

  it('reports no drift for identical frames and writes deterministic reports', () => {
    const root = tempDir();
    const baselineRun = writeRun(join(root, 'base-src'), { colors: [RED, GREEN] });
    const baselineDir = join(root, 'baseline');
    saveDriftBaselineFromRun(baselineRun, baselineDir);
    const currentRun = writeRun(join(root, 'current'), { colors: [RED, GREEN] });

    const first = compareRunsForDrift(baselineDir, currentRun);
    const second = compareRunsForDrift(baselineDir, currentRun);
    expect(first.report).toEqual(second.report);
    expect(first.report.schemaVersion).toBe(1);
    expect(first.report.drifted).toBe(false);
    expect(first.report.changedFrames).toBe(0);
    expect(first.report.framesCompared).toBe(12);
    expect(first.report.meanDifference).toBe(0);
    expect(first.report.maxDifference).toBe(0);
    expect(first.report.threshold).toBe(DEFAULT_DRIFT_THRESHOLD);
    expect(first.report.issues).toEqual([]);
    expect(first.report.images).toEqual([]);
    expect(first.images).toEqual([]);
  });

  it('detects changed frames, writes diff PNGs and sets the report fields', () => {
    const root = tempDir();
    const baselineRun = writeRun(join(root, 'base-src'), { colors: [RED, GREEN] });
    const baselineDir = join(root, 'baseline');
    saveDriftBaselineFromRun(baselineRun, baselineDir);
    const currentRun = writeRun(join(root, 'current'), { colors: [RED, BLUE] });

    const comparison = compareRunsForDrift(baselineDir, currentRun, { maxImages: 2 });
    expect(comparison.report.drifted).toBe(true);
    expect(comparison.report.changedFrames).toBeGreaterThan(0);
    expect(comparison.report.meanDifference).toBeGreaterThan(0);
    expect(comparison.report.maxDifference).toBeGreaterThanOrEqual(
      comparison.report.meanDifference,
    );
    expect(comparison.report.issues.join('\n')).toMatch(/sampled frame\(s\) exceeded/);
    expect(comparison.report.images).toEqual(['diff-001.png', 'diff-002.png']);
    expect(comparison.images).toHaveLength(2);
    for (const image of comparison.images) {
      expect(image.png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
      const chunks = pngChunks(image.png);
      expect(chunks.map((chunk) => chunk.type)).toEqual(['IHDR', 'IDAT', 'IEND']);
      // Three comparison panels plus two 2 px gaps.
      expect(chunks[0]!.data.readUInt32BE(0)).toBe(64 * 3 + 4);
      expect(chunks[0]!.data.readUInt32BE(4)).toBe(48);
    }
    const worst = comparison.report.samples.filter((sample) => sample.diffImage !== null);
    expect(worst).toHaveLength(2);

    const reportDir = join(root, 'report');
    const written = writeDriftReport(comparison, reportDir);
    expect(existsSync(written.reportPath)).toBe(true);
    expect(existsSync(join(reportDir, 'diff-001.png'))).toBe(true);
    const parsed = JSON.parse(readFileSync(written.reportPath, 'utf8')) as {
      schemaVersion: number;
      drifted: boolean;
      samples: unknown[];
    };
    expect(parsed.schemaVersion).toBe(1);
    expect(parsed.drifted).toBe(true);
    expect(parsed.samples).toHaveLength(12);

    // A later report with fewer images removes stale diff PNGs.
    const smaller = compareRunsForDrift(baselineDir, currentRun, { maxImages: 0 });
    const rewritten = writeDriftReport(smaller, reportDir);
    expect(rewritten.images).toEqual([]);
    expect(existsSync(join(reportDir, 'diff-001.png'))).toBe(false);
  });

  it('honours threshold and allowed changed frames', () => {
    const root = tempDir();
    const baselineRun = writeRun(join(root, 'base-src'), { colors: [RED, GREEN] });
    const baselineDir = join(root, 'baseline');
    saveDriftBaselineFromRun(baselineRun, baselineDir);
    const currentRun = writeRun(join(root, 'current'), { colors: [RED, BLUE] });

    const highThreshold = compareRunsForDrift(baselineDir, currentRun, {
      threshold: 0.95,
      maxImages: 0,
    });
    expect(highThreshold.report.changedFrames).toBe(0);
    expect(highThreshold.report.drifted).toBe(false);

    const allChanged = compareRunsForDrift(baselineDir, currentRun, {
      threshold: 0.1,
      maxChangedFrames: 6,
      maxImages: 0,
    });
    expect(allChanged.report.changedFrames).toBe(6);
    expect(allChanged.report.drifted).toBe(false);
    expect(allChanged.report.issues).toEqual([]);

    const tooMany = compareRunsForDrift(baselineDir, currentRun, {
      threshold: 0.1,
      maxChangedFrames: 5,
      maxImages: 0,
    });
    expect(tooMany.report.drifted).toBe(true);
  });

  it('flags structural changes even when every frame matches', () => {
    const root = tempDir();
    const baselineRun = writeRun(join(root, 'base-src'), { colors: [RED, GREEN] });
    const baselineDir = join(root, 'baseline');
    saveDriftBaselineFromRun(baselineRun, baselineDir);
    const currentRun = writeRun(join(root, 'current'), {
      colors: [RED, GREEN],
      timeline: {
        events: [
          { type: 'navigate', tMs: 0, url: 'http://localhost:3000' },
          {
            type: 'click',
            tMs: 100,
            x: 10,
            y: 10,
            box: null,
            label: 'Unexpected action',
          },
        ],
      },
    });
    const comparison = compareRunsForDrift(baselineDir, currentRun, { maxImages: 0 });
    expect(comparison.report.changedFrames).toBe(0);
    expect(comparison.report.drifted).toBe(true);
    expect(comparison.report.issues.join('\n')).toMatch(/Timeline actions changed/);
  });

  it('runDriftCheck writes a report and images together', () => {
    const root = tempDir();
    const baselineRun = writeRun(join(root, 'base-src'), { colors: [RED, GREEN] });
    const baselineDir = join(root, 'baseline');
    saveDriftBaselineFromRun(baselineRun, baselineDir);
    const currentRun = writeRun(join(root, 'current'), { colors: [RED, BLUE] });
    const result = runDriftCheck(baselineDir, currentRun, {
      reportDir: join(root, 'report'),
      maxImages: 1,
      samples: 4,
    });
    expect(result.report.framesCompared).toBe(4);
    expect(result.report.drifted).toBe(true);
    expect(result.images).toHaveLength(1);
    expect(existsSync(result.reportPath)).toBe(true);
  });

  it('reports a clear error when FFmpeg is missing', () => {
    const root = tempDir();
    const baselineRun = writeRun(join(root, 'base-src'));
    const baselineDir = join(root, 'baseline');
    saveDriftBaselineFromRun(baselineRun, baselineDir);
    const currentRun = writeRun(join(root, 'current'));
    expect(() =>
      compareRunsForDrift(baselineDir, currentRun, {
        ffmpegPath: join(root, 'definitely-missing-ffmpeg'),
      }),
    ).toThrow(/FFmpeg is required for visual drift comparison/);
  });
});
