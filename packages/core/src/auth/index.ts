/**
 * Authorized session diagnostics.
 *
 * A Playwright storage-state file is a local secret: it holds cookies and
 * localStorage values that grant access to an application. This module only
 * inspects metadata (domains, counts, expiry times) and never returns cookie
 * names, values, localStorage keys or values. Error messages are deliberately
 * generic so malformed contents are never echoed into logs or CI output.
 */
import { readFileSync } from 'node:fs';
import { validateStorageState } from '../storage-state.js';

/** Cookies expiring within this window are reported as "expiring soon". */
export const DEFAULT_EXPIRY_WARNING_HOURS = 24;
/** Upper bound for the expiry warning window (one leap year). */
export const MAX_EXPIRY_WARNING_HOURS = 24 * 366;
/** A real browser session is far smaller; extra entries are rejected. */
export const MAX_SESSION_COOKIES = 10_000;
export const MAX_SESSION_ORIGINS = 1_000;

export class SessionInspectionError extends Error {
  override name = 'SessionInspectionError';
}

export interface InspectSessionStateOptions {
  /** Warn when a cookie expires within this many hours (default 24). */
  withinHours?: number | undefined;
  /** Limit results to cookies/origins for this host or its subdomains. */
  domain?: string | undefined;
  /** Clock override for tests and deterministic diagnostics. */
  now?: number | Date | undefined;
}

export interface SessionCookieSummary {
  total: number;
  expired: number;
  expiringSoon: number;
  /** Session cookies without a fixed expiry (Playwright `expires: -1`). */
  session: number;
  /** Earliest fixed expiry among matching cookies, or null when none. */
  earliestExpiry: string | null;
}

export interface SessionDomainSummary {
  domain: string;
  cookies: number;
  expired: number;
  expiringSoon: number;
  session: number;
  earliestExpiry: string | null;
}

export interface SessionOriginSummary {
  origin: string;
  /** Number of localStorage entries; keys and values are never returned. */
  localStorageEntries: number;
}

export interface SessionOriginsSummary {
  total: number;
  localStorageEntries: number;
  entries: SessionOriginSummary[];
}

export type SessionStateStatus = 'fresh' | 'expiring-soon' | 'expired' | 'empty';

export interface SessionStateInspection {
  path: string;
  inspectedAt: string;
  withinHours: number;
  domain: string | null;
  status: SessionStateStatus;
  cookies: SessionCookieSummary;
  domains: SessionDomainSummary[];
  origins: SessionOriginsSummary;
  /** Explicit reminder: no secret material is included in this document. */
  secretsIncluded: false;
}

function hasControlCharacters(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function parseWithinHours(value: number | undefined): number {
  if (value === undefined) return DEFAULT_EXPIRY_WARNING_HOURS;
  if (!Number.isFinite(value) || value < 0 || value > MAX_EXPIRY_WARNING_HOURS) {
    throw new SessionInspectionError(
      `Expiry window must be between 0 and ${MAX_EXPIRY_WARNING_HOURS} hours.`,
    );
  }
  return value;
}

function parseDomainFilter(value: string | undefined): string | null {
  if (value === undefined) return null;
  const normalized = value.trim().toLowerCase().replace(/^\.+/, '').replace(/\.+$/, '');
  if (
    normalized.length === 0 ||
    normalized.length > 253 ||
    hasControlCharacters(normalized) ||
    /\s/.test(normalized)
  ) {
    throw new SessionInspectionError('Domain filter must be a non-empty host name.');
  }
  return normalized;
}

function parseNow(value: number | Date | undefined): number {
  if (value === undefined) return Date.now();
  const milliseconds = value instanceof Date ? value.getTime() : value;
  if (!Number.isFinite(milliseconds)) {
    throw new SessionInspectionError('Inspection clock must be a finite timestamp.');
  }
  return milliseconds;
}

function invalid(path: string, what: 'cookie' | 'origin'): SessionInspectionError {
  return new SessionInspectionError(
    `Session file "${path}" is not a Playwright storage state (invalid ${what} entry).`,
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function safeDomain(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > 255 ||
    hasControlCharacters(trimmed) ||
    /\s/.test(trimmed)
  ) {
    return null;
  }
  return trimmed.toLowerCase();
}

/** A cookie domain applies to this host filter (exact or parent domain). */
function cookieDomainMatches(cookieDomain: string, filter: string): boolean {
  const base = cookieDomain.replace(/^\.+/, '');
  return filter === base || filter.endsWith(`.${base}`);
}

/** An origin hostname is in scope for this host filter (exact or subdomain). */
function originHostMatches(hostname: string, filter: string): boolean {
  const host = hostname.toLowerCase();
  return host === filter || host.endsWith(`.${filter}`);
}

function isoOrNull(milliseconds: number | null): string | null {
  return milliseconds === null ? null : new Date(milliseconds).toISOString();
}

interface ParsedCookie {
  domain: string;
  expiresAtMs: number | null;
}

function parseCookies(raw: unknown, path: string): ParsedCookie[] {
  if (!Array.isArray(raw)) throw invalid(path, 'cookie');
  if (raw.length > MAX_SESSION_COOKIES) {
    throw new SessionInspectionError(
      `Session file "${path}" has too many cookies (maximum ${MAX_SESSION_COOKIES}).`,
    );
  }
  const cookies: ParsedCookie[] = [];
  for (const entry of raw) {
    if (!isRecord(entry)) throw invalid(path, 'cookie');
    const domain = safeDomain(entry.domain);
    if (domain === null) throw invalid(path, 'cookie');
    const expires = entry.expires;
    if (typeof expires !== 'number' || !Number.isFinite(expires)) throw invalid(path, 'cookie');
    let expiresAtMs: number | null = null;
    if (expires >= 0) {
      const milliseconds = expires * 1_000;
      // Date supports ±8.64e15 ms; reject nonsense timestamps before formatting.
      if (!Number.isFinite(milliseconds) || Math.abs(milliseconds) > 8.64e15) {
        throw invalid(path, 'cookie');
      }
      expiresAtMs = milliseconds;
    }
    cookies.push({ domain, expiresAtMs });
  }
  return cookies;
}

function parseOrigins(raw: unknown, path: string, filter: string | null): SessionOriginSummary[] {
  if (!Array.isArray(raw)) throw invalid(path, 'origin');
  if (raw.length > MAX_SESSION_ORIGINS) {
    throw new SessionInspectionError(
      `Session file "${path}" has too many origins (maximum ${MAX_SESSION_ORIGINS}).`,
    );
  }
  const summaries: SessionOriginSummary[] = [];
  for (const entry of raw) {
    if (!isRecord(entry)) throw invalid(path, 'origin');
    if (typeof entry.origin !== 'string' || entry.origin.length > 2_048) {
      throw invalid(path, 'origin');
    }
    let originUrl: URL;
    try {
      originUrl = new URL(entry.origin);
    } catch {
      throw invalid(path, 'origin');
    }
    if (originUrl.protocol !== 'http:' && originUrl.protocol !== 'https:') {
      throw invalid(path, 'origin');
    }
    if (!Array.isArray(entry.localStorage)) throw invalid(path, 'origin');
    for (const item of entry.localStorage) {
      if (!isRecord(item)) throw invalid(path, 'origin');
    }
    if (filter !== null && !originHostMatches(originUrl.hostname, filter)) continue;
    summaries.push({
      origin: originUrl.origin,
      localStorageEntries: entry.localStorage.length,
    });
  }
  summaries.sort((left, right) => left.origin.localeCompare(right.origin));
  return summaries;
}

/**
 * Inspect a Playwright storage-state file without exposing its contents.
 *
 * Expired cookies are counted as `expired`; fixed-expiry cookies inside the
 * warning window (not already expired) are `expiringSoon`; session cookies
 * (`expires: -1`) have no fixed expiry and are counted as `session`.
 */
export function inspectSessionState(
  path: string,
  options: InspectSessionStateOptions = {},
): SessionStateInspection {
  // Reuse the shared validator for existence, size, JSON shape and safe errors.
  validateStorageState(path);
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    throw new SessionInspectionError(`Session file "${path}" is not valid JSON.`);
  }
  if (!isRecord(parsed)) throw invalid(path, 'cookie');
  const rawCookies = parsed.cookies;
  const rawOrigins = parsed.origins;
  const withinHours = parseWithinHours(options.withinHours);
  const domainFilter = parseDomainFilter(options.domain);
  const nowMs = parseNow(options.now);
  const soonMs = nowMs + withinHours * 3_600_000;

  const allCookies = parseCookies(rawCookies, path);
  const cookies =
    domainFilter === null
      ? allCookies
      : allCookies.filter((cookie) => cookieDomainMatches(cookie.domain, domainFilter));

  let expired = 0;
  let expiringSoon = 0;
  let session = 0;
  let earliestMs: number | null = null;
  const domainMap = new Map<string, SessionDomainSummary>();
  for (const cookie of cookies) {
    let summary = domainMap.get(cookie.domain);
    if (!summary) {
      summary = {
        domain: cookie.domain,
        cookies: 0,
        expired: 0,
        expiringSoon: 0,
        session: 0,
        earliestExpiry: null,
      };
      domainMap.set(cookie.domain, summary);
    }
    summary.cookies += 1;
    if (cookie.expiresAtMs === null) {
      session += 1;
      summary.session += 1;
      continue;
    }
    if (earliestMs === null || cookie.expiresAtMs < earliestMs) earliestMs = cookie.expiresAtMs;
    const existingDomainExpiry =
      summary.earliestExpiry === null ? null : Date.parse(summary.earliestExpiry);
    if (existingDomainExpiry === null || cookie.expiresAtMs < existingDomainExpiry) {
      summary.earliestExpiry = isoOrNull(cookie.expiresAtMs);
    }
    if (cookie.expiresAtMs <= nowMs) {
      expired += 1;
      summary.expired += 1;
    } else if (cookie.expiresAtMs <= soonMs) {
      expiringSoon += 1;
      summary.expiringSoon += 1;
    }
  }

  const domainSummaries = [...domainMap.values()].sort((left, right) =>
    left.domain.localeCompare(right.domain),
  );
  // parseOrigins validates every entry before applying the host filter.
  const filteredOrigins = parseOrigins(rawOrigins, path, domainFilter);
  const localStorageEntries = filteredOrigins.reduce(
    (total, entry) => total + entry.localStorageEntries,
    0,
  );

  let status: SessionStateStatus;
  if (cookies.length === 0 && filteredOrigins.length === 0) status = 'empty';
  else if (expired > 0) status = 'expired';
  else if (expiringSoon > 0) status = 'expiring-soon';
  else status = 'fresh';

  return {
    path,
    inspectedAt: new Date(nowMs).toISOString(),
    withinHours,
    domain: domainFilter,
    status,
    cookies: {
      total: cookies.length,
      expired,
      expiringSoon,
      session,
      earliestExpiry: isoOrNull(earliestMs),
    },
    domains: domainSummaries,
    origins: {
      total: filteredOrigins.length,
      localStorageEntries,
      entries: filteredOrigins,
    },
    secretsIncluded: false,
  };
}
