/**
 * Replay-fidelity measurement (issue #48).
 *
 * Usage: node scripts/replay-fidelity.mjs <runDir> [--samples 8] [--json <file>] [--video <file>]
 *
 * For sampled output timestamps it re-derives the exact camera the compositor
 * used, crops the exported video and the original captured frame to the same
 * visible source region, and compares them (PSNR and SSIM). The result is the
 * measured bound behind "replay is not pixel-identical": overlays and lossy
 * encoding lower it, but a regression in framing or frame selection shows up
 * as a large drop.
 *
 * The run must have a demo.journey.json, timeline.json, frames.json and an
 * exported video; all are ordinary local artifacts.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { qualityMotionProfile } from './lib/quality-profile.mjs';

const root = process.cwd();
const core = (module) => pathToFileURL(join(root, 'packages', 'core', 'dist', module)).href;
const { applicationFrames, orderFramesForComposition, sourceFrameAt } = await import(
  core('capture/frames.js')
);
const { stageLayout } = await import(core('capture/layout.js'));
const { applyKeyframeMotion, cameraAt, motionProfileForMode, planCamera, planCursor } =
  await import(core('motion/index.js'));
const { projectSchema } = await import(
  pathToFileURL(join(root, 'packages', 'protocol', 'dist', 'index.js')).href
);

const args = process.argv.slice(2);
const runDir = resolve(args.find((arg) => !arg.startsWith('--')) ?? '');
const option = (name, fallback) => {
  const index = args.indexOf(name);
  return index === -1 ? fallback : args[index + 1];
};
const samples = Math.max(2, Number(option('--samples', '8')));
const jsonFile = option('--json', join(runDir, 'replay-fidelity.json'));

if (!existsSync(join(runDir, 'timeline.json'))) {
  console.error(`Not a Journey run: ${runDir}`);
  process.exit(2);
}

const readJson = (file) => JSON.parse(readFileSync(join(runDir, file), 'utf8'));
const project = projectSchema.parse(readJson('demo.journey.json'));
const timeline = readJson('timeline.json');
const frames = readJson('frames.json');
const manifest = existsSync(join(runDir, 'run.json')) ? readJson('run.json') : {};
// A re-export may live outside the run directory; measure that file without
// touching the run's own recorded video.
const video = resolve(option('--video', join(runDir, manifest.video ?? 'demo.mp4')));
if (!existsSync(video)) {
  console.error(`No exported video in ${runDir}`);
  process.exit(2);
}

const viewport = timeline.viewport;
const stage = { width: project.presentation.width, height: project.presentation.height };
const fps = project.presentation.fps;
const layout = stageLayout(stage, viewport);
const profile = qualityMotionProfile(motionProfileForMode, project.presentation);
const cameraKeyframes = applyKeyframeMotion(
  timeline.events,
  planCamera(timeline.events, viewport, profile),
  planCursor(timeline.events, viewport, profile),
  viewport,
  profile,
).camera;
const ordered = applicationFrames(orderFramesForComposition(frames), timeline);
const totalMs = Math.max(1, timeline.endedAtMs);

/** One frame of a file as rgb24 at an exact output size, or null. */
function decodeFrame({ file, filter, width, height }) {
  const result = spawnSync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-i',
      file,
      '-vf',
      `${filter},scale=${width}:${height}:flags=bicubic`,
      '-frames:v',
      '1',
      '-fps_mode',
      'passthrough',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgb24',
      '-',
    ],
    { maxBuffer: width * height * 3 + 1024 },
  );
  if (result.status !== 0 || result.stdout.length < width * height * 3) return null;
  return result.stdout;
}

function psnr(a, b) {
  let sum = 0;
  for (let index = 0; index < a.length; index += 1) {
    const delta = a[index] - b[index];
    sum += delta * delta;
  }
  const mse = sum / a.length;
  return mse === 0 ? Infinity : 10 * Math.log10((255 * 255) / mse);
}

/** Mean SSIM over 8x8 grayscale windows (standard constants). */
function ssim(a, b, width, height) {
  const gray = (buffer) => {
    const values = new Float64Array(width * height);
    for (let pixel = 0; pixel < width * height; pixel += 1) {
      values[pixel] =
        0.2126 * buffer[pixel * 3] +
        0.7152 * buffer[pixel * 3 + 1] +
        0.0722 * buffer[pixel * 3 + 2];
    }
    return values;
  };
  const x = gray(a);
  const y = gray(b);
  const window = 8;
  const c1 = (0.01 * 255) ** 2;
  const c2 = (0.03 * 255) ** 2;
  let total = 0;
  let count = 0;
  for (let top = 0; top + window <= height; top += window) {
    for (let left = 0; left + window <= width; left += window) {
      let mx = 0;
      let my = 0;
      for (let row = 0; row < window; row += 1) {
        for (let column = 0; column < window; column += 1) {
          const index = (top + row) * width + left + column;
          mx += x[index];
          my += y[index];
        }
      }
      mx /= window * window;
      my /= window * window;
      let vx = 0;
      let vy = 0;
      let covariance = 0;
      for (let row = 0; row < window; row += 1) {
        for (let column = 0; column < window; column += 1) {
          const index = (top + row) * width + left + column;
          const dx = x[index] - mx;
          const dy = y[index] - my;
          vx += dx * dx;
          vy += dy * dy;
          covariance += dx * dy;
        }
      }
      vx /= window * window - 1;
      vy /= window * window - 1;
      covariance /= window * window - 1;
      total +=
        ((2 * mx * my + c1) * (2 * covariance + c2)) / ((mx * mx + my * my + c1) * (vx + vy + c2));
      count += 1;
    }
  }
  return count === 0 ? 0 : total / count;
}

const results = [];
for (let sample = 0; sample < samples; sample += 1) {
  const t = Math.round(((sample + 0.5) / samples) * totalMs);
  const index = Math.round((t / 1_000) * fps);
  const source = sourceFrameAt(ordered, t);
  if (!source) continue;
  const camera = cameraAt(cameraKeyframes, t);
  const halfWidth = viewport.width / (2 * camera.zoom);
  const halfHeight = viewport.height / (2 * camera.zoom);
  const cx = Math.min(viewport.width - halfWidth, Math.max(halfWidth, camera.cx));
  const cy = Math.min(viewport.height - halfHeight, Math.max(halfHeight, camera.cy));
  const sourceRegion = {
    x: cx - halfWidth,
    y: cy - halfHeight,
    width: 2 * halfWidth,
    height: 2 * halfHeight,
  };

  // Compare an inset of the page so the rounded border and its shadow do not
  // dominate the score; the same inset maps back to the source region.
  const inset = 0.05;
  const pageCrop = {
    x: layout.page.x + layout.page.width * inset,
    y: layout.page.y + layout.page.height * inset,
    width: layout.page.width * (1 - 2 * inset),
    height: layout.page.height * (1 - 2 * inset),
  };
  const sourceCrop = {
    x: sourceRegion.x + sourceRegion.width * inset,
    y: sourceRegion.y + sourceRegion.height * inset,
    width: sourceRegion.width * (1 - 2 * inset),
    height: sourceRegion.height * (1 - 2 * inset),
  };
  // Compare at stage resolution: the video is what the viewer sees, so the
  // captured frame is brought down to the page's pixel size instead of
  // upscaling the video. This removes the resampling mismatch between them.
  const width = Math.max(2, Math.round(pageCrop.width / 2) * 2);
  const height = Math.max(2, Math.round(pageCrop.height / 2) * 2);

  const capturedFile = join(runDir, 'frames', source.file);
  const captured = decodeFrame({
    file: capturedFile,
    filter: [
      `scale=${viewport.width}:${viewport.height}:flags=bicubic`,
      `crop=${Math.round(sourceCrop.width)}:${Math.round(sourceCrop.height)}:${Math.round(sourceCrop.x)}:${Math.round(sourceCrop.y)}`,
    ].join(','),
    width,
    height,
  });
  const exportedAt = (frame) =>
    decodeFrame({
      file: video,
      filter: [
        `select=eq(n\\,${frame})`,
        `crop=${Math.round(pageCrop.width)}:${Math.round(pageCrop.height)}:${Math.round(pageCrop.x)}:${Math.round(pageCrop.y)}`,
      ].join(','),
      width,
      height,
    });
  const exported = exportedAt(index);
  // Alignment evidence: the chosen frame must be the best of its neighbours,
  // otherwise the comparison is measuring a timing offset, not fidelity.
  const neighbourPsnr = {};
  for (const offset of [-1, 1]) {
    const neighbour = exportedAt(Math.max(0, index + offset));
    neighbourPsnr[offset < 0 ? 'previous' : 'next'] =
      captured && neighbour ? Math.round(psnr(captured, neighbour) * 100) / 100 : null;
  }
  if (!captured || !exported) {
    results.push({ tMs: t, frame: index, source: source.file, ok: false });
    continue;
  }
  results.push({
    tMs: t,
    frame: index,
    source: source.file,
    camera: { zoom: Math.round(camera.zoom * 1000) / 1000 },
    ok: true,
    psnr: Math.round(psnr(captured, exported) * 100) / 100,
    ssim: Math.round(ssim(captured, exported, width, height) * 10_000) / 10_000,
    neighbourPsnr,
  });
}

const measured = results.filter((entry) => entry.ok);
const summary = {
  samples: measured.length,
  skipped: results.length - measured.length,
  psnrMean:
    measured.length === 0
      ? null
      : Math.round((measured.reduce((sum, entry) => sum + entry.psnr, 0) / measured.length) * 100) /
        100,
  psnrMin: measured.length === 0 ? null : Math.min(...measured.map((entry) => entry.psnr)),
  ssimMean:
    measured.length === 0
      ? null
      : Math.round(
          (measured.reduce((sum, entry) => sum + entry.ssim, 0) / measured.length) * 10_000,
        ) / 10_000,
  ssimMin: measured.length === 0 ? null : Math.min(...measured.map((entry) => entry.ssim)),
};

const report = {
  createdAt: new Date().toISOString(),
  runDir,
  video,
  presentation: { stage, fps, motion: project.presentation.motion },
  summary,
  samples: results,
};
mkdirSync(dirname(jsonFile), { recursive: true });
writeFileSync(jsonFile, `${JSON.stringify(report, null, 2)}\n`);
console.log(
  `Replay fidelity: ${summary.samples} samples, PSNR mean ${summary.psnrMean} dB (min ${summary.psnrMin}), SSIM mean ${summary.ssimMean} (min ${summary.ssimMin})`,
);
console.log(`Wrote ${jsonFile}`);
