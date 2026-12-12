/**
 * Reproducible local performance measurements for Journey.
 *
 * Usage: node scripts/benchmark.mjs [outputFile]
 *
 * Every stage is measured on the same fixed workload (the landing fixture):
 * planning, recording (browser + capture + composition + encode), re-export,
 * alternative formats and stages, and CLI startup. Peak memory is sampled for
 * the whole process tree, not just Node's heap. Results are written as JSON and
 * printed as a table; numbers are comparable across runs because the workload
 * is fixed.
 */
import { spawn, spawnSync } from 'node:child_process';
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';

const root = process.cwd();
const cli = join(root, 'apps', 'cli', 'dist', 'bin.js');
const port = 4199;
const outputDir = join(root, 'artifacts', 'perf', 'runs');
const resultsFile = process.argv[2] ?? join(root, 'artifacts', 'perf', 'benchmark.json');
mkdirSync(outputDir, { recursive: true });
mkdirSync(dirname(resultsFile), { recursive: true });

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

/** Run the CLI once, measuring wall time and peak process-tree memory. */
async function run(label, args) {
  const started = performance.now();
  const child = spawn(process.execPath, [cli, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  child.stdout.on('data', (chunk) => (output += chunk));
  child.stderr.on('data', (chunk) => (output += chunk));
  let peak = 0;
  const timer = setInterval(() => {
    try {
      peak = Math.max(peak, treeBytes(child.pid, processTable()));
    } catch {
      // A process that exits between samples is not an error.
    }
  }, 100);
  const code = await new Promise((resolve) => child.on('exit', resolve));
  clearInterval(timer);
  const wallMs = Math.round(performance.now() - started);
  if (code !== 0) {
    throw new Error(`${label} failed with ${code}:\n${output.slice(-1500)}`);
  }
  return { label, wallMs, peakTreeMB: Math.round((peak / (1024 * 1024)) * 10) / 10, output };
}

function directoryBytes(directory) {
  if (!existsSync(directory)) return 0;
  let total = 0;
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    total += entry.isDirectory() ? directoryBytes(path) : statSync(path).size;
  }
  return total;
}

const measurements = [];
const push = (entry) => {
  measurements.push(entry);
  console.log(JSON.stringify(entry));
};

// A fixed workload served locally.
const server = spawn(
  process.execPath,
  [join(root, 'scripts', 'serve-fixtures.mjs'), 'tests/fixtures', String(port)],
  {
    stdio: 'ignore',
  },
);
await new Promise((resolve) => setTimeout(resolve, 800));
const origin = `http://127.0.0.1:${port}`;
const projectFile = join(outputDir, 'benchmark.journey.json');
writeFileSync(
  projectFile,
  JSON.stringify(
    {
      schemaVersion: 1,
      name: 'Benchmark',
      target: { url: `${origin}/landing/` },
      presentation: { width: 1280, height: 720, fps: 30, theme: 'dark', motion: 'smooth' },
      steps: [
        { id: 'step-001', action: 'navigate', url: `${origin}/landing/` },
        {
          id: 'step-002',
          action: 'scroll',
          target: { strategy: 'heading', name: 'Frequently asked questions' },
        },
        { id: 'step-003', action: 'wait', durationMs: 250 },
      ],
    },
    null,
    2,
  ),
);

try {
  // Startup: the fixed cost paid before any work.
  for (let index = 0; index < 3; index += 1) {
    const started = performance.now();
    spawnSync(process.execPath, [cli, '--version'], { stdio: 'ignore' });
    measurements.push({
      label: `startup --version #${index + 1}`,
      wallMs: Math.round(performance.now() - started),
    });
  }

  push(await run('doctor', ['doctor']));
  push(
    await run('plan (discovery + deterministic plan)', [
      'plan',
      `${origin}/landing/`,
      '-o',
      join(outputDir, 'planned.journey.json'),
    ]),
  );
  push(
    await run('record (capture + compose + encode)', [
      'record',
      projectFile,
      '-o',
      outputDir,
      '--pace',
      'fast',
    ]),
  );

  const runDir = readdirSync(outputDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.includes('benchmark'))
    .map((entry) => join(outputDir, entry.name))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
  push({
    label: 'run disk usage (MB)',
    bytes: directoryBytes(runDir),
    mb: Math.round((directoryBytes(runDir) / (1024 * 1024)) * 10) / 10,
  });

  push(await run('re-export MP4', ['export', runDir, '-o', join(runDir, 're-export.mp4')]));
  push(await run('re-export WebM', ['export', runDir, '--format', 'webm']));
  push(await run('re-export GIF', ['export', runDir, '--format', 'gif']));
  push(
    await run('re-export square 1080', [
      'export',
      runDir,
      '--size',
      '1080x1080',
      '-o',
      join(runDir, 'square.mp4'),
    ]),
  );
  push(
    await run('re-export portrait 1080x1920', [
      'export',
      runDir,
      '--size',
      '1080x1920',
      '-o',
      join(runDir, 'portrait.mp4'),
    ]),
  );
  push(await run('present (headless, auto-advance)', ['present', projectFile, '--headless']));

  writeFileSync(
    resultsFile,
    `${JSON.stringify({ date: new Date().toISOString(), platform: process.platform, node: process.version, measurements }, null, 2)}\n`,
  );
  console.log(`\nWrote ${resultsFile}`);
} finally {
  server.kill();
}
