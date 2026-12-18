/**
 * Measure the peak memory and wall time of a whole Journey process tree, not
 * just Node's own RSS. Node's heap is a small part of a recording: Chromium
 * renderers and FFmpeg dominate. Samples every 100 ms and reports the peak sum.
 *
 * Usage: node scripts/measure-memory.mjs -- <command> [args...]
 * Example: node scripts/measure-memory.mjs -- node apps/cli/dist/bin.js export artifacts/runs/<run>
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { delimiter, join } from 'node:path';

const separator = process.argv.indexOf('--');
const command = separator >= 0 ? process.argv.slice(separator + 1) : [];
if (command.length === 0) {
  console.error('Usage: node scripts/measure-memory.mjs -- <command> [args...]');
  process.exit(2);
}

/**
 * Windows resolves `pnpm` through a `pnpm.cmd` shim, which spawn cannot run
 * without a shell. Resolve the first PATH entry with a PATHEXT extension so a
 * command that works in the terminal also works here.
 */
function resolveExecutable(name) {
  if (process.platform !== 'win32' || /[\\/]/.test(name) || /\.[a-z0-9]+$/i.test(name)) return name;
  const extensions = (process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD')
    .split(';')
    .filter(Boolean)
    .map((extension) => extension.toLowerCase());
  for (const directory of (process.env.PATH ?? '').split(delimiter)) {
    if (!directory) continue;
    for (const extension of extensions) {
      const candidate = join(directory, `${name}${extension}`);
      if (existsSync(candidate)) return candidate;
    }
  }
  return name;
}

/** All processes as { pid, ppid, bytes } using the platform's own tooling. */
function processTable() {
  if (process.platform === 'win32') {
    const result = spawnSync(
      'powershell',
      [
        '-NoProfile',
        '-Command',
        'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $($_.WorkingSetSize)" }',
      ],
      { encoding: 'utf8' },
    );
    return parseTable(result.stdout ?? '');
  }
  const result = spawnSync('ps', ['-eo', 'pid=,ppid=,rss='], { encoding: 'utf8' });
  return parseTable(result.stdout ?? '', 1024);
}

function parseTable(output, unit = 1) {
  const rows = [];
  for (const line of output.split(/\r?\n/)) {
    const [pid, ppid, bytes] = line.trim().split(/\s+/).map(Number);
    if (!Number.isFinite(pid) || !Number.isFinite(ppid) || !Number.isFinite(bytes)) continue;
    rows.push({ pid, ppid, bytes: bytes * unit });
  }
  return rows;
}

/** Sum the working set of the root process and every descendant. */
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

// Sampling spawns a platform process table query, so a long run can use a
// coarser interval: JOURNEY_MEMORY_INTERVAL_MS=3000.
const intervalMs = Number(process.env.JOURNEY_MEMORY_INTERVAL_MS ?? 100);
const startedAt = Date.now();
const executable = resolveExecutable(command[0]);
// A .cmd/.bat shim (pnpm, npm) cannot be spawned directly on Windows; it has
// to go through the command interpreter.
const isBatch = process.platform === 'win32' && /\.(cmd|bat)$/i.test(executable);
const child = isBatch
  ? spawn(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', executable, ...command.slice(1)], {
      stdio: 'inherit',
    })
  : spawn(executable, command.slice(1), { stdio: 'inherit' });
let peak = 0;
let samples = 0;
const timer = setInterval(() => {
  try {
    const total = treeBytes(child.pid, processTable());
    peak = Math.max(peak, total);
    samples += 1;
  } catch {
    // A process that exits between sampling steps is not an error.
  }
}, intervalMs);

child.on('exit', (code) => {
  clearInterval(timer);
  const record = {
    command: command.join(' '),
    platform: process.platform,
    durationMs: Date.now() - startedAt,
    exitCode: code ?? 1,
    samples,
    intervalMs,
    peakTreeBytes: peak,
    peakTreeMB: Math.round((peak / (1024 * 1024)) * 10) / 10,
  };
  console.log(JSON.stringify(record, null, 2));
  process.exitCode = code ?? 1;
});
