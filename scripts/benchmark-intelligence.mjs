/**
 * Run the J015 intelligence benchmark with a reproducible label.
 *
 * Usage: node scripts/benchmark-intelligence.mjs [--label <name>] [-- <vitest args>]
 *
 * The benchmark is opt-in measurement, not an acceptance test: it writes a
 * machine-readable benchmark.json plus summary.md under
 * artifacts/j015/<label>/ and records failures instead of hiding them.
 * Compare two runs with scripts/compare-benchmark.mjs.
 */
import { spawn } from 'node:child_process';
import { join } from 'node:path';

const args = process.argv.slice(2);
let label = new Date().toISOString().replace(/[:.]/g, '-');
const passthrough = [];
for (let index = 0; index < args.length; index += 1) {
  const arg = args[index];
  if (arg === '--label') {
    label = args[index + 1] ?? label;
    index += 1;
  } else if (arg === '--') {
    passthrough.push(...args.slice(index + 1));
    break;
  } else {
    passthrough.push(arg);
  }
}

const root = process.cwd();
const child = spawn(
  process.execPath,
  [
    join(root, 'node_modules', 'vitest', 'vitest.mjs'),
    'run',
    'tests/integration/intelligence-benchmark.test.ts',
    ...passthrough,
  ],
  {
    stdio: 'inherit',
    env: { ...process.env, JOURNEY_BENCH: '1', JOURNEY_BENCH_LABEL: label },
  },
);
const code = await new Promise((resolve) => child.on('exit', resolve));
console.log(`\nBenchmark label: ${label}`);
console.log(`Report: artifacts/j015/${label}/benchmark.json`);
process.exit(code ?? 0);
