import { mkdtempSync, rmSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_EXPLORER_OPTIONS, discover, type ExplorerOptions } from './index.js';
import { evaluateObjective } from './objective.js';

/**
 * Live objective-aware discovery against a local static fixture with Chromium.
 * The fixture has no external requests: every page is served from
 * tests/fixtures/discovery-objective by a loopback server in this test.
 */
const fixtureRoot = fileURLToPath(
  new URL('../../../../tests/fixtures/discovery-objective/', import.meta.url),
).replace(/[\\/]+$/, '');

let server: Server;
let origin = '';
let requests = 0;
const temporaryDirs: string[] = [];

beforeAll(async () => {
  server = createServer(async (request, response) => {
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
  await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Fixture server has no port.');
  origin = `http://127.0.0.1:${address.port}`;
});

afterEach(() => {
  while (temporaryDirs.length > 0) {
    rmSync(temporaryDirs.pop()!, { recursive: true, force: true });
  }
});

afterAll(async () => {
  await new Promise<void>((resolveClose) => {
    server.close(() => resolveClose());
    server.closeAllConnections?.();
  });
});

function options(overrides: Partial<ExplorerOptions> = {}): ExplorerOptions {
  return {
    ...DEFAULT_EXPLORER_OPTIONS,
    maxPages: 3,
    maxDepth: 1,
    settleMaxMs: 400,
    timeoutMs: 30_000,
    browserEngine: 'chromium',
    headless: true,
    ...overrides,
  };
}

describe('objective-aware discovery', () => {
  it('reaches relevant pages within the same limit and reuses fresh cache entries', async () => {
    const start = `${origin}/`;
    const pricing = `${origin}/pricing.html`;
    const billing = `${origin}/billing.html`;
    const objective = 'enterprise pricing and billing';

    const baseline = await discover(start, options());
    expect(baseline.pages.map((page) => page.url)).toEqual([
      start,
      `${origin}/company.html`,
      `${origin}/careers.html`,
    ]);
    expect(baseline.diagnostics?.objective).toBeUndefined();
    // The start page exposes Pricing and Billing links as targetable controls,
    // so coverage already sees those terms; enterprise pricing content needs
    // the selected pricing page and is the measurable gap.
    const baselineReport = evaluateObjective(baseline.pages, objective);
    expect(baselineReport.missingTerms).toEqual(['enterprise']);
    expect(baselineReport.coverage).toBeLessThan(1);

    const cacheDir = mkdtempSync(join(tmpdir(), 'journey-objective-discovery-'));
    temporaryDirs.push(cacheDir);
    const result = await discover(start, options({ objective, discoveryCache: { dir: cacheDir } }));
    expect(result.pages.map((page) => page.url)).toEqual([start, pricing, billing]);
    expect(result.diagnostics?.pagesVisited).toBe(3);
    expect(result.diagnostics?.stopReason).toBe('page-limit');
    const report = result.diagnostics?.objective;
    expect(report?.terms).toEqual(['enterprise', 'pricing', 'billing']);
    expect(report?.matchedTerms).toEqual(['enterprise', 'pricing', 'billing']);
    expect(report?.missingTerms).toEqual([]);
    expect(report?.coverage).toBe(1);
    expect(report?.relevantPages).toEqual([start, pricing, billing]);
    expect(report?.relevantTargets.map((target) => target.name)).toContain('Compare plans');
    expect(report?.frontierScored).toBe(7);
    // The two tab panels on the pricing page have their own view fingerprints.
    const priced = result.diagnostics?.fingerprints?.[pricing];
    expect(priced?.content).toMatch(/^[a-f0-9]{32}$/);
    expect(Object.keys(priced?.views ?? {})).toHaveLength(2);
    expect(Object.values(priced?.views ?? {}).every((hash) => /^[a-f0-9]{32}$/.test(hash))).toBe(
      true,
    );
    expect(result.diagnostics?.fingerprints?.[billing]?.content).not.toBe(priced?.content);
    expect(result.diagnostics?.cache).toMatchObject({
      hits: 0,
      misses: 3,
      writes: 3,
      stale: 0,
      invalid: 0,
      refreshed: 0,
      ttlMs: 900_000,
    });

    // A second run with the same cache serves every selected page without a
    // browser request and reports the same order, coverage and freshness.
    const before = requests;
    const warm = await discover(start, options({ objective, discoveryCache: { dir: cacheDir } }));
    expect(requests).toBe(before);
    expect(warm.pages.map((page) => page.url)).toEqual([start, pricing, billing]);
    expect(warm.diagnostics?.objective).toEqual(report);
    expect(warm.diagnostics?.fingerprints?.[pricing]).toEqual(priced);
    expect(warm.diagnostics?.cache).toMatchObject({
      hits: 3,
      misses: 0,
      writes: 0,
      stale: 0,
      invalid: 0,
      refreshed: 0,
      ttlMs: 900_000,
    });
    expect(warm.diagnostics?.cache?.oldestHitAgeMs).toBeGreaterThanOrEqual(0);
    expect(warm.diagnostics?.cache?.newestHitAgeMs).toBeGreaterThanOrEqual(0);
    expect(warm.diagnostics?.cache?.earliestExpiryAt).toBeTruthy();
  }, 90_000);

  it('returns the same graph, link accounting and fingerprints on cold and warm runs', async () => {
    const start = `${origin}/`;
    const cacheDir = mkdtempSync(join(tmpdir(), 'journey-objective-equivalence-'));
    temporaryDirs.push(cacheDir);
    const plainOptions = options({
      maxPages: 8,
      maxDepth: 1,
      discoveryCache: { dir: cacheDir },
    });
    const plainCold = await discover(start, plainOptions);
    expect(plainCold.pages).toHaveLength(8);
    expect(plainCold.diagnostics?.duplicateContent).toHaveLength(1);
    const requestsAfterCold = requests;

    const objective = 'enterprise pricing and billing';
    const plainWarm = await discover(start, plainOptions);
    const objectiveWarm = await discover(
      start,
      options({ objective, maxPages: 3, maxDepth: 1, discoveryCache: { dir: cacheDir } }),
    );
    const smallWarm = await discover(
      start,
      options({ maxPages: 2, maxDepth: 1, discoveryCache: { dir: cacheDir } }),
    );
    // All three warm runs are served from the cache written by the plain cold run.
    expect(requests).toBe(requestsAfterCold);
    expect(plainWarm.diagnostics?.cache).toMatchObject({ hits: 8, misses: 0 });
    expect(objectiveWarm.diagnostics?.cache).toMatchObject({ hits: 3, misses: 0 });
    expect(smallWarm.diagnostics?.cache).toMatchObject({ hits: 2, misses: 0 });

    const objectiveCold = await discover(start, options({ objective, maxPages: 3, maxDepth: 1 }));
    const smallCold = await discover(start, options({ maxPages: 2, maxDepth: 1 }));

    const stable = (result: Awaited<ReturnType<typeof discover>>) => ({
      urls: result.pages.map((page) => page.url),
      visited: result.diagnostics?.pagesVisited,
      skipped: result.diagnostics?.pagesSkipped,
      discovered: result.diagnostics?.linksDiscovered,
      queued: result.diagnostics?.linksQueued,
      filtered: result.diagnostics?.linksFiltered,
      stop: result.diagnostics?.stopReason,
      fingerprints: result.diagnostics?.fingerprints,
      duplicates: result.diagnostics?.duplicateContent,
      objective: result.diagnostics?.objective,
    });
    expect(stable(plainWarm)).toEqual(stable(plainCold));
    expect(stable(objectiveWarm)).toEqual(stable(objectiveCold));
    expect(stable(smallWarm)).toEqual(stable(smallCold));
  }, 120_000);

  it('detects duplicate content across routes while following the objective', async () => {
    const start = `${origin}/`;
    const result = await discover(
      start,
      options({ objective: 'product tour', maxPages: 8, maxDepth: 1 }),
    );
    expect(result.pages.map((page) => page.url).slice(0, 3)).toEqual([
      start,
      `${origin}/mirror-a.html`,
      `${origin}/mirror-b.html`,
    ]);
    expect(result.pages).toHaveLength(8);
    const duplicates = result.diagnostics?.duplicateContent;
    expect(duplicates).toHaveLength(1);
    expect(duplicates?.[0]?.urls).toEqual([`${origin}/mirror-a.html`, `${origin}/mirror-b.html`]);
    expect(result.diagnostics?.objective?.coverage).toBe(1);
    expect(result.diagnostics?.stopReason).toBe('queue-empty');
  }, 90_000);
});
