/**
 * Capture cadence benchmark: a scripted scroll, measured end to end.
 *
 * Usage: node scripts/benchmark-capture.mjs [outputFile]
 *
 * What it does: serves the landing fixture on loopback, records a fixed
 * project of scroll steps with the built CLI in capture-only mode
 * (`record --no-export`), then reads the run's own artifacts (`run.json`,
 * `frames.json`, `timeline.json`) to measure how well the screencast kept up.
 *
 * Requirement: a prior `pnpm build` (it drives apps/cli/dist/bin.js) and a
 * Chromium install for Playwright, exactly like `pnpm record:e2e`.
 *
 * Metrics, measured only inside the timeline's scroll windows so static
 * holds do not dilute the result:
 * - capturedFps: stored frames per second of animated scroll.
 * - droppedFrames: frames the configured capture rate expected but that
 *   never arrived (`max(0, expected - delivered)`); droppedFrameRatio is the
 *   same shortfall as a fraction.
 * - frame gaps (median, p95, p99, max) and long gaps: delivery stalls inside a
 *   window, relative to the configured frame interval.
 *
 * Budgets are constants below with their rationale; a violation prints every
 * failed budget and exits non-zero. The JSON result is written whether the
 * run passes or fails, so the artifact explains a failure.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const root = process.cwd();
const cli = join(root, 'apps', 'cli', 'dist', 'bin.js');
const port = 4198;
const origin = `http://127.0.0.1:${port}`;
const outputDir = join(root, 'artifacts', 'capture-benchmark');
const runsDir = join(outputDir, 'runs');
const resultFile = process.argv[2] ?? join(outputDir, 'capture-benchmark.json');

if (!existsSync(cli)) {
  console.error(`Missing ${cli}. Run "pnpm build" before the capture benchmark.`);
  process.exit(2);
}

// The recording path captures at DEFAULT_CAPTURE_SETTINGS.fps (capture/index.ts).
const CONFIGURED_FPS = 30;
const FRAME_INTERVAL_MS = 1_000 / CONFIGURED_FPS;
// A gap longer than this many frame intervals is a stall, not jitter.
const LONG_GAP_FACTOR = 1.5;

/**
 * The scripted scroll: alternate between the bottom and the middle of the
 * landing fixture so every step has real distance to animate. Positions are
 * fixed by the fixture, so segment durations are deterministic.
 */
const SCROLL_TARGETS = [
  'Frequently asked questions',
  'Features',
  'Stay in the loop',
  'How teams use Acme',
  'Frequently asked questions',
];

/**
 * Budgets, with the reasoning behind each limit.
 *
 * Baseline (Windows 11, this repository, seven local runs): captured fps
 * 41.8-54.2 during scrolls, p95 frame gap 17-33 ms, worst consecutive frame
 * gap 500 ms, 196-254 frames per run, zero dropped frames against the 30 fps
 * capture setting. The limits below leave roughly 2-3x headroom on every
 * metric because CI runners are slower and noisier than a developer machine.
 * They are meant to catch a real cadence regression (a browser/driver change,
 * disk or CPU starvation, a capture bug), not to distinguish a good run from
 * a great one.
 */
const BUDGETS = {
  // 80% of the configured 30 fps: below this the composed video visibly
  // stutters even though capture still "works".
  minCapturedFps: 24,
  // At most a fifth of the frames the configured cadence expected may be
  // missing; the same floor as minCapturedFps, expressed as the shortfall.
  maxDroppedFrameRatio: 0.2,
  // p95 is the stable shape of delivery: 95% of frames arrive within a third
  // of a second even when one outlier stalls.
  maxP95FrameGapMs: 100,
  // A single stall over 1.5 s is a frozen capture, not scheduling noise; one
  // 1.1 s process freeze was observed outside the scroll windows.
  maxFrameGapMs: 1_500,
  // The workload must actually animate: five scroll steps are scripted, and
  // a suppressed scroll (already visible) would silently shrink the sample.
  minScrollSegments: SCROLL_TARGETS.length,
  // A sanity floor on the sample size behind every ratio above.
  minWindowFrames: 100,
  // The whole capture (navigation + scrolls + holds) stays close to the
  // scripted duration; a much longer one means the browser stalled.
  maxCaptureDurationMs: 20_000,
};

function project(originUrl) {
  return {
    schemaVersion: 1,
    name: 'Capture cadence benchmark',
    target: { url: `${originUrl}/landing/` },
    // Capture runs at the application viewport; the presentation fields only
    // shape a video this benchmark never composes.
    presentation: { width: 1_920, height: 1_080, fps: 30, theme: 'dark', motion: 'smooth' },
    steps: [
      { id: 'step-001', action: 'navigate', url: `${originUrl}/landing/` },
      ...SCROLL_TARGETS.map((name, index) => ({
        id: `step-${String(index + 2).padStart(3, '0')}`,
        action: 'scroll',
        target: { strategy: 'heading', name },
      })),
    ],
  };
}

/** Poll until the fixture server answers, so the recording never races it. */
async function waitForServer(url, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      // Not listening yet.
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 150));
  }
  throw new Error(`Fixture server did not answer on ${url}; is port ${port} already in use?`);
}

function record(projectFile) {
  const started = performance.now();
  const result = spawnSync(
    process.execPath,
    [cli, 'record', projectFile, '--no-export', '--pace', 'normal', '-o', runsDir],
    { encoding: 'utf8' },
  );
  const wallMs = Math.round(performance.now() - started);
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
  if (result.status !== 0) {
    throw new Error(`Recording failed with ${result.status}:\n${output.slice(-2_000)}`);
  }
  // The CLI prints the run directory it created; do not guess it from mtimes.
  const runLine = output.split(/\r?\n/).findLast((line) => line.trim().startsWith('Run:'));
  if (!runLine) throw new Error(`Could not find the run directory in:\n${output.slice(-2_000)}`);
  return { runDir: runLine.trim().slice('Run:'.length).trim(), wallMs };
}

function median(values) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

function percentile(values, fraction) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * fraction) - 1)];
}

const round = (value) => Math.round(value * 100) / 100;

/**
 * Cadence over the scroll windows of a run. A window is one recorded scroll
 * event: [tMs, tMs + durationMs]. Frames are matched by their presentation
 * time (the browser's own timestamp), falling back to arrival time for
 * legacy manifests.
 */
function analyze(runDir) {
  const manifest = JSON.parse(readFileSync(join(runDir, 'run.json'), 'utf8'));
  const frames = JSON.parse(readFileSync(join(runDir, 'frames.json'), 'utf8'));
  const timeline = JSON.parse(readFileSync(join(runDir, 'timeline.json'), 'utf8'));

  const times = frames
    .map((frame) => frame.presentedAtMs ?? frame.tMs)
    .filter((time) => Number.isFinite(time))
    .sort((a, b) => a - b);

  const windows = timeline.events
    .filter((event) => event.type === 'scroll')
    .map((event) => ({
      startMs: event.tMs,
      endMs: event.tMs + event.durationMs,
      fromY: event.fromY,
      toY: event.toY,
    }));

  const gaps = [];
  const segmentStats = [];
  let windowMs = 0;
  let windowFrames = 0;
  for (const window of windows) {
    const inside = times.filter((time) => time >= window.startMs && time <= window.endMs);
    const segmentGaps = [];
    for (let index = 1; index < inside.length; index += 1) {
      segmentGaps.push(inside[index] - inside[index - 1]);
    }
    gaps.push(...segmentGaps);
    const durationMs = window.endMs - window.startMs;
    windowMs += durationMs;
    windowFrames += inside.length;
    segmentStats.push({
      fromY: window.fromY,
      toY: window.toY,
      durationMs,
      frames: inside.length,
      capturedFps: durationMs > 0 ? round((inside.length * 1_000) / durationMs) : 0,
      maxFrameGapMs: segmentGaps.length > 0 ? Math.max(...segmentGaps) : null,
      firstFrameLatencyMs: inside.length > 0 ? inside[0] - window.startMs : null,
    });
  }

  const expectedFrames = windowMs / FRAME_INTERVAL_MS;
  const droppedFrames = Math.max(0, Math.round(expectedFrames - windowFrames));
  const droppedFrameRatio = expectedFrames > 0 ? droppedFrames / expectedFrames : 0;

  return {
    run: {
      id: manifest.id,
      status: manifest.status,
      captureDurationMs: manifest.captureDurationMs ?? null,
      frameCount: manifest.frames,
      framesBytes: manifest.framesBytes ?? null,
      viewport: manifest.viewport,
    },
    scroll: {
      segments: segmentStats.length,
      windowMs: Math.round(windowMs),
      frames: windowFrames,
      capturedFps: windowMs > 0 ? round((windowFrames * 1_000) / windowMs) : 0,
      expectedFramesAtConfiguredFps: round(expectedFrames),
      droppedFrames,
      droppedFrameRatio: round(droppedFrameRatio),
      medianFrameGapMs: round(median(gaps)),
      p95FrameGapMs: round(percentile(gaps, 0.95)),
      p99FrameGapMs: round(percentile(gaps, 0.99)),
      maxFrameGapMs: gaps.length > 0 ? Math.max(...gaps) : 0,
      longGaps: gaps.filter((gap) => gap > LONG_GAP_FACTOR * FRAME_INTERVAL_MS).length,
      segmentDetails: segmentStats,
    },
  };
}

/** Compare the measured run with each budget; every entry says pass or fail. */
function evaluate(analysis) {
  const scroll = analysis.scroll;
  const run = analysis.run;
  const checks = [
    {
      id: 'captured-fps',
      measured: scroll.capturedFps,
      limit: BUDGETS.minCapturedFps,
      rule: 'measured >= limit',
      pass: scroll.capturedFps >= BUDGETS.minCapturedFps,
    },
    {
      id: 'dropped-frame-ratio',
      measured: scroll.droppedFrameRatio,
      limit: BUDGETS.maxDroppedFrameRatio,
      rule: 'measured <= limit',
      pass: scroll.droppedFrameRatio <= BUDGETS.maxDroppedFrameRatio,
    },
    {
      id: 'p95-frame-gap-ms',
      measured: scroll.p95FrameGapMs,
      limit: BUDGETS.maxP95FrameGapMs,
      rule: 'measured <= limit',
      pass: scroll.p95FrameGapMs <= BUDGETS.maxP95FrameGapMs,
    },
    {
      id: 'max-frame-gap-ms',
      measured: scroll.maxFrameGapMs,
      limit: BUDGETS.maxFrameGapMs,
      rule: 'measured <= limit',
      pass: scroll.maxFrameGapMs <= BUDGETS.maxFrameGapMs,
    },
    {
      id: 'scroll-segments',
      measured: scroll.segments,
      limit: BUDGETS.minScrollSegments,
      rule: 'measured >= limit',
      pass: scroll.segments >= BUDGETS.minScrollSegments,
    },
    {
      id: 'window-frames',
      measured: scroll.frames,
      limit: BUDGETS.minWindowFrames,
      rule: 'measured >= limit',
      pass: scroll.frames >= BUDGETS.minWindowFrames,
    },
    {
      id: 'capture-duration-ms',
      measured: run.captureDurationMs,
      limit: BUDGETS.maxCaptureDurationMs,
      rule: 'measured <= limit',
      pass: run.captureDurationMs !== null && run.captureDurationMs <= BUDGETS.maxCaptureDurationMs,
    },
  ];
  return { checks, pass: checks.every((check) => check.pass) };
}

// Keep exactly the latest run: artifacts/ is ignored, but frames are tens of
// megabytes per run and only the newest one is worth keeping.
mkdirSync(outputDir, { recursive: true });
rmSync(runsDir, { recursive: true, force: true });
mkdirSync(runsDir, { recursive: true });

const server = spawn(
  process.execPath,
  [join(root, 'scripts', 'serve-fixtures.mjs'), 'tests/fixtures', String(port)],
  { stdio: 'ignore' },
);

let exitCode = 0;
try {
  await waitForServer(`${origin}/landing/`);

  const projectFile = join(outputDir, 'workload.journey.json');
  writeFileSync(projectFile, `${JSON.stringify(project(origin), null, 2)}\n`);

  const { runDir, wallMs } = record(projectFile);
  const analysis = analyze(runDir);
  const { checks, pass } = evaluate(analysis);

  const result = {
    schemaVersion: 1,
    date: new Date().toISOString(),
    platform: process.platform,
    arch: process.arch,
    node: process.version,
    workload: {
      fixture: 'tests/fixtures/landing/',
      scrollTargets: SCROLL_TARGETS,
      pace: 'normal',
      configuredFps: CONFIGURED_FPS,
    },
    commandWallMs: wallMs,
    ...analysis,
    budgets: { limits: BUDGETS, checks },
    pass,
  };
  mkdirSync(dirname(resultFile), { recursive: true });
  writeFileSync(resultFile, `${JSON.stringify(result, null, 2)}\n`);

  console.log(
    `captured fps ${analysis.scroll.capturedFps} over ${analysis.scroll.segments} scroll segments ` +
      `(${analysis.scroll.frames} frames in ${analysis.scroll.windowMs} ms), ` +
      `dropped ${analysis.scroll.droppedFrames}, max gap ${analysis.scroll.maxFrameGapMs} ms`,
  );
  for (const check of checks) {
    console.log(
      `${check.pass ? 'pass' : 'FAIL'}  ${check.id}: ${check.measured} (${check.rule.replace('limit', String(check.limit))})`,
    );
  }
  console.log(`Wrote ${resultFile}`);

  if (!pass) {
    console.error('Capture cadence budget exceeded.');
    exitCode = 1;
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  exitCode = 1;
} finally {
  server.kill();
}

process.exit(exitCode);
