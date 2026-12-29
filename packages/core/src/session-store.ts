/**
 * Local session metadata store (roadmap L3).
 *
 * Session state files hold cookies and localStorage values and stay outside
 * portable projects. This module keeps only non-secret metadata (origin,
 * created/expiry time, file name) in a sidecar `<session>.meta.json`, so a
 * user can list saved sessions, see expired ones and clean them up without
 * ever printing or copying secret values into a project or a report.
 */

import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';

export const SESSION_METADATA_SUFFIX = '.meta.json';
export const DEFAULT_SESSION_TTL_DAYS = 30;
const MAX_SESSION_FILE_BYTES = 5 * 1024 * 1024;

export interface SessionMetadata {
  schemaVersion: 1;
  kind: 'journey.session.metadata';
  /** Stable identifier derived from the file path, not from secret contents. */
  id: string;
  /** Display name (file base name). */
  name: string;
  /** Session file basename; never an absolute path. */
  file: string;
  /** Originating application origin (scheme + host + port), never credentials. */
  origin: string | null;
  /** ISO time the session file was saved. */
  createdAt: string;
  /** ISO expiry time; after this the session is reported as expired. */
  expiresAt: string;
  /** Number of saved cookies (count only; values are never read into metadata). */
  cookieCount: number;
  /** Number of localStorage origins saved (count only). */
  localStorageOrigins: number;
}

export interface SessionListEntry {
  metadata: SessionMetadata;
  path: string;
  exists: boolean;
  expired: boolean;
  expiresInDays: number | null;
}

interface StorageStateLike {
  cookies?: Array<Record<string, unknown>>;
  origins?: Array<{ origin?: unknown }>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function metadataPathFor(sessionPath: string): string {
  return `${resolve(sessionPath)}${SESSION_METADATA_SUFFIX}`;
}

function safeOrigin(raw: string | undefined): string | null {
  if (raw === undefined) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.origin;
  } catch {
    return null;
  }
}

function readStorageSummary(path: string): {
  cookieCount: number;
  localStorageOrigins: number;
  origin: string | null;
} {
  try {
    const info = statSync(path);
    if (info.size > MAX_SESSION_FILE_BYTES) {
      throw new Error(`Session file exceeds ${MAX_SESSION_FILE_BYTES} bytes.`);
    }
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as unknown;
    if (!isRecord(parsed)) return { cookieCount: 0, localStorageOrigins: 0, origin: null };
    const state = parsed as StorageStateLike;
    const cookies = Array.isArray(state.cookies) ? state.cookies : [];
    const origins = Array.isArray(state.origins) ? state.origins : [];
    const firstCookieDomain =
      cookies
        .map((cookie) =>
          isRecord(cookie) && typeof cookie['domain'] === 'string' ? cookie['domain'] : null,
        )
        .find((domain): domain is string => domain !== null) ?? null;
    const firstOrigin =
      origins
        .map((entry) =>
          isRecord(entry) && typeof entry['origin'] === 'string' ? entry['origin'] : null,
        )
        .find((value): value is string => value !== null) ?? null;
    const cookieOrigin = firstCookieDomain
      ? safeOrigin(
          `${firstCookieDomain.startsWith('.') ? firstCookieDomain.slice(1) : firstCookieDomain}`.includes(
            '://',
          )
            ? firstCookieDomain
            : `https://${firstCookieDomain.startsWith('.') ? firstCookieDomain.slice(1) : firstCookieDomain}`,
        )
      : null;
    return {
      cookieCount: cookies.length,
      localStorageOrigins: origins.length,
      origin: safeOrigin(firstOrigin ?? undefined) ?? cookieOrigin,
    };
  } catch {
    return { cookieCount: 0, localStorageOrigins: 0, origin: null };
  }
}

/**
 * Write non-secret metadata next to a session file. Called after the session
 * file itself is written atomically; the sidecar contains no cookie values.
 */
export function registerSessionMetadata(
  sessionPathInput: string,
  options: { origin?: string | null; now?: Date; ttlDays?: number } = {},
): SessionMetadata {
  const sessionPath = resolve(sessionPathInput);
  const summary = existsSync(sessionPath)
    ? readStorageSummary(sessionPath)
    : { cookieCount: 0, localStorageOrigins: 0, origin: null };
  const now = options.now ?? new Date();
  const ttlDays =
    options.ttlDays !== undefined && Number.isFinite(options.ttlDays) && options.ttlDays > 0
      ? options.ttlDays
      : DEFAULT_SESSION_TTL_DAYS;
  const expiresAt = new Date(now.getTime() + ttlDays * 86_400_000).toISOString();
  const metadata: SessionMetadata = {
    schemaVersion: 1,
    kind: 'journey.session.metadata',
    id: createHash('sha256').update(sessionPath).digest('hex').slice(0, 16),
    name: sessionPath.split(/[\\/]/).pop() ?? 'session',
    file: sessionPath.split(/[\\/]/).pop() ?? 'session.json',
    origin: safeOrigin(options.origin ?? undefined) ?? summary.origin,
    createdAt: now.toISOString(),
    expiresAt,
    cookieCount: summary.cookieCount,
    localStorageOrigins: summary.localStorageOrigins,
  };
  const metaPath = metadataPathFor(sessionPath);
  mkdirSync(dirname(metaPath), { recursive: true });
  const temporary = `${metaPath}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(metadata, null, 2)}\n`, { mode: 0o600 });
  renameSync(temporary, metaPath);
  return metadata;
}

export function readSessionMetadata(sessionPath: string): SessionMetadata | null {
  const metaPath = metadataPathFor(sessionPath);
  if (!existsSync(metaPath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(metaPath, 'utf8')) as unknown;
    if (
      !isRecord(parsed) ||
      parsed['schemaVersion'] !== 1 ||
      parsed['kind'] !== 'journey.session.metadata' ||
      typeof parsed['file'] !== 'string' ||
      typeof parsed['expiresAt'] !== 'string' ||
      typeof parsed['createdAt'] !== 'string'
    ) {
      return null;
    }
    return parsed as unknown as SessionMetadata;
  } catch {
    return null;
  }
}

/**
 * List sessions in a directory from their sidecars. Legacy session files
 * without a sidecar are listed with metadata derived from their mtime and
 * an unknown origin, without reading secret values into the output.
 */
export function listSessions(directory: string, now: Date = new Date()): SessionListEntry[] {
  const dir = resolve(directory);
  if (!existsSync(dir)) return [];
  const entries: SessionListEntry[] = [];
  for (const name of readdirSync(dir).sort()) {
    if (name.endsWith(SESSION_METADATA_SUFFIX)) continue;
    if (!name.endsWith('.json')) continue;
    const path = join(dir, name);
    let metadata = readSessionMetadata(path);
    if (metadata === null) {
      const info = statSync(path);
      const createdAt = info.mtime.toISOString();
      metadata = {
        schemaVersion: 1,
        kind: 'journey.session.metadata',
        id: createHash('sha256').update(path).digest('hex').slice(0, 16),
        name,
        file: name,
        origin: null,
        createdAt,
        expiresAt: new Date(
          info.mtime.getTime() + DEFAULT_SESSION_TTL_DAYS * 86_400_000,
        ).toISOString(),
        cookieCount: 0,
        localStorageOrigins: 0,
      };
    }
    const expiresAt = new Date(metadata.expiresAt);
    const expired = Number.isFinite(expiresAt.getTime()) && expiresAt.getTime() <= now.getTime();
    entries.push({
      metadata,
      path,
      exists: existsSync(path),
      expired,
      expiresInDays: Number.isFinite(expiresAt.getTime())
        ? Math.floor((expiresAt.getTime() - now.getTime()) / 86_400_000)
        : null,
    });
  }
  return entries;
}

/**
 * Remove a session file, its sidecar and any backup copies. Returns the
 * files removed; deleting does not sign out the application.
 */
export function removeSession(sessionPathInput: string): string[] {
  const sessionPath = resolve(sessionPathInput);
  const removed: string[] = [];
  for (const path of [sessionPath, metadataPathFor(sessionPath)]) {
    if (existsSync(path)) {
      rmSync(path, { force: true });
      removed.push(path);
    }
  }
  return removed;
}

/** Remove expired sessions (and their sidecars) from a directory. */
export function pruneExpiredSessions(
  directory: string,
  options: { now?: Date; remove?: boolean } = {},
): { removed: string[]; expired: string[] } {
  const now = options.now ?? new Date();
  const entries = listSessions(directory, now);
  const expiredPaths = entries.filter((entry) => entry.expired).map((entry) => entry.path);
  const removed =
    options.remove === true ? expiredPaths.flatMap((path) => removeSession(path)) : [];
  return { removed, expired: expiredPaths };
}
