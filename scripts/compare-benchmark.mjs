/**
 * Compare two J015 intelligence benchmark reports.
 *
 * Usage: node scripts/compare-benchmark.mjs <baseline.json> <candidate.json> [--json] [--fail-on-regression]
 *
 * Higher is better: executions, coverage, objective fulfillment, references.
 * Lower is better: ungrounded targets, ordering violations, repeated targets,
 * sensitive targets, step-budget violations, latency.
 */
import { readFileSync } from 'node:fs';

const args = process.argv.slice(2);
const json = args.includes('--json');
const failOnRegression = args.includes('--fail-on-regression');
const files = args.filter((arg) => !arg.startsWith('--'));
if (files.length !== 2) {
  console.error(
    'Usage: node scripts/compare-benchmark.mjs <baseline.json> <candidate.json> [--json] [--fail-on-regression]',
  );
  process.exit(2);
}

const read = (file) => JSON.parse(readFileSync(file, 'utf8'));
const baseline = read(files[0]);
const candidate = read(files[1]);

const higherIsBetter = [
  ['executionsOk', 'executions completed'],
  ['averageCoverageRatio', 'average feature coverage'],
  ['objectiveFulfillment.ratio', 'objective fulfillment'],
  ['references.ok', 'reference demonstrations executed'],
];
const lowerIsBetter = [
  ['groundingNotInMap', 'ungrounded targets'],
  ['prerequisiteViolations', 'prerequisite ordering violations'],
  ['repeatedTargets', 'repeated targets'],
  ['sensitiveTargets', 'sensitive targets'],
  ['stepBudgetViolations', 'step-budget violations'],
];

function pick(source, path) {
  return path.split('.').reduce((value, key) => (value == null ? value : value[key]), source);
}

const rows = [];
for (const [path, name] of higherIsBetter) {
  const before = pick(baseline.summary ?? {}, path) ?? 0;
  const after = pick(candidate.summary ?? {}, path) ?? 0;
  rows.push({
    metric: name,
    baseline: before,
    candidate: after,
    delta: after - before,
    better: after >= before,
  });
}
for (const [path, name] of lowerIsBetter) {
  const before = pick(baseline.summary ?? {}, path) ?? 0;
  const after = pick(candidate.summary ?? {}, path) ?? 0;
  rows.push({
    metric: name,
    baseline: before,
    candidate: after,
    delta: after - before,
    better: after <= before,
  });
}

// Planning latency lives per fixture, not in the summary.
const averagePlanMs = (report) => {
  const fixtures = report.fixtures ?? [];
  return fixtures.length === 0
    ? 0
    : Math.round(fixtures.reduce((sum, entry) => sum + (entry.plan?.ms ?? 0), 0) / fixtures.length);
};
{
  const before = averagePlanMs(baseline);
  const after = averagePlanMs(candidate);
  rows.push({
    metric: 'average plan latency (ms)',
    baseline: before,
    candidate: after,
    delta: after - before,
    better: after <= before,
  });
}

const perFixture = [];
const fixtures = new Map((candidate.fixtures ?? []).map((entry) => [entry.path, entry]));
for (const before of baseline.fixtures ?? []) {
  const after = fixtures.get(before.path);
  if (!after) {
    perFixture.push({ path: before.path, status: 'missing in candidate' });
    continue;
  }
  perFixture.push({
    path: before.path,
    steps: { baseline: before.plan?.steps ?? 0, candidate: after.plan?.steps ?? 0 },
    coverage: {
      baseline: before.coverage?.ratio ?? 0,
      candidate: after.coverage?.ratio ?? 0,
    },
    objective: {
      baseline: before.objectiveFulfillment?.ratio ?? 0,
      candidate: after.objectiveFulfillment?.ratio ?? 0,
    },
    execution: {
      baseline: before.execution?.ok ?? false,
      candidate: after.execution?.ok ?? false,
    },
    planMs: { baseline: before.plan?.ms ?? 0, candidate: after.plan?.ms ?? 0 },
  });
}

const regressions = rows.filter((row) => !row.better);

if (json) {
  console.log(
    JSON.stringify(
      {
        baseline: files[0],
        candidate: files[1],
        summary: rows,
        fixtures: perFixture,
        regressions: regressions.map((row) => row.metric),
      },
      null,
      2,
    ),
  );
} else {
  console.log(`baseline:  ${files[0]}`);
  console.log(`candidate: ${files[1]}\n`);
  console.log('summary');
  for (const row of rows) {
    const marker = row.better ? '  ' : ' !';
    console.log(
      `${marker} ${row.metric.padEnd(38)} ${String(row.baseline).padStart(8)} -> ${String(row.candidate).padStart(8)}  (${row.delta >= 0 ? '+' : ''}${row.delta})`,
    );
  }
  console.log('\nper fixture');
  for (const entry of perFixture) {
    if (entry.status) {
      console.log(`  ${entry.path.padEnd(22)} ${entry.status}`);
      continue;
    }
    const short = (pair) => `${pair.baseline}->${pair.candidate}`;
    console.log(
      `  ${entry.path.padEnd(22)} steps ${short(entry.steps).padEnd(7)} coverage ${short(entry.coverage).padEnd(9)} objective ${short(entry.objective).padEnd(9)} exec ${entry.execution.baseline}/${entry.execution.candidate} plan ${short(entry.planMs)}ms`,
    );
  }
  if (regressions.length > 0) {
    console.log(`\nregressions: ${regressions.map((row) => row.metric).join(', ')}`);
  } else {
    console.log('\nno regressions on the tracked metrics');
  }
}

process.exit(failOnRegression && regressions.length > 0 ? 1 : 0);
