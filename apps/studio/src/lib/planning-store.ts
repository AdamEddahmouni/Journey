/**
 * Local persistence for the pre-plan application map. A Studio user can map
 * an application and exclude controls before planning; the map pages and
 * exclusions then survive a reload, a project switch or reopening Studio.
 *
 * The store is browser-local, keyed by normalized URL and bounded to the
 * most recent applications. Stored data is untrusted input: every field the
 * map reads is validated and rebuilt before it is restored.
 */
import type { MapElement, MapPage, MapSnapshot, MapView } from './app-map.js';

export const PLANNING_CACHE_NAME = 'journey.planning.v1';
const STORE_VERSION = 1;
const MAX_SAVED_URLS = 8;

export interface PlanningStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface SavedPlanning {
  url: string;
  discovery: MapSnapshot;
  excluded: string[];
}

interface StoredEntry {
  url: string;
  discovery: unknown;
  excluded: unknown;
  savedAt: number;
}

interface StoredFile {
  version: typeof STORE_VERSION;
  entries: Record<string, StoredEntry>;
}

/** Normalize an application URL for storage lookup; fragments differ only visually. */
export function planningUrlKey(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  try {
    const url = new URL(trimmed);
    url.hash = '';
    return url.toString();
  } catch {
    // An incomplete URL still gets a key so typing does not throw or reset.
    return trimmed;
  }
}

/** Load the saved map and exclusions for one application, or null. */
export function loadSavedPlanning(
  storage: PlanningStorage | null,
  rawUrl: string,
): SavedPlanning | null {
  if (!storage) return null;
  const key = planningUrlKey(rawUrl);
  if (!key) return null;
  try {
    const raw = storage.getItem(PLANNING_CACHE_NAME);
    if (!raw) return null;
    const store = parseStore(JSON.parse(raw) as unknown);
    if (!store) return null;
    const entry = store.entries[key];
    return entry ? parseEntry(key, entry) : null;
  } catch {
    return null;
  }
}

/** Save the map and exclusions for one application; storage failures do not break the editor. */
export function saveSavedPlanning(
  storage: PlanningStorage | null,
  rawUrl: string,
  discovery: MapSnapshot,
  excluded: readonly string[],
): void {
  if (!storage) return;
  const key = planningUrlKey(rawUrl);
  if (!key) return;
  try {
    const existingRaw = storage.getItem(PLANNING_CACHE_NAME);
    const existing = existingRaw ? parseStore(JSON.parse(existingRaw) as unknown) : null;
    const entries: Record<string, StoredEntry> = {};
    if (existing) {
      for (const [entryKey, entry] of Object.entries(existing.entries)) {
        if (entryKey !== key && parseEntry(entryKey, entry)) entries[entryKey] = entry;
      }
    }
    entries[key] = {
      url: rawUrl.trim(),
      discovery,
      excluded: [...excluded],
      savedAt: Date.now(),
    };
    // The just-saved URL comes first, so same-millisecond saves cannot evict it.
    const kept = [
      [key, entries[key]!] as const,
      ...Object.entries(entries)
        .filter(([entryKey]) => entryKey !== key)
        .sort((left, right) => right[1].savedAt - left[1].savedAt),
    ].slice(0, MAX_SAVED_URLS);
    const next: StoredFile = { version: STORE_VERSION, entries: Object.fromEntries(kept) };
    storage.setItem(PLANNING_CACHE_NAME, JSON.stringify(next));
  } catch {
    // Quota or privacy-mode failures are non-fatal: the current session still works.
  }
}

function parseStore(raw: unknown): StoredFile | null {
  const record = asRecord(raw);
  if (!record || record.version !== STORE_VERSION) return null;
  const entries = asRecord(record.entries);
  if (!entries) return null;
  const valid: Record<string, StoredEntry> = {};
  for (const [key, value] of Object.entries(entries)) {
    if (parseEntry(key, value)) valid[key] = value as StoredEntry;
  }
  return { version: STORE_VERSION, entries: valid };
}

function parseEntry(key: string, raw: unknown): SavedPlanning | null {
  const entry = asRecord(raw);
  if (!entry || typeof entry.url !== 'string') return null;
  if (planningUrlKey(entry.url) !== key) return null;
  if (!Array.isArray(entry.excluded) || !entry.excluded.every(isString)) return null;
  const discovery = parseSnapshot(entry.discovery);
  if (!discovery) return null;
  return { url: entry.url, discovery, excluded: [...new Set(entry.excluded)] };
}

function parseSnapshot(raw: unknown): MapSnapshot | null {
  const root = asRecord(raw);
  if (!root || !isString(root.startUrl) || !Array.isArray(root.pages)) return null;
  const pages: MapPage[] = [];
  for (const candidate of root.pages) {
    const page = parsePage(candidate);
    if (!page) return null;
    pages.push(page);
  }
  return { startUrl: root.startUrl, pages };
}

function parsePage(raw: unknown): MapPage | null {
  const page = asRecord(raw);
  if (!page || !isString(page.url) || !isString(page.title)) return null;
  if (!(page.parentUrl === null || isString(page.parentUrl))) return null;
  const depth = finiteNumber(page.depth);
  const headings = stringArray(page.headings);
  const links = stringArray(page.links);
  if (depth === null || !headings || !links) return null;
  if (!Array.isArray(page.elements) || !Array.isArray(page.views)) return null;
  const elements: MapElement[] = [];
  for (const candidate of page.elements) {
    const element = parseElement(candidate);
    if (!element) return null;
    elements.push(element);
  }
  const views: MapView[] = [];
  for (const candidate of page.views) {
    const view = parseView(candidate);
    if (!view) return null;
    views.push(view);
  }
  return {
    url: page.url,
    parentUrl: page.parentUrl,
    depth,
    title: page.title,
    headings,
    elements,
    links,
    views,
  };
}

function parseElement(raw: unknown): MapElement | null {
  const element = asRecord(raw);
  if (
    !element ||
    !isString(element.role) ||
    !isString(element.name) ||
    !isString(element.tag) ||
    typeof element.sensitive !== 'boolean' ||
    typeof element.targetable !== 'boolean'
  ) {
    return null;
  }
  let requires: MapElement['requires'];
  if (element.requires !== undefined) {
    const record = asRecord(element.requires);
    if (!record || !isString(record.role) || !isString(record.name)) return null;
    requires = { role: record.role, name: record.name };
  }
  let targetStrategy: MapElement['targetStrategy'];
  if (element.targetStrategy !== undefined) {
    if (element.targetStrategy !== 'role' && element.targetStrategy !== 'text') return null;
    targetStrategy = element.targetStrategy;
  }
  return {
    role: element.role,
    name: element.name,
    tag: element.tag,
    sensitive: element.sensitive,
    targetable: element.targetable,
    ...(requires ? { requires } : {}),
    ...(targetStrategy ? { targetStrategy } : {}),
  };
}

function parseView(raw: unknown): MapView | null {
  const view = asRecord(raw);
  if (!view || !isString(view.id) || !isString(view.name)) return null;
  const kinds = ['tabpanel', 'dialog', 'menu', 'disclosure', 'region'] as const;
  if (!kinds.includes(view.kind as (typeof kinds)[number])) return null;
  if (typeof view.active !== 'boolean') return null;
  const elementCount = finiteNumber(view.elementCount);
  if (elementCount === null || !Number.isInteger(elementCount) || elementCount < 0) return null;
  return {
    id: view.id,
    name: view.name,
    kind: view.kind as MapView['kind'],
    active: view.active,
    elementCount,
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function stringArray(value: unknown): string[] | null {
  if (!Array.isArray(value) || !value.every(isString)) return null;
  return [...value];
}
