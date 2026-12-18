/**
 * Compare two J015 intelligence benchmark reports.
 *
 * Usage: node scripts/compare-benchmark.mjs <baseline.json> <candidate.json> [--json] [--fail-on-regression]
 *
 * Higher is better: executions, coverage, objective fulfillment, references.
 * Lower is better: ungrounded targets, ordering violations, repeated targets,
 * sensitive targets, step-budget violations, latency.
 *
 * A metric is only compared when both reports actually measured it: a metric
 * that did not exist in an older baseline is reported as unmeasured, never as
 * zero. Latency is compared per fixture on the fixtures both runs share,
 * because the fixture set itself changes between checkpoints.
 */
import { readFileSync } from 'node:fs';

const args = process.argv.slice(2);
const json = args.includes('--json');
const failOnRegression = args.includes('--fail-on-regression');
const strictLatency = args.includes('--strict-latency');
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
  ['durationAccuracy', 'average duration accuracy'],
  ['durationEstimateAccuracy', 'average estimate accuracy'],
];
const lowerIsBetter = [
  ['groundingNotInMap', 'ungrounded targets'],
  ['prerequisiteViolations', 'prerequisite ordering violations'],
  ['repeatedTargets', 'repeated targets'],
  ['sensitiveTargets', 'sensitive targets'],
  ['stepBudgetViolations', 'step-budget violations'],
  ['continuityViolations', 'narrative continuity violations'],
];

function pick(source, path) {
  return path.split('.').reduce((value, key) => (value == null ? value : value[key]), source);
}

/**
 * One comparison row. `comparable` is false when either report has no number:
 * the metric is shown as unmeasured and can be neither an improvement nor a
 * regression.
 */
function row(metric, before, after, direction) {
  const comparable = typeof before === 'number' && typeof after === 'number';
  return {
    metric,
    baseline: comparable ? before : (before ?? null),
    candidate: comparable ? after : (after ?? null),
    delta: comparable ? after - before : null,
    comparable,
    better: comparable ? (direction === 'higher' ? after >= before : after <= before) : null,
  };
}

const rows = [];
for (const [path, name] of higherIsBetter) {
  rows.push(
    row(name, pick(baseline.summary ?? {}, path), pick(candidate.summary ?? {}, path), 'higher'),
  );
}
for (const [path, name] of lowerIsBetter) {
  rows.push(
    row(name, pick(baseline.summary ?? {}, path), pick(candidate.summary ?? {}, path), 'lower'),
  );
}

const baselineFixtures = baseline.fixtures ?? [];
const candidateFixtures = candidate.fixtures ?? [];
// Fixtures are identified by their stable id when present: several cases can
// share one application path, and pairing by path would compare the wrong
// pair (a short case against a long one).
const fixtureKey = (entry) => entry.id ?? entry.path;
const candidateByKey = new Map(candidateFixtures.map((entry) => [fixtureKey(entry), entry]));
const commonKeys = baselineFixtures.map(fixtureKey).filter((key) => candidateByKey.has(key));

// Latency is only meaningful on identical fixtures on a comparably loaded
// machine; it is reported separately from the quality metrics.
{
  const baseByKey = new Map(baselineFixtures.map((entry) => [fixtureKey(entry), entry]));
  // Only fixtures with a real number in BOTH reports count: a missing timing
  // must never be averaged in as zero.
  const timedKeys = commonKeys.filter(
    (key) =>
      typeof baseByKey.get(key)?.plan?.ms === 'number' &&
      typeof candidateByKey.get(key)?.plan?.ms === 'number',
  );
  const average = (byKey) =>
    timedKeys.length === 0
      ? undefined
      : Math.round(
          timedKeys.reduce((sum, key) => sum + byKey.get(key).plan.ms, 0) / timedKeys.length,
        );
  rows.push({
    ...row(
      `average plan latency (ms, ${timedKeys.length} shared fixtures)`,
      average(baseByKey),
      average(candidateByKey),
      'lower',
    ),
    // Wall time on a shared machine is not a quality metric: it is shown and
    // compared, but it only gates with --strict-latency.
    advisory: true,
  });
}

const perFixture = [];
for (const before of baselineFixtures) {
  const after = candidateByKey.get(fixtureKey(before));
  if (!after) {
    perFixture.push({ id: fixtureKey(before), status: 'missing in candidate' });
    continue;
  }
  perFixture.push({
    id: fixtureKey(before),
    steps: { baseline: before.plan?.steps, candidate: after.plan?.steps },
    coverage: { baseline: before.coverage?.ratio, candidate: after.coverage?.ratio },
    objective: {
      baseline: before.objectiveFulfillment?.ratio,
      candidate: after.objectiveFulfillment?.ratio,
    },
    execution: { baseline: before.execution?.ok, candidate: after.execution?.ok },
    planMs: { baseline: before.plan?.ms, candidate: after.plan?.ms },
  });
}
for (const after of candidateFixtures) {
  if (!baselineFixtures.some((entry) => fixtureKey(entry) === fixtureKey(after))) {
    perFixture.push({ id: fixtureKey(after), status: 'added in candidate' });
  }
}

const regressions = rows.filter(
  (entry) =>
    entry.comparable && entry.better === false && (strictLatency || entry.advisory !== true),
);
const unmeasured = rows.filter((entry) => !entry.comparable);
const fixtureSetsDiffer =
  baselineFixtures.length !== candidateFixtures.length ||
  commonKeys.length !== baselineFixtures.length;

if (json) {
  console.log(
    JSON.stringify(
      {
        baseline: files[0],
        candidate: files[1],
        summary: rows,
        fixtures: perFixture,
        sharedFixtures: commonKeys.length,
        fixtureSetsDiffer,
        regressions: regressions.map((entry) => entry.metric),
        unmeasured: unmeasured.map((entry) => entry.metric),
      },
      null,
      2,
    ),
  );
} else {
  console.log(`baseline:  ${files[0]}`);
  console.log(`candidate: ${files[1]}\n`);
  console.log('summary');
  for (const entry of rows) {
    if (!entry.comparable) {
      console.log(
        `  ? ${entry.metric.padEnd(48)} not measured in both reports (baseline ${entry.baseline ?? '-'}, candidate ${entry.candidate ?? '-'})`,
      );
      continue;
    }
    const marker = entry.advisory ? ' ~' : entry.better ? '  ' : ' !';
    console.log(
      `${marker} ${entry.metric.padEnd(48)} ${String(entry.baseline).padStart(8)} -> ${String(entry.candidate).padStart(8)}  (${entry.delta >= 0 ? '+' : ''}${entry.delta})`,
    );
  }
  if (fixtureSetsDiffer) {
    console.log(
      `\nnote: the fixture sets differ (baseline ${baselineFixtures.length}, candidate ${candidateFixtures.length}, shared ${commonKeys.length}); only shared fixtures are compared for latency.`,
    );
  }
  console.log('\nper fixture');
  for (const entry of perFixture) {
    if (entry.status) {
      console.log(`  ${entry.id.padEnd(22)} ${entry.status}`);
      continue;
    }
    // A missing measurement prints as `-`, never as a zero score.
    const short = (pair) => `${pair.baseline ?? '-'}->${pair.candidate ?? '-'}`;
    console.log(
      `  ${entry.id.padEnd(22)} steps ${short(entry.steps).padEnd(7)} coverage ${short(entry.coverage).padEnd(9)} objective ${short(entry.objective).padEnd(9)} exec ${entry.execution.baseline}/${entry.execution.candidate} plan ${short(entry.planMs)}ms`,
    );
  }
  if (unmeasured.length > 0) {
    console.log(`\nunmeasured (not zero): ${unmeasured.map((entry) => entry.metric).join(', ')}`);
  }
  console.log('\n(~ latency is advisory: compared but not gated without --strict-latency)');
  if (regressions.length > 0) {
    console.log(`regressions: ${regressions.map((entry) => entry.metric).join(', ')}`);
  } else {
    console.log('no regressions on the comparable metrics');
  }
}

process.exit(failOnRegression && regressions.length > 0 ? 1 : 0);
