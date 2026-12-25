#!/usr/bin/env node
/**
 * Before/after demonstration comparison (v0.4.0 foundation, prototype).
 *
 * Usage:
 *   node scripts/compare-runs.mjs <runA> <runB> [--out comparison.mp4]
 *     [--samples 8] [--json report.json] [--font fontfile]
 *
 * Two runs of the same application are aligned by time (scene-boundary
 * alignment is not inferred yet), compared frame by frame with FFmpeg's PSNR
 * filter, and rendered as a labelled side-by-side video. PSNR per sample shows
 * where the demonstrations actually diverge; it measures difference, not yet
 * "shows the changed feature".
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const index = args.indexOf(name);
  return index === -1 ? fallback : args[index + 1];
};
const [runA, runB] = args.slice(0, 2);
if (!runA || !runB) {
  console.error(
    'Usage: node scripts/compare-runs.mjs <runA> <runB> [--out file] [--samples n] [--json report.json] [--font fontfile]',
  );
  process.exit(2);
}
const rawSamples = Number(option('--samples', '8'));
if (!Number.isInteger(rawSamples) || rawSamples < 2) {
  console.error('--samples must be an integer of at least 2.');
  process.exit(2);
}
const samples = rawSamples;
const out = resolve(option('--out', 'artifacts/comparison.mp4'));
const jsonFile = option('--json', null);
const requestedFont = option('--font', null);
const font =
  requestedFont ??
  [
    'C:/Windows/Fonts/arial.ttf',
    '/System/Library/Fonts/Supplemental/Arial.ttf',
    '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
    '/usr/share/fonts/TTF/DejaVuSans.ttf',
    '/usr/share/fonts/dejavu/DejaVuSans.ttf',
  ].find((path) => existsSync(path));
if (!font || !existsSync(font)) {
  console.error(
    requestedFont
      ? `Font file not found: ${requestedFont}`
      : 'No usable font found. Pass --font <file> with a TrueType font.',
  );
  process.exit(2);
}
const escapedFont = font.replace(/\\/g, '/').replace(/:/g, '\\:');

const videoOf = (run) => {
  const manifestPath = join(run, 'run.json');
  if (!existsSync(manifestPath)) throw new Error(`Not a Journey run: ${run}`);
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  if (!manifest.video) throw new Error(`Run has no exported video: ${run}`);
  return resolve(run, manifest.video);
};

const probe = (file, entries) => {
  const result = spawnSync(
    'ffprobe',
    ['-v', 'error', '-show_entries', entries, '-of', 'default=nw=1', file],
    { encoding: 'utf8' },
  );
  if (result.status !== 0) {
    throw new Error(`ffprobe failed for ${file}: ${result.stderr || result.error?.message}`);
  }
  return result.stdout.trim();
};
const value = (file, entries) => Number(probe(file, entries).split('=').at(-1));
const fpsOf = (file) => {
  const [numerator, denominator] = probe(file, 'stream=avg_frame_rate').split('/').map(Number);
  return numerator > 0 && denominator > 0 ? numerator / denominator : 30;
};

const videoA = videoOf(resolve(runA));
const videoB = videoOf(resolve(runB));
const durationA = value(videoA, 'format=duration');
const durationB = value(videoB, 'format=duration');
if (
  !Number.isFinite(durationA) ||
  !Number.isFinite(durationB) ||
  durationA <= 0 ||
  durationB <= 0
) {
  throw new Error(`Could not read video durations: ${videoA}, ${videoB}`);
}
const fps = fpsOf(videoA);
const duration = Math.min(durationA, durationB);

// FFmpeg compares every frame and writes one stats line per frame.
const scratch = mkdtempSync(join(tmpdir(), 'journey-compare-'));
const statsFile = join(scratch, 'psnr.log');
try {
  const compared = spawnSync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-i',
      videoA,
      '-i',
      videoB,
      '-lavfi',
      // A relative stats path: a Windows absolute path would be mangled by
      // the filter parser, which treats ':' as an option separator.
      '[0:v][1:v]psnr=stats_file=psnr.log',
      '-f',
      'null',
      '-',
    ],
    { encoding: 'utf8', cwd: scratch },
  );
  if (compared.status !== 0) throw new Error(`PSNR comparison failed: ${compared.stderr}`);
  const perFrame = readFileSync(statsFile, 'utf8')
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const fields = Object.fromEntries(
        line
          .split(/\s+/)
          .filter((part) => part.includes(':'))
          .map((part) => part.split(':')),
      );
      return { n: Number(fields.n), psnr: Number(fields.psnr_avg) };
    });

  const step = perFrame.length / samples;
  const results = Array.from({ length: samples }, (_, index) => {
    const frame = perFrame[Math.min(perFrame.length - 1, Math.floor((index + 0.5) * step))];
    return { tMs: Math.round(((frame.n - 1) / fps) * 1000), psnr: Number(frame.psnr.toFixed(2)) };
  });
  const finite = results.map((entry) => entry.psnr).filter(Number.isFinite);
  const mean = finite.reduce((sum, value) => sum + value, 0) / Math.max(1, finite.length);
  const report = {
    runA: resolve(runA),
    runB: resolve(runB),
    videoA,
    videoB,
    sampledDurationMs: Math.round(duration * 1000),
    samples: results,
    meanPsnr: Number(mean.toFixed(2)),
    minPsnr: Math.min(...finite),
    alignment: 'time-based; scene-boundary alignment not implemented',
  };

  // Labelled side by side, matching the manual comparison used for the flagship.
  const label = (text) =>
    `scale=960:540:force_original_aspect_ratio=decrease,pad=960:540:(ow-iw)/2:(oh-ih)/2:color=black,drawtext=fontfile='${escapedFont}':text='${text}':fontcolor=white:fontsize=26:x=18:y=16`;
  const filter = [
    `[0:v]${label('Before')}[a]`,
    `[1:v]${label('After')}[b]`,
    `[a][b]hstack=inputs=2:shortest=1[out]`,
  ].join(';');
  mkdirSync(dirname(out), { recursive: true });
  const rendered = spawnSync(
    'ffmpeg',
    [
      '-y',
      '-v',
      'error',
      '-i',
      videoA,
      '-i',
      videoB,
      '-filter_complex',
      filter,
      '-map',
      '[out]',
      '-c:v',
      'libx264',
      '-crf',
      '20',
      '-preset',
      'veryfast',
      '-an',
      out,
    ],
    { encoding: 'utf8' },
  );
  if (rendered.status !== 0) throw new Error(`Comparison render failed: ${rendered.stderr}`);
  if (jsonFile) {
    mkdirSync(dirname(resolve(jsonFile)), { recursive: true });
    writeFileSync(resolve(jsonFile), `${JSON.stringify(report, null, 2)}\n`);
  }
  console.log(
    `Compared ${samples} samples over ${(duration * 1000).toFixed(0)} ms: PSNR mean ${report.meanPsnr} dB, min ${report.minPsnr} dB`,
  );
  console.log(`Comparison video: ${out}`);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
