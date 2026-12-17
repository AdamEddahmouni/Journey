/**
 * Reproducible encoder comparison for the MP4 export path (issue #48).
 *
 * Usage: node scripts/benchmark-encoders.mjs [--seconds 10] [--json <file>]
 *        node scripts/benchmark-encoders.mjs --run <run dir> [--video <file>] [--only qsv,x264]
 *
 * One lossless source clip is encoded by every candidate, then each output is
 * decoded and compared with the source. Without `--run` the source is
 * synthetic (testsrc2); with it, the source is a real Journey recording
 * decoded to lossless FFV1, so screen content - text and flat UI - is what is
 * measured. The fidelity reference is then one generation removed from the
 * original capture, which shifts absolute scores but not the comparison
 * between candidates, since every candidate sees the same reference.
 *
 * Hardware encoders are measured, never adopted: the report carries time,
 * CPU, GPU (when the counter exists), memory, size, fidelity, frame cadence,
 * decodability and errors. `--only` narrows the candidates to save time.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { cpus } from 'node:os';

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const index = args.indexOf(name);
  return index === -1 ? fallback : args[index + 1];
};
const jsonFile = option('--json', join('artifacts', 'perf', 'encoders.json'));
const runDir = option('--run', null);
const only = option('--only', null)
  ?.split(',')
  .map((entry) => entry.trim().toLowerCase())
  .filter(Boolean);

const root = process.cwd();
const workDir = join(root, 'artifacts', 'perf', 'encoders');
mkdirSync(workDir, { recursive: true });
mkdirSync(dirname(jsonFile), { recursive: true });

const source = join(workDir, runDir ? 'source-real.mkv' : 'source.mkv');
let seconds = Number(option('--seconds', '10'));
let width = 1_920;
let height = 1_080;
let fps = 30;

function run(command, commandArgs, { onExit } = {}) {
  const child = spawn(command, commandArgs, { stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => (stdout += chunk));
  child.stderr.on('data', (chunk) => (stderr += chunk));
  const done = new Promise((resolve) => {
    // A missing binary emits 'error' and never 'close': resolve so the
    // benchmark records the failure instead of hanging or leaking the sampler.
    child.on('error', (error) =>
      resolve({ code: -1, stdout, stderr: `${stderr}${error.message}` }),
    );
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
  if (onExit) onExit(child);
  return { child, done };
}

/** One PowerShell sample of every process's working set, keyed by pid and parent. */
function processTable() {
  const result = spawnSync(
    'powershell',
    [
      '-NoProfile',
      '-Command',
      'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $($_.WorkingSetSize)" }',
    ],
    { encoding: 'utf8' },
  );
  const rows = [];
  for (const line of (result.stdout ?? '').split(/\r?\n/)) {
    const [pid, ppid, bytes] = line.trim().split(/\s+/).map(Number);
    if (Number.isFinite(pid) && Number.isFinite(ppid) && Number.isFinite(bytes)) {
      rows.push({ pid, ppid, bytes });
    }
  }
  return rows;
}

function treeBytes(rootPid, table) {
  const children = new Map();
  for (const row of table) {
    const list = children.get(row.ppid) ?? [];
    list.push(row);
    children.set(row.ppid, list);
  }
  let total = 0;
  const queue = [rootPid];
  while (queue.length > 0) {
    const pid = queue.shift();
    const self = table.find((row) => row.pid === pid);
    if (self) total += self.bytes;
    for (const child of children.get(pid) ?? []) queue.push(child.pid);
  }
  return total;
}

/**
 * Sample GPU utilization of one process while it runs, per engine type. The
 * counter instances embed the pid, so the measurement belongs to the encoder
 * and not to the desktop. On this driver QSV encode shows under the 3D engine,
 * which is exactly why every engine type is recorded instead of assuming
 * "VideoEncode". Returns null when no counter sample names the process.
 */
function startGpuSampler(pid) {
  const samplesFile = join(workDir, `gpu-${pid}-${Date.now()}.log`);
  const script = [
    `$target = ${pid}`,
    `$file = '${samplesFile.replace(/'/g, "''")}'`,
    'for ($i = 0; $i -lt 600; $i++) {',
    "  $counter = Get-Counter '\\GPU Engine(*)\\Utilization Percentage' -ErrorAction SilentlyContinue",
    '  $parts = @()',
    '  if ($counter) {',
    '    foreach ($sample in $counter.CounterSamples) {',
    `      if ($sample.InstanceName -match "pid_\${target}_" -and $sample.CookedValue -gt 0.01) {`,
    "        $engine = ($sample.InstanceName -split 'engtype_')[-1]",
    '        $parts += "$engine=$([math]::Round($sample.CookedValue, 2))"',
    '      }',
    '    }',
    '  }',
    '  if ($parts.Count -gt 0) { Add-Content -LiteralPath $file -Value ($parts -join ";") }',
    '  Start-Sleep -Milliseconds 400',
    '}',
  ].join('\n');
  const child = spawn('powershell', ['-NoProfile', '-Command', script], {
    stdio: ['ignore', 'ignore', 'ignore'],
  });
  return {
    stop: () => {
      child.kill();
      const output = existsSync(samplesFile) ? readFileSync(samplesFile, 'utf8') : '';
      try {
        unlinkSync(samplesFile);
      } catch {
        // A missing temp file is not an error.
      }
      const perEngine = {};
      for (const line of output.split(/\r?\n/)) {
        for (const part of line.split(';')) {
          const [engine, raw] = part.split('=');
          const value = Number(raw);
          if (!engine || !Number.isFinite(value)) continue;
          const entry = (perEngine[engine] ??= { samples: 0, sum: 0, peak: 0 });
          entry.samples += 1;
          entry.sum += value;
          entry.peak = Math.max(entry.peak, value);
        }
      }
      const engines = Object.fromEntries(
        Object.entries(perEngine).map(([engine, entry]) => [
          engine,
          {
            samples: entry.samples,
            average: Math.round((entry.sum / entry.samples) * 10) / 10,
            peak: Math.round(entry.peak * 10) / 10,
          },
        ]),
      );
      return Object.keys(engines).length === 0 ? null : engines;
    },
  };
}

async function measure(label, commandArgs) {
  const started = performance.now();
  let peak = 0;
  let timer;
  let gpu;
  const { done } = run('ffmpeg', commandArgs, {
    onExit: (child) => {
      gpu = startGpuSampler(child.pid);
      // Sample immediately: short encodes can finish before the first timer.
      try {
        peak = Math.max(peak, treeBytes(child.pid, processTable()));
      } catch {
        // A process that exits between samples is not an error.
      }
      timer = setInterval(() => {
        try {
          peak = Math.max(peak, treeBytes(child.pid, processTable()));
        } catch {
          // A process that exits between samples is not an error.
        }
      }, 250);
    },
  });
  const result = await done;
  clearInterval(timer);
  const wallMs = Math.round(performance.now() - started);
  const gpuUsage = gpu ? gpu.stop() : null;
  const bench = /bench: utime=([\d.]+)s stime=([\d.]+)s rtime=([\d.]+)s/.exec(result.stderr);
  const cpuSeconds = bench ? Number(bench[1]) + Number(bench[2]) : null;
  const logicalProcessors = cpus().length;
  const cpuCores = bench
    ? (Number(bench[1]) + Number(bench[2])) / Math.max(0.001, Number(bench[3]))
    : null;
  return {
    label,
    ok: result.code === 0,
    wallMs,
    cpuSeconds,
    /** CPU core-equivalents used on average (can exceed 1 on a multi-core machine). */
    cpuCores: cpuCores === null ? null : Math.round(cpuCores * 100) / 100,
    /** Fraction of the whole machine's logical processors used on average. */
    cpuMachineUtilization:
      cpuCores === null ? null : Math.round((cpuCores / logicalProcessors) * 1000) / 1000,
    logicalProcessors,
    gpuVideoEncode: gpuUsage,
    peakTreeMB: Math.round((peak / (1024 * 1024)) * 10) / 10,
    stderrTail: result.stderr.slice(-1_200),
  };
}

function probeMetrics(file, reference) {
  const size = statSync(file).size;
  const probe = (target) =>
    JSON.parse(
      spawnSync(
        'ffprobe',
        [
          '-v',
          'error',
          '-count_frames',
          '-select_streams',
          'v:0',
          '-show_entries',
          'stream=nb_read_frames,avg_frame_rate,width,height',
          '-of',
          'json',
          target,
        ],
        { encoding: 'utf8' },
      ).stdout,
    ).streams?.[0] ?? {};
  const stream = probe(file);
  const fidelity = (filter) => {
    const name = filter === 'vmaf' ? 'libvmaf' : filter;
    const graph = `[0:v]fps=${fps}[a];[1:v]fps=${fps}[b];[a][b]${name}`;
    const result = spawnSync(
      'ffmpeg',
      ['-hide_banner', '-i', file, '-i', reference, '-lavfi', graph, '-f', 'null', '-'],
      { encoding: 'utf8' },
    );
    const text = `${result.stdout}\n${result.stderr}`;
    if (filter === 'vmaf') {
      const match = /VMAF score:\s*([\d.]+)/.exec(text);
      return match ? Number(match[1]) : null;
    }
    if (filter === 'ssim') {
      const match = /SSIM.*All:([\d.]+)/.exec(text);
      return match ? Number(match[1]) : null;
    }
    const match = /PSNR.*average:([\d.]+)/.exec(text);
    return match ? Number(match[1]) : null;
  };
  const decode = spawnSync('ffmpeg', ['-v', 'error', '-i', file, '-f', 'null', '-'], {
    encoding: 'utf8',
  });
  return {
    bytes: size,
    width: stream.width,
    height: stream.height,
    frames: Number(stream.nb_read_frames),
    frameRate: stream.avg_frame_rate,
    decodes: decode.status === 0,
    psnr: fidelity('psnr'),
    ssim: fidelity('ssim'),
    vmaf: fidelity('vmaf'),
  };
}

// A lossless, deterministic source: the same clip for every candidate.
let workloadSource = 'testsrc2';
if (runDir) {
  const video = option('--video', join(runDir, 'demo.mp4'));
  if (!existsSync(video)) {
    console.error(`No video at ${video}; pass --video <file> or export the run first.`);
    process.exit(1);
  }
  const probe =
    JSON.parse(
      spawnSync(
        'ffprobe',
        [
          '-v',
          'error',
          '-select_streams',
          'v:0',
          '-show_entries',
          'stream=width,height,avg_frame_rate,duration',
          '-of',
          'json',
          video,
        ],
        { encoding: 'utf8' },
      ).stdout,
    ).streams?.[0] ?? {};
  width = Number(probe.width) || width;
  height = Number(probe.height) || height;
  const [numerator, denominator] = String(probe.avg_frame_rate ?? '30/1')
    .split('/')
    .map(Number);
  fps = denominator ? Math.round(numerator / denominator) : 30;
  seconds = Number(probe.duration) || seconds;
  workloadSource = `journey-run:${video}`;
  console.log(`Decoding ${video} to a lossless ${width}x${height}@${fps} source...`);
  const decode = spawnSync(
    'ffmpeg',
    [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-i',
      video,
      '-an',
      '-c:v',
      'ffv1',
      '-pix_fmt',
      'yuv420p',
      source,
    ],
    { encoding: 'utf8' },
  );
  if (decode.status !== 0) {
    console.error(decode.stderr);
    process.exit(1);
  }
} else {
  console.log(`Preparing a ${seconds}s ${width}x${height}@${fps} source...`);
  const sourceBuild = spawnSync(
    'ffmpeg',
    [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      `testsrc2=size=${width}x${height}:rate=${fps}:duration=${seconds}`,
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-qp',
      '0',
      '-pix_fmt',
      'yuv420p',
      source,
    ],
    { encoding: 'utf8' },
  );
  if (sourceBuild.status !== 0) {
    console.error(sourceBuild.stderr);
    process.exit(1);
  }
}
const frames = Math.round(seconds * fps);

const input = ['-y', '-hide_banner', '-loglevel', 'info', '-benchmark', '-i', source, '-an'];
const candidates = [
  {
    name: 'libx264-medium-crf18 (Journey default)',
    args: [
      '-c:v',
      'libx264',
      '-preset',
      'medium',
      '-crf',
      '18',
      '-pix_fmt',
      'yuv420p',
      '-movflags',
      '+faststart',
    ],
    hardware: false,
  },
  {
    name: 'libx264-veryfast-crf18',
    args: [
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-crf',
      '18',
      '-pix_fmt',
      'yuv420p',
      '-movflags',
      '+faststart',
    ],
    hardware: false,
  },
  {
    name: 'h264_qsv-global-quality18',
    args: [
      '-c:v',
      'h264_qsv',
      '-global_quality',
      '18',
      '-pix_fmt',
      'nv12',
      '-movflags',
      '+faststart',
    ],
    hardware: true,
  },
  {
    name: 'h264_qsv-global-quality22',
    args: [
      '-c:v',
      'h264_qsv',
      '-global_quality',
      '22',
      '-pix_fmt',
      'nv12',
      '-movflags',
      '+faststart',
    ],
    hardware: true,
  },
  {
    name: 'h264_mf-quality75',
    args: ['-c:v', 'h264_mf', '-quality', '75', '-pix_fmt', 'yuv420p', '-movflags', '+faststart'],
    hardware: true,
  },
].filter((candidate) => !only || only.some((name) => candidate.name.toLowerCase().includes(name)));
if (candidates.length === 0) {
  console.error('--only matched no candidate.');
  process.exit(1);
}

const results = [];
for (const candidate of candidates) {
  const output = join(workDir, `${candidate.name.replace(/[^a-z0-9]+/gi, '-')}.mp4`);
  const measured = await measure(candidate.name, [...input, ...candidate.args, output]);
  const entry = { name: candidate.name, hardware: candidate.hardware, ...measured };
  if (measured.ok) {
    entry.output = probeMetrics(output, source);
  } else {
    entry.output = null;
  }
  results.push(entry);
  const gpuSummary = measured.gpuVideoEncode
    ? Object.entries(measured.gpuVideoEncode)
        .map(([engine, usage]) => `${engine} ${usage.average.toFixed(1)}%`)
        .join(', ')
    : 'n/a';
  console.log(
    `${entry.ok ? 'ok  ' : 'FAIL'} ${candidate.name.padEnd(38)} ${String(measured.wallMs).padStart(6)}ms  cpu ${measured.cpuCores ?? '?'} cores  gpu ${gpuSummary}  ${entry.output ? `${(entry.output.bytes / 1024 / 1024).toFixed(1)}MB vmaf ${entry.output.vmaf ?? '?'}` : 'no output'}`,
  );
}

const report = {
  createdAt: new Date().toISOString(),
  workload: {
    seconds,
    width,
    height,
    fps,
    frames,
    source: workloadSource,
    sourceBytes: statSync(source).size,
  },
  platform: { platform: process.platform, node: process.version },
  // Journey's compositor currently always uses libx264; nothing is adopted here.
  softwareFallback: 'libx264-medium-crf18',
  results,
};
writeFileSync(jsonFile, `${JSON.stringify(report, null, 2)}\n`);
console.log(`\nWrote ${jsonFile}`);
