/**
 * Discovery cache - a bounded, local store of discovered page maps.
 *
 * Discovery of an unchanged application repeats the same navigation, settling
 * and accessibility work on every run. This cache keeps one validated page map
 * per URL and options fingerprint, so a later run can reuse pages that are
 * still fresh instead of reading them again. The key covers every input that
 * can change the map (URL, browser engine, probe budget, settle budget,
 * mutation guard and request allowlist) and a cache version; a change in any
 * of them is a miss, never a stale hit.
 *
 * The cache is local only: page maps can contain page text, so entries never
 * leave the machine, they are bounded by count and size, and stale entries are
 * re-read. Entries are written atomically and read as untrusted local files -
 * an entry is parsed field by field into fresh objects, and anything corrupt,
 * mismatched or stale is removed and treated as a miss. The explorer applies
 * its own origin and destructive-link filters again after a hit, so a tampered
 * entry cannot widen what discovery follows.
 *
 * A cached observation is independent of the crawl that produced it: the
 * stored page keeps every safe same-origin link (with its label) without
 * pruning links already seen in that run. Traversal state such as `seen` is
 * applied only after reading a hit, so a warm run takes the same frontier
 * decisions as a cold run with the same options.
 */

import { createHash } from 'node:crypto';
import {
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
import { canonicalJson } from '../replay/cache.js';
import { stripFragment } from '../url.js';
import type {
  DiscoveredElement,
  DiscoveredFeatureGroup,
  DiscoveredPage,
  DiscoveredSection,
  DiscoveredTransition,
  DiscoveredView,
  ElementState,
  HeadingInfo,
  LandmarkInfo,
} from './index.js';
import { fingerprintPage, type PageFingerprints } from './fingerprint.js';

/** Bump when the cached page shape or key inputs change. */
export const DISCOVERY_CACHE_VERSION = 5;

/** Entries older than this are stale. */
export const DEFAULT_DISCOVERY_CACHE_TTL_MS = 15 * 60 * 1_000;
/** Default entry bound. */
export const DEFAULT_DISCOVERY_CACHE_ENTRIES = 200;
/** Default total-size bound, in bytes. */
export const DEFAULT_DISCOVERY_CACHE_BYTES = 8 * 1024 * 1024;

const KEY_PATTERN = /^[a-f0-9]{64}$/;
// A clock that jumps backwards slightly must not invalidate fresh entries; a
// timestamp further in the future is corrupt or hostile.
const MAX_FUTURE_SKEW_MS = 5 * 60 * 1_000;
const VIEW_KINDS = new Set(['tabpanel', 'dialog', 'menu', 'disclosure', 'region']);
const GROUP_KINDS = new Set(['section', 'view', 'page']);
const TARGET_STRATEGIES = new Set(['role', 'text']);

export interface DiscoveryCacheOptions {
  /** Directory that holds the entries. Local only; never shared or uploaded. */
  dir: string;
  /** Entries older than this are stale and read again. Default 15 minutes. */
  ttlMs?: number | undefined;
  /** Oldest entries are evicted beyond this count. Default 200. */
  maxEntries?: number | undefined;
  /** Oldest entries are evicted beyond this total size. Default 8 MiB. */
  maxBytes?: number | undefined;
}

export interface DiscoveryCacheKeyInput {
  url: string;
  browserEngine: 'chromium' | 'blood';
  probes: number;
  noSideEffects: boolean;
  /** Page settle budget that shaped `dynamic`/`settleMs`. */
  settleMaxMs?: number | undefined;
  /** Allowed mutating requests that can change what a guarded page shows. */
  allowRequests?: readonly string[] | undefined;
}

/** The deterministic cache key for one discovered page map. */
export function discoveryCacheKey(input: DiscoveryCacheKeyInput): string {
  return createHash('sha256')
    .update(`journey-discovery-v${DISCOVERY_CACHE_VERSION}\u0000`)
    .update(
      canonicalJson({
        version: DISCOVERY_CACHE_VERSION,
        url: stripFragment(input.url),
        browserEngine: input.browserEngine,
        probes: input.probes,
        noSideEffects: input.noSideEffects,
        settleMaxMs: input.settleMaxMs ?? null,
        allowRequests: [...(input.allowRequests ?? [])].sort(),
      }),
    )
    .digest('hex');
}

/** Link accounting stored beside a page so cache hits report the same counts. */
export interface DiscoveryLinkStats {
  discovered: number;
  /** Links rejected by safety/origin rules before the crawl seen-set is applied. */
  filtered: number;
}

/** One safe same-origin link occurrence as observed on the live page. */
export interface DiscoveredLinkObservation {
  href: string;
  name: string;
}

interface DiscoveryCacheEntry {
  schemaVersion: typeof DISCOVERY_CACHE_VERSION;
  key: string;
  url: string;
  cachedAt: string;
  page: DiscoveredPage;
  linkStats?: DiscoveryLinkStats;
  /** Complete safe same-origin observed links with labels, in document order. */
  linkDetails: DiscoveredLinkObservation[];
  /** Page and view fingerprints recorded with the cached page map. */
  fingerprints?: PageFingerprints;
}

export interface DiscoveryCacheHit {
  page: DiscoveredPage;
  ageMs: number;
  linkStats?: DiscoveryLinkStats;
  /** Complete safe same-origin observed links with labels, in document order. */
  linkDetails: DiscoveredLinkObservation[];
  /** Content and per-view fingerprints; recomputed when an older entry lacks them. */
  fingerprints: PageFingerprints;
  /** When the entry was stored (ISO time). */
  cachedAt: string;
  /** When the entry stops being fresh under this cache's TTL (ISO time). */
  expiresAt: string;
}

/** Why a lookup did or did not return a fresh cached page. */
export type DiscoveryCacheLookup =
  | { hit: DiscoveryCacheHit; reason: 'hit' }
  | { hit: null; reason: 'missing' | 'stale' | 'invalid' };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string');
}

/** Normalize a URL for comparison; an unparsable value is kept verbatim. */
function normalizedUrl(url: string): string {
  try {
    return stripFragment(url);
  } catch {
    return url;
  }
}

type RoleName = { role: string; name: string };

function parseRoleName(value: unknown): RoleName | null {
  if (!isRecord(value) || typeof value.role !== 'string' || typeof value.name !== 'string') {
    return null;
  }
  return { role: value.role, name: value.name };
}

function parseRoleNameList(value: unknown): RoleName[] | null {
  if (!Array.isArray(value)) return null;
  const roles: RoleName[] = [];
  for (const entry of value) {
    const parsed = parseRoleName(entry);
    if (parsed === null) return null;
    roles.push(parsed);
  }
  return roles;
}

function parseHeading(value: unknown): HeadingInfo | null {
  if (!isRecord(value)) return null;
  if (
    typeof value.text !== 'string' ||
    !isFiniteNumber(value.level) ||
    !isFiniteNumber(value.top)
  ) {
    return null;
  }
  if (value.override !== undefined && typeof value.override !== 'boolean') return null;
  return {
    text: value.text,
    level: value.level,
    top: value.top,
    ...(value.override === undefined ? {} : { override: value.override }),
  };
}

function parseLandmark(value: unknown): LandmarkInfo | null {
  if (!isRecord(value) || typeof value.role !== 'string' || typeof value.name !== 'string') {
    return null;
  }
  return { role: value.role, name: value.name };
}

function parseElementState(value: unknown): ElementState | null {
  if (!isRecord(value)) return null;
  const state: ElementState = {};
  for (const key of ['checked', 'selected', 'expanded', 'pressed', 'disabled'] as const) {
    const entry = value[key];
    if (entry !== undefined) {
      if (typeof entry !== 'boolean') return null;
      state[key] = entry;
    }
  }
  if (value.value !== undefined) {
    if (typeof value.value !== 'string') return null;
    state.value = value.value;
  }
  return state;
}

function parseElement(value: unknown): DiscoveredElement | null {
  if (!isRecord(value)) return null;
  if (
    typeof value.role !== 'string' ||
    typeof value.name !== 'string' ||
    typeof value.text !== 'string' ||
    typeof value.sensitive !== 'boolean' ||
    (value.href !== null && typeof value.href !== 'string') ||
    typeof value.tag !== 'string' ||
    (value.inputType !== null && typeof value.inputType !== 'string') ||
    typeof value.disabled !== 'boolean' ||
    typeof value.inViewport !== 'boolean' ||
    typeof value.unique !== 'boolean' ||
    typeof value.targetable !== 'boolean' ||
    typeof value.nameTruncated !== 'boolean' ||
    (value.section !== null && typeof value.section !== 'string') ||
    !isFiniteNumber(value.top)
  ) {
    return null;
  }
  const state = parseElementState(value.state);
  if (state === null) return null;
  const element: DiscoveredElement = {
    role: value.role,
    name: value.name,
    text: value.text,
    sensitive: value.sensitive,
    href: value.href,
    tag: value.tag,
    inputType: value.inputType,
    disabled: value.disabled,
    inViewport: value.inViewport,
    unique: value.unique,
    targetable: value.targetable,
    nameTruncated: value.nameTruncated,
    section: value.section,
    top: value.top,
    state,
  };
  if (value.options !== undefined) {
    if (!isStringArray(value.options)) return null;
    element.options = [...value.options];
  }
  if (value.hidden !== undefined) {
    if (typeof value.hidden !== 'boolean') return null;
    element.hidden = value.hidden;
  }
  if (value.view !== undefined) {
    if (typeof value.view !== 'string') return null;
    element.view = value.view;
  }
  if (value.requires !== undefined) {
    const requires = parseRoleName(value.requires);
    if (requires === null) return null;
    element.requires = requires;
  }
  if (value.requiresChain !== undefined) {
    const chain = parseRoleNameList(value.requiresChain);
    if (chain === null) return null;
    element.requiresChain = chain;
  }
  if (value.targetStrategy !== undefined) {
    if (typeof value.targetStrategy !== 'string' || !TARGET_STRATEGIES.has(value.targetStrategy)) {
      return null;
    }
    element.targetStrategy = value.targetStrategy as 'role' | 'text';
  }
  if (value.inForm !== undefined) {
    if (typeof value.inForm !== 'boolean') return null;
    element.inForm = value.inForm;
  }
  if (value.submit !== undefined) {
    if (typeof value.submit !== 'boolean') return null;
    element.submit = value.submit;
  }
  if (value.ariaHasPopup !== undefined) {
    if (value.ariaHasPopup !== null && typeof value.ariaHasPopup !== 'string') return null;
    element.ariaHasPopup = value.ariaHasPopup;
  }
  return element;
}

function parseSection(value: unknown): DiscoveredSection | null {
  if (
    !isRecord(value) ||
    typeof value.role !== 'string' ||
    typeof value.name !== 'string' ||
    !isStringArray(value.headings) ||
    !isStringArray(value.elements)
  ) {
    return null;
  }
  return {
    role: value.role,
    name: value.name,
    headings: [...value.headings],
    elements: [...value.elements],
  };
}

function parseView(value: unknown): DiscoveredView | null {
  if (
    !isRecord(value) ||
    typeof value.id !== 'string' ||
    typeof value.name !== 'string' ||
    typeof value.kind !== 'string' ||
    !VIEW_KINDS.has(value.kind) ||
    typeof value.active !== 'boolean' ||
    !isStringArray(value.elements)
  ) {
    return null;
  }
  let control: RoleName | null;
  if (value.control === null) {
    control = null;
  } else {
    control = parseRoleName(value.control);
    if (control === null) return null;
  }
  const view: DiscoveredView = {
    id: value.id,
    name: value.name,
    kind: value.kind as DiscoveredView['kind'],
    control,
    active: value.active,
    elements: [...value.elements],
  };
  if (value.controlRequires !== undefined) {
    const chain = parseRoleNameList(value.controlRequires);
    if (chain === null) return null;
    view.controlRequires = chain;
  }
  return view;
}

function parseFeatureGroup(value: unknown): DiscoveredFeatureGroup | null {
  if (
    !isRecord(value) ||
    typeof value.id !== 'string' ||
    typeof value.name !== 'string' ||
    typeof value.kind !== 'string' ||
    !GROUP_KINDS.has(value.kind) ||
    !isStringArray(value.elements)
  ) {
    return null;
  }
  return {
    id: value.id,
    name: value.name,
    kind: value.kind as DiscoveredFeatureGroup['kind'],
    elements: [...value.elements],
  };
}

function parseTransitionEvidence(
  value: unknown,
): NonNullable<DiscoveredTransition['evidence']> | null {
  if (
    !isRecord(value) ||
    typeof value.before !== 'string' ||
    typeof value.after !== 'string' ||
    typeof value.changed !== 'boolean' ||
    typeof value.restored !== 'boolean' ||
    !isStringArray(value.revealedLinks) ||
    (value.revealedRoute !== null && typeof value.revealedRoute !== 'string')
  ) {
    return null;
  }
  return {
    before: value.before,
    after: value.after,
    changed: value.changed,
    restored: value.restored,
    revealedLinks: [...value.revealedLinks],
    revealedRoute: value.revealedRoute,
  };
}

function parseTransition(value: unknown): DiscoveredTransition | null {
  if (!isRecord(value)) return null;
  const control = parseRoleName(value.control);
  if (
    control === null ||
    typeof value.from !== 'string' ||
    typeof value.to !== 'string' ||
    typeof value.observed !== 'boolean' ||
    !isStringArray(value.revealed)
  ) {
    return null;
  }
  const transition: DiscoveredTransition = {
    control,
    from: value.from,
    to: value.to,
    observed: value.observed,
    revealed: [...value.revealed],
  };
  if (value.controlRequires !== undefined) {
    const chain = parseRoleNameList(value.controlRequires);
    if (chain === null) return null;
    transition.controlRequires = chain;
  }
  if (value.evidence !== undefined) {
    const evidence = parseTransitionEvidence(value.evidence);
    if (evidence === null) return null;
    transition.evidence = evidence;
  }
  return transition;
}

/** Parse an unknown value into a fresh `DiscoveredPage`; any bad field rejects the page. */
function parsePage(value: unknown, url: string): DiscoveredPage | null {
  if (!isRecord(value) || value.url !== url) return null;
  if (value.parentUrl !== null && typeof value.parentUrl !== 'string') return null;
  if (typeof value.title !== 'string') return null;
  if (
    !isStringArray(value.headings) ||
    !Array.isArray(value.headingDetails) ||
    !Array.isArray(value.landmarks) ||
    !Array.isArray(value.elements) ||
    !isStringArray(value.links) ||
    !isFiniteNumber(value.depth) ||
    typeof value.dynamic !== 'boolean' ||
    !isFiniteNumber(value.settleMs) ||
    !isRecord(value.viewport) ||
    !isFiniteNumber(value.viewport.width) ||
    !isFiniteNumber(value.viewport.height)
  ) {
    return null;
  }
  const headingDetails: HeadingInfo[] = [];
  for (const entry of value.headingDetails) {
    const parsed = parseHeading(entry);
    if (parsed === null) return null;
    headingDetails.push(parsed);
  }
  const landmarks: LandmarkInfo[] = [];
  for (const entry of value.landmarks) {
    const parsed = parseLandmark(entry);
    if (parsed === null) return null;
    landmarks.push(parsed);
  }
  const elements: DiscoveredElement[] = [];
  for (const entry of value.elements) {
    const parsed = parseElement(entry);
    if (parsed === null) return null;
    elements.push(parsed);
  }
  const page: DiscoveredPage = {
    url: value.url,
    parentUrl: value.parentUrl,
    depth: value.depth,
    title: value.title,
    headings: [...value.headings],
    headingDetails,
    landmarks,
    elements,
    links: [...value.links],
    dynamic: value.dynamic,
    settleMs: value.settleMs,
    viewport: { width: value.viewport.width, height: value.viewport.height },
  };
  if (value.sections !== undefined) {
    if (!Array.isArray(value.sections)) return null;
    const sections: DiscoveredSection[] = [];
    for (const entry of value.sections) {
      const parsed = parseSection(entry);
      if (parsed === null) return null;
      sections.push(parsed);
    }
    page.sections = sections;
  }
  if (value.views !== undefined) {
    if (!Array.isArray(value.views)) return null;
    const views: DiscoveredView[] = [];
    for (const entry of value.views) {
      const parsed = parseView(entry);
      if (parsed === null) return null;
      views.push(parsed);
    }
    page.views = views;
  }
  if (value.transitions !== undefined) {
    if (!Array.isArray(value.transitions)) return null;
    const transitions: DiscoveredTransition[] = [];
    for (const entry of value.transitions) {
      const parsed = parseTransition(entry);
      if (parsed === null) return null;
      transitions.push(parsed);
    }
    page.transitions = transitions;
  }
  if (value.featureGroups !== undefined) {
    if (!Array.isArray(value.featureGroups)) return null;
    const featureGroups: DiscoveredFeatureGroup[] = [];
    for (const entry of value.featureGroups) {
      const parsed = parseFeatureGroup(entry);
      if (parsed === null) return null;
      featureGroups.push(parsed);
    }
    page.featureGroups = featureGroups;
  }
  return page;
}

function parseFingerprints(value: unknown, page: DiscoveredPage): PageFingerprints | null {
  if (value === undefined) return fingerprintPage(page);
  if (!isRecord(value) || typeof value.content !== 'string') return null;
  if (!isRecord(value.views)) return null;
  const views: Record<string, string> = {};
  for (const [id, hash] of Object.entries(value.views)) {
    if (typeof hash !== 'string') return null;
    views[id] = hash;
  }
  return { content: value.content, views };
}

const MAX_LINK_DETAILS = 10_000;

function parseLinkDetails(value: unknown): DiscoveredLinkObservation[] | null {
  if (!Array.isArray(value) || value.length > MAX_LINK_DETAILS) return null;
  const links: DiscoveredLinkObservation[] = [];
  for (const entry of value) {
    if (!isRecord(entry) || typeof entry.href !== 'string' || typeof entry.name !== 'string') {
      return null;
    }
    links.push({ href: entry.href, name: entry.name });
  }
  return links;
}

function parseLinkStats(value: unknown): DiscoveryLinkStats | null {
  if (
    !isRecord(value) ||
    !isFiniteNumber(value.discovered) ||
    !isFiniteNumber(value.filtered) ||
    value.discovered < 0 ||
    value.filtered < 0
  ) {
    return null;
  }
  return { discovered: value.discovered, filtered: value.filtered };
}

/**
 * Validate an entry read from disk. Every field the explorer relies on is
 * checked, and the page URL must match the requested one, so a renamed file or
 * a hand-edited cache cannot substitute another page's map.
 */
function parseEntry(value: unknown, key: string, url: string): DiscoveryCacheEntry | null {
  if (!isRecord(value)) return null;
  if (value.schemaVersion !== DISCOVERY_CACHE_VERSION || value.key !== key) return null;
  if (typeof value.url !== 'string' || value.url !== url) return null;
  if (typeof value.cachedAt !== 'string') return null;
  const cachedAtMs = Date.parse(value.cachedAt);
  if (!Number.isFinite(cachedAtMs)) return null;
  if (cachedAtMs > Date.now() + MAX_FUTURE_SKEW_MS) return null;
  const page = parsePage(value.page, url);
  if (page === null) return null;
  // Version 4 entries always carry linkDetails. Older entries are rejected by
  // the schemaVersion check above and removed as invalid instead of guessed.
  const linkDetails = parseLinkDetails(value.linkDetails);
  if (linkDetails === null) return null;
  const entry: DiscoveryCacheEntry = {
    schemaVersion: DISCOVERY_CACHE_VERSION,
    key,
    url,
    cachedAt: value.cachedAt,
    page,
    linkDetails,
  };
  if (value.linkStats !== undefined) {
    const linkStats = parseLinkStats(value.linkStats);
    if (linkStats === null) return null;
    entry.linkStats = linkStats;
  }
  if (value.fingerprints !== undefined) {
    const fingerprints = parseFingerprints(value.fingerprints, page);
    if (fingerprints === null) return null;
    entry.fingerprints = fingerprints;
  }
  return entry;
}

/** Remove a discovery cache directory (the clear operation behind the CLI flag). */
export function clearDiscoveryCache(dir: string): void {
  rmSync(dir, { recursive: true, force: true });
}

/**
 * One discovery cache directory. Not a shared global: the caller chooses the
 * directory, so eviction can never touch another tool's cache.
 */
export class DiscoveryCache {
  readonly dir: string;
  /** Freshness lifetime applied to entries read from this cache. */
  readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly maxBytes: number;

  constructor(options: DiscoveryCacheOptions) {
    this.dir = options.dir;
    this.ttlMs = options.ttlMs ?? DEFAULT_DISCOVERY_CACHE_TTL_MS;
    this.maxEntries = options.maxEntries ?? DEFAULT_DISCOVERY_CACHE_ENTRIES;
    this.maxBytes = options.maxBytes ?? DEFAULT_DISCOVERY_CACHE_BYTES;
  }

  /**
   * Look up a fresh cached page and report why it missed. A corrupt,
   * mismatched or stale entry is removed so it cannot be trusted later.
   */
  lookup(url: string, key: string, now = Date.now()): DiscoveryCacheLookup {
    if (!KEY_PATTERN.test(key)) return { hit: null, reason: 'invalid' };
    const expectedUrl = normalizedUrl(url);
    const path = this.entryPath(key);
    try {
      if (!existsSync(path)) return { hit: null, reason: 'missing' };
      const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
      const entry = parseEntry(parsed, key, expectedUrl);
      if (!entry) {
        this.remove(key);
        return { hit: null, reason: 'invalid' };
      }
      const cachedAtMs = Date.parse(entry.cachedAt);
      const ageMs = now - cachedAtMs;
      if (ageMs >= this.ttlMs) {
        this.remove(key);
        return { hit: null, reason: 'stale' };
      }
      const fingerprints = entry.fingerprints ?? fingerprintPage(entry.page);
      return {
        hit: {
          page: entry.page,
          ageMs: Math.max(0, ageMs),
          ...(entry.linkStats === undefined ? {} : { linkStats: entry.linkStats }),
          linkDetails: entry.linkDetails.map((link) => ({ ...link })),
          fingerprints,
          cachedAt: entry.cachedAt,
          expiresAt: new Date(cachedAtMs + this.ttlMs).toISOString(),
        },
        reason: 'hit',
      };
    } catch {
      this.remove(key);
      return { hit: null, reason: 'invalid' };
    }
  }

  /**
   * Return the fresh cached page for `url`/`key`, or null on a miss. A
   * corrupt, mismatched or stale entry is removed so it cannot be trusted later.
   */
  get(url: string, key: string): DiscoveryCacheHit | null {
    return this.lookup(url, key).hit;
  }

  /**
   * Store one page map under `key`. Best effort: a read-only or invalid
   * directory is a future miss, never a discovery failure.
   */
  put(
    url: string,
    key: string,
    page: DiscoveredPage,
    linkStats?: DiscoveryLinkStats,
    linkDetails?: readonly DiscoveredLinkObservation[],
  ): void {
    if (!KEY_PATTERN.test(key)) return;
    const expectedUrl = normalizedUrl(url);
    if (page.url !== expectedUrl) return;
    try {
      const parsedDetails =
        linkDetails === undefined
          ? page.links.map((href) => ({ href, name: '' }))
          : parseLinkDetails(linkDetails);
      if (parsedDetails === null) return;
      mkdirSync(this.dir, { recursive: true });
      const storedPage: DiscoveredPage = {
        ...page,
        url: expectedUrl,
        links: [...new Set(page.links)],
      };
      const entry: DiscoveryCacheEntry = {
        schemaVersion: DISCOVERY_CACHE_VERSION,
        key,
        url: expectedUrl,
        cachedAt: new Date().toISOString(),
        page: storedPage,
        linkDetails: parsedDetails,
        fingerprints: fingerprintPage(storedPage),
        ...(linkStats === undefined ? {} : { linkStats: { ...linkStats } }),
      };
      const path = this.entryPath(key);
      // Atomic placement: an interrupted write leaves a temporary file, never
      // a truncated entry that a later run could read as valid.
      const temporary = join(this.dir, `tmp-${process.pid}-${Date.now()}-${key.slice(0, 12)}.json`);
      writeFileSync(temporary, `${JSON.stringify(entry)}\n`);
      renameSync(temporary, path);
      this.cleanup();
    } catch {
      // Best effort: the caller falls back to the live page.
    }
  }

  /**
   * Explicitly invalidate every cached entry for one URL across option keys
   * (engine, probe budget, guard settings). Returns how many entries were
   * removed. Only files with a safe cache-key name inside this cache's own
   * directory are considered.
   */
  invalidate(url: string): number {
    const expectedUrl = normalizedUrl(url);
    let removed = 0;
    try {
      if (!existsSync(this.dir)) return 0;
      for (const file of readdirSync(this.dir)) {
        if (!file.endsWith('.json')) continue;
        const key = file.slice(0, -'.json'.length);
        if (!KEY_PATTERN.test(key)) continue;
        const path = join(this.dir, file);
        try {
          const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
          if (!isRecord(parsed) || typeof parsed.url !== 'string') continue;
          if (normalizedUrl(parsed.url) !== expectedUrl) continue;
          rmSync(path, { force: true });
          removed += 1;
        } catch {
          // A corrupt entry is not proof it belongs to this URL; leave it
          // for cleanup(), which removes unreadable entries.
        }
      }
    } catch {
      // Best effort: an unreadable directory has nothing removable.
    }
    return removed;
  }

  /** Remove temporary leftovers and enforce the entry and size bounds. */
  cleanup(): void {
    try {
      if (!existsSync(this.dir)) return;
      const entries: Array<{ key: string; path: string; bytes: number; cachedAtMs: number }> = [];
      for (const file of readdirSync(this.dir)) {
        const path = join(this.dir, file);
        if (file.startsWith('tmp-')) {
          // Recent temporaries may belong to a concurrent discovery; only
          // stale ones are removed.
          try {
            if (Date.now() - statSync(path).mtimeMs > 10 * 60 * 1_000)
              rmSync(path, { force: true });
          } catch {
            // Best effort.
          }
          continue;
        }
        if (!file.endsWith('.json')) continue;
        const key = file.slice(0, -'.json'.length);
        if (!KEY_PATTERN.test(key)) continue;
        try {
          const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
          if (!isRecord(parsed) || parsed.key !== key || typeof parsed.cachedAt !== 'string') {
            rmSync(path, { force: true });
            continue;
          }
          const cachedAtMs = Date.parse(parsed.cachedAt);
          if (!Number.isFinite(cachedAtMs)) {
            rmSync(path, { force: true });
            continue;
          }
          entries.push({ key, path, bytes: statSync(path).size, cachedAtMs });
        } catch {
          // A corrupt entry is evicted instead of being counted.
          try {
            rmSync(path, { force: true });
          } catch {
            // Best effort.
          }
        }
      }
      entries.sort((a, b) => a.cachedAtMs - b.cachedAtMs || a.key.localeCompare(b.key));
      let bytes = entries.reduce((sum, entry) => sum + entry.bytes, 0);
      let count = entries.length;
      for (const entry of entries) {
        if (bytes <= this.maxBytes && count <= this.maxEntries) break;
        bytes -= entry.bytes;
        count -= 1;
        try {
          rmSync(entry.path, { force: true });
        } catch {
          // Best effort.
        }
      }
    } catch {
      // Best effort.
    }
  }

  private entryPath(key: string): string {
    return join(this.dir, `${key}.json`);
  }

  private remove(key: string): void {
    try {
      rmSync(this.entryPath(key), { force: true });
    } catch {
      // Best effort.
    }
  }
}
