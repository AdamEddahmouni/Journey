/**
 * Measure the peak memory of a whole Journey process tree, not just Node's
 * own RSS. Node's heap is a small part of a recording: Chromium renderers and
 * FFmpeg dominate. Samples every 100 ms and reports the peak sum.
 *
 * Usage: node scripts/measure-memory.mjs -- <command> [args...]
 * Example: node scripts/measure-memory.mjs -- node apps/cli/dist/bin.js export artifacts/runs/<run>
 */
import { spawn, spawnSync } from 'node:child_process';

const separator = process.argv.indexOf('--');
const command = separator >= 0 ? process.argv.slice(separator + 1) : [];
if (command.length === 0) {
  console.error('Usage: node scripts/measure-memory.mjs -- <command> [args...]');
  process.exit(2);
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
const child = spawn(command[0], command.slice(1), { stdio: 'inherit' });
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
    samples,
    intervalMs,
    peakTreeBytes: peak,
    peakTreeMB: Math.round((peak / (1024 * 1024)) * 10) / 10,
  };
  console.log(JSON.stringify(record, null, 2));
  process.exitCode = code ?? 1;
});
