import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DiscoveryCache, discoveryCacheKey } from './cache.js';
import { evaluateObjective } from './objective.js';
import {
  DEFAULT_EXPLORER_OPTIONS,
  discover,
  type DiscoveredElement,
  type DiscoveredPage,
} from './index.js';

function element(overrides: Partial<DiscoveredElement> = {}): DiscoveredElement {
  return {
    role: 'button',
    name: 'Compare plans',
    text: 'Compare plans',
    sensitive: false,
    href: null,
    tag: 'button',
    inputType: null,
    disabled: false,
    inViewport: true,
    unique: true,
    targetable: true,
    nameTruncated: false,
    section: null,
    top: 0,
    state: {},
    ...overrides,
  };
}

function cachedPage(url: string, overrides: Partial<DiscoveredPage> = {}): DiscoveredPage {
  return {
    url,
    parentUrl: null,
    depth: 0,
    title: 'Cached page',
    headings: [],
    headingDetails: [],
    landmarks: [],
    elements: [],
    links: [],
    dynamic: false,
    settleMs: 5,
    viewport: { width: 1_920, height: 1_080 },
    ...overrides,
  };
}

function cacheKeyFor(url: string, browserEngine: 'chromium' | 'blood' = 'chromium'): string {
  return discoveryCacheKey({
    url,
    browserEngine,
    probes: 0,
    noSideEffects: false,
    settleMaxMs: DEFAULT_EXPLORER_OPTIONS.settleMaxMs,
    allowRequests: [],
  });
}

describe('discover cache integration', () => {
  it('serves a fully cached discovery without launching or attaching a browser', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'journey-discover-cache-'));
    try {
      const url = 'http://127.0.0.1:3000/';
      const cache = new DiscoveryCache({ dir });
      const key = discoveryCacheKey({
        url,
        browserEngine: 'blood',
        probes: 0,
        noSideEffects: false,
        settleMaxMs: DEFAULT_EXPLORER_OPTIONS.settleMaxMs,
        allowRequests: [],
      });
      const cachedPage: DiscoveredPage = {
        url,
        parentUrl: null,
        depth: 0,
        title: 'Cached page',
        headings: [],
        headingDetails: [],
        landmarks: [],
        elements: [],
        links: [],
        dynamic: false,
        settleMs: 5,
        viewport: { width: 1_920, height: 1_080 },
      };
      cache.put(url, key, cachedPage, { discovered: 7, filtered: 3 });

      // The Blood endpoint is unreachable: a cache hit must not try to attach.
      const result = await discover(url, {
        ...DEFAULT_EXPLORER_OPTIONS,
        browserEngine: 'blood',
        bloodCdpUrl: 'http://127.0.0.1:1',
        discoveryCache: { dir },
      });
      expect(result.pages).toHaveLength(1);
      expect(result.pages[0]?.title).toBe('Cached page');
      expect(result.engine).toMatchObject({ engine: 'blood', requested: 'blood' });
      expect(result.diagnostics?.cache).toMatchObject({
        hits: 1,
        misses: 0,
        writes: 0,
        stale: 0,
        invalid: 0,
        refreshed: 0,
        ttlMs: 15 * 60 * 1_000,
      });
      expect(result.diagnostics?.cache?.oldestHitAgeMs).toBeGreaterThanOrEqual(0);
      expect(result.diagnostics?.cache?.newestHitAgeMs).toBeGreaterThanOrEqual(0);
      expect(result.diagnostics?.cache?.earliestExpiryAt).toBeTruthy();
      expect(result.diagnostics?.fingerprints?.[url]?.content).toMatch(/^[a-f0-9]{32}$/);
      expect(result.diagnostics?.linksDiscovered).toBe(7);
      expect(result.diagnostics?.linksFiltered).toBe(3);

      // A refresh bypasses the cache, so the browser is needed and the explicit
      // Blood attach failure surfaces instead of a stale map.
      await expect(
        discover(url, {
          ...DEFAULT_EXPLORER_OPTIONS,
          browserEngine: 'blood',
          bloodCdpUrl: 'http://127.0.0.1:1',
          discoveryCache: { dir },
          refreshDiscovery: true,
        }),
      ).rejects.toThrow(/Could not connect to Blood Browser/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('prioritises objective-relevant cached links within the same page limit', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'journey-discover-objective-'));
    try {
      const origin = 'http://127.0.0.1:3000';
      const start = `${origin}/`;
      const company = `${origin}/company.html`;
      const careers = `${origin}/careers.html`;
      const pricing = `${origin}/pricing.html`;
      const docs = `${origin}/docs.html`;
      const cache = new DiscoveryCache({ dir });
      cache.put(
        start,
        cacheKeyFor(start),
        cachedPage(start, {
          title: 'Hub',
          headings: ['Hub'],
          links: [company, careers, pricing, docs],
        }),
      );
      cache.put(company, cacheKeyFor(company), cachedPage(company, { title: 'Company' }));
      cache.put(careers, cacheKeyFor(careers), cachedPage(careers, { title: 'Careers' }));
      cache.put(
        pricing,
        cacheKeyFor(pricing),
        cachedPage(pricing, {
          title: 'Pricing',
          headings: ['Enterprise pricing'],
          elements: [element({ name: 'Compare plans', section: 'main: Enterprise pricing' })],
        }),
      );
      cache.put(docs, cacheKeyFor(docs), cachedPage(docs, { title: 'Documentation' }));

      const options = {
        ...DEFAULT_EXPLORER_OPTIONS,
        browserEngine: 'chromium' as const,
        discoveryCache: { dir },
        maxPages: 2,
        maxDepth: 1,
      };
      const baseline = await discover(start, options);
      expect(baseline.pages.map((page) => page.url)).toEqual([start, company]);
      expect(baseline.diagnostics?.objective).toBeUndefined();

      const result = await discover(start, {
        ...options,
        objective: 'enterprise pricing and billing',
      });
      expect(result.pages.map((page) => page.url)).toEqual([start, pricing]);
      const report = result.diagnostics?.objective;
      expect(report?.terms).toEqual(['enterprise', 'pricing', 'billing']);
      expect(report?.matchedTerms).toEqual(['enterprise', 'pricing']);
      expect(report?.missingTerms).toEqual(['billing']);
      expect(report?.coverage).toBeCloseTo(0.667, 3);
      expect(report?.relevantPages).toEqual([pricing]);
      expect(report?.relevantTargets.map((target) => target.name)).toEqual(['Compare plans']);
      expect(report?.frontierScored).toBe(4);
      // The baseline is scored with the same function, so the comparison is
      // about page selection and not two different definitions.
      const baselineReport = evaluateObjective(baseline.pages, 'enterprise pricing and billing');
      expect(baselineReport.coverage).toBeLessThan(report?.coverage ?? 0);
      // Cached hits need no browser even though the selected page changed.
      expect(result.diagnostics?.cache).toMatchObject({ hits: 2, misses: 0, writes: 0 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('reports duplicate cached content and supports selective refresh by URL', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'journey-discover-duplicates-'));
    try {
      const origin = 'http://127.0.0.1:3000';
      const start = `${origin}/`;
      const mirror = `${origin}/mirror.html`;
      const cache = new DiscoveryCache({ dir });
      const shared = {
        title: 'Product tour',
        headings: ['Product tour'],
        elements: [element({ name: 'Start the tour' })],
        links: [mirror],
      };
      cache.put(start, cacheKeyFor(start), cachedPage(start, shared));
      cache.put(mirror, cacheKeyFor(mirror), cachedPage(mirror, shared));
      // The same maps under the Blood key let the selective-refresh checks
      // prove a cache miss without launching Chromium.
      cache.put(start, cacheKeyFor(start, 'blood'), cachedPage(start, shared));
      cache.put(mirror, cacheKeyFor(mirror, 'blood'), cachedPage(mirror, shared));

      const result = await discover(start, {
        ...DEFAULT_EXPLORER_OPTIONS,
        browserEngine: 'chromium',
        discoveryCache: { dir },
        maxPages: 4,
        maxDepth: 1,
      });
      expect(result.pages.map((page) => page.url)).toEqual([start, mirror]);
      expect(result.diagnostics?.duplicateContent).toHaveLength(1);
      expect(result.diagnostics?.duplicateContent?.[0]?.urls).toEqual([start, mirror]);
      expect(Object.keys(result.diagnostics?.fingerprints ?? {})).toEqual([start, mirror]);

      // Refreshing a different URL still serves the cached start page without a browser.
      const untouched = await discover(start, {
        ...DEFAULT_EXPLORER_OPTIONS,
        browserEngine: 'blood',
        bloodCdpUrl: 'http://127.0.0.1:1',
        discoveryCache: { dir },
        maxPages: 1,
        refreshUrls: [`${origin}/other.html`],
      });
      expect(untouched.pages).toHaveLength(1);
      expect(untouched.diagnostics?.cache).toMatchObject({ hits: 1, refreshed: 0 });

      // Refreshing the requested URL bypasses the cache; the unreachable Blood
      // endpoint proves a live read was attempted and the page was not served stale.
      await expect(
        discover(start, {
          ...DEFAULT_EXPLORER_OPTIONS,
          browserEngine: 'blood',
          bloodCdpUrl: 'http://127.0.0.1:1',
          discoveryCache: { dir },
          maxPages: 1,
          refreshUrls: [start],
        }),
      ).rejects.toThrow(/Could not connect to Blood Browser/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps cached labels for objective order and applies seen filtering after hits', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'journey-discover-labels-'));
    try {
      const origin = 'http://127.0.0.1:3000';
      const start = `${origin}/`;
      const careers = `${origin}/beta`;
      const pricing = `${origin}/alpha`;
      const cache = new DiscoveryCache({ dir });
      cache.put(
        start,
        cacheKeyFor(start),
        cachedPage(start, { title: 'Hub', headings: ['Hub'], links: [careers, pricing] }),
        { discovered: 4, filtered: 1 },
        [
          { href: start, name: 'Home' },
          { href: careers, name: 'Careers' },
          { href: pricing, name: 'Enterprise pricing' },
          { href: pricing, name: 'Plans and price list' },
        ],
      );
      cache.put(
        careers,
        cacheKeyFor(careers),
        cachedPage(careers, { title: 'Careers', links: [start] }),
      );
      cache.put(
        pricing,
        cacheKeyFor(pricing),
        cachedPage(pricing, { title: 'Pricing', links: [start] }),
      );

      // Path words alone would tie (/alpha and /beta); the first stored label
      // still ranks the Enterprise pricing link above Careers.
      const result = await discover(start, {
        ...DEFAULT_EXPLORER_OPTIONS,
        browserEngine: 'chromium',
        discoveryCache: { dir },
        maxPages: 2,
        maxDepth: 1,
        objective: 'enterprise pricing',
      });
      expect(result.pages.map((page) => page.url)).toEqual([start, pricing]);
      expect(result.pages[0]?.links).toEqual([careers, pricing]);
      expect(result.pages[1]?.links).toEqual([]);
      expect(result.diagnostics?.linksQueued).toBe(3);
      // start: 4 raw links, 1 filtered before cache, 1 self-link seen on hit;
      // pricing: 1 raw back-link already seen. Totals match a cold crawl.
      expect(result.diagnostics?.linksDiscovered).toBe(5);
      expect(result.diagnostics?.linksFiltered).toBe(3);
      expect(result.diagnostics?.cache).toMatchObject({ hits: 2, misses: 0, writes: 0 });
      expect(cache.get(start, cacheKeyFor(start))?.linkDetails).toEqual([
        { href: start, name: 'Home' },
        { href: careers, name: 'Careers' },
        { href: pricing, name: 'Enterprise pricing' },
        { href: pricing, name: 'Plans and price list' },
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
