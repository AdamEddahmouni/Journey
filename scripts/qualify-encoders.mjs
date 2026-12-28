/**
 * Encoder qualification on a real stored Journey run.
 *
 * Measures the actual export path (CLI -> compositor -> FFmpeg) with software
 * encoding and optional hardware encoders, rather than encoding a pre-made
 * video. Each export is a fresh encode (`--no-cache`) with a fixed worker
 * count so encoder changes are the only difference.
 *
 * Usage:
 *   node scripts/qualify-encoders.mjs --run <run dir> [--repeats 3]
 *     [--encoders software,qsv,auto] [--qualities balanced]
 *     [--map-quality] [--workers 1] [--out <file>]
 *
 * Evidence in the report: full export wall time, sampled peak process-tree
 * memory and CPU, output codec/size/frames/duration/colour metadata, decode
 * check, objective quality (VMAF, SSIM, PSNR) against a software high-quality
 * reference export of the same run, and a simulated `auto` fallback export.
 * The reference is one software generation from the run's staged pixels; every
 * candidate is compared with the same reference, so relative comparisons hold
 * while the absolute scores are a lower bound.
 *
 * Hardware encoders are opt-in. This script never changes Journey's default.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { availableParallelism, cpus, platform as osPlatform, release, totalmem } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import { resolveExecutable, startProcessTreeSampler } from './lib/process-tree.mjs';

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] !== undefined ? args[index + 1] : fallback;
};
const flag = (name) => args.includes(name);

const root = process.cwd();
const runDir = option('--run', null);
if (!runDir) {
  console.error('Usage: node scripts/qualify-encoders.mjs --run <run dir> [--repeats 3]');
  process.exit(2);
}
const runPath = resolve(runDir);
if (!existsSync(join(runPath, 'timeline.json')) || !existsSync(join(runPath, 'frames.json'))) {
  console.error(`Not a Journey run: ${runPath}`);
  process.exit(2);
}
const cli = join(root, 'apps', 'cli', 'dist', 'bin.js');
const coreEntry = join(root, 'packages', 'core', 'dist', 'index.js');
if (!existsSync(cli) || !existsSync(coreEntry)) {
  console.error('Missing built CLI/core. Run "pnpm build" first.');
  process.exit(2);
}
const csv = (value) =>
  value
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
const repeats = Math.max(1, Number(option('--repeats', '3')) || 3);
const workers = Math.max(1, Number(option('--workers', '1')) || 1);
const encoders = csv(option('--encoders', 'software,qsv,auto'));
const qualities = csv(option('--qualities', 'balanced'));
const mapQuality = flag('--map-quality');
const referenceQuality = option('--reference-quality', 'high');
const outFile = resolve(
  option('--out', join('artifacts', 'velocity', 'encoders', 'qualification.json')),
);
const workDir = resolve(option('--work-dir', join('artifacts', 'velocity', 'encoders', 'runs')));
mkdirSync(workDir, { recursive: true });
mkdirSync(dirname(outFile), { recursive: true });

const median = (values) => {
  const sorted = [...values].filter((value) => Number.isFinite(value)).sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};
const round = (value, digits = 1) =>
  value === null || value === undefined || !Number.isFinite(value)
    ? null
    : Math.round(value * 10 ** digits) / 10 ** digits;
const summarize = (values, digits = 2) => {
  const clean = values.filter((value) => Number.isFinite(value));
  if (clean.length === 0) return { median: null, min: null, max: null, n: 0 };
  return {
    median: round(median(clean), digits),
    min: round(Math.min(...clean), digits),
    max: round(Math.max(...clean), digits),
    n: clean.length,
  };
};

function spawnCapture(command, commandArgs, options = {}) {
  const child = spawn(resolveExecutable(command), commandArgs, {
    stdio: ['ignore', 'pipe', 'pipe'],
    ...options,
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => (stdout += chunk));
  child.stderr.on('data', (chunk) => (stderr += chunk));
  const done = new Promise((resolveDone) => {
    child.on('error', (error) =>
      resolveDone({ code: -1, stdout, stderr: `${stderr}${error.message}` }),
    );
    child.on('close', (code) => resolveDone({ code, stdout, stderr }));
  });
  return { child, done };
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
      'stream=codec_name,width,height,pix_fmt,color_space,color_transfer,color_primaries,nb_frames,avg_frame_rate,duration:format=size,duration',
      '-of',
      'json',
      file,
    ],
    { encoding: 'utf8' },
  );
  if (result.status !== 0) return null;
  const parsed = JSON.parse(result.stdout);
  const stream = parsed.streams?.[0] ?? {};
  const [num, den] = String(stream.avg_frame_rate ?? '30/1')
    .split('/')
    .map(Number);
  return {
    codec: stream.codec_name ?? null,
    width: Number(stream.width) || null,
    height: Number(stream.height) || null,
    pixFmt: stream.pix_fmt ?? null,
    colorSpace: stream.color_space ?? null,
    colorTransfer: stream.color_transfer ?? null,
    colorPrimaries: stream.color_primaries ?? null,
    frames: Number(stream.nb_frames) || null,
    fps: den ? num / den : 30,
    durationSec: Number(stream.duration ?? parsed.format?.duration),
    bytes: statSync(file).size,
    sizeMB: Math.round((statSync(file).size / (1024 * 1024)) * 100) / 100,
  };
}

function decodes(file) {
  return (
    spawnSync('ffmpeg', ['-v', 'error', '-i', file, '-f', 'null', '-'], { encoding: 'utf8' })
      .status === 0
  );
}

function fidelity(file, reference, fps) {
  const compare = (name, filter) => {
    const filterName = filter === 'vmaf' ? `libvmaf=n_threads=${availableParallelism()}` : filter;
    const graph = `[0:v]fps=${fps}[a];[1:v]fps=${fps}[b];[a][b]${filterName}`;
    const result = spawnSync(
      'ffmpeg',
      [
        '-hide_banner',
        '-loglevel',
        'info',
        '-i',
        file,
        '-i',
        reference,
        '-lavfi',
        graph,
        '-f',
        'null',
        '-',
      ],
      { encoding: 'utf8' },
    );
    const text = `${result.stdout}\n${result.stderr}`;
    if (name === 'vmaf') {
      const match = /VMAF score:\s*([\d.]+)/.exec(text);
      return match ? Number(match[1]) : null;
    }
    if (name === 'ssim') {
      const match = /SSIM.*All:([\d.]+)/.exec(text);
      return match ? Number(match[1]) : null;
    }
    const channels = /PSNR y:([\d.]+|inf) u:([\d.]+|inf) v:([\d.]+|inf) average:([\d.]+|inf)/.exec(
      text,
    );
    const average = /average:([\d.]+|inf)/.exec(text);
    const channelValue = (raw) => (raw === 'inf' ? 99 : Number(raw));
    return {
      average: average ? channelValue(average[1]) : null,
      y: channels ? channelValue(channels[1]) : null,
      u: channels ? channelValue(channels[2]) : null,
      v: channels ? channelValue(channels[3]) : null,
    };
  };
  return {
    vmaf: compare('vmaf', 'vmaf'),
    ssim: compare('ssim', 'ssim'),
    psnr: compare('psnr', 'psnr'),
  };
}

// Repeats of one configuration produce byte-identical files; compute the
// objective metrics once per distinct output hash.
const fidelityCache = new Map();
function cachedFidelity(file, reference, fps) {
  const digest = createHash('sha256').update(readFileSync(file)).digest('hex');
  if (!fidelityCache.has(digest)) fidelityCache.set(digest, fidelity(file, reference, fps));
  return fidelityCache.get(digest);
}

function parseCliResult(stdout) {
  const start = stdout.indexOf('{');
  const end = stdout.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(stdout.slice(start, end + 1));
  } catch {
    return null;
  }
}

async function runCliExport({ encoder, quality, label, output, sample = true }) {
  const cliArgs = [
    cli,
    '--ci',
    'export',
    runPath,
    '--encoder',
    encoder,
    '--quality',
    quality,
    '--workers',
    String(workers),
    '--no-cache',
    '-o',
    output,
  ];
  const started = performance.now();
  const { child, done } = spawnCapture(process.execPath, cliArgs);
  const sampler = sample ? startProcessTreeSampler(child.pid ?? -1, { intervalMs: 100 }) : null;
  const result = await done;
  const wallMs = Math.round(performance.now() - started);
  const summary = sampler ? await sampler.stop() : null;
  const parsed = parseCliResult(result.stdout);
  const compose = parsed?.result?.compose ?? null;
  const media = result.code === 0 && existsSync(output) ? probe(output) : null;
  return {
    label,
    encoderRequested: encoder,
    quality,
    exitCode: result.code,
    wallMs,
    peakTreeMB: summary ? Math.round((summary.peakBytes / (1024 * 1024)) * 10) / 10 : null,
    sampledLiveTreeCpuMs: summary ? Math.round(summary.peakCpuMs) : null,
    cpuCoreEquivalents:
      summary && wallMs > 0 ? Math.round((summary.peakCpuMs / wallMs) * 100) / 100 : null,
    samples: summary?.samples ?? null,
    composeEncoder: compose?.encoder ?? null,
    encoderFallback: compose?.encoderFallback ?? null,
    framesRendered: compose?.framesRendered ?? null,
    framesReused: compose?.framesReused ?? null,
    workers: compose?.workers ?? null,
    compose: compose
      ? {
          decodeMs: round(compose.decodeMs, 1),
          drawMs: round(compose.drawMs, 1),
          renderMs: round(compose.renderMs, 1),
          writeMs: round(compose.writeMs, 1),
        }
      : null,
    output: parsed?.result?.output ?? null,
    media,
    decodeOk: media ? decodes(output) : false,
    error: result.code === 0 ? null : result.stderr.slice(-800),
  };
}

function logRun(run) {
  console.log(
    `${run.exitCode === 0 ? 'ok  ' : 'FAIL'} ${run.label.padEnd(24)} ${String(run.wallMs).padStart(6)} ms  ` +
      `peak ${run.peakTreeMB ?? '?'} MB  cpu ${run.cpuCoreEquivalents ?? '?'} cores  ` +
      `compose ${run.composeEncoder ?? '?'}  ` +
      (run.error ? run.error.split(/\r?\n/).slice(-1)[0] : `${run.media?.sizeMB ?? '?'} MB`),
  );
}

function summarizeRuns(runs) {
  const ok = runs.filter((run) => run.exitCode === 0 && run.media);
  return {
    completed: ok.length,
    total: runs.length,
    wallMs: summarize(ok.map((run) => run.wallMs)),
    peakTreeMB: summarize(ok.map((run) => run.peakTreeMB)),
    sampledLiveTreeCpuMs: summarize(ok.map((run) => run.sampledLiveTreeCpuMs)),
    cpuCoreEquivalents: summarize(ok.map((run) => run.cpuCoreEquivalents)),
    bytes: summarize(ok.map((run) => run.media.bytes)),
    sizeMB: summarize(ok.map((run) => run.media.sizeMB)),
    frames: summarize(ok.map((run) => run.media.frames)),
    durationSec: summarize(ok.map((run) => run.media.durationSec)),
    composeEncoders: [...new Set(ok.map((run) => run.composeEncoder).filter(Boolean))],
    codecs: [...new Set(ok.map((run) => run.media.codec).filter(Boolean))],
    fallbacks: [...new Set(ok.map((run) => run.encoderFallback).filter(Boolean))],
    decodeOk: ok.length > 0 && ok.every((run) => run.decodeOk),
  };
}

async function qualificationGroup({ encoder, quality, count }) {
  const runs = [];
  for (let index = 1; index <= count; index += 1) {
    const label = `${encoder}-${quality}-${index}`;
    const output = join(workDir, `${label}.mp4`);
    const run = await runCliExport({ encoder, quality, label, output });
    runs.push(run);
    logRun(run);
  }
  return { encoder, quality, runs, summary: summarizeRuns(runs) };
}

// Reference: the software high-quality export of the same run. Every candidate
// is compared against these exact pixels, never against itself.
const referenceEncoder = 'software';
const referenceOutput = join(workDir, `reference-${referenceEncoder}-${referenceQuality}.mp4`);
console.log(`Building reference (${referenceEncoder} ${referenceQuality})...`);
const referenceRun = await runCliExport({
  encoder: referenceEncoder,
  quality: referenceQuality,
  label: 'reference',
  output: referenceOutput,
  sample: false,
});
if (referenceRun.exitCode !== 0 || !referenceRun.media) {
  console.error('Reference export failed:', referenceRun.error);
  process.exit(1);
}
const reference = {
  encoder: referenceEncoder,
  quality: referenceQuality,
  media: referenceRun.media,
  wallMs: referenceRun.wallMs,
  compareBoundary:
    'Reference is a software high-quality export of the same staged run; it is one software generation from the run pixels and every candidate is compared with it.',
};

// Interleave rounds across encoders so drift or host load affects every
// candidate in the same measure instead of biasing one group.
const combos = [];
for (const encoder of encoders) {
  for (const quality of qualities) {
    combos.push({ encoder, quality, runs: [] });
  }
}
for (let round = 1; round <= repeats; round += 1) {
  for (const combo of combos) {
    const label = `${combo.encoder}-${combo.quality}-${round}`;
    const output = join(workDir, `${label}.mp4`);
    const run = await runCliExport({
      encoder: combo.encoder,
      quality: combo.quality,
      label,
      output,
    });
    combo.runs.push(run);
    logRun(run);
  }
}
const groups = combos.map((combo) => ({
  encoder: combo.encoder,
  quality: combo.quality,
  runs: combo.runs,
  summary: summarizeRuns(combo.runs),
}));

let qualityMap = null;
if (mapQuality) {
  qualityMap = [];
  for (const quality of ['draft', 'balanced', 'high']) {
    for (const encoder of ['software', 'qsv']) {
      const existing = groups.find(
        (group) => group.encoder === encoder && group.quality === quality,
      );
      if (existing) {
        qualityMap.push(existing);
        continue;
      }
      qualityMap.push(await qualificationGroup({ encoder, quality, count: 1 }));
    }
  }
}

// Objective visual quality for every successful output, per group median.
const fps = reference.media.fps || 30;
for (const group of groups) {
  const ok = group.runs.filter((run) => run.exitCode === 0 && run.media);
  for (const run of ok) {
    run.fidelity = cachedFidelity(join(workDir, `${run.label}.mp4`), referenceOutput, fps);
  }
  const vmaf = summarize(ok.map((run) => run.fidelity?.vmaf));
  const ssim = summarize(
    ok.map((run) => run.fidelity?.ssim),
    4,
  );
  const psnr = summarize(ok.map((run) => run.fidelity?.psnr?.average));
  const psnrY = summarize(ok.map((run) => run.fidelity?.psnr?.y));
  const psnrU = summarize(ok.map((run) => run.fidelity?.psnr?.u));
  const psnrV = summarize(ok.map((run) => run.fidelity?.psnr?.v));
  group.summary.vmaf = vmaf;
  group.summary.ssim = ssim;
  group.summary.psnrAverageDb = psnr;
  group.summary.psnrYuvDb = { y: psnrY, u: psnrU, v: psnrV };
  group.summary.color = {
    pixFmts: [...new Set(ok.map((run) => run.media.pixFmt).filter(Boolean))],
    colorSpaces: [...new Set(ok.map((run) => run.media.colorSpace).filter(Boolean))],
    colorTransfers: [...new Set(ok.map((run) => run.media.colorTransfer).filter(Boolean))],
    colorPrimaries: [...new Set(ok.map((run) => run.media.colorPrimaries).filter(Boolean))],
  };
}
if (qualityMap) {
  for (const group of qualityMap) {
    if (group.summary.vmaf) continue;
    const ok = group.runs.filter((run) => run.exitCode === 0 && run.media);
    for (const run of ok) {
      run.fidelity = cachedFidelity(join(workDir, `${run.label}.mp4`), referenceOutput, fps);
    }
    group.summary.vmaf = summarize(ok.map((run) => run.fidelity?.vmaf));
    group.summary.ssim = summarize(
      ok.map((run) => run.fidelity?.ssim),
      4,
    );
    group.summary.psnrAverageDb = summarize(ok.map((run) => run.fidelity?.psnr?.average));
    group.summary.color = {
      pixFmts: [...new Set(ok.map((run) => run.media.pixFmt).filter(Boolean))],
      colorSpaces: [...new Set(ok.map((run) => run.media.colorSpace).filter(Boolean))],
      colorTransfers: [...new Set(ok.map((run) => run.media.colorTransfer).filter(Boolean))],
      colorPrimaries: [...new Set(ok.map((run) => run.media.colorPrimaries).filter(Boolean))],
    };
  }
}

// Baseline deltas against software at the same quality and repeat count.
const softwareBalanced = groups.find(
  (group) => group.encoder === 'software' && group.quality === 'balanced',
);
if (softwareBalanced) {
  for (const group of [...groups, ...(qualityMap ?? [])]) {
    const base = group.encoder === 'software' && group.quality === softwareBalanced.quality;
    if (base) continue;
    const sameQuality = softwareBalanced.quality === group.quality;
    if (!sameQuality) {
      group.deltaVsSoftware = null;
      continue;
    }
    const baseWall = softwareBalanced.summary.wallMs.median;
    const baseSize = softwareBalanced.summary.bytes.median;
    const baseVmaf = softwareBalanced.summary.vmaf?.median ?? null;
    group.deltaVsSoftware = {
      wallPercent:
        baseWall && group.summary.wallMs.median
          ? Math.round(((group.summary.wallMs.median - baseWall) / baseWall) * 1000) / 10
          : null,
      sizePercent:
        baseSize && group.summary.bytes.median
          ? Math.round(((group.summary.bytes.median - baseSize) / baseSize) * 1000) / 10
          : null,
      vmaf:
        baseVmaf !== null && group.summary.vmaf?.median !== null
          ? round(group.summary.vmaf.median - baseVmaf, 2)
          : null,
    };
  }
}

// Explicitly verify the `auto` fallback path without depending on the host
// lacking hardware: inject a probe that reports every encoder unavailable.
const core = await import(pathToFileURL(coreEntry).href);
const fallbackOutput = join(workDir, 'auto-fallback-simulated.mp4');
let fallbackStats;
const fallbackStarted = performance.now();
await core.exportRun(runPath, {
  outputPath: fallbackOutput,
  cache: false,
  workers,
  encoder: 'auto',
  encoderProbe: (encoder) => ({ available: false, reason: `simulated ${encoder} probe failure` }),
  onStats: (stats) => {
    fallbackStats = stats;
  },
});
const fallback = {
  simulated: true,
  wallMs: Math.round(performance.now() - fallbackStarted),
  encoder: fallbackStats?.encoder ?? null,
  encoderFallback: fallbackStats?.encoderFallback ?? null,
  output: probe(fallbackOutput),
  decodeOk: decodes(fallbackOutput),
  note: 'Probe injected to report every hardware encoder unavailable; the export used the software fallback and recorded why.',
};

const ffmpegVersion =
  spawnSync('ffmpeg', ['-version'], { encoding: 'utf8' }).stdout?.split(/\r?\n/)[0] ?? null;
const outputFrames = reference.media.frames ?? null;
const report = {
  schemaVersion: 1,
  date: new Date().toISOString(),
  host: {
    platform: osPlatform(),
    release: release(),
    arch: process.arch,
    node: process.version,
    cpu: cpus()[0]?.model ?? null,
    logicalProcessors: availableParallelism(),
    totalMemoryMB: Math.round(totalmem() / (1024 * 1024)),
    ffmpeg: ffmpegVersion,
  },
  workload: {
    runDir: runPath,
    outputFrames,
    fps,
    reference,
  },
  options: { repeats, workers, encoders, qualities, mapQuality },
  results: groups,
  qualityMap,
  fallback,
  gpuUtilization: null,
  gpuNote:
    'Windows GPU Engine counters could not be attributed reliably to the encoder process in the earlier qualification and are not invented here; CPU core-equivalents and wall time are the measured evidence.',
  limits: [
    'One host and one FFmpeg build; sample counts are per group in the report (n is in each summary).',
    'Reference is a software high-quality export of the same run, so absolute VMAF/PSNR are a lower bound and reflect an extra software generation equally for every candidate.',
    'Peak memory and CPU come from best-effort process-tree sampling (about 100 ms interval, PowerShell CIM on Windows); short peaks can be missed.',
    'NVENC was not tested on this host because no NVIDIA device is available; h264_nvenc support is implemented and unqualified.',
    'Quality numbers for hardware encoders are not x264 CRF equivalents; the quality map table is the measured comparison.',
    'Output bytes differ by encoder; cache keys include the resolved encoder.',
  ],
};
writeFileSync(outFile, `${JSON.stringify(report, null, 2)}\n`);

console.log('\nSummary (medians):');
for (const group of groups) {
  const s = group.summary;
  console.log(
    `${(group.encoder + '/' + group.quality).padEnd(18)} n=${s.completed}/${s.total}  ` +
      `wall ${s.wallMs.median ?? '?'} ms  peak ${s.peakTreeMB.median ?? '?'} MB  ` +
      `cpu ${s.cpuCoreEquivalents.median ?? '?'} cores  size ${s.sizeMB.median ?? '?'} MB  ` +
      `vmaf ${s.vmaf?.median ?? '?'}  fallback ${s.fallbacks.length > 0 ? 'yes' : 'no'}`,
  );
}
if (qualityMap) {
  console.log('\nQuality map:');
  for (const group of qualityMap) {
    const s = group.summary;
    console.log(
      `${(group.encoder + '/' + group.quality).padEnd(18)} wall ${s.wallMs.median ?? '?'} ms  ` +
        `size ${s.sizeMB.median ?? '?'} MB  vmaf ${s.vmaf?.median ?? '?'}  ssim ${s.ssim?.median ?? '?'}`,
    );
  }
}
console.log(
  `\nFallback: encoder=${fallback.encoder} codec=${fallback.output?.codec} decodes=${fallback.decodeOk} reason=${fallback.encoderFallback}`,
);
console.log(`Wrote ${outFile}`);
