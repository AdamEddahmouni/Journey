/**
 * Measure Studio-style draft preview generation from one captured run.
 *
 * A fresh run copy renders a first draft preview (miss), repeats the same
 * request (cache hit), then requests a changed presentation stage (miss).
 * The child process runs through scripts/measure-memory.mjs so peak tree
 * memory and CPU include FFmpeg. Outputs stay under the gitignored artifacts
 * directory so the source capture is not modified.
 *
 * Usage: node scripts/benchmark-previews.mjs --run <captured-run> [--out <dir>]
 */
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { availableParallelism, freemem, hostname, totalmem } from 'node:os';
import { join, resolve } from 'node:path';

const args = process.argv.slice(2);
function option(name, fallback) {
  const index = args.indexOf(name);
  if (index < 0) return fallback;
  const value = args[index + 1];
  if (!value) {
    console.error(`Missing value for ${name}`);
    process.exit(2);
  }
  return value;
}

const runDir = resolve(option('--run', ''));
if (!args.includes('--run') || !existsSync(join(runDir, 'run.json'))) {
  console.error('Usage: node scripts/benchmark-previews.mjs --run <captured-run> [--out <dir>]');
  process.exit(2);
}
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const outRoot = resolve(option('--out', join('artifacts', 'velocity', 'previews')));
const baseDir = join(outRoot, stamp);
const workRun = join(baseDir, 'run');
mkdirSync(baseDir, { recursive: true });
cpSync(runDir, workRun, { recursive: true });

const childCode = `
import { readFileSync, statSync } from 'node:fs';
import { exportRun } from './packages/core/dist/replay/index.js';
const runDir = process.env.JOURNEY_PREVIEW_RUN;
async function call(label, options) {
  const startedAt = Date.now();
  let cacheHit = null;
  let info = null;
  let stats = null;
  await exportRun(runDir, {
    preview: true,
    format: 'mp4',
    quality: 'draft',
    workers: 1,
    onCache: (hit) => { cacheHit = hit; },
    onResult: (result) => { info = result; },
    onStats: (value) => { stats = value; },
    ...options,
  });
  await new Promise((resolveDelay) => setTimeout(resolveDelay, 20));
  return {
    label,
    wallMs: Date.now() - startedAt,
    cacheHit,
    preview: info?.preview ?? null,
    width: info?.width ?? null,
    height: info?.height ?? null,
    durationMs: info?.durationMs ?? null,
    frames: info?.frames ?? null,
    outputPath: info?.outputPath ?? null,
    bytes: info ? statSync(info.outputPath).size : null,
    compose: stats
      ? {
          framesRendered: stats.framesRendered,
          framesReused: stats.framesReused,
          renderMs: stats.renderMs,
          workers: stats.workers,
          encoder: stats.encoder,
        }
      : null,
  };
}
const first = await call('first-draft', {});
const repeat = await call('repeat-same-settings', {});
const changed = await call('presentation-change', {
  stage: { width: 1280, height: 720 },
});
const manifest = JSON.parse(readFileSync(runDir + '/run.json', 'utf8'));
console.log(
  JSON.stringify({
    calls: [first, repeat, changed],
    canonical: {
      video: manifest.video ?? null,
      durationMs: manifest.durationMs ?? null,
      output: manifest.output ?? null,
    },
  }),
);
`;
const startedAt = Date.now();
const child = spawnSync(
  process.execPath,
  [
    resolve('scripts/measure-memory.mjs'),
    '--',
    process.execPath,
    '--input-type=module',
    '-e',
    childCode,
  ],
  {
    cwd: resolve('.'),
    encoding: 'utf8',
    env: {
      ...process.env,
      JOURNEY_MEMORY_INTERVAL_MS: '100',
      JOURNEY_PREVIEW_RUN: workRun,
    },
    maxBuffer: 32 * 1024 * 1024,
  },
);
const stdout = child.stdout ?? '';
const marker = stdout.lastIndexOf('\n{\n  "command":');
let measurement = null;
let childResult = null;
if (marker >= 0) {
  try {
    measurement = JSON.parse(stdout.slice(marker + 1));
  } catch {
    measurement = null;
  }
}
const childMarker = stdout.indexOf('{"calls":');
if (childMarker >= 0) {
  const lineEnd = stdout.indexOf('\n', childMarker);
  try {
    childResult = JSON.parse(stdout.slice(childMarker, lineEnd < 0 ? undefined : lineEnd));
  } catch {
    childResult = null;
  }
}
const report = {
  schemaVersion: 1,
  createdAt: new Date().toISOString(),
  host: {
    hostname: hostname(),
    platform: process.platform,
    arch: process.arch,
    cpus: availableParallelism(),
    totalMemoryMiB: Math.round(totalmem() / (1024 * 1024)),
    freeMemoryMiBAtStart: Math.round(freemem() / (1024 * 1024)),
  },
  sourceRun: runDir,
  methodology:
    'One fresh copy of the captured run; exportRun preview:true, quality draft, MP4, workers 1, cache enabled; first request renders, second repeats the same settings (cache hit), third changes stage to 1280x720. Peak process-tree memory sampled every 100 ms across the sequence by scripts/measure-memory.mjs. A 20 ms gap separates preview filenames.',
  wallMs: Date.now() - startedAt,
  exitCode: child.status,
  peakTreeMB: measurement?.peakTreeMB ?? null,
  peakTreeCpuMs: measurement?.peakTreeCpuMs ?? null,
  samples: measurement?.samples ?? null,
  ...(childResult ?? { calls: null, canonical: null }),
};
const reportPath = join(baseDir, 'benchmark.json');
writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
console.log(`exit=${child.status} peak=${report.peakTreeMB}MB wall=${report.wallMs}ms`);
for (const call of childResult?.calls ?? []) {
  console.log(
    `${call.label}: wall=${call.wallMs}ms cacheHit=${call.cacheHit} size=${call.width}x${call.height} bytes=${call.bytes}`,
  );
}
console.log(`Report: ${reportPath}`);
if (child.status !== 0 || !childResult) {
  console.error(child.stderr?.trim() || 'Preview benchmark child produced no result.');
  process.exitCode = 1;
}
