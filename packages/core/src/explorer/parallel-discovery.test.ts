import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_EXPLORER_OPTIONS, discover, type ExplorerOptions } from './index.js';

/**
 * Live Chromium tests for bounded parallel read-only discovery. A loopback
 * server serves small HTML pages with branching, cycles, duplicates, slow
 * routes, a missing route and a redirect; nothing leaves the machine.
 */
let server: Server;
let origin = '';
let inFlight = 0;
let maxInFlight = 0;
let requestCounts = new Map<string, number>();
const temporaryDirs: string[] = [];
const timers = new Set<ReturnType<typeof setTimeout>>();

function html(title: string, links: Array<[string, string]>, body = ''): string {
  return `<!doctype html><html><head><title>${title}</title></head><body><main><h1>${title}</h1>${body}<nav>${links
    .map(([href, name]) => `<a href="${href}">${name}</a>`)
    .join(' ')}</nav></main></body></html>`;
}

function delayed(ms: number, response: import('node:http').ServerResponse, body: string): void {
  const timer = setTimeout(() => {
    timers.delete(timer);
    if (!response.writableEnded) {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(body);
    }
  }, ms);
  timers.add(timer);
  response.on('close', () => {
    clearTimeout(timer);
    timers.delete(timer);
  });
}

beforeAll(async () => {
  server = createServer((request, response) => {
    const pathname = new URL(request.url ?? '/', 'http://127.0.0.1').pathname;
    requestCounts.set(pathname, (requestCounts.get(pathname) ?? 0) + 1);
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    response.on('close', () => {
      inFlight = Math.max(0, inFlight - 1);
    });

    if (pathname === '/') {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(
        html('Home', [
          ['/a', 'Alpha'],
          ['/b', 'Beta'],
          ['/a', 'Alpha duplicate'],
          ['/slow', 'Slow page'],
          ['/missing', 'Missing page'],
        ]),
      );
      return;
    }
    if (pathname === '/a') {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(
        html('Alpha', [
          ['/c', 'Gamma'],
          ['/', 'Home cycle'],
          ['/shared', 'Shared'],
        ]),
      );
      return;
    }
    if (pathname === '/b') {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(
        html('Beta', [
          ['/d', 'Delta'],
          ['/shared', 'Shared'],
        ]),
      );
      return;
    }
    if (pathname === '/c') {
      response
        .writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        .end(html('Gamma', [['/a', 'Alpha cycle']]));
      return;
    }
    if (pathname === '/d') {
      response
        .writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        .end(html('Delta', []));
      return;
    }
    if (pathname === '/shared') {
      response
        .writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        .end(html('Shared', [['/d', 'Delta']]));
      return;
    }
    if (pathname === '/slow') {
      delayed(4000, response, html('Slow', []));
      return;
    }
    if (pathname === '/slow-2') {
      delayed(8000, response, html('Slow two', []));
      return;
    }
    if (pathname === '/cancel-root') {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(
        html('Cancel', [
          ['/slow', 'Slow page'],
          ['/slow-2', 'Slow two'],
        ]),
      );
      return;
    }
    if (pathname === '/redirect-root') {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(
        html('Redirect root', [
          ['/a', 'Alpha'],
          ['/alias', 'Alias'],
        ]),
      );
      return;
    }
    if (pathname === '/alias') {
      response.writeHead(302, { location: '/a' }).end();
      return;
    }
    if (pathname === '/obj-root') {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(
        html('Objectives', [
          ['/obj-low', 'Careers'],
          ['/obj-high', 'Enterprise pricing'],
        ]),
      );
      return;
    }
    if (pathname === '/obj-low' || pathname === '/obj-high') {
      const title = pathname === '/obj-low' ? 'Careers' : 'Enterprise pricing';
      delayed(
        120,
        response,
        html(title, [], pathname === '/obj-high' ? '<p>Enterprise pricing and billing.</p>' : ''),
      );
      return;
    }
    if (pathname === '/cache-root') {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(
        html('Cache root', [
          ['/cached-a', 'Cached alpha'],
          ['/cached-b', 'Cached beta'],
          ['/cached-a', 'Cached alpha duplicate'],
        ]),
      );
      return;
    }
    if (pathname === '/cached-a' || pathname === '/cached-b') {
      const title = pathname === '/cached-a' ? 'Cached alpha' : 'Cached beta';
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(html(title, []));
      return;
    }
    if (pathname === '/fallback') {
      response
        .writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        .end(
          html(
            'Fallback',
            [['/d', 'Delta']],
            '<details><summary>More</summary><p>Hidden</p></details>',
          ),
        );
      return;
    }
    response.writeHead(404).end('Not found');
  });
  await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Server has no port.');
  origin = `http://127.0.0.1:${address.port}`;
});

afterEach(() => {
  while (temporaryDirs.length > 0) {
    rmSync(temporaryDirs.pop()!, { recursive: true, force: true });
  }
  inFlight = 0;
  maxInFlight = 0;
  requestCounts = new Map();
});

afterAll(async () => {
  for (const timer of timers) clearTimeout(timer);
  timers.clear();
  await new Promise<void>((resolveClose) => {
    server.close(() => resolveClose());
    server.closeAllConnections?.();
  });
});

function options(overrides: Partial<ExplorerOptions> = {}): ExplorerOptions {
  return {
    ...DEFAULT_EXPLORER_OPTIONS,
    maxPages: 10,
    maxDepth: 2,
    settleMaxMs: 250,
    timeoutMs: 25_000,
    browserEngine: 'chromium',
    headless: true,
    ...overrides,
  };
}

/** Strip timing-only fields so runs with different speeds are comparable. */
function canonical(result: Awaited<ReturnType<typeof discover>>): unknown {
  return {
    pages: result.pages.map((page) => ({ ...page, settleMs: 0, dynamic: false })),
    pagesSkipped: result.diagnostics?.pagesSkipped,
    stopReason: result.diagnostics?.stopReason,
    linksDiscovered: result.diagnostics?.linksDiscovered,
    linksQueued: result.diagnostics?.linksQueued,
    linksFiltered: result.diagnostics?.linksFiltered,
    inaccessible: result.diagnostics?.inaccessible,
    fingerprints: result.diagnostics?.fingerprints,
    duplicateContent: result.diagnostics?.duplicateContent,
    objective: result.diagnostics?.objective,
    unsupportedInteractions: result.diagnostics?.unsupportedInteractions,
  };
}

describe('bounded parallel discovery', () => {
  it('validates concurrency and navigation timeout bounds before launching', async () => {
    const start = `${origin}/`;
    for (const overrides of [
      { maxConcurrency: 0 },
      { maxConcurrency: 5 },
      { maxConcurrency: 1.5 },
      { maxConcurrency: 2, perOriginConcurrency: 0 },
      { maxConcurrency: 2, perOriginConcurrency: 5 },
      { navigationTimeoutMs: 100 },
      { navigationTimeoutMs: 200_000 },
    ]) {
      await expect(discover(start, options(overrides))).rejects.toThrow(
        /maxConcurrency|perOriginConcurrency|navigationTimeoutMs/,
      );
    }
  });

  it('keeps deterministic page order and equivalent results at concurrency 1, 2 and 4', async () => {
    const base = options({
      maxPages: 12,
      maxDepth: 2,
      navigationTimeoutMs: 900,
    });
    const start = `${origin}/`;
    const sequential = await discover(start, base);
    expect(sequential.diagnostics?.parallel).toBeUndefined();
    const expectedUrls = [
      start,
      `${origin}/a`,
      `${origin}/b`,
      `${origin}/c`,
      `${origin}/shared`,
      `${origin}/d`,
    ];
    expect(sequential.pages.map((page) => page.url)).toEqual(expectedUrls);
    expect(sequential.diagnostics?.pagesSkipped).toBe(2);

    for (const concurrency of [2, 4]) {
      const parallel = await discover(start, { ...base, maxConcurrency: concurrency });
      expect(parallel.pages.map((page) => page.url)).toEqual(expectedUrls);
      expect(canonical(parallel)).toEqual(canonical(sequential));
      expect(parallel.diagnostics?.parallel).toMatchObject({
        requested: concurrency,
        concurrency,
        perOriginConcurrency: concurrency,
        workersOpened: concurrency,
      });
      expect(parallel.diagnostics?.parallel?.fallbackReason).toBeUndefined();
      expect(parallel.diagnostics?.parallel?.batches).toBeGreaterThan(1);
      expect(parallel.diagnostics?.parallel?.firstPageMs).toBeGreaterThanOrEqual(0);
      expect(parallel.diagnostics?.parallel?.firstRelevantMs).toBeGreaterThanOrEqual(0);
    }
  });

  it('isolates slow and failed pages with an independent navigation timeout', async () => {
    const startedAt = Date.now();
    const result = await discover(
      `${origin}/`,
      options({
        maxPages: 5,
        maxDepth: 1,
        maxConcurrency: 2,
        navigationTimeoutMs: 600,
        timeoutMs: 20_000,
      }),
    );
    const elapsed = Date.now() - startedAt;
    // The slow page times out on its own clock and the 404 is skipped; the
    // other queued pages still load.
    expect(result.pages.map((page) => page.url)).toEqual([
      `${origin}/`,
      `${origin}/a`,
      `${origin}/b`,
    ]);
    expect(result.diagnostics?.pagesSkipped).toBe(2);
    expect(elapsed).toBeLessThan(10_000);
    expect(result.diagnostics?.parallel?.maxActive).toBeLessThanOrEqual(2);
  });

  it('respects the per-origin concurrency cap and objective priority', async () => {
    const start = `${origin}/obj-root`;
    // Reset server counters after the request for the root page starts below.
    const observe = async (overrides: Partial<ExplorerOptions>) => {
      maxInFlight = 0;
      return discover(
        start,
        options({
          maxPages: 3,
          maxDepth: 1,
          settleMaxMs: 100,
          objective: 'enterprise pricing',
          ...overrides,
        }),
      );
    };
    const capped = await observe({ maxConcurrency: 4, perOriginConcurrency: 2 });
    expect(capped.pages.map((page) => page.url)).toEqual([
      start,
      `${origin}/obj-high`,
      `${origin}/obj-low`,
    ]);
    expect(capped.diagnostics?.parallel).toMatchObject({
      requested: 4,
      concurrency: 2,
      perOriginConcurrency: 2,
      workersOpened: 2,
      maxActive: 2,
    });
    expect(maxInFlight).toBeLessThanOrEqual(2);
    expect(maxInFlight).toBeGreaterThanOrEqual(2);

    const widened = await observe({ maxConcurrency: 4, perOriginConcurrency: 4 });
    expect(widened.pages.map((page) => page.url)).toEqual([
      start,
      `${origin}/obj-high`,
      `${origin}/obj-low`,
    ]);
    expect(widened.diagnostics?.parallel?.maxActive).toBe(2);
    expect(maxInFlight).toBeLessThanOrEqual(2);
  });

  it('redirects resolve to one page without duplicate visits', async () => {
    const start = `${origin}/redirect-root`;
    const sequential = await discover(start, options({ maxPages: 4, maxDepth: 1 }));
    const parallel = await discover(
      start,
      options({ maxPages: 4, maxDepth: 1, maxConcurrency: 2 }),
    );
    expect(parallel.pages.map((page) => page.url)).toEqual([start, `${origin}/a`]);
    expect(sequential.pages.map((page) => page.url)).toEqual(
      parallel.pages.map((page) => page.url),
    );
    expect(parallel.diagnostics?.pagesSkipped).toBe(1);
    expect(canonical(parallel)).toEqual(canonical(sequential));
  });

  it('reuses cache entries without a browser and reports the same pages at any concurrency', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'journey-parallel-cache-'));
    temporaryDirs.push(dir);
    const start = `${origin}/cache-root`;
    const base = options({ maxPages: 6, maxDepth: 1 });
    const cold = await discover(start, {
      ...base,
      discoveryCache: { dir },
      maxConcurrency: 2,
    });
    expect(cold.pages.map((page) => page.url)).toEqual([
      start,
      `${origin}/cached-a`,
      `${origin}/cached-b`,
    ]);
    expect(cold.diagnostics?.cache).toMatchObject({ hits: 0, writes: 3, misses: 3 });
    expect(cold.diagnostics?.parallel?.workersOpened).toBe(2);

    const warm = await discover(start, {
      ...base,
      discoveryCache: { dir },
      maxConcurrency: 4,
    });
    expect(warm.pages.map((page) => page.url)).toEqual(cold.pages.map((page) => page.url));
    expect(warm.diagnostics?.cache).toMatchObject({
      hits: 3,
      misses: 0,
      writes: 0,
      stale: 0,
      invalid: 0,
    });
    expect(warm.diagnostics?.parallel).toMatchObject({
      requested: 4,
      concurrency: 4,
      workersOpened: 0,
      maxActive: 0,
    });
    expect(warm.diagnostics?.parallel?.firstPageMs).toBeGreaterThanOrEqual(0);
    expect(canonical(warm)).toEqual(canonical(cold));
  });

  it('falls back to sequential for state probing and per-origin caps of one', async () => {
    const start = `${origin}/fallback`;
    const probing = await discover(
      start,
      options({ maxPages: 3, maxDepth: 1, maxProbesPerPage: 1, maxConcurrency: 2 }),
    );
    expect(probing.pages.map((page) => page.url)).toEqual([start, `${origin}/d`]);
    expect(probing.diagnostics?.parallel).toMatchObject({
      requested: 2,
      concurrency: 1,
      fallbackReason: 'state-probing',
      workersOpened: 0,
    });
    expect(probing.diagnostics?.parallel?.batches).toBeGreaterThan(0);

    const capped = await discover(
      start,
      options({ maxPages: 3, maxDepth: 1, maxConcurrency: 4, perOriginConcurrency: 1 }),
    );
    expect(capped.pages.map((page) => page.url)).toEqual([start, `${origin}/d`]);
    expect(capped.diagnostics?.parallel).toMatchObject({
      requested: 4,
      concurrency: 1,
      perOriginConcurrency: 1,
      workersOpened: 0,
    });
    expect(capped.diagnostics?.parallel?.fallbackReason).toBeUndefined();
  });

  it('cancels in-flight parallel navigations promptly', async () => {
    const controller = new AbortController();
    const pending = discover(
      `${origin}/cancel-root`,
      options({ maxPages: 5, maxDepth: 1, maxConcurrency: 2, signal: controller.signal }),
    );
    // Abort only after both slow requests are actually in flight, so this
    // measures cancellation rather than startup timing.
    for (let attempt = 0; attempt < 100; attempt += 1) {
      if (requestCounts.get('/slow') === 1 && requestCounts.get('/slow-2') === 1) break;
      await new Promise((resolveWait) => setTimeout(resolveWait, 100));
    }
    expect(requestCounts.get('/slow')).toBe(1);
    expect(requestCounts.get('/slow-2')).toBe(1);
    const abortedAt = Date.now();
    controller.abort();
    await expect(pending).rejects.toThrow();
    expect(Date.now() - abortedAt).toBeLessThan(2_500);
  }, 15_000);
});
