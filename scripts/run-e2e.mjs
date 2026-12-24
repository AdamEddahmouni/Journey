/**
 * Cross-platform runner for the opt-in end-to-end recording test.
 * Sets JOURNEY_E2E=1 for the child process so the same command works in
 * PowerShell, cmd and POSIX shells: `pnpm record:e2e`.
 *
 * Pass --keep (or use `pnpm record:e2e:keep`) to retain the exported video and
 * frames under artifacts/e2e/ for visual inspection.
 *
 * The command is a fixed string - do not interpolate user or repository input
 * into it. `shell: true` is only needed so Windows resolves `pnpm` to `pnpm.cmd`.
 */
import { spawnSync } from 'node:child_process';

const keep = process.argv.includes('--keep');

// One recording at a time: each test drives a browser, FFmpeg and disk
// together, and parallel recordings exhaust a laptop before they finish faster.
const result = spawnSync('pnpm exec vitest run tests/e2e --no-file-parallelism', {
  stdio: 'inherit',
  shell: true,
  env: {
    ...process.env,
    JOURNEY_E2E: '1',
    ...(keep ? { JOURNEY_E2E_KEEP: '1' } : {}),
  },
});

if (result.error) {
  throw result.error;
}

process.exit(result.status ?? 1);
