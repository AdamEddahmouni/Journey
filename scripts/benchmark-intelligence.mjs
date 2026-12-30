/**
 * Run a planning benchmark with a reproducible label.
 *
 * Usage: node scripts/benchmark-intelligence.mjs
 *        [--suite j015|hard|planning-dev|planning-heldout|planning-sealed]
 *        [--label <name>] [--with-model] [-- <vitest args>]
 *
 * --with-model (hard suite only) also runs the optional AI planner on the same
 * held-out tasks; it requires JOURNEY_AI_BASE_URL, JOURNEY_AI_API_KEY and
 * JOURNEY_AI_MODEL. Without it the comparison leaves the model unmeasured.
 *
 * The benchmark is opt-in measurement, not an acceptance test: it writes a
 * machine-readable benchmark.json plus summary.md under
 * artifacts/j015[-hard]/<label>/ and records failures instead of hiding them.
 * Compare two runs with scripts/compare-benchmark.mjs.
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const usage = `Usage: node scripts/benchmark-intelligence.mjs [--suite j015|hard|planning-dev|planning-heldout|planning-sealed] [--label <name>] [--with-model] [-- <vitest args>]

--label names the output folder and accepts letters, digits, dot, underscore
and hyphen (maximum 80 characters). --with-model is valid only with --suite hard
and sends requests only to the configured provider endpoint. planning-dev uses
the development fixture corpus for tuning; planning-heldout measures the
held-out evaluation corpus; planning-sealed measures the fresh single-run
sealed evaluation corpus.`;

function fail(message) {
  console.error(message);
  process.exit(2);
}

const args = process.argv.slice(2);
let label = new Date().toISOString().replace(/[:.]/g, '-');
let suite = 'j015';
let withModel = false;
const passthrough = [];

for (let index = 0; index < args.length; index += 1) {
  const arg = args[index];
  if (arg === '--help' || arg === '-h') {
    console.log(usage);
    process.exit(0);
  } else if (arg === '--label') {
    const value = args[index + 1];
    if (value === undefined || value.startsWith('--') || value.trim() === '') {
      fail('--label requires a non-empty value.');
    }
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(value) || value.includes('..')) {
      fail(
        '--label must be 1-80 characters of letters, digits, dot, underscore or hyphen, without "..".',
      );
    }
    label = value;
    index += 1;
  } else if (arg === '--suite') {
    const value = args[index + 1];
    if (value === undefined || value.startsWith('--') || value.trim() === '') {
      fail(
        '--suite requires a value: j015, hard, planning-dev, planning-heldout or planning-sealed.',
      );
    }
    suite = value;
    index += 1;
  } else if (arg === '--with-model') {
    withModel = true;
  } else if (arg === '--') {
    passthrough.push(...args.slice(index + 1));
    break;
  } else if (arg.startsWith('-')) {
    fail(`Unknown option "${arg}". Put extra vitest options after "--".`);
  } else {
    fail(`Unexpected argument "${arg}". Use --label and --suite for runner options.`);
  }
}

if (!['j015', 'hard', 'planning-dev', 'planning-heldout', 'planning-sealed'].includes(suite)) {
  fail(
    `Unknown suite "${suite}": use j015, hard, planning-dev, planning-heldout or planning-sealed.`,
  );
}
if (withModel && suite !== 'hard') {
  fail('--with-model is only supported with --suite hard.');
}

const corpusSuite =
  suite === 'planning-heldout' ? 'heldout' : suite === 'planning-sealed' ? 'sealed' : 'development';
const testFile =
  suite === 'hard'
    ? 'tests/integration/hard-benchmark.test.ts'
    : suite.startsWith('planning-')
      ? 'tests/integration/planning-corpus.test.ts'
      : 'tests/integration/intelligence-benchmark.test.ts';
const outputRoot =
  suite === 'hard'
    ? 'artifacts/j015-hard'
    : suite.startsWith('planning-')
      ? 'artifacts/planning-corpus'
      : 'artifacts/j015';
const reportDir = suite.startsWith('planning-')
  ? join(repoRoot, outputRoot, corpusSuite, label)
  : join(repoRoot, outputRoot, label);
const vitestEntry = join(repoRoot, 'node_modules', 'vitest', 'vitest.mjs');
if (!existsSync(vitestEntry)) {
  fail(`Vitest entry not found at ${vitestEntry}. Run "pnpm install --frozen-lockfile" first.`);
}

const child = spawn(process.execPath, [vitestEntry, 'run', testFile, ...passthrough], {
  cwd: repoRoot,
  stdio: 'inherit',
  env: {
    ...process.env,
    JOURNEY_BENCH: '1',
    JOURNEY_BENCH_LABEL: label,
    ...(suite.startsWith('planning-')
      ? { JOURNEY_PLANNING_CORPUS: '1', JOURNEY_CORPUS_SUITE: corpusSuite }
      : {}),
    ...(withModel ? { JOURNEY_AI_BENCH: '1' } : {}),
  },
});
child.on('error', (error) => {
  console.error(`Could not start the benchmark: ${error.message}`);
  process.exit(1);
});
const code = await new Promise((resolveExit) => {
  child.on('exit', (exitCode) => {
    resolveExit(exitCode ?? 1);
  });
});
console.log(`\nBenchmark suite: ${suite}  label: ${label}`);
console.log(`Report: ${join(reportDir, 'benchmark.json')}`);
process.exit(code ?? 0);
