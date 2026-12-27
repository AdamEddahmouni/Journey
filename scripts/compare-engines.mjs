#!/usr/bin/env node
/**
 * Compare two benchmark-engines.mjs reports (Journey Next Engine, Phase 2).
 *
 * Usage:
 *   node scripts/compare-engines.mjs <chromium.json> <blood.json> [--json]
 *
 * The comparer refuses cross-machine comparisons: both reports must come from
 * the same operating-system environment, Node version, CPU model and memory
 * (the fields in `host`). Chromium launched on Windows and Blood attached in
 * WSL2 are different hosts, so their numbers are never placed side by side.
 * Startup rows keep launch, attach and cold start separate: attach time is not
 * a browser launch time.
 */
import { readFileSync } from 'node:fs';

const args = process.argv.slice(2);
const json = args.includes('--json');
const files = args.filter((arg) => !arg.startsWith('--'));
if (files.length !== 2) {
  console.error('Usage: node scripts/compare-engines.mjs <chromium.json> <blood.json> [--json]');
  process.exit(2);
}

const read = (file) => {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    console.error(
      `Cannot read benchmark report ${file}: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exit(2);
  }
};
const first = read(files[0]);
const second = read(files[1]);
for (const report of [first, second]) {
  if (report.schemaVersion !== 1 || (report.engine !== 'chromium' && report.engine !== 'blood')) {
    console.error('Both inputs must be benchmark-engines.mjs schemaVersion 1 reports.');
    process.exit(2);
  }
}
if (first.engine === second.engine) {
  console.error(
    `Both reports are for engine "${first.engine}"; pass one chromium and one blood report.`,
  );
  process.exit(2);
}
const chromium = first.engine === 'chromium' ? first : second;
const blood = first.engine === 'blood' ? first : second;

const HOST_FIELDS = ['platform', 'release', 'arch', 'node', 'cpuModel', 'cpuCount', 'totalMemMB'];
const hostDiffs = HOST_FIELDS.filter(
  (field) => JSON.stringify(chromium.host?.[field]) !== JSON.stringify(blood.host?.[field]),
);
if (hostDiffs.length > 0) {
  console.error('Refusing to compare: the reports come from different environments.');
  for (const field of hostDiffs) {
    console.error(
      `  ${field}: chromium=${JSON.stringify(chromium.host?.[field])} blood=${JSON.stringify(blood.host?.[field])}`,
    );
  }
  console.error(
    'Run both engines in one environment (scripts/benchmark-engines.mjs inside WSL2 Ubuntu for both) before comparing.',
  );
  process.exit(2);
}

const notes = [];
if (JSON.stringify(chromium.versions) !== JSON.stringify(blood.versions)) {
  notes.push(
    `Versions differ between reports: chromium=${JSON.stringify(chromium.versions)} blood=${JSON.stringify(blood.versions)}`,
  );
}
for (const report of [chromium, blood]) {
  if ((report.errors ?? []).length > 0) {
    notes.push(`${report.engine} report recorded errors: ${report.errors.join('; ')}`);
  }
}

const rows = [];
const numberOr = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const ratioOf = (chromiumValue, bloodValue) =>
  chromiumValue !== null && bloodValue !== null && chromiumValue > 0
    ? Math.round((bloodValue / chromiumValue) * 100) / 100
    : null;
const row = (metric, chromiumValue, bloodValue, note = '') => {
  rows.push({
    metric,
    chromium: chromiumValue,
    blood: bloodValue,
    bloodOverChromium: ratioOf(chromiumValue, bloodValue),
    note,
  });
};

// --- startup -----------------------------------------------------------------
const chromiumStartup = chromium.modes?.startup;
const bloodStartup = blood.modes?.startup;
if (chromiumStartup?.mode === 'chromium-launch' && bloodStartup?.mode === 'blood-attach') {
  row(
    'startup launch/attach median (ms)',
    numberOr(chromiumStartup.launch?.medianMs),
    numberOr(bloodStartup.attach?.medianMs),
    'Chromium process launch vs Blood attach to a running server',
  );
  row(
    'startup launch/attach p95 (ms)',
    numberOr(chromiumStartup.launch?.p95Ms),
    numberOr(bloodStartup.attach?.p95Ms),
    'Chromium process launch vs Blood attach to a running server',
  );
  row(
    'startup launch/attach min (ms)',
    numberOr(chromiumStartup.launch?.minMs),
    numberOr(bloodStartup.attach?.minMs),
  );
  const coldTotals = (bloodStartup.coldStart ?? [])
    .map((entry) => entry.totalMs)
    .filter(Number.isFinite);
  if (coldTotals.length > 0) {
    const sortedCold = [...coldTotals].sort((a, b) => a - b);
    const coldMedian =
      sortedCold.length % 2 === 1
        ? sortedCold[(sortedCold.length - 1) / 2]
        : (sortedCold[sortedCold.length / 2 - 1] + sortedCold[sortedCold.length / 2]) / 2;
    row(
      'startup cold total median (ms)',
      numberOr(chromiumStartup.launch?.medianMs),
      Math.round(coldMedian * 10) / 10,
      `Chromium launch vs Blood server start + attach (${sortedCold.length} cold starts)`,
    );
  } else {
    row(
      'startup cold total median (ms)',
      numberOr(chromiumStartup.launch?.medianMs),
      null,
      'no cold starts in the Blood report',
    );
  }
  row(
    'startup peak process-tree memory median (MB)',
    numberOr(chromiumStartup.peakTreeMB?.median),
    numberOr(bloodStartup.peakTreeMB?.median),
    'Node process tree only; the Blood server is external and not counted here',
  );
} else {
  notes.push(
    'Startup mode missing or not in the expected chromium-launch/blood-attach shape; startup rows omitted.',
  );
}

// --- discovery ---------------------------------------------------------------
const discoveryOf = (report) =>
  new Map((report.modes?.discovery ?? []).map((entry) => [entry.pages, entry]));
const chromiumDiscovery = discoveryOf(chromium);
const bloodDiscovery = discoveryOf(blood);
const discoveryPages = [...new Set([...chromiumDiscovery.keys(), ...bloodDiscovery.keys()])].sort(
  (a, b) => a - b,
);
for (const pages of discoveryPages) {
  const left = chromiumDiscovery.get(pages);
  const right = bloodDiscovery.get(pages);
  row(
    `discovery ${pages} page(s) median wall (ms)`,
    numberOr(left?.wall?.medianMs),
    numberOr(right?.wall?.medianMs),
  );
  row(
    `discovery ${pages} page(s) p95 wall (ms)`,
    numberOr(left?.wall?.p95Ms),
    numberOr(right?.wall?.p95Ms),
  );
  row(
    `discovery ${pages} page(s) peak process-tree memory median (MB)`,
    numberOr(left?.peakTreeMB?.median),
    numberOr(right?.peakTreeMB?.median),
    'Node process tree only; the Blood server is external',
  );
  const leftVisited = (left?.pagesVisited ?? []).join('/');
  const rightVisited = (right?.pagesVisited ?? []).join('/');
  if (left && right && leftVisited !== rightVisited) {
    notes.push(
      `Discovery ${pages}: pages visited differ (chromium ${leftVisited}, blood ${rightVisited}).`,
    );
  }
}

// --- parallel ----------------------------------------------------------------
const parallelOf = (report) =>
  new Map((report.modes?.parallel ?? []).map((entry) => [entry.parallel, entry]));
const chromiumParallel = parallelOf(chromium);
const bloodParallel = parallelOf(blood);
for (const count of [...new Set([...chromiumParallel.keys(), ...bloodParallel.keys()])].sort(
  (a, b) => a - b,
)) {
  const left = chromiumParallel.get(count);
  const right = bloodParallel.get(count);
  row(
    `parallel ${count} discovery job(s) wall (ms)`,
    numberOr(left?.wallMs),
    numberOr(right?.wallMs),
    'Single batch measurement; 10-page scale fixture per job',
  );
  if ((left?.failed ?? 0) !== (right?.failed ?? 0)) {
    notes.push(
      `Parallel ${count}: failed jobs differ (chromium ${left?.failed ?? 0}, blood ${right?.failed ?? 0}).`,
    );
  }
}

// --- leak --------------------------------------------------------------------
const chromiumLeak = chromium.modes?.leak;
const bloodLeak = blood.modes?.leak;
if (chromiumLeak || bloodLeak) {
  const cell = (leak) =>
    leak ? `${leak.completed}/${leak.cyclesRequested} cycles, failures ${leak.failures}` : null;
  rows.push({
    metric: 'leak cycles completed',
    chromium: cell(chromiumLeak),
    blood: cell(bloodLeak),
    bloodOverChromium: null,
    note: 'Repeated launch/attach, context, page load and close',
  });
  row(
    'leak Node process-tree slope (MB / 10 cycles)',
    numberOr(chromiumLeak?.tree?.slopeMBPer10Cycles),
    numberOr(bloodLeak?.tree?.slopeMBPer10Cycles),
  );
  row(
    'leak Blood server memory first -> last (MB)',
    null,
    bloodLeak?.bloodServer
      ? `${bloodLeak.bloodServer.firstMB} -> ${bloodLeak.bloodServer.lastMB}`
      : null,
    'External long-lived Blood server; Chromium has no equivalent process',
  );
}

const output = {
  comparable: true,
  host: chromium.host,
  versions: { chromium: chromium.versions, blood: blood.versions },
  date: { chromium: chromium.date, blood: blood.date },
  files:
    first.engine === 'chromium'
      ? { chromium: files[0], blood: files[1] }
      : { chromium: files[1], blood: files[0] },
  rows,
  notes,
};

if (json) {
  console.log(JSON.stringify(output, null, 2));
} else {
  console.log(
    `Paired host: ${chromium.host.platform} ${chromium.host.release} ${chromium.host.arch}, Node ${chromium.host.node}, ${chromium.host.cpuModel} x${chromium.host.cpuCount}`,
  );
  console.log(`Chromium report: ${chromium.date}  |  Blood report: ${blood.date}`);
  const header = ['Metric', 'Chromium', 'Blood', 'Blood/Chromium'];
  const table = rows.map((entry) => [
    entry.metric,
    entry.chromium ?? '-',
    entry.blood ?? '-',
    entry.bloodOverChromium === null ? '-' : `x${entry.bloodOverChromium}`,
  ]);
  const widths = header.map((title, index) =>
    Math.max(title.length, ...table.map((cells) => String(cells[index]).length)),
  );
  const line = (cells) => cells.map((cell, index) => String(cell).padEnd(widths[index])).join('  ');
  console.log(line(header));
  console.log(widths.map((width) => '-'.repeat(width)).join('  '));
  for (const entry of table) console.log(line(entry));
  for (const entry of rows) {
    if (entry.note) console.log(`  ${entry.metric}: ${entry.note}`);
  }
  for (const note of notes) console.log(`Note: ${note}`);
}
