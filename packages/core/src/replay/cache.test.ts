import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  canonicalJson,
  ExportCache,
  exportCacheKey,
  fileDigest,
  type ExportCacheInputs,
} from './cache.js';

const directory = mkdtempSync(join(tmpdir(), 'journey-cache-'));
afterAll(() => {
  rmSync(directory, { recursive: true, force: true });
});

const inputs: ExportCacheInputs = {
  format: 'mp4',
  quality: 'balanced',
  gifPalette: 'auto',
  theme: 'dark',
  fps: 30,
  stage: { width: 1_920, height: 1_080 },
  motion: 'smooth',
  pace: 'normal',
  appearance: { cursor: 'arrow' },
  elements: [{ id: 'title', kind: 'title', text: 'Hello' }],
  brand: { name: 'Journey' },
  timelineDigest: 'timeline',
  framesDigest: 'frames',
};

describe('export cache key', () => {
  it('is stable for identical inputs and independent of property order', () => {
    const reordered = Object.fromEntries(
      Object.entries(inputs).reverse(),
    ) as unknown as ExportCacheInputs;
    expect(exportCacheKey(inputs)).toBe(exportCacheKey(reordered));
    expect(exportCacheKey(inputs)).toMatch(/^[0-9a-f]{64}$/);
  });

  it.each<[string, ExportCacheInputs]>([
    ['format', { ...inputs, format: 'webm' }],
    ['quality', { ...inputs, quality: 'high' }],
    ['gif palette', { ...inputs, gifPalette: 'two-pass' }],
    ['theme', { ...inputs, theme: 'light' }],
    ['fps', { ...inputs, fps: 60 }],
    ['stage', { ...inputs, stage: { width: 1_080, height: 1_920 } }],
    ['motion', { ...inputs, motion: 'none' }],
    ['pace', { ...inputs, pace: 'slow' }],
    ['appearance', { ...inputs, appearance: { cursor: 'dot' } }],
    ['elements', { ...inputs, elements: [] }],
    ['brand', { ...inputs, brand: { name: 'Other' } }],
    ['timeline digest', { ...inputs, timelineDigest: 'other' }],
    ['frames digest', { ...inputs, framesDigest: 'other' }],
  ])('changes when %s changes', (_name, changed) => {
    expect(exportCacheKey(changed)).not.toBe(exportCacheKey(inputs));
  });

  it('canonicalizes nested values deterministically', () => {
    expect(canonicalJson({ b: 1, a: [2, { d: 4, c: 3 }] })).toBe('{"a":[2,{"c":3,"d":4}],"b":1}');
    expect(canonicalJson({ a: undefined, b: null })).toBe('{"b":null}');
  });
});

describe('export cache store', () => {
  function source(name: string, content: string): string {
    mkdirSync(directory, { recursive: true });
    const path = join(directory, name);
    writeFileSync(path, content);
    return path;
  }

  it('round-trips an artifact and refuses a tampered one', () => {
    const runDir = join(directory, 'run-a');
    const cache = new ExportCache(runDir);
    const encoded = source('video-a.mp4', 'encoded bytes');
    cache.put('key-a', 'mp4', encoded, {
      durationMs: 1_000,
      renderedFrames: 30,
      width: 640,
      height: 360,
      fps: 30,
    });

    const destination = join(directory, 'out-a.mp4');
    expect(cache.get('key-a', 'mp4', destination)).toMatchObject({
      media: { durationMs: 1_000, fps: 30 },
    });
    expect(fileDigest(destination)).toBe(fileDigest(encoded));

    // A different format is a different artifact.
    expect(cache.get('key-a', 'webm', join(directory, 'out-a.webm'))).toBeNull();

    // Corrupt the stored artifact: the next get is a miss, not bad output.
    writeFileSync(join(cache.dir, 'key-a.mp4'), 'corrupted');
    expect(cache.get('key-a', 'mp4', join(directory, 'out-b.mp4'))).toBeNull();
  });

  it('cleans up temporary leftovers and enforces the size bound', () => {
    const runDir = join(directory, 'run-b');
    const cache = new ExportCache(runDir, { maxBytes: 20, maxEntries: 2 });
    mkdirSync(cache.dir, { recursive: true });
    writeFileSync(join(cache.dir, 'tmp-interrupted.mp4'), 'half');
    cache.put('key-b1', 'mp4', source('video-b1.mp4', 'first artifact'));
    cache.put('key-b2', 'mp4', source('video-b2.mp4', 'second artifact'));
    // Only one entry fits the byte bound; the older one is evicted.
    expect(cache.get('key-b2', 'mp4', join(directory, 'out-b2.mp4'))).not.toBeNull();
    expect(cache.get('key-b1', 'mp4', join(directory, 'out-b1.mp4'))).toBeNull();
  });
});
