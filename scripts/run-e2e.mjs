/**
 * Cross-platform runner for the opt-in end-to-end recording test.
 * Sets JOURNEY_E2E=1 for the child process so the same command works in
 * PowerShell, cmd and POSIX shells: `pnpm record:e2e`.
 */
import { spawnSync } from 'node:child_process';

const result = spawnSync('pnpm exec vitest run tests/e2e', {
  stdio: 'inherit',
  shell: true,
  env: { ...process.env, JOURNEY_E2E: '1' },
});

process.exit(result.status ?? 1);
