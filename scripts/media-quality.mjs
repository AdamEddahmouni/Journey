/**
 * Objective media-quality measurements for an exported Journey run.
 *
 * Usage:
 *   node scripts/media-quality.mjs <run dir> [--video <file>] [--json <file>]
 *                                  [--no-camera] [--compare <baseline.json>]
 *
 * Camera metrics come from the real engine plan (the built packages, so the
 * compositor's own math is measured, not a copy): maximum zoom, hard camera
 * cuts, target clipping at interaction time and reading holds. Video metrics
 * come from the exported file: near-uniform (blank) frames and frame-to-frame
 * change as a proxy for visual instability.
 *
 * Run `pnpm build` first: this imports packages/core/dist.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { qualityMotionProfile } from './lib/quality-profile.mjs';

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const index = args.indexOf(name);
  return index === -1 ? fallback : args[index + 1];
};
const flag = (name) => args.includes(name);
// Options that take a value, so a flag before the run directory does not
// swallow it and an option value is never mistaken for the run.
const VALUE_OPTIONS = new Set(['--video', '--json', '--compare']);
const positional = [];
for (let index = 0; index < args.length; index += 1) {
  if (VALUE_OPTIONS.has(args[index])) {
    index += 1;
    continue;
  }
  if (args[index].startsWith('--')) continue;
  positional.push(args[index]);
}
const runArg = positional[0];
if (!runArg) {
  console.error('Usage: node scripts/media-quality.mjs <run dir> [--video <file>] [--json <file>]');
  process.exit(2);
}

const root = process.cwd();
const runDir = resolve(runArg);
const timelineFile = join(runDir, 'timeline.json');
const projectFile = join(runDir, 'demo.journey.json');
if (!existsSync(timelineFile)) {
  console.error(`No timeline.json in ${runDir}`);
  process.exit(2);
}
const timeline = JSON.parse(readFileSync(timelineFile, 'utf8'));
const project = existsSync(projectFile) ? JSON.parse(readFileSync(projectFile, 'utf8')) : null;
const viewport = timeline.viewport ?? { width: 1_920, height: 1_080 };
const fps = project?.presentation?.fps ?? 30;
const frameMs = 1_000 / fps;

const round = (value, digits = 2) => Math.round(value * 10 ** digits) / 10 ** digits;

// ---------------------------------------------------------------------------
// Camera metrics: the compositor's own plan for this timeline.
// ---------------------------------------------------------------------------
let camera = null;
const coreEntry = join(root, 'packages', 'core', 'dist', 'index.js');
if (!flag('--no-camera') && existsSync(coreEntry)) {
  const core = await import(pathToFileURL(coreEntry).href);
  const profile = qualityMotionProfile(core.motionProfileForMode, project?.presentation);
  const planned = core.applyKeyframeMotion(
    timeline.events,
    core.planCamera(timeline.events, viewport, profile),
    core.planCursor(timeline.events, viewport, profile),
    viewport,
    profile,
  );
  const lastEventAt = timeline.events.reduce((latest, event) => Math.max(latest, event.tMs), 0);
  // The content ends with the recorded timeline; the extra second only exists
  // so sampling covers the tail and must not count as reading time.
  const contentEndMs = Math.max(timeline.endedAtMs ?? 0, lastEventAt);
  const durationMs = contentEndMs + 1_000;
  const samples = [];
  for (let at = 0; at <= durationMs; at += frameMs) {
    samples.push({ at, ...core.cameraAt(planned.camera, at) });
  }
  const maxZoom = Math.max(...samples.map((sample) => sample.zoom));
  const cuts = [];
  for (let index = 1; index < samples.length; index += 1) {
    const previous = samples[index - 1];
    const current = samples[index];
    const centre = Math.hypot(current.cx - previous.cx, current.cy - previous.cy);
    const centreShare = centre / Math.max(viewport.width, viewport.height);
    const zoomDelta = Math.abs(current.zoom - previous.zoom);
    // A discontinuity, not a fast move: the eased transitions peak well below
    // these (a 520 ms pan across half the page stays under 4% per frame).
    if (centreShare > 0.08 || zoomDelta > 0.15) {
      cuts.push({
        atMs: round(current.at, 0),
        centreShare: round(centreShare, 3),
        zoomDelta: round(zoomDelta, 3),
      });
    }
  }
  const clipped = [];
  for (const event of timeline.events) {
    if (!event.box) continue;
    const state = core.cameraAt(planned.camera, event.tMs);
    const halfWidth = viewport.width / (2 * state.zoom);
    const halfHeight = viewport.height / (2 * state.zoom);
    const margin = 8;
    const outside =
      event.box.x < state.cx - halfWidth + margin ||
      event.box.y < state.cy - halfHeight + margin ||
      event.box.x + event.box.width > state.cx + halfWidth - margin ||
      event.box.y + event.box.height > state.cy + halfHeight - margin;
    if (outside) {
      clipped.push({ atMs: round(event.tMs, 0), label: event.label ?? event.type });
    }
  }
  const readings = [];
  for (const event of timeline.events) {
    if (!event.label) continue;
    const nextMove = planned.camera.find(
      (keyframe) =>
        keyframe.atMs > event.tMs &&
        (Math.abs(keyframe.zoom - core.cameraAt(planned.camera, event.tMs).zoom) > 0.01 ||
          Math.hypot(
            keyframe.cx - core.cameraAt(planned.camera, event.tMs).cx,
            keyframe.cy - core.cameraAt(planned.camera, event.tMs).cy,
          ) > 8),
    );
    const hold = (nextMove ? nextMove.atMs : contentEndMs) - event.tMs;
    const words = event.label.split(/\s+/).filter(Boolean).length;
    // A person reads about four words a second, plus a moment to notice.
    const needed = Math.min(3_000, 250 + words * 250);
    if (hold < needed)
      readings.push({
        atMs: round(event.tMs, 0),
        label: event.label,
        holdMs: round(hold, 0),
        neededMs: needed,
      });
  }
  camera = {
    keyframes: planned.camera.length,
    durationMs: round(durationMs, 0),
    maxZoom: round(maxZoom, 3),
    zoomedShare: round(
      samples.filter((sample) => sample.zoom > 1.01).length / Math.max(1, samples.length),
      3,
    ),
    hardCuts: cuts,
    clippedTargets: clipped,
    shortReads: readings,
  };
} else if (!existsSync(coreEntry)) {
  console.warn('packages/core/dist is missing: run `pnpm build` for camera metrics.');
}

// ---------------------------------------------------------------------------
// Video metrics: the exported file, decoded small and analysed in Node.
// ---------------------------------------------------------------------------
const video = resolve(option('--video', join(runDir, 'demo.mp4')));
let videoMetrics = null;
if (existsSync(video)) {
  const width = 96;
  const height = 54;
  const decoded = spawnSync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-i',
      video,
      '-vf',
      `scale=${width}:${height},format=gray`,
      '-f',
      'rawvideo',
      '-',
    ],
    { maxBuffer: 256 * 1024 * 1024 },
  );
  const data = decoded.stdout ?? Buffer.alloc(0);
  if (decoded.error || decoded.status !== 0 || data.length === 0) {
    // An empty decode must not read as a perfect, motionless video.
    console.warn(
      `Could not decode ${video} (${decoded.error?.message ?? decoded.stderr?.toString().trim().slice(-300) ?? 'no output'}); video metrics skipped.`,
    );
  } else {
    videoMetrics = analyseFrames(data, width * height, frameMs, video);
  }
} else {
  console.warn(`No video at ${video}; video metrics skipped.`);
}

/**
 * Frame-level metrics from a small grey decode: near-uniform frames (nothing
 * readable on screen) and the frame-to-frame mean difference, whose spikes are
 * a proxy for visual discontinuity.
 */
function analyseFrames(data, frameBytes, frameMs, file) {
  const count = Math.floor(data.length / frameBytes);
  const diffs = [];
  let blankFrames = 0;
  const blankIntervals = [];
  let openBlank = null;
  for (let frame = 0; frame < count; frame += 1) {
    const offset = frame * frameBytes;
    let min = 255;
    let max = 0;
    for (let index = offset; index < offset + frameBytes; index += 1) {
      const value = data[index];
      if (value < min) min = value;
      if (value > max) max = value;
    }
    // Near-uniform: nothing readable is on screen.
    const blank = max - min < 8;
    if (blank) {
      blankFrames += 1;
      if (openBlank === null) openBlank = frame;
    } else if (openBlank !== null) {
      blankIntervals.push({
        fromMs: round(openBlank * frameMs, 0),
        toMs: round(frame * frameMs, 0),
      });
      openBlank = null;
    }
    if (frame > 0) {
      let sum = 0;
      for (let index = 0; index < frameBytes; index += 1) {
        sum += Math.abs(data[offset + index] - data[offset - frameBytes + index]);
      }
      diffs.push({ atMs: round(frame * frameMs, 0), value: round(sum / frameBytes, 2) });
    }
  }
  if (openBlank !== null) {
    blankIntervals.push({ fromMs: round(openBlank * frameMs, 0), toMs: round(count * frameMs, 0) });
  }
  const values = diffs.map((entry) => entry.value).sort((a, b) => a - b);
  const p95 = values[Math.max(0, Math.ceil(values.length * 0.95) - 1)] ?? 0;
  const spikes = diffs.filter((entry) => entry.value > 45);
  return {
    file,
    frames: count,
    durationMs: round(count * frameMs, 0),
    blankFrames,
    blankShare: round(blankFrames / Math.max(1, count), 3),
    blankIntervals: blankIntervals.slice(0, 20),
    frameDiff: {
      mean: round(values.reduce((sum, value) => sum + value, 0) / Math.max(1, values.length), 2),
      p95: round(p95, 2),
      max: round(values[values.length - 1] ?? 0, 2),
      spikes: spikes.length,
      spikeTimesMs: spikes.slice(0, 20).map((entry) => entry.atMs),
    },
  };
}

const report = {
  createdAt: new Date().toISOString(),
  run: runDir,
  fps,
  viewport,
  camera,
  video: videoMetrics,
};
const jsonFile = option('--json', null);
if (jsonFile) {
  writeFileSync(jsonFile, `${JSON.stringify(report, null, 2)}\n`);
}

// ---------------------------------------------------------------------------
// Output: a readable summary, then an optional comparison with a baseline.
// ---------------------------------------------------------------------------
console.log(`run:   ${runDir}`);
if (camera) {
  console.log(`\ncamera (current engine plan)`);
  console.log(`  keyframes            ${camera.keyframes}`);
  console.log(`  max zoom             ${camera.maxZoom}`);
  console.log(`  time zoomed in       ${(camera.zoomedShare * 100).toFixed(1)}%`);
  console.log(`  hard cuts            ${camera.hardCuts.length}`);
  for (const cut of camera.hardCuts.slice(0, 5)) {
    console.log(
      `    ${cut.atMs}ms  centre ${(cut.centreShare * 100).toFixed(1)}%  zoom ${cut.zoomDelta}`,
    );
  }
  console.log(`  clipped targets      ${camera.clippedTargets.length}`);
  for (const target of camera.clippedTargets.slice(0, 5)) {
    console.log(`    ${target.atMs}ms  ${target.label}`);
  }
  console.log(`  short reading holds  ${camera.shortReads.length}`);
  for (const read of camera.shortReads.slice(0, 5)) {
    console.log(`    ${read.atMs}ms  "${read.label}"  hold ${read.holdMs}ms < ${read.neededMs}ms`);
  }
}
if (videoMetrics) {
  console.log(`\nvideo: ${videoMetrics.file}`);
  console.log(`  frames               ${videoMetrics.frames} (${videoMetrics.durationMs}ms)`);
  console.log(
    `  blank frames         ${videoMetrics.blankFrames} (${(videoMetrics.blankShare * 100).toFixed(1)}%)`,
  );
  console.log(
    `  frame diff mean/p95  ${videoMetrics.frameDiff.mean}/${videoMetrics.frameDiff.p95}`,
  );
  console.log(`  frame diff max       ${videoMetrics.frameDiff.max}`);
  console.log(`  change spikes        ${videoMetrics.frameDiff.spikes}`);
}

const baselineFile = option('--compare', null);
if (baselineFile) {
  const baseline = JSON.parse(readFileSync(baselineFile, 'utf8'));
  const rows = [];
  const metric = (source, path) =>
    path.split('.').reduce((value, key) => (value == null ? value : value[key]), source);
  for (const [label, path, direction] of [
    ['blank frame share', 'video.blankShare', 'lower'],
    ['frame diff mean', 'video.frameDiff.mean', 'lower'],
    ['frame diff p95', 'video.frameDiff.p95', 'lower'],
    ['frame diff max', 'video.frameDiff.max', 'lower'],
    ['change spikes', 'video.frameDiff.spikes', 'lower'],
    ['hard camera cuts', 'camera.hardCuts.length', 'lower'],
    ['clipped targets', 'camera.clippedTargets.length', 'lower'],
    ['short reading holds', 'camera.shortReads.length', 'lower'],
  ]) {
    const before = metric(baseline, path);
    const after = metric(report, path);
    if (typeof before !== 'number' || typeof after !== 'number') continue;
    const delta = after - before;
    const better = direction === 'lower' ? delta <= 0 : delta >= 0;
    rows.push({ label, before, after, delta, better });
  }
  console.log(`\ncompare: ${baselineFile} -> this run`);
  for (const row of rows) {
    console.log(
      `  ${row.better ? ' ' : '!'} ${row.label.padEnd(20)} ${String(row.before).padStart(8)} -> ${String(row.after).padStart(8)}  (${row.delta >= 0 ? '+' : ''}${round(row.delta, 2)})`,
    );
  }
}
