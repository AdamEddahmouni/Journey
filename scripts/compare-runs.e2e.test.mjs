import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_FONT_CANDIDATES } from './lib/compare-runs.mjs';

/**
 * End-to-end test for compare-runs.mjs: real FFmpeg encodes synthetic runs,
 * runs the full script, checks the JSON report and probes the rendered pair.
 * The suite skips where FFmpeg, ffprobe or a label font is unavailable; the
 * recording CI job installs them and sets JOURNEY_REQUIRE_COMPARE_E2E=1 so a
 * missing prerequisite fails instead of skipping.
 */
const script = fileURLToPath(new URL('./compare-runs.mjs', import.meta.url));

const hasFfmpeg = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0;
const hasFfprobe = spawnSync('ffprobe', ['-version'], { stdio: 'ignore' }).status === 0;
const hasFont = DEFAULT_FONT_CANDIDATES.some((path) => existsSync(path));
const missing = [
  !hasFfmpeg && 'ffmpeg',
  !hasFfprobe && 'ffprobe',
  !hasFont && 'a label font',
].filter(Boolean);
const requireTools = process.env.JOURNEY_REQUIRE_COMPARE_E2E === '1';

const root = mkdtempSync(join(tmpdir(), 'journey-compare-e2e-'));
const runA = join(root, 'run-a');
const runACopy = join(root, 'run-a-copy');
const runB = join(root, 'run-b');

function makeVideo(path, color, seconds) {
  const result = spawnSync(
    'ffmpeg',
    [
      '-y',
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      `color=c=${color}:s=320x180:r=30:d=${seconds}`,
      '-pix_fmt',
      'yuv420p',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      path,
    ],
    { encoding: 'utf8' },
  );
  expect(result.status, result.stderr).toBe(0);
}

function writeRun(runDir, videoSource) {
  mkdirSync(runDir, { recursive: true });
  copyFileSync(videoSource, join(runDir, 'video.mp4'));
  writeFileSync(join(runDir, 'run.json'), `${JSON.stringify({ video: 'video.mp4' })}\n`);
}

function probe(file) {
  const result = spawnSync(
    'ffprobe',
    [
      '-v',
      'error',
      '-select_streams',
      'v:0',
      '-show_entries',
      'stream=codec_name,width,height:format=duration',
      '-of',
      'json',
      file,
    ],
    { encoding: 'utf8' },
  );
  expect(result.status, result.stderr).toBe(0);
  return JSON.parse(result.stdout);
}

function runScript(args) {
  return spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
}

function compare(args) {
  const result = runScript(args);
  expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
  return result;
}

function expectComparisonVideo(file) {
  const info = probe(file);
  expect(info.streams[0]).toMatchObject({ codec_name: 'h264', width: 1920, height: 540 });
  expect(Number(info.format.duration)).toBeGreaterThan(0.5);
}

beforeAll(() => {
  if (missing.length > 0) return;
  const short = join(root, 'short.mp4');
  const long = join(root, 'long.mp4');
  makeVideo(short, 'black', 1);
  makeVideo(long, 'white', 3);
  writeRun(runA, short);
  writeRun(runACopy, short);
  writeRun(runB, long);
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

if (missing.length > 0 && requireTools) {
  describe('compare-runs end-to-end prerequisites', () => {
    it('has FFmpeg, ffprobe and a label font', () => {
      expect(missing).toEqual([]);
    });
  });
}

describe.skipIf(missing.length > 0)('compare-runs end-to-end', () => {
  it('runs the full script on identical runs and reports infinite PSNR', () => {
    const out = join(root, 'identical.mp4');
    const json = join(root, 'identical.json');
    const result = compare([runA, runACopy, '--samples', '4', '--out', out, '--json', json]);
    expect(result.stdout).toContain('PSNR mean inf dB');
    const report = JSON.parse(readFileSync(json, 'utf8'));
    expect(report.samples).toHaveLength(4);
    expect(report.samples.every((sample) => sample.psnr === 'inf')).toBe(true);
    expect(report.meanPsnr).toBe('inf');
    expect(report.minPsnr).toBe('inf');
    expectComparisonVideo(out);
  });

  it('compares different videos inside the shorter run and renders the labelled pair', () => {
    const out = join(root, 'different.mp4');
    const json = join(root, 'different.json');
    compare([runA, runB, '--samples', '4', '--out', out, '--json', json]);
    const report = JSON.parse(readFileSync(json, 'utf8'));
    expect(report.samples).toHaveLength(4);
    expect(report.samples.every((sample) => Number.isFinite(sample.psnr) && sample.psnr > 0)).toBe(
      true,
    );
    expect(Number.isFinite(report.meanPsnr)).toBe(true);
    expect(Number.isFinite(report.minPsnr)).toBe(true);
    // Run A is 1 s and run B is 3 s, so samples must stay inside the shorter run.
    expect(report.sampledDurationMs).toBeGreaterThan(900);
    expect(report.sampledDurationMs).toBeLessThanOrEqual(1100);
    expect(
      report.samples.every((sample) => sample.tMs >= 0 && sample.tMs < report.sampledDurationMs),
    ).toBe(true);
    expect(report.alignment).toContain('time-based');
    expectComparisonVideo(out);
  });

  it('fails clearly for a missing run and a missing font', () => {
    const missingRun = runScript([join(root, 'missing-run'), runA]);
    expect(missingRun.status).not.toBe(0);
    expect(missingRun.stderr).toContain('Not a Journey run');

    const missingFont = runScript([runA, runACopy, '--font', join(root, 'missing-font.ttf')]);
    expect(missingFont.status).toBe(2);
    expect(missingFont.stderr).toContain('Font file not found');
  });
});
