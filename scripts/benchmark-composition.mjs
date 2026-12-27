/**
 * Composition benchmark: export one fixed workload repeatedly and record wall
 * time, composition statistics and the Node process RSS.
 *
 * Usage:
 *   node scripts/benchmark-composition.mjs [options]
 *
 * Options:
 *   --workers 1,2,3,4   Worker counts to compare (default `1`; use `auto` for
 *                       the default policy). Each value is a separate variant.
 *   --repeats 3         Timed exports per variant (default 3).
 *   --size 1920x1080    Output stage for the generated workload (default
 *                       1920x1080). Ignored with --run, which uses the stored
 *                       presentation.
 *   --quality draft|balanced|high   Encoder effort for every export (default
 *                       balanced).
 *   --run <dir>         Benchmark an existing run directory instead of the
 *                       generated synthetic workload.
 *   --out <file>        Result JSON (default
 *                       artifacts/velocity/composition-benchmark.json).
 *   --workload-dir <d>  Where the synthetic workload is generated and kept
 *                       (default artifacts/velocity/composition-workload).
 *   --keep              Keep exported videos in the output directory.
 *   --json              Print the result JSON instead of a table.
 *
 * Requires a prior `pnpm build` and FFmpeg on PATH. The synthetic workload is
 * deterministic: 150 source frames at 30 fps over 5 s, camera motion, clicks
 * and every presentation element kind, so runs are comparable. It is a
 * compositor benchmark, not a browser capture benchmark.
 *
 * Measurement boundary: wall time covers the whole `exportRun` call (frame
 * decode, canvas composition, FFmpeg startup and encode). Composition
 * statistics come from the engine and are absent on builds that do not report
 * them. RSS is the Node process (workers included) sampled every 25 ms; the
 * FFmpeg child process is outside that number. Use `scripts/measure-memory.mjs`
 * for whole-process-tree memory of a CLI export.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { arch, cpus, platform as osPlatform, release, totalmem } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const argValue = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] !== undefined ? args[index + 1] : fallback;
};
const flag = (name) => args.includes(name);

const coreEntry = join(root, 'packages', 'core', 'dist', 'index.js');
if (!existsSync(coreEntry)) {
  console.error('Missing packages/core/dist. Run "pnpm build" before the composition benchmark.');
  process.exit(2);
}
if (spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status !== 0) {
  console.error('FFmpeg is not installed or not on PATH.');
  process.exit(2);
}

const repeatCount = Math.max(1, Number(argValue('--repeats', '3')));
const workerValues = argValue('--workers', '1')
  .split(',')
  .map((value) => value.trim())
  .filter(Boolean)
  .map((value) => (value === 'auto' ? 'auto' : Number(value)));
for (const value of workerValues) {
  if (value !== 'auto' && (!Number.isInteger(value) || value < 1)) {
    console.error(`Invalid --workers value "${value}": use positive integers or auto.`);
    process.exit(2);
  }
}
const sizeMatch = /^(\d+)x(\d+)$/i.exec(argValue('--size', '1920x1080'));
if (!sizeMatch) {
  console.error('--size must look like 1920x1080.');
  process.exit(2);
}
const stage = { width: Number(sizeMatch[1]), height: Number(sizeMatch[2]) };
const quality = argValue('--quality', 'balanced');
if (!['draft', 'balanced', 'high'].includes(quality)) {
  console.error('--quality must be draft, balanced or high.');
  process.exit(2);
}
const outFile = resolve(
  argValue('--out', join(root, 'artifacts', 'velocity', 'composition-benchmark.json')),
);
const outputDir = dirname(outFile);
const workloadDir = resolve(
  argValue('--workload-dir', join(root, 'artifacts', 'velocity', 'composition-workload')),
);
const keepOutputs = flag('--keep');
const existingRun = argValue('--run', null);
const generateOnly = flag('--generate-only');

const requireFromCore = createRequire(join(root, 'packages', 'core', 'package.json'));
const { createCanvas } = requireFromCore('@napi-rs/canvas');
const core = await import(pathToFileURL(coreEntry).href);

/**
 * Write the deterministic synthetic run, or reuse an identical one.
 * Parameters are stored beside the run so a changed workload never silently
 * compares against stale frames.
 */
function ensureSyntheticWorkload() {
  const workload = {
    schemaVersion: 1,
    name: 'composition-benchmark',
    stage,
    sourceFrames: 150,
    sourceFps: 30,
    endedAtMs: 5_000,
  };
  const marker = join(workloadDir, 'workload.json');
  if (existsSync(marker)) {
    try {
      if (readFileSync(marker, 'utf8') === JSON.stringify(workload)) return workloadDir;
    } catch {
      // Regenerate below.
    }
  }
  rmSync(workloadDir, { recursive: true, force: true });
  const framesDir = join(workloadDir, 'frames');
  mkdirSync(framesDir, { recursive: true });
  const viewport = { width: 1_920, height: 1_080 };
  const frameTimes = [];
  const frames = [];
  const palette = ['#38bdf8', '#f472b6', '#a78bfa', '#34d399', '#fbbf24'];
  for (let index = 0; index < workload.sourceFrames; index += 1) {
    const tMs = Math.round((index * 1_000) / workload.sourceFps);
    const canvas = createCanvas(viewport.width, viewport.height);
    const context = canvas.getContext('2d');
    context.fillStyle = '#0b1220';
    context.fillRect(0, 0, viewport.width, viewport.height);
    // A scrolling page: the content offset moves with time, so every source
    // frame is a real change a screencast would deliver.
    const scrollY = (index * 9) % 360;
    context.save();
    context.translate(0, -scrollY);
    context.fillStyle = '#111827';
    context.fillRect(0, 0, viewport.width, 96);
    context.fillStyle = '#f8fafc';
    context.font = '700 32px sans-serif';
    context.fillText('Acme analytics workspace', 64, 60);
    context.font = '500 18px sans-serif';
    context.fillStyle = '#94a3b8';
    context.fillText('Overview / Activity / Reports', 980, 58);
    for (let card = 0; card < 12; card += 1) {
      const column = card % 3;
      const row = Math.floor(card / 3);
      const x = 64 + column * 608;
      const y = 140 + row * 250;
      context.fillStyle = card % 4 === 0 ? '#1e293b' : '#162033';
      context.beginPath();
      context.roundRect(x, y, 576, 218, 18);
      context.fill();
      context.fillStyle = palette[card % palette.length];
      context.fillRect(x + 28, y + 28, 64, 64);
      context.fillStyle = '#e2e8f0';
      context.font = '600 24px sans-serif';
      context.fillText(`Metric panel ${card + 1}`, x + 116, y + 52);
      context.fillStyle = '#94a3b8';
      context.font = '400 17px sans-serif';
      context.fillText('Weekly active sessions and conversion', x + 116, y + 82);
      context.fillStyle = 'rgba(148, 163, 184, 0.25)';
      context.fillRect(x + 28, y + 128, 520, 10);
      context.fillStyle = palette[card % palette.length];
      context.fillRect(x + 28, y + 128, 120 + ((index * 7 + card * 31) % 360), 10);
      context.fillStyle = '#cbd5e1';
      context.font = '700 34px sans-serif';
      context.fillText(
        `${(120 + ((index * 3 + card * 17) % 780)).toLocaleString('en-US')}`,
        x + 28,
        y + 186,
      );
    }
    context.restore();
    // A small live indicator changes every frame, like a chart repaint.
    context.fillStyle = palette[index % palette.length];
    context.fillRect(1_760, 32, 96, 32);

    const file = `${String(index + 1).padStart(5, '0')}.jpg`;
    writeFileSync(join(framesDir, file), canvas.toBuffer('image/jpeg', 92));
    frameTimes.push(tMs);
    frames.push({
      file,
      tMs: tMs + 6,
      presentedAtMs: tMs,
      width: viewport.width,
      height: viewport.height,
    });
  }
  writeFileSync(join(workloadDir, 'frames.json'), JSON.stringify(frames));
  const events = [
    { type: 'navigate', tMs: 150, url: 'http://127.0.0.1:4198/landing/' },
    { type: 'scroll', tMs: 500, fromY: 0, toY: 700, durationMs: 900 },
    {
      type: 'click',
      tMs: 1_700,
      x: 520,
      y: 360,
      box: { x: 480, y: 340, width: 180, height: 44 },
      label: 'Open report',
    },
    { type: 'scroll', tMs: 2_200, fromY: 700, toY: 0, durationMs: 900 },
    {
      type: 'click',
      tMs: 3_400,
      x: 1_180,
      y: 640,
      box: { x: 1_100, y: 600, width: 220, height: 60 },
      label: 'Export data',
    },
    { type: 'scroll', tMs: 3_900, fromY: 0, toY: 420, durationMs: 700 },
  ];
  writeFileSync(
    join(workloadDir, 'timeline.json'),
    JSON.stringify({ viewport, endedAtMs: workload.endedAtMs, events }),
  );
  const project = {
    schemaVersion: 1,
    name: 'Composition benchmark',
    target: { url: 'http://127.0.0.1:4198/landing/' },
    presentation: {
      width: stage.width,
      height: stage.height,
      fps: 30,
      theme: 'dark',
      motion: 'smooth',
      stage: { background: 'grid' },
      cursor: 'arrow',
      elements: [
        {
          id: 'title',
          kind: 'title',
          text: 'Acme analytics: a guided product walkthrough',
          subtitle: 'From overview to export in one minute',
          fromMs: 0,
          durationMs: 900,
        },
        {
          id: 'chapter-one',
          kind: 'chapter',
          text: 'Live overview',
          fromMs: 700,
          durationMs: 1_500,
        },
        {
          id: 'caption-one',
          kind: 'caption',
          text: 'Every panel updates as the workspace syncs',
          fromMs: 1_100,
          durationMs: 1_600,
        },
        {
          id: 'lower-one',
          kind: 'lower-third',
          text: 'Weekly active sessions',
          subtitle: 'Tracked per workspace, refreshed every minute',
          fromMs: 1_800,
          durationMs: 1_800,
        },
        {
          id: 'callout-one',
          kind: 'callout',
          text: 'Open the full report from here',
          region: { x: 400, y: 300, width: 240, height: 80 },
          fromMs: 1_650,
          durationMs: 800,
        },
        {
          id: 'highlight-one',
          kind: 'highlight',
          text: 'Export',
          region: { x: 1_000, y: 560, width: 360, height: 140 },
          fromMs: 3_200,
          durationMs: 700,
        },
        {
          id: 'step-two',
          kind: 'step',
          index: 2,
          text: 'Export the report',
          fromMs: 3_300,
          durationMs: 1_200,
        },
        {
          id: 'end-card',
          kind: 'end',
          text: 'Thanks for watching',
          subtitle: 'Acme analytics',
          anchor: 'end',
          durationMs: 700,
        },
      ],
      brand: {
        name: 'Acme',
        accent: '#38bdf8',
        font: 'system',
        logo: { text: 'acme.dev', position: 'top-right' },
      },
    },
    steps: [
      { id: 'step-001', action: 'navigate', url: 'http://127.0.0.1:4198/landing/' },
      { id: 'step-002', action: 'click', target: { strategy: 'text', text: 'Open report' } },
    ],
  };
  writeFileSync(join(workloadDir, 'demo.journey.json'), JSON.stringify(project, null, 2));
  writeFileSync(
    join(workloadDir, 'run.json'),
    JSON.stringify({
      schemaVersion: 1,
      id: workload.name,
      createdAt: '2026-12-26T00:00:00.000Z',
      status: 'captured',
      project: 'demo.journey.json',
      video: null,
      durationMs: null,
      frames: frames.length,
      viewport,
    }),
  );
  writeFileSync(marker, JSON.stringify(workload));
  return workloadDir;
}

function sha256File(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

const median = (values) => {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};
/** Sample standard deviation; null when fewer than two samples. */
const stddev = (values) => {
  if (values.length < 2) return null;
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  const variance =
    values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (values.length - 1);
  return Math.sqrt(variance);
};
const round = (value, digits = 1) =>
  value === null ? null : Math.round(value * 10 ** digits) / 10 ** digits;
const roundStats = (value) => {
  const rounded = {};
  for (const [key, entry] of Object.entries(value))
    rounded[key] = typeof entry === 'number' ? round(entry, 2) : entry;
  return rounded;
};

if (generateOnly) {
  ensureSyntheticWorkload();
  process.exit(0);
}
let runDir = existingRun ? resolve(existingRun) : resolve(workloadDir);
if (!existingRun) {
  // Generate the synthetic workload in a child process: its temporary
  // canvases would otherwise inflate this process's sampled RSS.
  const generated = spawnSync(
    process.execPath,
    [
      fileURLToPath(import.meta.url),
      '--generate-only',
      '--workload-dir',
      workloadDir,
      '--size',
      `${stage.width}x${stage.height}`,
    ],
    { stdio: 'inherit' },
  );
  if (generated.status !== 0) process.exit(generated.status ?? 2);
}
if (!existsSync(join(runDir, 'timeline.json')) || !existsSync(join(runDir, 'frames.json'))) {
  console.error(`"${runDir}" is not a Journey run (missing timeline.json or frames.json).`);
  process.exit(2);
}
mkdirSync(outputDir, { recursive: true });

const results = [];
const hashes = new Map();
for (const workers of workerValues) {
  const label = String(workers);
  const runs = [];
  for (let repeat = 0; repeat < repeatCount; repeat += 1) {
    const outputPath = join(outputDir, `export-w${label}-r${repeat + 1}.mp4`);
    let peakRssBytes = 0;
    const sample = () => {
      peakRssBytes = Math.max(peakRssBytes, process.memoryUsage().rss);
    };
    sample();
    const sampler = setInterval(sample, 25);
    let stats = null;
    const started = performance.now();
    try {
      await core.exportRun(runDir, {
        cache: false,
        outputPath,
        workers,
        quality,
        onStats: (value) => {
          stats = value;
        },
      });
    } finally {
      clearInterval(sampler);
    }
    const wallMs = performance.now() - started;
    sample();
    const bytes = statSync(outputPath).size;
    const sha256 = sha256File(outputPath);
    const key = `${label}:${repeat}`;
    hashes.set(key, sha256);
    if (!keepOutputs) rmSync(outputPath, { force: true });
    runs.push({
      repeat: repeat + 1,
      wallMs: round(wallMs),
      peakRssMB: round(peakRssBytes / (1024 * 1024)),
      outputBytes: bytes,
      outputSha256: sha256,
      stats: stats ? roundStats(stats) : null,
    });
    console.log(
      `workers=${label} run ${repeat + 1}/${repeatCount}: ${Math.round(wallMs)} ms, peak Node RSS ${Math.round(peakRssBytes / (1024 * 1024))} MB` +
        (stats ? `, rendered ${stats.framesRendered}, reused ${stats.framesReused}` : ''),
    );
  }
  const walls = runs.map((run) => run.wallMs);
  const statsValues = (field) =>
    runs.map((run) => run.stats?.[field]).filter((value) => typeof value === 'number');
  results.push({
    workers,
    runs,
    medianWallMs: round(median(walls)),
    stdevWallMs: round(stddev(walls)),
    minWallMs: round(Math.min(...walls)),
    maxWallMs: round(Math.max(...walls)),
    medianPeakRssMB: round(median(runs.map((run) => run.peakRssMB))),
    medianStats: runs.some((run) => run.stats)
      ? {
          framesRendered: round(median(statsValues('framesRendered')), 1),
          framesReused: round(median(statsValues('framesReused')), 1),
          decodeMs: round(median(statsValues('decodeMs')), 1),
          drawMs: round(median(statsValues('drawMs')), 1),
          renderMs: round(median(statsValues('renderMs')), 1),
          writeMs: round(median(statsValues('writeMs')), 1),
          workers: round(median(statsValues('workers')), 1),
        }
      : null,
    identicalOutputs: new Set(runs.map((run) => run.outputSha256)).size === 1,
  });
}

// Compare every variant against the first run of the first variant: identical
// bytes mean identical frames on the same FFmpeg build and arguments.
const baselineSha = hashes.get(`${String(workerValues[0])}:0`);
for (const result of results) {
  result.matchesBaselineOutput = result.runs.every((run) => run.outputSha256 === baselineSha);
}

const report = {
  schemaVersion: 1,
  date: new Date().toISOString(),
  host: {
    platform: osPlatform(),
    release: release(),
    arch: arch(),
    node: process.version,
    cpuModel: cpus()[0]?.model ?? 'unknown',
    cpuCount: cpus().length,
    totalMemMB: Math.round(totalmem() / (1024 * 1024)),
    ffmpeg: spawnSync('ffmpeg', ['-version'], { encoding: 'utf8' }).stdout.split(/\r?\n/)[0] ?? '',
  },
  workload: { runDir, generated: !existingRun, stage: existingRun ? null : stage, quality },
  repeats: repeatCount,
  measurement:
    'Wall time covers exportRun (decode, composition, FFmpeg encode). RSS is the Node process with worker threads, sampled every 25 ms; the FFmpeg child process is excluded.',
  variants: results,
};

mkdirSync(dirname(outFile), { recursive: true });
writeFileSync(outFile, `${JSON.stringify(report, null, 2)}\n`);

if (flag('--json')) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log(
    '\nworkers  median ms  stdev ms  min ms  max ms  peak RSS MB  rendered  reused  identical',
  );
  for (const result of results) {
    console.log(
      [
        String(result.workers).padEnd(7),
        String(result.medianWallMs).padStart(9),
        String(result.stdevWallMs ?? '-').padStart(8),
        String(result.minWallMs).padStart(7),
        String(result.maxWallMs).padStart(6),
        String(result.medianPeakRssMB).padStart(12),
        String(result.medianStats?.framesRendered ?? '-').padStart(9),
        String(result.medianStats?.framesReused ?? '-').padStart(7),
        String(result.matchesBaselineOutput).padStart(10),
      ].join('  '),
    );
  }
  console.log(`\nResult written to ${outFile}`);
}
