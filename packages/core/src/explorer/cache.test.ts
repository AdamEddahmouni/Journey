import { existsSync, mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  clearDiscoveryCache,
  DiscoveryCache,
  discoveryCacheKey,
  DISCOVERY_CACHE_VERSION,
  type DiscoveryCacheKeyInput,
} from './cache.js';
import type { DiscoveredPage } from './index.js';

function page(url: string, overrides: Partial<DiscoveredPage> = {}): DiscoveredPage {
  return {
    url,
    parentUrl: null,
    depth: 0,
    title: 'Page',
    headings: ['Heading'],
    headingDetails: [{ text: 'Heading', level: 1, top: 0 }],
    landmarks: [],
    elements: [],
    links: [],
    dynamic: false,
    settleMs: 10,
    viewport: { width: 1_920, height: 1_080 },
    ...overrides,
  };
}

const keyFor = (url: string, overrides: Partial<DiscoveryCacheKeyInput> = {}): string =>
  discoveryCacheKey({
    url,
    browserEngine: 'chromium',
    probes: 0,
    noSideEffects: false,
    settleMaxMs: 2_500,
    allowRequests: [],
    ...overrides,
  });

function writeEntry(
  dir: string,
  url: string,
  cachedAt: string,
  overrides: Partial<DiscoveredPage> = {},
  key = keyFor(url),
): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, `${key}.json`),
    `${JSON.stringify({
      schemaVersion: DISCOVERY_CACHE_VERSION,
      key,
      url,
      cachedAt,
      page: page(url, overrides),
      linkDetails: (overrides.links ?? []).map((href) => ({ href, name: '' })),
    })}\n`,
  );
}

const directories: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'journey-discovery-cache-'));
  directories.push(dir);
  return dir;
}

afterEach(() => {
  while (directories.length > 0) {
    const dir = directories.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('discoveryCacheKey', () => {
  it('is stable and ignores URL fragments', () => {
    const base = keyFor('http://127.0.0.1:3000/app');
    expect(base).toMatch(/^[a-f0-9]{64}$/);
    expect(keyFor('http://127.0.0.1:3000/app#section')).toBe(base);
  });

  it('changes with the URL, engine, probe budget, settle budget and guard settings', () => {
    const base = keyFor('http://127.0.0.1:3000/app');
    expect(keyFor('http://127.0.0.1:3000/other')).not.toBe(base);
    expect(keyFor('http://127.0.0.1:3000/app', { browserEngine: 'blood' })).not.toBe(base);
    expect(keyFor('http://127.0.0.1:3000/app', { probes: 4 })).not.toBe(base);
    expect(keyFor('http://127.0.0.1:3000/app', { noSideEffects: true })).not.toBe(base);
    expect(keyFor('http://127.0.0.1:3000/app', { settleMaxMs: 500 })).not.toBe(base);
    expect(
      keyFor('http://127.0.0.1:3000/app', { allowRequests: ['POST http://127.0.0.1/app'] }),
    ).not.toBe(base);
    // Allowlist order does not change what the page can show.
    expect(
      keyFor('http://127.0.0.1:3000/app', {
        allowRequests: ['POST http://x/a', 'POST http://x/b'],
      }),
    ).toBe(
      keyFor('http://127.0.0.1:3000/app', {
        allowRequests: ['POST http://x/b', 'POST http://x/a'],
      }),
    );
  });
});

describe('DiscoveryCache', () => {
  it('stores and returns a page map with its age', () => {
    const dir = tempDir();
    const url = 'http://127.0.0.1:3000/app';
    const key = keyFor(url);
    const cache = new DiscoveryCache({ dir });
    expect(cache.get(url, key)).toBeNull();

    const stored = page(url, { title: 'App', links: ['http://127.0.0.1:3000/next'] });
    cache.put(url, key, stored);

    expect(existsSync(join(dir, `${key}.json`))).toBe(true);
    const hit = cache.get(url, key);
    expect(hit?.page).toEqual(stored);
    expect(hit?.ageMs).toBeGreaterThanOrEqual(0);
  });

  it('matches a cached entry when the requested URL carries a fragment', () => {
    const dir = tempDir();
    const url = 'http://127.0.0.1:3000/app';
    const cache = new DiscoveryCache({ dir });
    cache.put(url, keyFor(url), page(url));
    expect(cache.get(`${url}#details`, keyFor(url))?.page.url).toBe(url);
  });

  it('treats stale entries as misses and removes them', () => {
    const dir = tempDir();
    const url = 'http://127.0.0.1:3000/stale';
    const key = keyFor(url);
    const cache = new DiscoveryCache({ dir, ttlMs: 60_000 });
    writeEntry(dir, url, new Date(Date.now() - 3_600_000).toISOString());

    expect(cache.get(url, key)).toBeNull();
    expect(existsSync(join(dir, `${key}.json`))).toBe(false);
  });

  it('a zero TTL expires every entry immediately', () => {
    const dir = tempDir();
    const url = 'http://127.0.0.1:3000/fresh';
    const key = keyFor(url);
    const cache = new DiscoveryCache({ dir, ttlMs: 0 });
    cache.put(url, key, page(url));
    expect(cache.get(url, key)).toBeNull();
  });

  it('ignores and removes corrupt, mismatched and future-dated entries', () => {
    const dir = tempDir();
    const cache = new DiscoveryCache({ dir });

    const corruptUrl = 'http://127.0.0.1:3000/corrupt';
    const corruptKey = keyFor(corruptUrl);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${corruptKey}.json`), 'not json');
    expect(cache.get(corruptUrl, corruptKey)).toBeNull();
    expect(existsSync(join(dir, `${corruptKey}.json`))).toBe(false);

    const shapeUrl = 'http://127.0.0.1:3000/shape';
    const shapeKey = keyFor(shapeUrl);
    writeEntry(dir, shapeUrl, new Date().toISOString(), { title: 5 as unknown as string });
    expect(cache.get(shapeUrl, shapeKey)).toBeNull();
    expect(existsSync(join(dir, `${shapeKey}.json`))).toBe(false);

    const mismatchUrl = 'http://127.0.0.1:3000/mismatch';
    const mismatchKey = keyFor(mismatchUrl);
    // A file renamed onto another key must not serve its page for that URL.
    writeEntry(
      dir,
      mismatchUrl,
      new Date().toISOString(),
      {},
      keyFor('http://127.0.0.1:3000/other'),
    );
    writeFileSync(
      join(dir, `${mismatchKey}.json`),
      `${JSON.stringify({
        schemaVersion: DISCOVERY_CACHE_VERSION,
        key: mismatchKey,
        url: 'http://127.0.0.1:3000/other',
        cachedAt: new Date().toISOString(),
        page: page('http://127.0.0.1:3000/other'),
        linkDetails: [],
      })}\n`,
    );
    expect(cache.get(mismatchUrl, mismatchKey)).toBeNull();
    expect(existsSync(join(dir, `${mismatchKey}.json`))).toBe(false);

    const futureUrl = 'http://127.0.0.1:3000/future';
    const futureKey = keyFor(futureUrl);
    writeEntry(dir, futureUrl, new Date(Date.now() + 3_600_000).toISOString());
    expect(cache.get(futureUrl, futureKey)).toBeNull();
    expect(existsSync(join(dir, `${futureKey}.json`))).toBe(false);
  });

  it('evicts the oldest entries beyond maxEntries', () => {
    const dir = tempDir();
    const cache = new DiscoveryCache({ dir, maxEntries: 2 });
    const urls = ['http://127.0.0.1:3000/a', 'http://127.0.0.1:3000/b', 'http://127.0.0.1:3000/c'];
    const base = Date.now() - 180_000;
    urls.forEach((url, index) => {
      writeEntry(dir, url, new Date(base + index * 60_000).toISOString());
    });

    const newUrl = 'http://127.0.0.1:3000/d';
    cache.put(newUrl, keyFor(newUrl), page(newUrl));

    expect(existsSync(join(dir, `${keyFor(urls[0]!)}.json`))).toBe(false);
    expect(existsSync(join(dir, `${keyFor(urls[1]!)}.json`))).toBe(false);
    expect(existsSync(join(dir, `${keyFor(urls[2]!)}.json`))).toBe(true);
    expect(cache.get(newUrl, keyFor(newUrl))?.page.url).toBe(newUrl);
  });

  it('only touches the filesystem for 64-character hex keys', () => {
    const dir = join(tempDir(), 'nested');
    const cache = new DiscoveryCache({ dir });
    const url = 'http://127.0.0.1:3000/app';
    cache.put(url, '../escape', page(url));
    cache.put(url, 'A'.repeat(64), page(url));
    expect(cache.get(url, '../escape')).toBeNull();
    expect(cache.get(url, 'A'.repeat(64))).toBeNull();
    expect(existsSync(dir)).toBe(false);
  });

  it('rejects entries with malformed nested page data and removes them', () => {
    const dir = tempDir();
    const cache = new DiscoveryCache({ dir });
    const badPages: Array<Partial<DiscoveredPage>> = [
      {
        elements: [
          null,
          { role: 5 },
          { role: 'button', name: 'Injected' },
        ] as unknown as DiscoveredPage['elements'],
      },
      {
        headingDetails: [{ bogus: true }] as unknown as DiscoveredPage['headingDetails'],
      },
      {
        views: [{ evil: true }] as unknown as DiscoveredPage['views'],
      },
      {
        links: [7] as unknown as DiscoveredPage['links'],
      },
      {
        elements: [
          {
            role: 'button',
            name: 'Ok',
            text: 'Ok',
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
            state: { checked: 'yes' },
          },
        ] as unknown as DiscoveredPage['elements'],
      },
    ];
    badPages.forEach((overrides, index) => {
      const url = `http://127.0.0.1:3000/bad-${index}`;
      const key = keyFor(url);
      writeEntry(dir, url, new Date().toISOString(), overrides);
      expect(cache.get(url, key)).toBeNull();
      expect(existsSync(join(dir, `${key}.json`))).toBe(false);
    });
  });

  it('stores complete label-bearing links separately from the page link list', () => {
    const dir = tempDir();
    const url = 'http://127.0.0.1:3000/app';
    const key = keyFor(url);
    const cache = new DiscoveryCache({ dir });
    const next = 'http://127.0.0.1:3000/next';
    const docs = 'http://127.0.0.1:3000/docs';
    cache.put(url, key, page(url, { links: [next, docs] }), { discovered: 5, filtered: 2 }, [
      { href: next, name: 'Next step' },
      { href: docs, name: 'Documentation' },
      { href: next, name: 'Continue tour' },
    ]);
    const hit = cache.get(url, key);
    expect(hit?.page.links).toEqual([next, docs]);
    expect(hit?.linkDetails).toEqual([
      { href: next, name: 'Next step' },
      { href: docs, name: 'Documentation' },
      { href: next, name: 'Continue tour' },
    ]);
    expect(cache.lookup(url, key).reason).toBe('hit');
  });

  it('rejects entries with missing, older-version or malformed link details', () => {
    const dir = tempDir();
    cacheTestVariants(dir);
    function cacheTestVariants(directory: string): void {
      const cache = new DiscoveryCache({ dir: directory });
      const base = (url: string) => ({
        schemaVersion: DISCOVERY_CACHE_VERSION,
        key: keyFor(url),
        url,
        cachedAt: new Date().toISOString(),
        page: page(url, { links: ['http://127.0.0.1:3000/next'] }),
        linkDetails: [{ href: 'http://127.0.0.1:3000/next', name: 'Next' }],
      });
      const variants: Array<Record<string, unknown>> = [];
      const missing = base('http://127.0.0.1:3000/missing');
      delete missing.linkDetails;
      variants.push(missing);
      variants.push({
        ...base('http://127.0.0.1:3000/old'),
        schemaVersion: DISCOVERY_CACHE_VERSION - 1,
      });
      variants.push({ ...base('http://127.0.0.1:3000/bad-shape'), linkDetails: 'nope' });
      variants.push({
        ...base('http://127.0.0.1:3000/bad-entry'),
        linkDetails: [{ href: 5 }],
      });
      variants.push({
        ...base('http://127.0.0.1:3000/bad-label'),
        linkDetails: [{ href: 'http://127.0.0.1:3000/next', name: null }],
      });
      for (const variant of variants) {
        const url = String(variant.url);
        const key = keyFor(url);
        mkdirSync(directory, { recursive: true });
        writeFileSync(join(directory, `${key}.json`), `${JSON.stringify(variant)}\n`);
        expect(cache.lookup(url, key)).toEqual({ hit: null, reason: 'invalid' });
        expect(existsSync(join(directory, `${key}.json`))).toBe(false);
      }
    }
  });

  it('stores link accounting beside the page and clears the cache directory', () => {
    const dir = tempDir();
    const url = 'http://127.0.0.1:3000/app';
    const key = keyFor(url);
    const cache = new DiscoveryCache({ dir });
    cache.put(url, key, page(url), { discovered: 6, filtered: 2 });
    const hit = cache.get(url, key);
    expect(hit?.linkStats).toEqual({ discovered: 6, filtered: 2 });
    expect(hit?.page.links).toEqual([]);

    clearDiscoveryCache(dir);
    expect(existsSync(dir)).toBe(false);
    expect(cache.get(url, key)).toBeNull();
  });

  it('never throws when the cache directory cannot be written', () => {
    const root = tempDir();
    const blocker = join(root, 'not-a-directory');
    writeFileSync(blocker, 'file');
    const cache = new DiscoveryCache({ dir: blocker });
    const url = 'http://127.0.0.1:3000/app';
    expect(() => cache.put(url, keyFor(url), page(url))).not.toThrow();
    expect(cache.get(url, keyFor(url))).toBeNull();

    const missing = new DiscoveryCache({ dir: join(root, 'missing') });
    expect(missing.get(url, keyFor(url))).toBeNull();
    expect(() => missing.cleanup()).not.toThrow();
    expect(readdirSync(root)).toEqual(['not-a-directory']);
  });

  it('reports lookup reasons and freshness metadata', () => {
    const dir = tempDir();
    const url = 'http://127.0.0.1:3000/fresh';
    const key = keyFor(url);
    const cache = new DiscoveryCache({ dir, ttlMs: 60_000 });
    expect(cache.ttlMs).toBe(60_000);
    expect(cache.lookup(url, key)).toEqual({ hit: null, reason: 'missing' });

    cache.put(url, key, page(url));
    const found = cache.lookup(url, key);
    expect(found.reason).toBe('hit');
    expect(found.hit?.fingerprints.content).toMatch(/^[a-f0-9]{32}$/);
    expect(found.hit?.cachedAt).toBeTruthy();
    expect(Date.parse(found.hit?.expiresAt ?? '')).toBeGreaterThan(Date.now());

    const staleUrl = 'http://127.0.0.1:3000/old';
    const staleKey = keyFor(staleUrl);
    writeEntry(dir, staleUrl, new Date(Date.now() - 3_600_000).toISOString());
    expect(cache.lookup(staleUrl, staleKey)).toEqual({ hit: null, reason: 'stale' });
    expect(existsSync(join(dir, `${staleKey}.json`))).toBe(false);

    const badUrl = 'http://127.0.0.1:3000/bad';
    const badKey = keyFor(badUrl);
    writeFileSync(join(dir, `${badKey}.json`), 'not json');
    expect(cache.lookup(badUrl, badKey)).toEqual({ hit: null, reason: 'invalid' });
    expect(cache.lookup(url, '../escape').reason).toBe('invalid');
  });

  it('records view fingerprints and changes them with observed state', () => {
    const dir = tempDir();
    const url = 'http://127.0.0.1:3000/views';
    const key = keyFor(url);
    const cache = new DiscoveryCache({ dir });
    const base = page(url, {
      elements: [
        {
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
          state: { pressed: false },
          view: `${url}#view-0`,
        },
      ],
      views: [
        {
          id: `${url}#view-0`,
          name: 'Plans',
          kind: 'tabpanel',
          control: null,
          active: true,
          elements: ['button:Compare plans'],
        },
      ],
    });
    cache.put(url, key, base);
    const first = cache.get(url, key);
    expect(Object.keys(first?.fingerprints.views ?? {})).toEqual([`${url}#view-0`]);
    const firstView = first?.fingerprints.views[`${url}#view-0`];

    const changed = JSON.parse(JSON.stringify(base)) as DiscoveredPage;
    changed.elements[0]!.state = { pressed: true };
    cache.put(url, key, changed);
    const second = cache.get(url, key);
    expect(second?.fingerprints.content).not.toBe(first?.fingerprints.content);
    expect(second?.fingerprints.views[`${url}#view-0`]).not.toBe(firstView);
  });

  it('invalidates all entries for one URL across keys and leaves other URLs intact', () => {
    const dir = tempDir();
    const url = 'http://127.0.0.1:3000/app';
    const otherUrl = 'http://127.0.0.1:3000/other';
    const cache = new DiscoveryCache({ dir });
    cache.put(url, keyFor(url), page(url));
    cache.put(url, keyFor(url, { browserEngine: 'blood' }), page(url));
    cache.put(otherUrl, keyFor(otherUrl), page(otherUrl));
    expect(cache.invalidate(url)).toBe(2);
    expect(cache.get(url, keyFor(url))).toBeNull();
    expect(cache.get(url, keyFor(url, { browserEngine: 'blood' }))).toBeNull();
    expect(cache.get(otherUrl, keyFor(otherUrl))?.page.url).toBe(otherUrl);
    expect(cache.invalidate(url)).toBe(0);
  });
});
