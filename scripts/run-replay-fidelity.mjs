/**
 * Cross-platform runner for the opt-in replay fidelity measurement.
 * Sets JOURNEY_FIDELITY=1 for the child process so the same command works in
 * PowerShell, cmd and POSIX shells: `pnpm replay:fidelity`.
 *
 * It records the smallest fixture run, re-exports it through replay and prints
 * the per-run drift report; the test fails when the documented tolerance is
 * exceeded. Pass --keep (or use `pnpm replay:fidelity:keep`) to retain the run
 * and its fidelity-report.json under artifacts/replay-fidelity/.
 *
 * The command is a fixed string - do not interpolate user or repository input
 * into it. `shell: true` is only needed so Windows resolves `pnpm` to `pnpm.cmd`.
 */
import { spawnSync } from 'node:child_process';

const keep = process.argv.includes('--keep');

const result = spawnSync(
  'pnpm exec vitest run tests/e2e/replay-fidelity.test.ts --reporter=verbose',
  {
    stdio: 'inherit',
    shell: true,
    env: {
      ...process.env,
      JOURNEY_FIDELITY: '1',
      ...(keep ? { JOURNEY_FIDELITY_KEEP: '1' } : {}),
    },
  },
);

if (result.error) {
  throw result.error;
}

process.exit(result.status ?? 1);
