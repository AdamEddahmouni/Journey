/**
 * Local persistence for the pre-plan application map. A Studio user can map
 * an application and exclude controls before planning; the map pages and
 * exclusions then survive a reload, a project switch or reopening Studio.
 *
 * The store is browser-local, keyed by normalized URL and bounded to the
 * most recent applications. Stored data is untrusted input: every field the
 * map reads is validated and rebuilt before it is restored.
 */
import { mapSnapshotSchema, type MapSnapshot } from './app-map.js';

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
  if (!Array.isArray(entry.excluded) || !entry.excluded.every((item) => typeof item === 'string')) {
    return null;
  }
  const discovery = mapSnapshotSchema.safeParse(entry.discovery);
  if (!discovery.success) return null;
  return { url: entry.url, discovery: discovery.data, excluded: [...new Set(entry.excluded)] };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}
