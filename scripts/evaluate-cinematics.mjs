/**
 * Evaluate deterministic cinematic direction on a fixed corpus.
 *
 * Usage:
 *   node scripts/evaluate-cinematics.mjs [--label <name>] [--out <dir>]
 *        [--baseline <report.json>]
 *
 * Runs tests/fixtures/cinematic/evaluate.test.ts through Vitest (source
 * imports, no build needed), writes artifacts/velocity/cinematics/<label>.json
 * and prints the summary. With --baseline it also prints before/after deltas.
 * The corpus is synthetic and fixed: plans and camera metrics are comparable
 * across code changes, not a claim about third-party applications.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] !== undefined ? args[index + 1] : fallback;
};
const label = option('--label', 'current');
const outDir = resolve(option('--out', join('artifacts', 'velocity', 'cinematics')));
const baselinePath = option('--baseline', null);
const output = join(outDir, `${label}.json`);
mkdirSync(outDir, { recursive: true });

const root = process.cwd();
const vitest = join(root, 'node_modules', 'vitest', 'vitest.mjs');
if (!existsSync(vitest)) {
  console.error('Vitest is not installed. Run pnpm install first.');
  process.exit(2);
}

const result = spawnSync(
  process.execPath,
  [vitest, 'run', 'tests/fixtures/cinematic/evaluate.test.ts'],
  {
    stdio: 'inherit',
    env: {
      ...process.env,
      JOURNEY_CINEMATICS: '1',
      JOURNEY_CINEMATICS_LABEL: label,
      JOURNEY_CINEMATICS_OUT: output,
    },
  },
);
if (result.status !== 0) process.exit(result.status ?? 1);
if (!existsSync(output)) {
  console.error(`Evaluation did not write ${output}.`);
  process.exit(1);
}

const report = JSON.parse(readFileSync(output, 'utf8'));
const keys = Object.keys(report.summary);

if (baselinePath) {
  const baseline = JSON.parse(readFileSync(resolve(baselinePath), 'utf8'));
  const rows = keys.map((key) => {
    const before = baseline.summary[key];
    const after = report.summary[key];
    const delta =
      typeof before === 'number' && typeof after === 'number'
        ? `${after - before >= 0 ? '+' : ''}${Math.round((after - before) * 1000) / 1000}`
        : '';
    return { metric: key, before, after, delta };
  });
  console.log(`\nBefore (${baseline.label ?? 'baseline'}) -> after (${label})`);
  for (const row of rows) {
    console.log(
      `${row.metric.padEnd(34)} ${String(row.before).padStart(10)} -> ${String(row.after).padStart(10)}  ${row.delta}`,
    );
  }
  const beforePath = join(outDir, `${label}-comparison.json`);
  writeFileSync(
    beforePath,
    `${JSON.stringify({ before: baseline.summary, after: report.summary, rows }, null, 2)}\n`,
  );
  console.log(`Comparison written to ${beforePath}`);
}

console.log(`\nRaw report: ${output}`);
