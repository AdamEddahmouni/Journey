/**
 * Bounded parallel discovery benchmark and qualification harness.
 *
 * A loopback server generates deterministic graphs (branching tree with
 * parent cycles, duplicate alias routes, slow routes and failing routes) and
 * each case runs in a child process under scripts/measure-memory.mjs so peak
 * process-tree memory, CPU time and wall time include Chromium. Concurrency
 * 1, 2 and 4 are compared for wall time, time to first page / first relevant
 * page, objective coverage, unnecessary pages, failures, result equivalence
 * and determinism. A mixed cache case pre-warms the cache, invalidates half
 * the entries, then measures hits/misses and wall time. Cancellation latency
 * is measured from abort() to the rejected discovery call.
 *
 * Usage:
 *   pnpm build
 *   node scripts/benchmark-discovery.mjs [--out artifacts/velocity/discovery-parallel/benchmark.json]
 *   node scripts/benchmark-discovery.mjs --quick      # smaller matrix for a smoke check
 *
 * The script never exits non-zero for a performance difference; differences
 * and equivalence findings are evidence, not failures. A missing build exits 2.
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { cpus, hostname, release, tmpdir, totalmem } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const distEntry = join(root, 'packages', 'core', 'dist', 'index.js');
const memoryWrapper = join(root, 'scripts', 'measure-memory.mjs');

const args = process.argv.slice(2);
function option(name, fallback) {
  const index = args.indexOf(name);
  if (index < 0) return fallback;
  const value = args[index + 1];
  if (value === undefined) {
    console.error(`Missing value for ${name}`);
    process.exit(2);
  }
  return value;
}
const quick = args.includes('--quick');
const outFile = resolve(
  option('--out', join(root, 'artifacts', 'velocity', 'discovery-parallel', 'benchmark.json')),
);
const cacheRoot = mkdtempSync(join(tmpdir(), 'journey-discovery-bench-cache-'));
const cacheDir = join(cacheRoot, 'entries');

if (!existsSync(distEntry)) {
  console.error('Built core is missing. Run "pnpm build" first.');
  process.exit(2);
}

// ---------------------------------------------------------------------------
// Worker mode (child process under measure-memory)
// ---------------------------------------------------------------------------
if (args[0] === '--worker') {
  const payload = JSON.parse(args[1]);
  const core = await import(pathToFileURL(distEntry).href);
  const { discover, evaluateObjective, DEFAULT_EXPLORER_OPTIONS } = core;
  const startedAt = Date.now();
  const options = {
    ...DEFAULT_EXPLORER_OPTIONS,
    maxPages: payload.maxPages,
    maxDepth: 20,
    timeoutMs: payload.timeoutMs ?? 180_000,
    settleMaxMs: 50,
    headless: true,
    browserEngine: 'chromium',
    maxConcurrency: payload.concurrency,
    perOriginConcurrency: payload.concurrency,
    navigationTimeoutMs: payload.navigationTimeoutMs ?? 5_000,
    ...(payload.objective ? { objective: payload.objective } : {}),
    ...(payload.cacheDir ? { discoveryCache: { dir: payload.cacheDir } } : {}),
    ...(payload.refreshUrls ? { refreshUrls: payload.refreshUrls } : {}),
  };
  if (payload.mode === 'cancel') {
    const controller = new AbortController();
    let abortedAt = null;
    const timer = setTimeout(() => {
      abortedAt = Date.now();
      controller.abort();
    }, payload.abortAfterMs ?? 2_000);
    let outcome = 'resolved';
    let error = null;
    try {
      await discover(payload.start, { ...options, signal: controller.signal });
    } catch (cause) {
      outcome = 'rejected';
      error = cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause);
    }
    clearTimeout(timer);
    const abortToRejectMs = abortedAt === null ? null : Date.now() - abortedAt;
    const result = {
      mode: 'cancel',
      abortedAtMs: abortedAt === null ? null : abortedAt - startedAt,
      abortToRejectMs,
      outcome,
      error,
      totalMs: Date.now() - startedAt,
    };
    console.log(`JOURNEY_RESULT ${JSON.stringify(result)}`);
    // Let the process-tree sampler complete at least one snapshot while this
    // process is alive; the measured wall time was already captured above.
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 800));
    process.exit(0);
  }
  const wallStart = performance.now();
  const result = await discover(payload.start, options);
  const wallMs = Math.round(performance.now() - wallStart);
  const parallel = result.diagnostics?.parallel ?? null;
  const report = payload.objective ? evaluateObjective(result.pages, payload.objective) : null;
  const urls = result.pages.map((page) => page.url);
  const canonical = result.pages.map((page) => ({
    ...page,
    settleMs: 0,
    dynamic: false,
  }));
  const digest = createHash('sha256')
    .update(JSON.stringify({ pages: canonical, fingerprints: result.diagnostics?.fingerprints }))
    .digest('hex')
    .slice(0, 16);
  const output = {
    mode: payload.mode ?? 'discover',
    concurrency: payload.concurrency,
    pages: payload.pages,
    wallMs,
    urls,
    digest,
    pagesVisited: result.diagnostics?.pagesVisited ?? result.pages.length,
    pagesSkipped: result.diagnostics?.pagesSkipped ?? 0,
    stopReason: result.diagnostics?.stopReason ?? null,
    linksDiscovered: result.diagnostics?.linksDiscovered ?? null,
    linksQueued: result.diagnostics?.linksQueued ?? null,
    linksFiltered: result.diagnostics?.linksFiltered ?? null,
    parallel,
    cache: result.diagnostics?.cache ?? null,
    objective: report
      ? {
          coverage: report.coverage,
          matchedTerms: report.matchedTerms,
          missingTerms: report.missingTerms,
          relevantPages: report.relevantPages,
          relevantTargetCount: report.relevantTargetCount,
          unnecessaryPages: result.pages.filter((page) => !report.relevantPages.includes(page.url))
            .length,
        }
      : null,
    duplicateContentGroups: result.diagnostics?.duplicateContent?.length ?? 0,
  };
  console.log(`JOURNEY_RESULT ${JSON.stringify(output)}`);
  await new Promise((resolveDelay) => setTimeout(resolveDelay, 800));
  process.exit(0);
}

// ---------------------------------------------------------------------------
// Server and parent orchestration
// ---------------------------------------------------------------------------
let config = {
  pages: 1,
  pageDelayMs: 30,
  slow: 0,
  slowDelayMs: 1_200,
  failed: 0,
  features: false,
  aliases: 0,
};
let requestTotals = { requests: 0, documents: 0, inFlight: 0, maxInFlight: 0 };
const pendingTimers = new Set();

function sendHtml(response, html, delayMs) {
  const finish = () => {
    if (response.writableEnded) return;
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(html);
  };
  if (!delayMs) {
    finish();
    return;
  }
  const timer = setTimeout(() => {
    pendingTimers.delete(timer);
    finish();
  }, delayMs);
  pendingTimers.add(timer);
  response.on('close', () => {
    clearTimeout(timer);
    pendingTimers.delete(timer);
  });
}

function page(title, heading, links, extra = '') {
  return `<!doctype html><html><head><title>${title}</title></head><body><main><h1>${heading}</h1>${extra}<nav>${links
    .map(([href, name]) => `<a href="${href}">${name}</a>`)
    .join(' ')}</nav></main></body></html>`;
}

const server = createServer((request, response) => {
  const pathname = new URL(request.url ?? '/', 'http://127.0.0.1').pathname;
  if (pathname === '/favicon.ico') {
    response.writeHead(204).end();
    return;
  }
  requestTotals.requests += 1;
  requestTotals.documents += 1;
  requestTotals.inFlight += 1;
  requestTotals.maxInFlight = Math.max(requestTotals.maxInFlight, requestTotals.inFlight);
  response.on('close', () => {
    requestTotals.inFlight = Math.max(0, requestTotals.inFlight - 1);
  });
  const cfg = config;

  if (pathname === '/') {
    const links = [];
    if (cfg.pages > 1) links.push(['/p/1', 'Page 1']);
    if (cfg.pages > 2) links.push(['/p/2', 'Page 2']);
    if (cfg.features) {
      links.push(['/reports/analytics', 'Analytics reports']);
      links.push(['/billing/plans', 'Billing plans']);
      links.push(['/settings/team', 'Team settings']);
    }
    for (let index = 1; index <= cfg.slow; index += 1)
      links.push([`/slow/${index}`, `Slow ${index}`]);
    for (let index = 1; index <= cfg.failed; index += 1)
      links.push([`/missing/${index}`, `Missing ${index}`]);
    if (cfg.aliases > 0 && cfg.pages > 1) links.push(['/alias/1', 'Alias page 1']);
    if (cfg.pages > 1) links.push(['/p/1', 'Page 1 duplicate']);
    sendHtml(response, page('Home', 'Home', links), cfg.pageDelayMs);
    return;
  }
  const tree = /^\/p\/(\d+)$/.exec(pathname);
  if (tree) {
    const index = Number(tree[1]);
    if (index < 1 || index >= cfg.pages) {
      response.writeHead(404).end('Not found');
      return;
    }
    const links = [];
    const left = index * 2 + 1;
    const right = index * 2 + 2;
    if (left < cfg.pages) links.push([`/p/${left}`, `Page ${left}`]);
    if (right < cfg.pages) links.push([`/p/${right}`, `Page ${right}`]);
    const parent = Math.floor((index - 1) / 2);
    links.push([parent === 0 ? '/' : `/p/${parent}`, 'Back to parent']);
    if (cfg.aliases > 0 && index % 2 === 1 && index < cfg.pages) {
      links.push([`/alias/${index}`, `Alias page ${index}`]);
    }
    if (cfg.pages > 1) links.push([`/p/${left < cfg.pages ? left : 1}`, 'Related page']);
    sendHtml(
      response,
      page(
        `Page ${index}`,
        `Page ${index}`,
        links,
        `<p>Deterministic graph page ${index}.</p><button type="button">Inspect ${index}</button>`,
      ),
      cfg.pageDelayMs,
    );
    return;
  }
  const alias = /^\/alias\/(\d+)$/.exec(pathname);
  if (alias) {
    response.writeHead(302, { location: `/p/${alias[1]}` }).end();
    return;
  }
  const slow = /^\/slow\/(\d+)$/.exec(pathname);
  if (slow) {
    sendHtml(response, page(`Slow ${slow[1]}`, `Slow ${slow[1]}`, []), cfg.slowDelayMs);
    return;
  }
  if (/^\/missing\/\d+$/.test(pathname)) {
    response.writeHead(404).end('Not found');
    return;
  }
  if (pathname === '/reports/analytics') {
    sendHtml(
      response,
      page(
        'Analytics reports',
        'Analytics reports',
        [['/', 'Home']],
        '<p>Analytics reports and export controls.</p><button type="button">Export analytics report</button>',
      ),
      cfg.pageDelayMs,
    );
    return;
  }
  if (pathname === '/billing/plans') {
    sendHtml(
      response,
      page(
        'Billing plans',
        'Billing plans',
        [['/', 'Home']],
        '<p>Billing plans and invoices.</p><button type="button">Compare billing plans</button>',
      ),
      cfg.pageDelayMs,
    );
    return;
  }
  if (pathname === '/settings/team') {
    sendHtml(
      response,
      page(
        'Team settings',
        'Team settings',
        [['/', 'Home']],
        '<p>Team settings.</p><button type="button">Invite teammate</button>',
      ),
      cfg.pageDelayMs,
    );
    return;
  }
  response.writeHead(404).end('Not found');
});
await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
const origin = `http://127.0.0.1:${server.address().port}`;

function runCase(payload) {
  return new Promise((resolveCase, rejectCase) => {
    const child = spawn(
      process.execPath,
      [
        memoryWrapper,
        '--',
        process.execPath,
        join(root, 'scripts', 'benchmark-discovery.mjs'),
        '--worker',
        JSON.stringify(payload),
      ],
      {
        cwd: root,
        env: { ...process.env, JOURNEY_MEMORY_INTERVAL_MS: '250' },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.setEncoding('utf8').on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', rejectCase);
    child.on('close', (code) => {
      const resultLine = stdout.match(/^JOURNEY_RESULT (.+)$/m);
      if (!resultLine) {
        rejectCase(
          new Error(
            `Worker produced no result (exit ${code}). ${stderr.slice(-2000)} ${stdout.slice(-500)}`,
          ),
        );
        return;
      }
      let worker;
      let measurement = null;
      try {
        worker = JSON.parse(resultLine[1]);
      } catch (error) {
        rejectCase(new Error(`Worker result was not JSON: ${String(error)}`));
        return;
      }
      const marker = stdout.lastIndexOf('\n{\n  "command":');
      if (marker >= 0) {
        try {
          measurement = JSON.parse(stdout.slice(marker + 1));
        } catch {
          measurement = null;
        }
      }
      const observed = { ...requestTotals };
      const memory = measurement
        ? {
            peakTreeMB: measurement.peakTreeMB,
            peakTreeBytes: measurement.peakTreeBytes,
            peakTreeCpuMs: measurement.peakTreeCpuMs,
            samples: measurement.samples,
            intervalMs: measurement.intervalMs,
          }
        : null;
      resolveCase({
        worker,
        measurement: memory,
        serverObserved: {
          maxInFlight: observed.maxInFlight,
          requests: observed.documents,
        },
        stderr: stderr.trim() === '' ? null : stderr.trim().slice(-500),
        exitCode: code,
      });
    });
  });
}

async function measure(payload) {
  requestTotals = { requests: 0, documents: 0, inFlight: 0, maxInFlight: 0 };
  const record = await runCase(payload);
  return {
    ...payload,
    ...record.worker,
    memory: record.measurement,
    serverObserved: record.serverObserved,
    exitCode: record.exitCode,
    ...(record.stderr ? { stderr: record.stderr } : {}),
  };
}

const cases = [];
const startedAt = new Date().toISOString();

function parallelOptions(concurrency) {
  return { concurrency, navigationTimeoutMs: 5_000 };
}

// 1. Graph sizes: 1, 10, 50, 100 pages at concurrency 1, 2, 4.
const sizes = quick ? [1, 10, 30] : [1, 10, 50, 100];
for (const size of sizes) {
  config = { pages: size, pageDelayMs: 30, slow: 0, failed: 0, features: false, aliases: 0 };
  for (const concurrency of [1, 2, 4]) {
    const record = await measure({
      scenario: `graph-${size}`,
      pages: size,
      maxPages: size,
      start: `${origin}/`,
      ...parallelOptions(concurrency),
    });
    cases.push(record);
    console.log(
      `[graph ${size}] c${concurrency}: ${record.wallMs} ms, pages ${record.pagesVisited}, skipped ${record.pagesSkipped}, maxInFlight ${record.serverObserved.maxInFlight}, peak ${record.memory?.peakTreeMB ?? '?'} MB`,
    );
  }
}

// 2. Branching, cycles, duplicate alias routes, slow routes and failed routes.
const featureSize = quick ? 12 : 30;
config = {
  pages: featureSize,
  pageDelayMs: 30,
  slow: 2,
  slowDelayMs: 900,
  failed: 2,
  features: false,
  aliases: Math.floor(featureSize / 2),
};
for (const concurrency of [1, 2, 4]) {
  for (let repeat = 0; repeat < 2; repeat += 1) {
    const record = await measure({
      scenario: `features-${featureSize}`,
      pages: featureSize,
      maxPages: featureSize + 10,
      start: `${origin}/`,
      ...parallelOptions(concurrency),
    });
    cases.push({ ...record, repeat });
    console.log(
      `[features ${featureSize}] c${concurrency} r${repeat}: ${record.wallMs} ms, pages ${record.pagesVisited}, skipped ${record.pagesSkipped}, digest ${record.digest}`,
    );
  }
}

// 3. Objective-aware coverage on the same graph shape with feature routes.
const objectiveSize = quick ? 12 : 30;
const objective = 'analytics reports billing';
config = {
  pages: objectiveSize,
  pageDelayMs: 30,
  slow: 0,
  failed: 0,
  features: true,
  aliases: 0,
};
for (const concurrency of [1, 2, 4]) {
  const record = await measure({
    scenario: `objective-${objectiveSize}`,
    pages: objectiveSize,
    maxPages: 6,
    objective,
    start: `${origin}/`,
    ...parallelOptions(concurrency),
  });
  cases.push(record);
  console.log(
    `[objective ${objectiveSize}] c${concurrency}: ${record.wallMs} ms, coverage ${record.objective?.coverage}, unnecessary ${record.objective?.unnecessaryPages}, tfu ${record.parallel?.firstRelevantMs ?? '?'} ms`,
  );
}

// 4. Mixed cache: pre-warm once, invalidate half the tree pages, then measure.
const mixedSize = quick ? 10 : 30;
config = { pages: mixedSize, pageDelayMs: 30, slow: 0, failed: 0, features: false, aliases: 0 };
{
  rmSync(cacheDir, { recursive: true, force: true });
  const prewarm = await measure({
    scenario: `mixed-prewarm-${mixedSize}`,
    mode: 'prewarm',
    pages: mixedSize,
    maxPages: mixedSize,
    start: `${origin}/`,
    ...parallelOptions(1),
    cacheDir,
  });
  cases.push(prewarm);
  const core = await import(pathToFileURL(distEntry).href);
  const cache = new core.DiscoveryCache({ dir: cacheDir });
  let invalidated = 0;
  for (let index = 1; index < mixedSize; index += 2) {
    const url = `${origin}/p/${index}`;
    invalidated += cache.invalidate(url);
  }
  console.log(
    `[mixed prewarm] ${prewarm.wallMs} ms, cache writes ${prewarm.cache?.writes}, invalidated entries ${invalidated}`,
  );
  for (const concurrency of [1, 2, 4]) {
    // Each concurrency case starts from its own copy of the pre-warmed, half
    // invalidated cache so an earlier case cannot repopulate it for the next.
    const runCacheDir = join(cacheRoot, `mixed-${concurrency}`);
    rmSync(runCacheDir, { recursive: true, force: true });
    cpSync(cacheDir, runCacheDir, { recursive: true });
    const record = await measure({
      scenario: `mixed-${mixedSize}`,
      pages: mixedSize,
      maxPages: mixedSize,
      start: `${origin}/`,
      ...parallelOptions(concurrency),
      cacheDir: runCacheDir,
    });
    cases.push(record);
    console.log(
      `[mixed ${mixedSize}] c${concurrency}: ${record.wallMs} ms, hits ${record.cache?.hits}, misses ${record.cache?.misses}, workers ${record.parallel?.workersOpened}`,
    );
  }
}

// 5. Cancellation latency: abort while parallel navigations are in flight.
config = { pages: 40, pageDelayMs: 800, slow: 0, failed: 0, features: false, aliases: 0 };
for (const concurrency of [2, 4]) {
  const record = await measure({
    scenario: 'cancel',
    mode: 'cancel',
    pages: 40,
    maxPages: 12,
    start: `${origin}/`,
    ...parallelOptions(concurrency),
    abortAfterMs: 2_000,
  });
  cases.push({ ...record, concurrency });
  console.log(
    `[cancel] c${concurrency}: outcome ${record.outcome}, aborted at ${record.abortedAtMs} ms, reject after ${record.abortToRejectMs} ms`,
  );
}

// ---------------------------------------------------------------------------
// Analysis and report
// ---------------------------------------------------------------------------
const comparisons = [];
for (const scenario of [...new Set(cases.map((entry) => entry.scenario))]) {
  const members = cases.filter(
    (entry) => entry.scenario === scenario && entry.wallMs !== undefined,
  );
  if (members.length === 0) continue;
  const baseline = members.find((entry) => entry.concurrency === 1);
  const digests = new Set(members.map((entry) => entry.digest));
  const byConcurrency = {};
  for (const entry of members) {
    const key = `c${entry.concurrency}`;
    byConcurrency[key] ??= {
      runs: 0,
      wallMs: [],
      firstPageMs: [],
      firstRelevantMs: [],
      peakTreeMB: [],
      cpuMs: [],
      workersOpened: [],
      maxActive: [],
      pagesSkipped: [],
      cacheHits: [],
      cacheMisses: [],
    };
    const bucket = byConcurrency[key];
    bucket.runs += 1;
    bucket.wallMs.push(entry.wallMs);
    if (entry.parallel?.firstPageMs !== undefined)
      bucket.firstPageMs.push(entry.parallel.firstPageMs);
    if (entry.parallel?.firstRelevantMs !== undefined)
      bucket.firstRelevantMs.push(entry.parallel.firstRelevantMs);
    if (entry.memory?.peakTreeMB !== undefined) bucket.peakTreeMB.push(entry.memory.peakTreeMB);
    if (entry.memory?.peakTreeCpuMs !== undefined) bucket.cpuMs.push(entry.memory.peakTreeCpuMs);
    if (entry.parallel?.workersOpened !== undefined)
      bucket.workersOpened.push(entry.parallel.workersOpened);
    if (entry.parallel?.maxActive !== undefined) bucket.maxActive.push(entry.parallel.maxActive);
    bucket.pagesSkipped.push(entry.pagesSkipped);
    if (entry.cache) {
      bucket.cacheHits.push(entry.cache.hits);
      bucket.cacheMisses.push(entry.cache.misses);
    }
  }
  const summary = {};
  for (const [key, bucket] of Object.entries(byConcurrency)) {
    const median = (values) => {
      if (values.length === 0) return null;
      const sorted = [...values].sort((a, b) => a - b);
      const mid = Math.floor(sorted.length / 2);
      return sorted.length % 2 === 1
        ? sorted[mid]
        : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
    };
    summary[key] = {
      runs: bucket.runs,
      medianWallMs: median(bucket.wallMs),
      wallMs: bucket.wallMs,
      medianFirstPageMs: median(bucket.firstPageMs),
      medianFirstRelevantMs: median(bucket.firstRelevantMs),
      medianPeakTreeMB: median(bucket.peakTreeMB),
      peakTreeMB: bucket.peakTreeMB,
      medianCpuMs: median(bucket.cpuMs),
      medianWorkersOpened: median(bucket.workersOpened),
      medianMaxActive: median(bucket.maxActive),
      pagesSkipped: bucket.pagesSkipped,
      cacheHits: bucket.cacheHits,
      cacheMisses: bucket.cacheMisses,
    };
  }
  const slowest = baseline ?? members[0];
  for (const [key, entry] of Object.entries(summary)) {
    entry.wallRatioVsSequential =
      entry.medianWallMs && slowest.wallMs !== undefined && key !== 'c1'
        ? Math.round((entry.medianWallMs / (summary.c1?.medianWallMs ?? slowest.wallMs)) * 100) /
          100
        : 1;
  }
  comparisons.push({
    scenario,
    resultEquivalentAcrossConcurrency: digests.size === 1,
    determinism: {
      featureRunsShareDigest: scenario.startsWith('features')
        ? (() => {
            const featureMembers = members;
            const perConcurrency = new Map();
            for (const entry of featureMembers) {
              const list = perConcurrency.get(entry.concurrency) ?? new Set();
              list.add(entry.digest);
              perConcurrency.set(entry.concurrency, list);
            }
            return [...perConcurrency.values()].every((set) => set.size === 1);
          })()
        : null,
    },
    byConcurrency: summary,
  });
}

const report = {
  schemaVersion: 1,
  kind: 'discovery-parallel-benchmark',
  startedAt,
  finishedAt: new Date().toISOString(),
  host: {
    platform: process.platform,
    release: release(),
    hostname: hostname(),
    cpus: cpus().length,
    cpuModel: cpus()[0]?.model ?? null,
    totalMemoryMiB: Math.round(totalmem() / (1024 * 1024)),
    node: process.version,
  },
  methodology: {
    graph:
      'Deterministic tree (each page links two children, its parent and a repeated related link) with cycles; feature scenario adds 302 alias routes, two 900 ms slow routes and two 404 routes; objective scenario adds three matching feature routes under a 6-page budget; mixed cache pre-warms 30 pages then invalidates odd tree pages.',
    measurement:
      'Each case runs in a child node process under scripts/measure-memory.mjs (250 ms process-tree sampling: peak working set and cumulative live-tree CPU at the peak sample). Concurrent cases use isolated browser contexts in one headless Chromium.',
    bounds:
      'settleMaxMs 50, maxDepth 20, navigationTimeoutMs 5000, timeoutMs 180000. Wall time is one discovery call; browser launch is included on cache misses and excluded on fully cached hits.',
    limitations:
      'Single host, loopback synthetic graphs, one sample per core case and two samples for the feature scenario. CPU is live-tree cumulative time at the peak sample, so exited processes are not counted; it is a lower bound on total CPU. Slow routes succeed after 900 ms, failed routes return 404.',
    concurrency:
      '1 = sequential legacy path (requested explicitly for timing diagnostics); 2/4 = bounded parallel read-only scheduler.',
  },
  cases,
  comparisons,
  raw: {
    cacheRoot: null,
  },
};

mkdirSync(dirname(outFile), { recursive: true });
writeFileSync(outFile, `${JSON.stringify(report, null, 2)}\n`);

console.log('\nScenario summary (median ms; peak tree MB; ratio vs concurrent-1):');
for (const comparison of comparisons) {
  for (const [key, entry] of Object.entries(comparison.byConcurrency)) {
    console.log(
      `  ${comparison.scenario.padEnd(18)} ${key.padEnd(3)} wall ${String(entry.medianWallMs).padStart(6)}  first ${String(entry.medianFirstPageMs).padStart(5)}  relevant ${String(entry.medianFirstRelevantMs).padStart(5)}  peak ${String(entry.medianPeakTreeMB).padStart(6)} MB  workers ${String(entry.medianWorkersOpened).padStart(2)}  active ${String(entry.medianMaxActive).padStart(2)}  ratio ${entry.wallRatioVsSequential}x`,
    );
  }
  console.log(
    `  ${comparison.scenario.padEnd(18)} equivalent across concurrency: ${comparison.resultEquivalentAcrossConcurrency}`,
  );
}
console.log(`\nReport: ${outFile}`);

// Close the server and remove the temporary cache directory.
for (const timer of pendingTimers) clearTimeout(timer);
pendingTimers.clear();
await new Promise((resolveClose) => {
  server.close(() => resolveClose());
  server.closeAllConnections?.();
});
rmSync(cacheRoot, { recursive: true, force: true });
process.exit(0);
