/**
 * Run a paired selective-regeneration benchmark with a reproducible label.
 *
 * Usage: node scripts/benchmark-selective-regeneration.mjs [--label <name>]
 *        [--reps <n>] [--scenarios <ids|all>] [--keep] [-- <vitest args>]
 *
 * The benchmark runs real Chromium and FFmpeg for paired selective and full
 * replay workloads and writes benchmark.json plus summary.md under
 * artifacts/benchmarks/selective-regeneration/<label>/. It is opt-in
 * measurement, not an acceptance test.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const scenarioIds = [
  'small',
  'multiple',
  'large',
  'navigation',
  'scroll',
  'presentation-fallback',
  'viewport-fallback',
  'session-fallback',
  'reorder-fallback',
  'portrait-selective',
  'square-selective',
  'cancellation',
  'missing-artifacts',
  'cache-invalidation',
];
const usage = `Usage: node scripts/benchmark-selective-regeneration.mjs [--label <name>] [--reps <n>] [--scenarios <ids|all>] [--keep] [-- <vitest args>]

--label names the output folder (letters, digits, dot, underscore, hyphen; max 80).
--reps repeats each paired workload (integer 1-20, default 3).
--scenarios accepts comma-separated ids or "all" (default: small,multiple):
  ${scenarioIds.join(', ')}
--keep preserves temporary run directories for inspection.`;

function fail(message) {
  console.error(message);
  process.exit(2);
}

const args = process.argv.slice(2);
let label = new Date().toISOString().replace(/[:.]/g, '-');
let reps = 3;
let scenarios = 'small,multiple';
let keep = false;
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
  } else if (arg === '--reps') {
    const value = args[index + 1];
    if (value === undefined || value.startsWith('--') || value.trim() === '') {
      fail('--reps requires a value from 1 to 20.');
    }
    const parsed = Number(value);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 20) {
      fail('--reps must be an integer from 1 to 20.');
    }
    reps = parsed;
    index += 1;
  } else if (arg === '--scenarios') {
    const value = args[index + 1];
    if (value === undefined || value.startsWith('--') || value.trim() === '') {
      fail('--scenarios requires comma-separated scenario ids or "all".');
    }
    const entries = value === 'all' ? scenarioIds : value.split(',').map((entry) => entry.trim());
    const unknown = entries.filter((entry) => !scenarioIds.includes(entry));
    if (entries.length === 0 || unknown.length > 0) {
      fail(
        `Unknown scenario id(s): ${unknown.join(', ') || '(empty)'}. Allowed: ${scenarioIds.join(', ')} or all.`,
      );
    }
    scenarios = value
      .split(',')
      .map((entry) => entry.trim())
      .join(',');
    index += 1;
  } else if (arg === '--keep') {
    keep = true;
  } else if (arg === '--') {
    passthrough.push(...args.slice(index + 1));
    break;
  } else if (arg.startsWith('-')) {
    fail(`Unknown option "${arg}". Put extra vitest options after "--".`);
  } else {
    fail(`Unexpected argument "${arg}". Use --label, --reps and --scenarios for runner options.`);
  }
}

const testFile = 'tests/integration/selective-regeneration-benchmark.test.ts';
const vitestEntry = join(repoRoot, 'node_modules', 'vitest', 'vitest.mjs');
if (!existsSync(vitestEntry)) {
  fail(`Vitest entry not found at ${vitestEntry}. Run "pnpm install --frozen-lockfile" first.`);
}

const gitValue = (gitArgs) => {
  const result = spawnSync('git', ['-c', 'safe.directory=*', '-C', repoRoot, ...gitArgs], {
    encoding: 'utf8',
  });
  return result.status === 0 ? result.stdout.trim() : null;
};

const child = spawn(
  process.execPath,
  [vitestEntry, 'run', testFile, '--maxWorkers=1', ...passthrough],
  {
    cwd: repoRoot,
    stdio: 'inherit',
    env: {
      ...process.env,
      JOURNEY_SELECTIVE_BENCH: '1',
      JOURNEY_SELECTIVE_BENCH_LABEL: label,
      JOURNEY_SELECTIVE_BENCH_REPS: String(reps),
      JOURNEY_SELECTIVE_BENCH_SCENARIOS: scenarios,
      JOURNEY_SELECTIVE_BENCH_COMMIT: gitValue(['rev-parse', 'HEAD']) ?? '',
      JOURNEY_SELECTIVE_BENCH_BRANCH: gitValue(['rev-parse', '--abbrev-ref', 'HEAD']) ?? '',
      ...(keep ? { JOURNEY_SELECTIVE_BENCH_KEEP: '1' } : {}),
    },
  },
);
child.on('error', (error) => {
  console.error(`Could not start the benchmark: ${error.message}`);
  process.exit(1);
});
const code = await new Promise((resolveExit) => {
  child.on('exit', (exitCode) => resolveExit(exitCode ?? 1));
});
console.log(
  `\nSelective regeneration benchmark: label=${label} reps=${reps} scenarios=${scenarios}`,
);
console.log(
  `Report: ${join(repoRoot, 'artifacts', 'benchmarks', 'selective-regeneration', label, 'benchmark.json')}`,
);
process.exit(code ?? 0);
