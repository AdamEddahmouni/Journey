/**
 * Measure the peak memory, CPU time and wall time of a whole Journey process
 * tree, not just Node's own RSS. Node's heap is a small part of a recording:
 * Chromium renderers and FFmpeg dominate. Samples every 100 ms and reports the
 * peak sum. The platform sampling lives in scripts/lib/process-tree.mjs.
 *
 * Usage: node scripts/measure-memory.mjs -- <command> [args...]
 * Example: node scripts/measure-memory.mjs -- node apps/cli/dist/bin.js export artifacts/runs/<run>
 */
import { spawn } from 'node:child_process';
import { resolveExecutable, startProcessTreeSampler } from './lib/process-tree.mjs';

const separator = process.argv.indexOf('--');
const command = separator >= 0 ? process.argv.slice(separator + 1) : [];
if (command.length === 0) {
  console.error('Usage: node scripts/measure-memory.mjs -- <command> [args...]');
  process.exit(2);
}

// Sampling runs a platform query per snapshot (PowerShell on Windows), so a
// long run can use a coarser interval: JOURNEY_MEMORY_INTERVAL_MS=3000.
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
const sampler = startProcessTreeSampler(child.pid ?? -1, { intervalMs });
let reported = false;

function report(exitCode, spawnError) {
  if (reported) return;
  reported = true;
  void sampler.stop().then((summary) => {
    const record = {
      command: command.join(' '),
      platform: process.platform,
      durationMs: Date.now() - startedAt,
      exitCode,
      samples: summary.samples,
      intervalMs: summary.intervalMs,
      peakTreeBytes: summary.peakBytes,
      peakTreeMB: Math.round((summary.peakBytes / (1024 * 1024)) * 10) / 10,
      peakTreeCpuMs: Math.round(summary.peakCpuMs),
      cpuNote:
        'Summed live-tree CPU time at each sample: Windows CIM 100 ns units, Linux /proc ticks at 100 Hz.',
    };
    if (spawnError) record.error = spawnError;
    console.log(JSON.stringify(record, null, 2));
    process.exitCode = exitCode;
  });
}

child.on('error', (error) => {
  report(1, error instanceof Error ? error.message : String(error));
});
child.on('exit', (code) => {
  report(code ?? 1);
});
