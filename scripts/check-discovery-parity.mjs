/**
 * Discovery parity and discovery-cache check (Journey Next Engine, Phase 4).
 *
 * Serves tests/fixtures/parity (four linked pages with views, disclosures and
 * forms), runs the built @journey/core discovery on Chromium and on a
 * CDP-attached Blood Browser with the same options and state probing enabled,
 * and lists every semantic disagreement between the two page maps. It also
 * runs the persistent discovery cache cold and warm for both discovery and
 * planning, checking that a warm cache returns the same result and cuts wall
 * time.
 *
 * Usage:
 *   node scripts/check-discovery-parity.mjs [--cdp http://127.0.0.1:9222]
 *     [--out artifacts/engine-parity.json]
 *
 * Requires a prior `pnpm build`. Run inside WSL2 Ubuntu (Linux Node 26 with
 * Playwright Chromium and Blood in the same environment) for paired numbers.
 * Parity disagreements are findings, not script failures: the script exits 0
 * when every run completed, and 1 only when a run failed (for example Blood
 * is unreachable).
 */
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
  existsSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { arch, cpus, platform as osPlatform, release, tmpdir, totalmem } from 'node:os';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const argValue = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] !== undefined ? args[index + 1] : fallback;
};
const cdpUrl = argValue('--cdp', process.env.JOURNEY_BLOOD_CDP_URL ?? 'http://127.0.0.1:9222');
const outFile = argValue('--out', join(root, 'artifacts', 'engine-parity.json'));
const fixtureRoot = join(root, 'tests', 'fixtures');
const round1 = (value) => Math.round(value * 10) / 10;
const errorText = (error) => (error instanceof Error ? error.message : String(error));

const explorerPath = join(root, 'packages', 'core', 'dist', 'explorer', 'index.js');
const directorPath = join(root, 'packages', 'core', 'dist', 'director', 'index.js');
if (!existsSync(explorerPath) || !existsSync(directorPath)) {
  console.error('Missing packages/core/dist. Run "pnpm build" first.');
  process.exit(2);
}
const { discover, DEFAULT_EXPLORER_OPTIONS } = await import(pathToFileURL(explorerPath).href);
const { plan } = await import(pathToFileURL(directorPath).href);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
};

function startFixtureServer() {
  const server = createServer((request, response) => {
    try {
      const pathname = decodeURIComponent(new URL(request.url ?? '/', 'http://127.0.0.1').pathname);
      let relative = normalize(pathname).replace(/^([/\\]|\.\.[/\\])+/, '');
      let target = join(fixtureRoot, relative);
      if (pathname.endsWith('/')) target = join(target, 'index.html');
      if (!target.startsWith(fixtureRoot) || !existsSync(target) || !statSync(target).isFile()) {
        response.writeHead(404).end('not found');
        return;
      }
      response.writeHead(200, {
        'content-type': MIME[extname(target)] ?? 'application/octet-stream',
      });
      response.end(readFileSync(target));
    } catch {
      response.writeHead(400).end('bad request');
    }
  });
  return new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolveListen({ server, origin: `http://127.0.0.1:${port}` });
    });
  });
}

/** Options shared by both engines; state probing is on so views are observed. */
function explorerOptions(engine, extra = {}) {
  return {
    ...DEFAULT_EXPLORER_OPTIONS,
    maxPages: 10,
    maxDepth: 2,
    timeoutMs: 90_000,
    headless: true,
    maxProbesPerPage: 4,
    browserEngine: engine,
    ...(engine === 'blood' ? { bloodCdpUrl: cdpUrl } : {}),
    ...extra,
  };
}

/** Semantic page-map comparison; timing fields are reported separately. */
const TIMING_FIELDS = new Set(['settleMs']);

function diffValues(left, right, path, diffs) {
  if (Object.is(left, right)) return;
  if (left === undefined || right === undefined) {
    diffs.push({ path, chromium: left ?? null, blood: right ?? null });
    return;
  }
  if (typeof left !== typeof right || left === null || right === null) {
    diffs.push({ path, chromium: left, blood: right });
    return;
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right)) {
      diffs.push({ path, chromium: left, blood: right });
      return;
    }
    if (left.length !== right.length) {
      diffs.push({
        path: `${path}.length`,
        chromium: left.length,
        blood: right.length,
      });
    }
    const shared = Math.min(left.length, right.length);
    for (let index = 0; index < shared; index += 1) {
      diffValues(left[index], right[index], `${path}[${index}]`, diffs);
    }
    return;
  }
  if (typeof left === 'object') {
    const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
    for (const key of [...keys].sort()) {
      diffValues(left[key], right[key], path ? `${path}.${key}` : key, diffs);
    }
    return;
  }
  diffs.push({ path, chromium: left, blood: right });
}

function comparePageMaps(chromiumPages, bloodPages) {
  const diffs = [];
  const timing = [];
  const chromiumByUrl = new Map(chromiumPages.map((page) => [page.url, page]));
  const bloodByUrl = new Map(bloodPages.map((page) => [page.url, page]));
  for (const url of chromiumByUrl.keys()) {
    if (!bloodByUrl.has(url)) diffs.push({ path: `${url}.page`, chromium: 'present', blood: null });
  }
  for (const url of bloodByUrl.keys()) {
    if (!chromiumByUrl.has(url))
      diffs.push({ path: `${url}.page`, chromium: null, blood: 'present' });
  }
  const pages = [];
  for (const [url, chromiumPage] of chromiumByUrl) {
    const bloodPage = bloodByUrl.get(url);
    if (!bloodPage) continue;
    const before = diffs.length;
    for (const key of TIMING_FIELDS) {
      if (chromiumPage[key] !== bloodPage[key]) {
        timing.push({ url, field: key, chromium: chromiumPage[key], blood: bloodPage[key] });
      }
    }
    for (const key of [
      'url',
      'parentUrl',
      'depth',
      'title',
      'headings',
      'headingDetails',
      'landmarks',
      'elements',
      'links',
      'sections',
      'views',
      'transitions',
      'featureGroups',
      'dynamic',
      'viewport',
    ]) {
      diffValues(chromiumPage[key], bloodPage[key], `${url}.${key}`, diffs);
    }
    pages.push({
      url,
      matches: diffs.length === before,
      elements: chromiumPage.elements.length,
      bloodElements: bloodPage.elements.length,
      views: chromiumPage.views?.length ?? 0,
      transitions: chromiumPage.transitions?.length ?? 0,
      disagreements: diffs.length - before,
    });
  }
  const orderMatches =
    chromiumPages.length === bloodPages.length &&
    chromiumPages.every((page, index) => page.url === bloodPages[index]?.url);
  return { identical: diffs.length === 0 && orderMatches, orderMatches, pages, diffs, timing };
}

const host = {
  platform: osPlatform(),
  release: release(),
  arch: arch(),
  node: process.version,
  cpuModel: cpus()[0]?.model ?? 'unknown',
  cpuCount: cpus().length,
  totalMemMB: Math.round(totalmem() / 1024 / 1024),
};

const started = await startFixtureServer();
const startUrl = `${started.origin}/parity/index.html`;
const result = {
  schemaVersion: 1,
  date: new Date().toISOString(),
  host,
  fixture: 'tests/fixtures/parity (4 pages: tabs, disclosures, forms, password field)',
  options: { maxPages: 10, maxDepth: 2, maxProbesPerPage: 4, timeoutMs: 90_000 },
  parity: null,
  cache: {},
  planCache: {},
  errors: [],
};

async function timed(fn) {
  const t0 = performance.now();
  const value = await fn();
  return { value, ms: round1(performance.now() - t0) };
}

async function cacheRun(engine, makeTempDir) {
  const dir = mkdtempSync(join(makeTempDir, `journey-parity-cache-${engine}-`));
  try {
    const cold = await timed(() =>
      discover(startUrl, explorerOptions(engine, { discoveryCache: { dir } })),
    );
    const warmFirst = await timed(() =>
      discover(startUrl, explorerOptions(engine, { discoveryCache: { dir } })),
    );
    const warmSecond = await timed(() =>
      discover(startUrl, explorerOptions(engine, { discoveryCache: { dir } })),
    );
    const warm = warmSecond.ms <= warmFirst.ms ? warmSecond : warmFirst;
    const coldPages = cold.value.pages;
    const warmPages = warm.value.pages;
    const warmSame = comparePageMaps(coldPages, warmPages).identical;
    return {
      engine,
      pages: coldPages.length,
      coldMs: cold.ms,
      warmMs: warm.ms,
      warmRunsMs: [warmFirst.ms, warmSecond.ms],
      savedMs: round1(cold.ms - warm.ms),
      speedup: warm.ms > 0 ? round1((cold.ms / warm.ms) * 100) / 100 : null,
      coldCache: cold.value.diagnostics?.cache ?? null,
      warmCache: warm.value.diagnostics?.cache ?? null,
      warmSame,
      coldStopReason: cold.value.diagnostics?.stopReason ?? null,
      warmStopReason: warm.value.diagnostics?.stopReason ?? null,
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function planCacheRun(engine, makeTempDir) {
  const dir = mkdtempSync(join(makeTempDir, `journey-parity-plan-cache-${engine}-`));
  const planOptions = (extra = {}) => ({
    url: startUrl,
    mode: 'automatic',
    maxSteps: 12,
    explorerMaxPages: 10,
    explorerMaxDepth: 2,
    explorerTimeoutMs: 90_000,
    browserEngine: engine,
    ...(engine === 'blood' ? { bloodCdpUrl: cdpUrl } : {}),
    ...extra,
  });
  try {
    const cold = await timed(() => plan(planOptions({ discoveryCache: { dir } })));
    const warmFirst = await timed(() => plan(planOptions({ discoveryCache: { dir } })));
    const warmSecond = await timed(() => plan(planOptions({ discoveryCache: { dir } })));
    const warm = warmSecond.ms <= warmFirst.ms ? warmSecond : warmFirst;
    return {
      engine,
      coldMs: cold.ms,
      warmMs: warm.ms,
      warmRunsMs: [warmFirst.ms, warmSecond.ms],
      savedMs: round1(cold.ms - warm.ms),
      speedup: warm.ms > 0 ? round1((cold.ms / warm.ms) * 100) / 100 : null,
      sameSteps: JSON.stringify(cold.value.steps) === JSON.stringify(warm.value.steps),
      steps: cold.value.steps.length,
      warmSteps: warm.value.steps.length,
      coldEngine: cold.value.engine?.engine ?? null,
      warmEngine: warm.value.engine?.engine ?? null,
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

try {
  const tempRoot = mkdtempSync(join(tmpdir(), 'journey-parity-'));
  try {
    const chromiumCold = await timed(() => discover(startUrl, explorerOptions('chromium')));
    const bloodCold = await timed(() => discover(startUrl, explorerOptions('blood')));
    if (chromiumCold.value.engine?.engine !== 'chromium') {
      result.errors.push('Chromium run did not report engine chromium.');
    }
    if (bloodCold.value.engine?.engine !== 'blood') {
      result.errors.push('Blood run did not report engine blood.');
    }
    const comparison = comparePageMaps(chromiumCold.value.pages, bloodCold.value.pages);
    result.engines = {
      chromium: {
        ms: chromiumCold.ms,
        engine: chromiumCold.value.engine ?? null,
        pagesVisited: chromiumCold.value.diagnostics?.pagesVisited ?? null,
        stopReason: chromiumCold.value.diagnostics?.stopReason ?? null,
        probes: chromiumCold.value.diagnostics?.probes ?? null,
        unsupportedInteractions: chromiumCold.value.diagnostics?.unsupportedInteractions ?? [],
      },
      blood: {
        ms: bloodCold.ms,
        engine: bloodCold.value.engine ?? null,
        pagesVisited: bloodCold.value.diagnostics?.pagesVisited ?? null,
        stopReason: bloodCold.value.diagnostics?.stopReason ?? null,
        probes: bloodCold.value.diagnostics?.probes ?? null,
        unsupportedInteractions: bloodCold.value.diagnostics?.unsupportedInteractions ?? [],
      },
    };
    result.parity = comparison;

    for (const engine of ['chromium', 'blood']) {
      try {
        result.cache[engine] = await cacheRun(engine, tempRoot);
      } catch (error) {
        result.errors.push(`cache ${engine}: ${errorText(error)}`);
      }
      try {
        result.planCache[engine] = await planCacheRun(engine, tempRoot);
      } catch (error) {
        result.errors.push(`plan cache ${engine}: ${errorText(error)}`);
      }
    }
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
} catch (error) {
  result.errors.push(errorText(error));
} finally {
  started.server.close();
}

mkdirSync(dirname(outFile), { recursive: true });
writeFileSync(outFile, `${JSON.stringify(result, null, 2)}\n`);

if (result.parity) {
  console.log(
    `parity: ${result.parity.identical ? 'identical' : 'DIFFERENCES'} over ${result.parity.pages.length} page(s), ${result.parity.diffs.length} disagreement(s)`,
  );
  for (const page of result.parity.pages) {
    console.log(
      `  page ${page.url}: ${page.matches ? 'match' : `${page.disagreements} diff`} (elements ${page.elements}/${page.bloodElements}, views ${page.views}, transitions ${page.transitions})`,
    );
  }
  for (const diff of result.parity.diffs.slice(0, 12)) {
    console.log(
      `  diff ${diff.path}: chromium=${JSON.stringify(diff.chromium).slice(0, 90)} blood=${JSON.stringify(diff.blood).slice(0, 90)}`,
    );
  }
}
for (const engine of ['chromium', 'blood']) {
  const cache = result.cache[engine];
  if (cache) {
    console.log(
      `discovery cache ${engine}: cold ${cache.coldMs} ms -> warm ${cache.warmMs} ms, hits ${cache.warmCache?.hits ?? '?'}/${cache.pages}, same ${cache.warmSame}`,
    );
  }
  const planCache = result.planCache[engine];
  if (planCache) {
    console.log(
      `plan cache ${engine}: cold ${planCache.coldMs} ms -> warm ${planCache.warmMs} ms, same steps ${planCache.sameSteps}`,
    );
  }
}
if (result.errors.length > 0) {
  for (const error of result.errors) console.error(`error: ${error}`);
  process.exit(1);
}
console.log(`Wrote ${outFile}`);
