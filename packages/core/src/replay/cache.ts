/**
 * Export cache - a bounded, content-addressed store of encoded videos.
 *
 * Re-exporting the same run with the same settings is common in Studio (change
 * one overlay, look again; switch quality, look again) and encoding is the
 * expensive part of an export. The cache key covers every input that can
 * change the bytes of the output: the timeline, every source frame's content,
 * the project's presentation, branding and overlays, the export settings and
 * the renderer's own version. Anything missing from the key would be a stale
 * hit, which is why the key is built from resolved values rather than from how
 * the caller happened to provide them.
 *
 * The cache is deliberately conservative: an entry is only used after its
 * artifact exists, has the recorded size and matches its recorded digest, and
 * artifacts are written atomically so an interrupted export can never be
 * mistaken for a finished one. A corrupt or missing entry is a miss, never an
 * error.
 */

import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

/**
 * Renderer identity. Bump when drawing, motion or encoding decisions change
 * without another input changing: an old artifact must not outlive the code
 * that produced it.
 */
export const EXPORT_CACHE_VERSION = 1;

export interface ExportCacheOptions {
  /** Default true: the cache is bounded and never changes the output. */
  enabled?: boolean | undefined;
  /** Defaults to `.journey-cache/exports` inside the run directory. */
  dir?: string | undefined;
  /** Entries are evicted oldest-used first beyond this size. Default 1 GiB. */
  maxBytes?: number | undefined;
  /** Default 24 entries. */
  maxEntries?: number | undefined;
}

export const DEFAULT_CACHE_BYTES = 1024 * 1024 * 1024;
export const DEFAULT_CACHE_ENTRIES = 24;

/** Everything that can change the encoded bytes. */
export interface ExportCacheInputs {
  format: string;
  quality: string;
  gifPalette: string;
  theme: string;
  fps: number;
  stage: { width: number; height: number };
  motion: string;
  pace: string;
  appearance: Record<string, unknown>;
  elements: unknown[];
  brand: unknown;
  /** Presentation direction overrides; absent fields keep the default look. */
  sceneTransition?: unknown;
  pacing?: unknown;
  /** Clip range when only a span of the composition is encoded. */
  clip?: unknown;
  /** Content digests, computed by the caller from the actual inputs. */
  timelineDigest: string;
  framesDigest: string;
}

/** A stable JSON encoding: object keys sorted at every level. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, entry]) => entry !== undefined)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`);
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

/** The deterministic cache key for one export. */
export function exportCacheKey(inputs: ExportCacheInputs): string {
  return createHash('sha256')
    .update(`journey-export-v${EXPORT_CACHE_VERSION}\u0000`)
    .update(canonicalJson(inputs))
    .digest('hex');
}

/** File digest used for frames and artifacts. */
export function fileDigest(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

interface CacheEntry {
  key: string;
  format: string;
  artifact: string;
  bytes: number;
  sha256: string;
  createdAt: string;
  lastUsedAt: string;
  media?: {
    durationMs: number;
    renderedFrames: number;
    width: number;
    height: number;
    fps: number;
  };
}

/** What a cache hit returns: the artifact's recorded media properties. */
export interface CachedExport {
  media: CacheEntry['media'];
}

/**
 * One run's export cache. Not a shared global: entries are keyed by content
 * but stored next to the run they belong to, so eviction can never delete
 * another run's evidence.
 */
export class ExportCache {
  readonly dir: string;
  private readonly maxBytes: number;
  private readonly maxEntries: number;

  constructor(runDir: string, options: ExportCacheOptions = {}) {
    this.dir = options.dir ?? join(runDir, '.journey-cache', 'exports');
    this.maxBytes = options.maxBytes ?? DEFAULT_CACHE_BYTES;
    this.maxEntries = options.maxEntries ?? DEFAULT_CACHE_ENTRIES;
  }

  /**
   * Copy a verified cached artifact to `destination`, or return false on a
   * miss. A hit is only reported after the bytes match the recorded digest.
   */
  get(key: string, format: string, destination: string): CachedExport | null {
    const entry = this.readEntry(key);
    if (!entry || entry.format !== format) return null;
    const artifactPath = join(this.dir, entry.artifact);
    if (!existsSync(artifactPath)) {
      this.removeEntry(key);
      return null;
    }
    try {
      if (statSync(artifactPath).size !== entry.bytes) throw new Error('size mismatch');
      if (fileDigest(artifactPath) !== entry.sha256) throw new Error('digest mismatch');
    } catch {
      // The entry itself is wrong: drop it so it cannot be trusted later.
      this.removeEntry(key);
      return null;
    }
    // The entry is valid; a failed copy (bad destination, full disk) is a miss
    // for this call but must not delete a good cached artifact.
    const temporary = `${destination}.cache-part`;
    try {
      // Atomic placement: an interrupted copy leaves a temporary file, never a
      // truncated destination.
      copyFileSync(artifactPath, temporary);
      renameSync(temporary, destination);
    } catch {
      try {
        rmSync(temporary, { force: true });
      } catch {
        // Best effort.
      }
      return null;
    }
    this.touch(key, entry);
    return { media: entry.media };
  }

  /**
   * Store `source` under `key`. Best effort: a cache that cannot write is a
   * miss next time, not a failed export.
   */
  put(key: string, format: string, source: string, media?: CacheEntry['media']): void {
    try {
      mkdirSync(this.dir, { recursive: true });
      const artifact = `${key}.${format}`;
      const artifactPath = join(this.dir, artifact);
      const temporary = join(this.dir, `tmp-${process.pid}-${Date.now()}-${artifact}`);
      copyFileSync(source, temporary);
      const entry: CacheEntry = {
        key,
        format,
        artifact,
        bytes: statSync(temporary).size,
        sha256: fileDigest(temporary),
        createdAt: new Date().toISOString(),
        lastUsedAt: new Date().toISOString(),
        ...(media ? { media } : {}),
      };
      renameSync(temporary, artifactPath);
      writeFileSync(this.entryPath(key), `${JSON.stringify(entry, null, 2)}\n`);
      this.cleanup();
    } catch {
      // A read-only or full disk must not turn a successful export into a
      // failure; the output the caller asked for already exists.
    }
  }

  /** Remove temporary leftovers and enforce the size and entry bounds. */
  cleanup(): void {
    if (!existsSync(this.dir)) return;
    const entries: Array<CacheEntry & { mtimeMs: number }> = [];
    for (const file of readdirSync(this.dir)) {
      const path = join(this.dir, file);
      if (file.startsWith('tmp-')) {
        // Interrupted work: a temporary file is never a cache entry. Recent
        // ones may belong to a concurrent export, so only stale ones go.
        try {
          if (Date.now() - statSync(path).mtimeMs > 10 * 60 * 1_000) rmSync(path, { force: true });
        } catch {
          // Best effort.
        }
        continue;
      }
      if (!file.endsWith('.json')) continue;
      const entry = this.readEntry(file.slice(0, -'.json'.length));
      if (!entry) continue;
      const artifactPath = join(this.dir, entry.artifact);
      if (!existsSync(artifactPath)) {
        this.removeEntry(entry.key);
        continue;
      }
      entries.push({ ...entry, mtimeMs: statSync(artifactPath).mtimeMs });
    }
    // Orphans: an artifact without metadata can never be verified.
    const known = new Set(entries.map((entry) => entry.artifact));
    for (const file of readdirSync(this.dir)) {
      if (file.endsWith('.json') || file.startsWith('tmp-')) continue;
      if (!known.has(file)) {
        try {
          rmSync(join(this.dir, file), { force: true });
        } catch {
          // Best effort.
        }
      }
    }
    entries.sort((a, b) => a.lastUsedAt.localeCompare(b.lastUsedAt) || a.mtimeMs - b.mtimeMs);
    let bytes = entries.reduce((sum, entry) => sum + entry.bytes, 0);
    let count = entries.length;
    for (const entry of entries) {
      if (bytes <= this.maxBytes && count <= this.maxEntries) break;
      bytes -= entry.bytes;
      count -= 1;
      this.removeEntry(entry.key);
    }
  }

  private entryPath(key: string): string {
    return join(this.dir, `${key}.json`);
  }

  private readEntry(key: string): CacheEntry | null {
    // The key becomes a file name: reject anything that is not one segment.
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(key)) return null;
    const path = this.entryPath(key);
    if (!existsSync(path)) return null;
    try {
      const parsed = JSON.parse(readFileSync(path, 'utf8')) as Partial<CacheEntry>;
      if (
        parsed.key !== key ||
        // The artifact name is joined under the cache directory and can be
        // deleted during eviction: a run directory is untrusted input, so it
        // must be exactly one plain path segment (never a path).
        typeof parsed.artifact !== 'string' ||
        !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(parsed.artifact) ||
        !/^(mp4|webm|gif)$/.test(parsed.format ?? '') ||
        parsed.artifact !== `${key}.${parsed.format}` ||
        typeof parsed.sha256 !== 'string' ||
        !/^[a-f0-9]{64}$/.test(parsed.sha256) ||
        typeof parsed.bytes !== 'number' ||
        !Number.isFinite(parsed.bytes) ||
        parsed.bytes < 0 ||
        typeof parsed.format !== 'string' ||
        typeof parsed.createdAt !== 'string' ||
        typeof parsed.lastUsedAt !== 'string'
      ) {
        return null;
      }
      return parsed as CacheEntry;
    } catch {
      return null;
    }
  }

  private touch(key: string, entry: CacheEntry): void {
    try {
      writeFileSync(
        this.entryPath(key),
        `${JSON.stringify({ ...entry, lastUsedAt: new Date().toISOString() }, null, 2)}\n`,
      );
    } catch {
      // The hit already happened; a failed touch only ages the entry.
    }
  }

  private removeEntry(key: string): void {
    const entry = this.readEntry(key);
    try {
      rmSync(this.entryPath(key), { force: true });
      if (entry) rmSync(join(this.dir, entry.artifact), { force: true });
    } catch {
      // Best effort.
    }
  }
}
