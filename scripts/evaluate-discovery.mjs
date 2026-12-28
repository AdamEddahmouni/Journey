/**
 * Fixed evaluation corpus for objective-aware discovery.
 *
 * Serves tests/fixtures/discovery-objective on loopback, runs the built
 * Explorer with Chromium for a set of fixed objectives, and compares the
 * plain (document-order) crawl with objective-aware ordering under the same
 * page, depth and settle bounds. Every report is scored with the same
 * `evaluateObjective` function from the built package.
 *
 * Usage: node scripts/evaluate-discovery.mjs [--out artifacts/velocity/discovery/evaluation.json]
 * Requires a prior `pnpm build`. Writes JSON plus a short table and never
 * exits non-zero for a coverage difference (differences are findings).
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { cpus, platform, release, totalmem, tmpdir } from 'node:os';
import { dirname, join, normalize, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const fixtureRoot = join(root, 'tests', 'fixtures', 'discovery-objective');
const distEntry = join(root, 'packages', 'core', 'dist', 'index.js');
const args = process.argv.slice(2);
const option = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] !== undefined ? args[index + 1] : fallback;
};
const outFile = option(
  '--out',
  join(root, 'artifacts', 'velocity', 'discovery', 'evaluation.json'),
);

let core;
try {
  core = await import(pathToFileURL(distEntry).href);
} catch (error) {
  console.error(`Cannot load built core from ${distEntry}. Run "pnpm build" first.`, error);
  process.exit(2);
}
if (typeof core.discover !== 'function' || typeof core.evaluateObjective !== 'function') {
  console.error('Built core is missing discover/evaluateObjective. Rebuild with "pnpm build".');
  process.exit(2);
}
const { DEFAULT_EXPLORER_OPTIONS, discover, evaluateObjective } = core;

let requests = 0;
const server = createServer(async (request, response) => {
  try {
    requests += 1;
    const pathname = new URL(request.url ?? '/', 'http://127.0.0.1').pathname;
    const relative = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).slice(1);
    const file = normalize(join(fixtureRoot, relative));
    if (!file.startsWith(fixtureRoot + sep) && file !== fixtureRoot + sep) {
      response.writeHead(403).end('Forbidden');
      return;
    }
    const data = await readFile(file);
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(data);
  } catch {
    response.writeHead(404).end('Not found');
  }
});
await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
const address = server.address();
if (!address || typeof address === 'string') throw new Error('Fixture server has no port.');
const origin = `http://127.0.0.1:${address.port}`;
const start = `${origin}/`;

const baseOptions = {
  ...DEFAULT_EXPLORER_OPTIONS,
  maxDepth: 1,
  settleMaxMs: 400,
  timeoutMs: 30_000,
  browserEngine: 'chromium',
  headless: true,
};

const objectives = [
  { objective: 'enterprise pricing and billing', maxPages: 3 },
  { objective: 'billing invoices and documentation', maxPages: 3 },
  { objective: 'product tour and documentation', maxPages: 4 },
];

const metrics = (result, objective) => {
  const report = result.diagnostics?.objective ?? evaluateObjective(result.pages, objective);
  const relevant = new Set(report.relevantPages);
  const pages = result.pages.map((page) => page.url);
  return {
    pagesVisited: pages.length,
    pageOrder: pages,
    unnecessaryPages: pages.filter((url) => !relevant.has(url)).length,
    relevantTargetsFound: report.relevantTargetCount,
    matchedTerms: report.matchedTerms,
    missingTerms: report.missingTerms,
    coverage: report.coverage,
    duplicates: (result.diagnostics?.duplicateContent ?? []).map((group) => group.urls),
    elapsedMs: result.diagnostics?.elapsedMs ?? null,
    cache: result.diagnostics?.cache ?? null,
  };
};

const results = [];
try {
  for (const { objective, maxPages } of objectives) {
    const options = { ...baseOptions, maxPages };
    const baseline = await discover(start, options);
    const baselineMetrics = metrics(baseline, objective);

    const cacheDir = mkdtempSync(join(tmpdir(), 'journey-discovery-eval-'));
    try {
      const aware = await discover(start, {
        ...options,
        objective,
        discoveryCache: { dir: cacheDir },
      });
      const awareMetrics = metrics(aware, objective);
      const repeat = await discover(start, { ...options, objective });
      const repeatMetrics = metrics(repeat, objective);
      const requestsBeforeWarm = requests;
      const warm = await discover(start, {
        ...options,
        objective,
        discoveryCache: { dir: cacheDir },
      });
      const warmMetrics = metrics(warm, objective);
      const repeatable =
        JSON.stringify(awareMetrics.pageOrder) === JSON.stringify(repeatMetrics.pageOrder) &&
        JSON.stringify(awareMetrics.matchedTerms) === JSON.stringify(repeatMetrics.matchedTerms) &&
        awareMetrics.coverage === repeatMetrics.coverage &&
        repeatMetrics.elapsedMs !== null;
      const warmNoBrowserRequests = requests === requestsBeforeWarm;
      results.push({
        objective,
        maxPages,
        baseline: baselineMetrics,
        objectiveAware: awareMetrics,
        repeat: repeatMetrics,
        warmCache: {
          ...warmMetrics,
          cache: warmMetrics.cache,
          noBrowserRequests: warmNoBrowserRequests,
        },
        delta: {
          coverage: Math.round((awareMetrics.coverage - baselineMetrics.coverage) * 1000) / 1000,
          relevantTargetsFound:
            awareMetrics.relevantTargetsFound - baselineMetrics.relevantTargetsFound,
          unnecessaryPages: awareMetrics.unnecessaryPages - baselineMetrics.unnecessaryPages,
        },
        repeatable,
      });
      console.log(
        `${objective.padEnd(40)} baseline cov ${baselineMetrics.coverage.toFixed(2)} -> objective cov ${awareMetrics.coverage.toFixed(2)}, targets ${baselineMetrics.relevantTargetsFound} -> ${awareMetrics.relevantTargetsFound}, unnecessary ${baselineMetrics.unnecessaryPages} -> ${awareMetrics.unnecessaryPages}, repeatable ${repeatable}, warm cache ${warmMetrics.cache?.hits ?? 0} hit(s) no-browser ${warmNoBrowserRequests}`,
      );
    } finally {
      rmSync(cacheDir, { recursive: true, force: true });
    }
  }
} finally {
  await new Promise((resolveClose) => {
    server.close(() => resolveClose());
    server.closeAllConnections?.();
  });
}

const average = (values) =>
  values.length === 0
    ? 0
    : Math.round((values.reduce((sum, value) => sum + value, 0) / values.length) * 1000) / 1000;
const report = {
  schemaVersion: 1,
  createdAt: new Date().toISOString(),
  host: {
    platform: platform(),
    release: release(),
    arch: process.arch,
    node: process.version,
    cpuCount: cpus().length,
    totalMemMB: Math.round(totalmem() / 1024 / 1024),
  },
  fixture:
    'tests/fixtures/discovery-objective (8 local pages, 1 duplicate-content pair, 1 two-tab page)',
  engine: 'chromium (Playwright headless)',
  methodology:
    'Same page/depth/settle bounds per objective; baseline crawls in document order, objective-aware ranks safe frontier links by transparent term matches (label weight 2, URL path weight 1); both scored with evaluateObjective. Elapsed is single-sample wall time inside discovery; cache warm check asserts no fixture HTTP requests.',
  summary: {
    meanBaselineCoverage: average(results.map((entry) => entry.baseline.coverage)),
    meanObjectiveCoverage: average(results.map((entry) => entry.objectiveAware.coverage)),
    meanBaselineRelevantTargets: average(
      results.map((entry) => entry.baseline.relevantTargetsFound),
    ),
    meanObjectiveRelevantTargets: average(
      results.map((entry) => entry.objectiveAware.relevantTargetsFound),
    ),
    meanBaselineUnnecessaryPages: average(results.map((entry) => entry.baseline.unnecessaryPages)),
    meanObjectiveUnnecessaryPages: average(
      results.map((entry) => entry.objectiveAware.unnecessaryPages),
    ),
    allRepeatable: results.every((entry) => entry.repeatable),
    allWarmCacheNoBrowserRequests: results.every((entry) => entry.warmCache.noBrowserRequests),
  },
  results,
};
mkdirSync(dirname(outFile), { recursive: true });
writeFileSync(outFile, `${JSON.stringify(report, null, 2)}\n`);
console.log(`\nSummary: ${JSON.stringify(report.summary)}`);
console.log(`Wrote ${outFile}`);
