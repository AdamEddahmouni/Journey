import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BRAND_LOGO_IMAGE_LIMITS, parseProject, type JourneyProject } from '@journey/protocol';
import { afterEach, describe, expect, it } from 'vitest';
import { exportCacheKey, type ExportCacheInputs } from '../replay/cache.js';
import {
  BRAND_RIGHTS_REMINDER,
  BrandImportError,
  applyBrandOverrides,
  brandFromBrandInput,
  importBrand,
  importBrandFromFile,
  importBrandFromUrl,
  mergeBrandIntoProject,
} from './index.js';

const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAABHNCSVQICAgIfAhkiAAAAAFzUkdCAK7OHOkAAAANSURBVAiZY/jPwPAfAAUAAf+rzjaJAAAAAElFTkSuQmCC';
const PNG_URL = `data:image/png;base64,${PNG_BASE64}`;
const PNG_BYTES = Uint8Array.from(Buffer.from(PNG_BASE64, 'base64'));

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'journey-brand-'));
  dirs.push(dir);
  return dir;
}

function writeJson(name: string, value: unknown): string {
  const path = join(tempDir(), name);
  writeFileSync(path, JSON.stringify(value));
  return path;
}

function baseProject(): JourneyProject {
  return parseProject({
    schemaVersion: 1,
    name: 'Atlas walkthrough',
    target: { url: 'http://localhost:3000' },
    presentation: {
      width: 1920,
      height: 1080,
      fps: 30,
      theme: 'dark',
      motion: 'smooth',
    },
    steps: [
      { id: 'step-001', action: 'navigate', url: 'http://localhost:3000' },
      { id: 'step-002', action: 'wait', durationMs: 100 },
    ],
  });
}

function mockFetch(
  routes: Record<string, { status?: number; body: BodyInit; headers?: Record<string, string> }>,
) {
  const calls: string[] = [];
  const impl = (async (input: string | URL | Request) => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    calls.push(url);
    const route = routes[url];
    if (!route) return new Response('not found', { status: 404 });
    return new Response(route.body, {
      status: route.status ?? 200,
      headers: route.headers,
    });
  }) as unknown as typeof fetch;
  return { impl, calls };
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('manual brand input', () => {
  it('normalizes a six-digit accent, logo and font into a protocol brand', () => {
    const brand = brandFromBrandInput({
      name: '  Atlas Studio  ',
      accent: '#ABC',
      font: 'serif',
      logoText: 'Atlas',
      logoImage: PNG_URL,
      logoPosition: 'bottom-left',
    });
    expect(brand).toEqual({
      name: 'Atlas Studio',
      accent: '#aabbcc',
      font: 'serif',
      logo: { text: 'Atlas', image: PNG_URL, position: 'bottom-left' },
    });
  });

  it('rejects invalid accents, fonts, logo images and empty input', () => {
    expect(() => brandFromBrandInput({ accent: 'blue' })).toThrow(/six-digit hex/);
    expect(() => brandFromBrandInput({ font: 'comic' })).toThrow(/system, serif or mono/);
    expect(() => brandFromBrandInput({ logoImage: 'https://example.test/logo.png' })).toThrow(
      /data URL/,
    );
    expect(() => brandFromBrandInput({ logoImage: `data:image/svg+xml;base64,PHN2Zy8+` })).toThrow(
      /data URL/,
    );
    expect(() => brandFromBrandInput({ logoPosition: 'center' })).toThrow(
      /No brand values|top-left/,
    );
    expect(() => brandFromBrandInput({})).toThrow(/No brand values/);
  });

  it('applies explicit overrides over an existing brand', () => {
    const base = brandFromBrandInput({
      name: 'Atlas',
      accent: '#112233',
      font: 'system',
      logoText: 'A',
    });
    expect(applyBrandOverrides(base, { accent: '#FF8800', font: 'mono' })).toEqual({
      name: 'Atlas',
      accent: '#ff8800',
      font: 'mono',
      logo: { text: 'A' },
    });
  });
});

describe('JSON brand files', () => {
  it('imports a Journey brand profile with rights and an embedded logo', () => {
    const file = writeJson('profile.json', {
      schemaVersion: 1,
      name: 'Atlas',
      accent: '#38BDF8',
      font: 'mono',
      logo: { image: PNG_URL, position: 'top-left' },
      rights: { confirmed: true, holder: 'Atlas Studio' },
    });
    const result = importBrandFromFile(file);
    expect(result.brand).toEqual({
      name: 'Atlas',
      accent: '#38bdf8',
      font: 'mono',
      logo: { image: PNG_URL, position: 'top-left' },
    });
    expect(result.rights).toEqual({ confirmed: true, holder: 'Atlas Studio' });
    expect(result.warnings).not.toContain(BRAND_RIGHTS_REMINDER);
    expect(result.source).toEqual({ kind: 'file', label: 'profile.json' });
  });

  it('imports a plain or wrapped brand JSON object and reminds about rights', () => {
    const plain = importBrandFromFile(
      writeJson('brand.json', { name: 'Wrapped', accent: '#123456', font: 'serif' }),
    );
    expect(plain.brand).toEqual({ name: 'Wrapped', accent: '#123456', font: 'serif' });
    expect(plain.rights).toEqual({ confirmed: false, holder: null });
    expect(plain.warnings).toContain(BRAND_RIGHTS_REMINDER);

    const wrapped = importBrandFromFile(
      writeJson('wrapped.json', {
        brand: { name: 'Inner', accent: '#abcdef', logo: { text: 'In' } },
      }),
    );
    expect(wrapped.brand).toEqual({
      name: 'Inner',
      accent: '#abcdef',
      logo: { text: 'In' },
    });
  });

  it('extracts color, font and name from Figma variables and design tokens', () => {
    const figma = importBrandFromFile(
      writeJson('figma-variables.json', {
        name: 'Figma brand',
        variables: [
          { name: 'color/surface', type: 'COLOR', value: { r: 1, g: 1, b: 1, a: 1 } },
          { name: 'color/brand/primary', type: 'COLOR', value: { r: 0.1, g: 0.5, b: 0.9, a: 1 } },
          { name: 'font/body', type: 'STRING', value: 'Georgia' },
        ],
      }),
    );
    expect(figma.brand).toEqual({ name: 'Figma brand', accent: '#1a80e6', font: 'serif' });
    expect(figma.warnings.some((warning) => warning.includes('custom font family'))).toBe(true);

    const tokens = importBrandFromFile(
      writeJson('tokens.json', {
        color: {
          brand: { primary: { $type: 'color', $value: '#0F172A' } },
          text: { $type: 'color', $value: '#111111' },
        },
        font: {
          body: { $type: 'fontFamily', $value: "'Fira Code', monospace" },
        },
      }),
    );
    expect(tokens.brand).toEqual({ accent: '#0f172a', font: 'mono' });
  });

  it('rejects invalid JSON, unknown shapes, oversized files and unsupported versions', () => {
    const root = tempDir();
    const invalidJson = join(root, 'bad.json');
    writeFileSync(invalidJson, '{not json');
    expect(() => importBrandFromFile(invalidJson)).toThrow(/not valid JSON/);

    expect(() => importBrandFromFile(writeJson('empty.json', { hello: 'world' }))).toThrow(
      /brand profile, a brand object or design tokens/,
    );
    expect(() =>
      importBrandFromFile(writeJson('bad-accent.json', { accent: 'not-a-colour' })),
    ).toThrow(/six-digit hex/);
    expect(() => importBrandFromFile(writeJson('v2.json', { schemaVersion: 2 }))).toThrow(
      /Unsupported brand profile schemaVersion/,
    );
    expect(() => importBrandFromFile(join(root, 'missing.json'))).toThrow(/not found/);

    const oversized = join(root, 'large.json');
    writeFileSync(oversized, `{"name":"${'x'.repeat(2_000)}"}`);
    expect(() => importBrandFromFile(oversized, { maxFileBytes: 100 })).toThrow(/larger than 100/);
  });

  it('applies CLI overrides and rights options over file values', () => {
    const file = writeJson('profile.json', {
      schemaVersion: 1,
      name: 'Atlas',
      accent: '#112233',
      font: 'system',
      rights: { confirmed: true, holder: 'Atlas' },
    });
    const result = importBrandFromFile(file, {
      overrides: { accent: '#445566' },
      rightsConfirmed: false,
    });
    expect(result.brand).toEqual({ name: 'Atlas', accent: '#445566', font: 'system' });
    expect(result.rights).toEqual({ confirmed: false, holder: 'Atlas' });
    expect(result.warnings).toContain(BRAND_RIGHTS_REMINDER);
  });
});

describe('URL brand import', () => {
  const pageUrl = 'https://example.test/product?token=secret-query';
  const html = `<!doctype html>
    <html>
      <head>
        <base href="https://cdn.example.test/site/" />
        <title>Ignored fallback title</title>
        <meta property="og:site_name" content="Atlas &amp; Co" />
        <meta name="theme-color" content="#38bdf8" />
        <meta property="og:image" content="og.png" />
        <link rel="apple-touch-icon" sizes="180x180" href="icon.png" />
        <link rel="icon" type="image/svg+xml" href="icon.svg" />
        <style>
          :root { --brand-primary: #ff8800; --other: #111111; }
          body { font-family: "Fira Code", monospace; }
        </style>
      </head>
      <body>Hi</body>
    </html>`;

  it('reads metadata, CSS hints and downloads a validated logo image', async () => {
    const { impl, calls } = mockFetch({
      [pageUrl]: { body: html, headers: { 'content-type': 'text/html' } },
      'https://cdn.example.test/site/icon.png': {
        body: PNG_BYTES,
        headers: { 'content-type': 'image/png' },
      },
    });
    const result = await importBrandFromUrl(pageUrl, {
      fetchImpl: impl,
      rightsHolder: 'Atlas Studio',
      rightsConfirmed: true,
    });
    expect(result.brand).toEqual({
      name: 'Atlas & Co',
      accent: '#38bdf8',
      font: 'mono',
      logo: { image: PNG_URL },
    });
    expect(result.rights).toEqual({ confirmed: true, holder: 'Atlas Studio' });
    expect(result.warnings.some((warning) => warning.includes('SVG logo candidate'))).toBe(true);
    expect(result.warnings.some((warning) => warning.includes('custom font family'))).toBe(true);
    expect(result.warnings).not.toContain(BRAND_RIGHTS_REMINDER);
    expect(result.source).toEqual({ kind: 'url', label: 'https://example.test/product' });
    expect(result.source.label).not.toContain('secret-query');
    expect(calls).toEqual([pageUrl, 'https://cdn.example.test/site/icon.png']);
  });

  it('redacts query strings from warnings and uses the brand name as a text logo when no image works', async () => {
    const { impl } = mockFetch({
      [pageUrl]: {
        body: `<title>Fallback &amp; Co</title><meta name="theme-color" content="#123456" />
          <link rel="icon" href="/bad.png?key=secret-icon-query" />`,
      },
      'https://example.test/bad.png?key=secret-icon-query': {
        body: '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
      },
    });
    const result = await importBrandFromUrl(pageUrl, { fetchImpl: impl });
    expect(result.brand).toEqual({
      name: 'Fallback & Co',
      accent: '#123456',
      logo: { text: 'Fallback & Co' },
    });
    expect(result.warnings.some((warning) => warning.includes('No usable logo image'))).toBe(true);
    expect(result.warnings.join(' ')).not.toContain('secret-query');
    expect(result.warnings.join(' ')).not.toContain('secret-icon-query');
    expect(result.warnings).toContain(BRAND_RIGHTS_REMINDER);
  });

  it('rejects credentials, unsupported protocols and oversized pages before parsing', async () => {
    let called = false;
    const impl = (async () => {
      called = true;
      return new Response(html);
    }) as unknown as typeof fetch;
    await expect(
      importBrandFromUrl('https://user:pass@example.test/product?token=secret', {
        fetchImpl: impl,
      }),
    ).rejects.toThrow(/credentials/);
    await expect(
      importBrandFromUrl('ftp://example.test/product', { fetchImpl: impl }),
    ).rejects.toThrow(/http\(s\)/);
    await expect(importBrandFromUrl('not a url', { fetchImpl: impl })).rejects.toThrow(/valid URL/);
    expect(called).toBe(false);

    const { impl: largeFetch } = mockFetch({
      [pageUrl]: { body: `<title>${'x'.repeat(2_000)}</title>` },
    });
    await expect(
      importBrandFromUrl(pageUrl, { fetchImpl: largeFetch, maxHtmlBytes: 100 }),
    ).rejects.toThrow(/larger than 100/);
  });

  it('fails when the page has no usable brand values', async () => {
    const { impl } = mockFetch({ [pageUrl]: { body: '<html><body>plain</body></html>' } });
    await expect(importBrandFromUrl(pageUrl, { fetchImpl: impl })).rejects.toThrow(
      /No usable brand values/,
    );
  });

  it('blocks private targets, cross-site logo candidates and private redirects', async () => {
    let directCalls = 0;
    const noFetch = (async () => {
      directCalls += 1;
      return new Response('should not fetch');
    }) as unknown as typeof fetch;
    for (const url of [
      'http://127.0.0.1:3000',
      'http://localhost:3000',
      'http://169.254.169.254/latest',
      'http://[::1]/',
    ]) {
      await expect(importBrandFromUrl(url, { fetchImpl: noFetch })).rejects.toThrow(
        /public http\(s\) host/,
      );
    }
    expect(directCalls).toBe(0);

    const { impl, calls } = mockFetch({
      [pageUrl]: {
        body: `<title>Atlas</title><meta name="theme-color" content="#123456" />
          <link rel="icon" href="https://evil.test/icon.png" />`,
      },
    });
    const result = await importBrandFromUrl(pageUrl, { fetchImpl: impl });
    expect(result.brand.logo).toEqual({ text: 'Atlas' });
    expect(calls).toEqual([pageUrl]);
    expect(result.warnings.some((warning) => warning.includes("outside the page's site"))).toBe(
      true,
    );

    const redirectCalls: string[] = [];
    const redirectFetch = (async (input: string | URL | Request) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      redirectCalls.push(url);
      if (url === pageUrl) {
        return new Response(null, {
          status: 302,
          headers: { location: 'http://127.0.0.1/secret' },
        });
      }
      return new Response('should not fetch');
    }) as unknown as typeof fetch;
    await expect(importBrandFromUrl(pageUrl, { fetchImpl: redirectFetch })).rejects.toThrow(
      /public http\(s\) host/,
    );
    expect(redirectCalls).toEqual([pageUrl]);
  });

  it('reports a failed logo download without exposing its query string', async () => {
    const { impl } = mockFetch({
      [pageUrl]: {
        body: `<title>Atlas</title><meta name="theme-color" content="#123456" />
          <link rel="icon" href="/icon.png?secret=download-secret" />`,
      },
    });
    const result = await importBrandFromUrl(pageUrl, { fetchImpl: impl });
    expect(result.brand.logo).toEqual({ text: 'Atlas' });
    expect(result.warnings.some((warning) => warning.includes('Could not download'))).toBe(true);
    expect(result.warnings.join(' ')).not.toContain('download-secret');
  });
});

describe('project merge', () => {
  it('saves the imported brand into presentation.brand and preserves steps', () => {
    const project = baseProject();
    const brand = brandFromBrandInput({
      name: 'Atlas',
      accent: '#38bdf8',
      logo: { image: PNG_URL },
    });
    const merged = mergeBrandIntoProject(project, brand);
    expect(merged.presentation.brand).toEqual(brand);
    expect(merged.steps).toEqual(project.steps);
    expect(merged.presentation.width).toBe(1920);
    expect(parseProject(merged).presentation.brand).toEqual(brand);

    // The export cache key covers the project brand, so a changed imported kit
    // cannot reuse an export rendered with the previous brand. Video export
    // reads the same presentation.brand (existing media tests draw it).
    const cacheInputs = (value: unknown): ExportCacheInputs => ({
      format: 'mp4',
      quality: 'balanced',
      gifPalette: 'auto',
      theme: 'dark',
      fps: 30,
      stage: { width: 1920, height: 1080 },
      motion: 'smooth',
      pace: 'normal',
      appearance: { cursor: 'arrow' },
      elements: [],
      brand: value,
      timelineDigest: 'timeline',
      framesDigest: 'frames',
    });
    const other = mergeBrandIntoProject(project, { ...brand, accent: '#ff8800' });
    expect(other.presentation.brand).not.toEqual(merged.presentation.brand);
    expect(exportCacheKey(cacheInputs(merged.presentation.brand))).not.toBe(
      exportCacheKey(cacheInputs(other.presentation.brand)),
    );
    expect(exportCacheKey(cacheInputs(merged.presentation.brand))).not.toBe(
      exportCacheKey(cacheInputs(project.presentation.brand)),
    );
  });

  it('routes a manual source, rejects empty manual import and rejects non-http URLs', async () => {
    const manual = await importBrand('manual', {
      overrides: { name: 'Manual', accent: '#abcdef' },
    });
    expect(manual.brand).toEqual({ name: 'Manual', accent: '#abcdef' });
    await expect(importBrand('manual')).rejects.toThrow(BrandImportError);
    await expect(importBrand('file:///tmp/brand.json')).rejects.toThrow(/http\(s\)/);
  });

  it('keeps logo limits aligned with the protocol image validator', () => {
    expect(BRAND_LOGO_IMAGE_LIMITS.maxBytes).toBeGreaterThan(0);
    expect(PNG_BYTES.length).toBeLessThanOrEqual(BRAND_LOGO_IMAGE_LIMITS.maxBytes);
  });
});
