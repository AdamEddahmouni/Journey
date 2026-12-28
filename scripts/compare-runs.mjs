#!/usr/bin/env node
/**
 * Before/after demonstration comparison (prototype).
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
import {
  DEFAULT_FONT_CANDIDATES,
  parseCompareArgs,
  parsePsnrLog,
  samplePsnr,
} from './lib/compare-runs.mjs';

const parsed = parseCompareArgs(process.argv.slice(2));
if ('error' in parsed) {
  console.error(
    'Usage: node scripts/compare-runs.mjs <runA> <runB> [--out file] [--samples n] [--json report.json] [--font fontfile]',
  );
  console.error(parsed.error);
  process.exit(2);
}
const { runA, runB, samples, jsonFile, requestedFont } = parsed;
const out = resolve(parsed.out);
const font = (requestedFont ? [requestedFont] : DEFAULT_FONT_CANDIDATES).find((path) =>
  existsSync(path),
);
if (!font) {
  console.error(
    requestedFont
      ? `Font file not found: ${requestedFont}`
      : 'No usable font found. Pass --font <file> with a TrueType font.',
  );
  process.exit(2);
}
const escapedFont = font.replace(/\\/g, '/').replace(/:/g, '\\:');

const manifestOf = (run) => {
  const manifestPath = join(run, 'run.json');
  if (!existsSync(manifestPath)) throw new Error(`Not a Journey run: ${run}`);
  return JSON.parse(readFileSync(manifestPath, 'utf8'));
};
const videoOf = (run, manifest) => {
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

const manifestA = manifestOf(resolve(runA));
const manifestB = manifestOf(resolve(runB));
const engineOf = (manifest) => manifest.browserEngine ?? 'chromium';
const engineInfo = (manifest) => ({
  engine: engineOf(manifest),
  requested: manifest.browserEngineRequested ?? null,
  reason: manifest.browserEngineReason ?? null,
});
const engineA = engineInfo(manifestA);
const engineB = engineInfo(manifestB);
const engineMismatch = engineA.engine !== engineB.engine;
if (engineMismatch) {
  console.error(
    `Warning: the runs used different browser engines (A: ${engineA.engine}, B: ${engineB.engine}); visual differences may come from the engine, not only the application.`,
  );
}
const videoA = videoOf(resolve(runA), manifestA);
const videoB = videoOf(resolve(runB), manifestB);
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
  const perFrame = parsePsnrLog(readFileSync(statsFile, 'utf8'));
  const comparison = samplePsnr(perFrame, { samples, duration, fps });
  const report = {
    runA: resolve(runA),
    runB: resolve(runB),
    engineA,
    engineB,
    engineMismatch,
    videoA,
    videoB,
    sampledDurationMs: Math.round(duration * 1000),
    samples: comparison.samples,
    meanPsnr: comparison.meanPsnr,
    minPsnr: comparison.minPsnr,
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
    `Compared ${report.samples.length} samples over ${(duration * 1000).toFixed(0)} ms: PSNR mean ${report.meanPsnr} dB, min ${report.minPsnr} dB`,
  );
  console.log(`Comparison video: ${out}`);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
