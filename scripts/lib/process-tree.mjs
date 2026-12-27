/**
 * Process-tree sampling shared by the memory and engine benchmarks.
 *
 * Windows samples use one asynchronous PowerShell CIM query per snapshot
 * (WorkingSetSize, UserModeTime and KernelModeTime in 100 ns units). Linux
 * samples read /proc directly - no `ps` spawn: RSS is pages x 4096 bytes and
 * CPU ticks are converted with the Linux x86-64 USER_HZ of 100.
 *
 * Totals cover the root pid and every live descendant. Working sets count
 * shared pages once per process (the OS accounting, not private bytes) and CPU
 * time is cumulative per process, so a process that exits between samples is
 * no longer counted; peak CPU is the largest summed value seen in one sample.
 * Sampling is asynchronous so a slow query never blocks the benchmark's own
 * timing.
 */
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { delimiter, join } from 'node:path';

const WINDOWS_CPU_PER_MS = 10_000;
const LINUX_CLOCK_TICKS_PER_SECOND = 100;
const LINUX_PAGE_BYTES = 4096;

/**
 * Windows resolves `pnpm` through a `pnpm.cmd` shim, which spawn cannot run
 * without a shell. Resolve the first PATH entry with a PATHEXT extension so a
 * command that works in the terminal also works here.
 */
export function resolveExecutable(name) {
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

function runPowerShell(script) {
  return new Promise((resolve) => {
    execFile(
      'powershell',
      ['-NoProfile', '-Command', script],
      { encoding: 'utf8', timeout: 15_000, windowsHide: true, maxBuffer: 64 * 1024 * 1024 },
      (error, stdout) => {
        // A failed query is an empty sample, never a crash: the benchmark's
        // root process may be exiting while the snapshot runs.
        resolve(error ? '' : (stdout ?? ''));
      },
    );
  });
}

function windowsTableScript(commandLine) {
  const fields = [
    'pid = [int]$_.ProcessId',
    'ppid = [int]$_.ParentProcessId',
    'bytes = [int64]$_.WorkingSetSize',
    'cpu100ns = [int64]([int64]$_.UserModeTime + [int64]$_.KernelModeTime)',
    ...(commandLine ? ['cmd = [string]$_.CommandLine'] : []),
  ];
  return (
    `$ErrorActionPreference = 'SilentlyContinue'; ` +
    'Get-CimInstance Win32_Process | ForEach-Object { ' +
    `[pscustomobject]@{ ${fields.join('; ')} } ` +
    '} | ConvertTo-Json -Compress -Depth 2'
  );
}

async function listWindowsProcesses(commandLine) {
  const stdout = await runPowerShell(windowsTableScript(commandLine));
  if (stdout.trim() === '') return [];
  let parsed;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    // A truncated or interleaved PowerShell reply is an empty sample.
    return [];
  }
  const rows = Array.isArray(parsed) ? parsed : [parsed];
  const table = [];
  for (const row of rows) {
    const pid = Number(row?.pid);
    const ppid = Number(row?.ppid);
    if (!Number.isFinite(pid) || !Number.isFinite(ppid)) continue;
    table.push({
      pid,
      ppid,
      bytes: Number(row?.bytes) || 0,
      cpuMs: (Number(row?.cpu100ns) || 0) / WINDOWS_CPU_PER_MS,
      commandLine: typeof row?.cmd === 'string' ? row.cmd : '',
    });
  }
  return table;
}

/** Parse /proc/<pid>/stat after the parenthesised command name. */
function parseLinuxStat(pid, stat) {
  const close = stat.lastIndexOf(')');
  if (close < 0) return null;
  const fields = stat
    .slice(close + 2)
    .trim()
    .split(/\s+/);
  // Fields after `)`: state(3) ppid(4) ... utime(14) stime(15) ... rss(24).
  const ppid = Number(fields[1]);
  const utime = Number(fields[11]);
  const stime = Number(fields[12]);
  const rssPages = Number(fields[21]);
  if (![ppid, utime, stime, rssPages].every(Number.isFinite)) return null;
  return {
    pid,
    ppid,
    bytes: rssPages * LINUX_PAGE_BYTES,
    cpuMs: ((utime + stime) * 1000) / LINUX_CLOCK_TICKS_PER_SECOND,
  };
}

async function listLinuxProcesses(commandLine) {
  let entries;
  try {
    entries = await readdir('/proc');
  } catch {
    return [];
  }
  const table = [];
  for (const entry of entries) {
    if (!/^\d+$/.test(entry)) continue;
    const pid = Number(entry);
    let stat;
    try {
      stat = await readFile(`/proc/${entry}/stat`, 'utf8');
    } catch {
      // The process exited between readdir and read.
      continue;
    }
    const row = parseLinuxStat(pid, stat);
    if (!row) continue;
    let command = '';
    if (commandLine) {
      try {
        command = (await readFile(`/proc/${entry}/cmdline`, 'utf8')).replace(/\0/g, ' ').trim();
      } catch {
        // An exited process has no command line left to read.
      }
    }
    table.push({ ...row, commandLine: command });
  }
  return table;
}

/**
 * Every process as `{ pid, ppid, bytes, cpuMs, commandLine }`. `commandLine`
 * is empty unless requested (reading it for every process costs extra I/O).
 */
export async function listProcesses(options = {}) {
  const commandLine = options.commandLine === true;
  if (process.platform === 'win32') return listWindowsProcesses(commandLine);
  if (process.platform === 'linux') return listLinuxProcesses(commandLine);
  return [];
}

/** Sum memory and CPU time over the root pid and every live descendant. */
export function treeTotals(rootPid, table) {
  const byPid = new Map(table.map((row) => [row.pid, row]));
  const children = new Map();
  for (const row of table) {
    const list = children.get(row.ppid) ?? [];
    list.push(row.pid);
    children.set(row.ppid, list);
  }
  let bytes = 0;
  let cpuMs = 0;
  const seen = new Set();
  const queue = [rootPid];
  while (queue.length > 0) {
    const pid = queue.shift();
    if (seen.has(pid)) continue;
    seen.add(pid);
    const self = byPid.get(pid);
    if (self) {
      bytes += self.bytes;
      cpuMs += self.cpuMs;
    }
    for (const child of children.get(pid) ?? []) queue.push(child);
  }
  return { bytes, cpuMs };
}

/**
 * Sample the tree under `rootPid` immediately (unless `immediate: false`) and
 * then every `intervalMs`. `sampleNow()` forces a fresh snapshot (useful while
 * a short-lived browser is still open); `stop()` clears the timer, awaits any
 * in-flight snapshot and returns the peaks.
 */
export function startProcessTreeSampler(rootPid, options = {}) {
  const intervalMs = options.intervalMs ?? 100;
  const immediate = options.immediate !== false;
  let peakBytes = 0;
  let peakCpuMs = 0;
  let samples = 0;
  let inFlight = null;
  let stopped = false;

  const runSample = () => {
    if (inFlight) return inFlight;
    const current = (async () => {
      try {
        const table = await listProcesses();
        const totals = treeTotals(rootPid, table);
        peakBytes = Math.max(peakBytes, totals.bytes);
        peakCpuMs = Math.max(peakCpuMs, totals.cpuMs);
        samples += 1;
      } catch {
        // Sampling is best-effort: an exited process or failed query is skipped.
      }
    })();
    inFlight = current;
    void current.finally(() => {
      if (inFlight === current) inFlight = null;
    });
    return current;
  };

  if (immediate) void runSample();
  const timer = setInterval(() => {
    void runSample();
  }, intervalMs);
  timer.unref?.();

  const sampleNow = async () => {
    if (inFlight) await inFlight.catch(() => {});
    await runSample();
  };

  const stop = async () => {
    if (!stopped) {
      stopped = true;
      clearInterval(timer);
    }
    if (inFlight) await inFlight.catch(() => {});
    return {
      peakBytes,
      peakCpuMs,
      samples,
      intervalMs,
      platform: process.platform,
    };
  };

  return { sampleNow, stop };
}
