/**
 * Run a planning benchmark with a reproducible label.
 *
 * Usage: node scripts/benchmark-intelligence.mjs [--suite j015|hard]
 *        [--label <name>] [--with-model] [-- <vitest args>]
 *
 * --with-model (hard suite only) also runs the optional AI planner on the same
 * held-out tasks; it requires a configured provider: either JOURNEY_AI_PROVIDER
 * with its API key variable, or the legacy JOURNEY_AI_BASE_URL,
 * JOURNEY_AI_API_KEY and JOURNEY_AI_MODEL. Without it the comparison leaves the
 * model unmeasured.
 *
 * The benchmark is opt-in measurement, not an acceptance test: it writes a
 * machine-readable benchmark.json plus summary.md under
 * artifacts/j015[-hard]/<label>/ and records failures instead of hiding them.
 * Compare two runs with scripts/compare-benchmark.mjs.
 */
import { spawn } from 'node:child_process';
import { join } from 'node:path';

const args = process.argv.slice(2);
let label = new Date().toISOString().replace(/[:.]/g, '-');
let suite = 'j015';
let withModel = false;
const passthrough = [];
for (let index = 0; index < args.length; index += 1) {
  const arg = args[index];
  if (arg === '--label') {
    label = args[index + 1] ?? label;
    index += 1;
  } else if (arg === '--suite') {
    suite = args[index + 1] ?? suite;
    index += 1;
  } else if (arg === '--with-model') {
    withModel = true;
  } else if (arg === '--') {
    passthrough.push(...args.slice(index + 1));
    break;
  } else {
    passthrough.push(arg);
  }
}
if (suite !== 'j015' && suite !== 'hard') {
  console.error(`Unknown suite "${suite}": use j015 or hard.`);
  process.exit(2);
}
if (withModel && suite !== 'hard') {
  console.error('--with-model is only supported with --suite hard.');
  process.exit(2);
}
const testFile =
  suite === 'hard'
    ? 'tests/integration/hard-benchmark.test.ts'
    : 'tests/integration/intelligence-benchmark.test.ts';
const outputRoot = suite === 'hard' ? 'artifacts/j015-hard' : 'artifacts/j015';

const root = process.cwd();
const child = spawn(
  process.execPath,
  [join(root, 'node_modules', 'vitest', 'vitest.mjs'), 'run', testFile, ...passthrough],
  {
    stdio: 'inherit',
    env: {
      ...process.env,
      JOURNEY_BENCH: '1',
      JOURNEY_BENCH_LABEL: label,
      ...(withModel ? { JOURNEY_AI_BENCH: '1' } : {}),
    },
  },
);
const code = await new Promise((resolve) => child.on('exit', resolve));
console.log(`\nBenchmark suite: ${suite}  label: ${label}`);
console.log(`Report: ${outputRoot}/${label}/benchmark.json`);
process.exit(code ?? 0);
