/**
 * Local persistence for the pre-plan application map. A Studio user can map
 * an application and exclude controls before planning; the map pages and
 * exclusions then survive a reload, a project switch or reopening Studio.
 *
 * The store is browser-local, keyed by normalized URL and bounded to the
 * most recent applications. Stored data is untrusted input: every field the
 * map reads is validated and rebuilt before it is restored.
 */
import type {
  DiscoveredElement,
  DiscoveredPage,
  DiscoveredView,
  DiscoveryResult,
  ElementState,
} from '@journey/core';

export const PLANNING_STORAGE_KEY = 'journey.planning.v1';
const STORE_VERSION = 1;
const MAX_SAVED_URLS = 8;

export interface PlanningStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface SavedPlanning {
  url: string;
  discovery: DiscoveryResult;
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
    const raw = storage.getItem(PLANNING_STORAGE_KEY);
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
  discovery: DiscoveryResult,
  excluded: readonly string[],
): void {
  if (!storage) return;
  const key = planningUrlKey(rawUrl);
  if (!key) return;
  try {
    const existingRaw = storage.getItem(PLANNING_STORAGE_KEY);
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
    storage.setItem(PLANNING_STORAGE_KEY, JSON.stringify(next));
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
  const discovery = parseDiscovery(entry.discovery);
  if (!discovery) return null;
  return { url: entry.url, discovery, excluded: [...new Set(entry.excluded)] };
}

function parseDiscovery(raw: unknown): DiscoveryResult | null {
  const root = asRecord(raw);
  if (!root || typeof root.startUrl !== 'string' || !Array.isArray(root.pages)) return null;
  const pages: DiscoveredPage[] = [];
  for (const candidate of root.pages) {
    const page = parsePage(candidate);
    if (!page) return null;
    pages.push(page);
  }
  return { startUrl: root.startUrl, pages };
}

function parsePage(raw: unknown): DiscoveredPage | null {
  const page = asRecord(raw);
  if (!page || !isString(page.url)) return null;
  if (!Array.isArray(page.elements)) return null;
  const elements: DiscoveredElement[] = [];
  for (const candidate of page.elements) {
    const element = parseElement(candidate);
    if (!element) return null;
    elements.push(element);
  }
  const rawViews = page.views === undefined ? [] : page.views;
  if (!Array.isArray(rawViews)) return null;
  const views: DiscoveredView[] = [];
  for (const candidate of rawViews) {
    const view = parseView(candidate);
    if (!view) return null;
    views.push(view);
  }
  const viewport = asRecord(page.viewport);
  return {
    url: page.url,
    parentUrl: isString(page.parentUrl) ? page.parentUrl : null,
    depth: numberOr(page.depth, 0),
    title: stringOr(page.title, page.url),
    headings: stringArray(page.headings),
    // The map does not read heading details or landmarks; keep the required
    // shape without restoring unreferenced untrusted fields.
    headingDetails: [],
    landmarks: [],
    elements,
    links: stringArray(page.links),
    ...(views.length > 0 ? { views } : {}),
    dynamic: page.dynamic === true,
    settleMs: numberOr(page.settleMs, 0),
    viewport: {
      width: numberOr(viewport?.width, 0),
      height: numberOr(viewport?.height, 0),
    },
  };
}

function parseElement(raw: unknown): DiscoveredElement | null {
  const element = asRecord(raw);
  if (!element || !isString(element.role) || !isString(element.name)) return null;
  const requires = parseControl(element.requires);
  const requiresChain = Array.isArray(element.requiresChain)
    ? element.requiresChain.map(parseControl).filter(isControl)
    : [];
  const state = parseState(element.state);
  const targetStrategy =
    element.targetStrategy === 'role' || element.targetStrategy === 'text'
      ? element.targetStrategy
      : undefined;
  return {
    role: element.role,
    name: element.name,
    text: stringOr(element.text, element.name),
    // Fail closed: damaged data must not turn a control into a safe target.
    sensitive: element.sensitive !== false,
    href: isString(element.href) ? element.href : null,
    tag: stringOr(element.tag, ''),
    inputType: isString(element.inputType) ? element.inputType : null,
    disabled: element.disabled === true,
    inViewport: element.inViewport === true,
    unique: element.unique === true,
    targetable: element.targetable === true,
    nameTruncated: element.nameTruncated === true,
    section: isString(element.section) ? element.section : null,
    top: numberOr(element.top, 0),
    state,
    ...(Array.isArray(element.options) ? { options: element.options.filter(isString) } : {}),
    ...(typeof element.hidden === 'boolean' ? { hidden: element.hidden } : {}),
    ...(isString(element.view) ? { view: element.view } : {}),
    ...(requires ? { requires } : {}),
    ...(requiresChain.length > 0 ? { requiresChain } : {}),
    ...(targetStrategy ? { targetStrategy } : {}),
  };
}

function parseView(raw: unknown): DiscoveredView | null {
  const view = asRecord(raw);
  if (!view || !isString(view.id) || !isString(view.name)) return null;
  const kinds = ['tabpanel', 'dialog', 'menu', 'disclosure', 'region'] as const;
  if (!kinds.includes(view.kind as (typeof kinds)[number])) return null;
  return {
    id: view.id,
    name: view.name,
    kind: view.kind as DiscoveredView['kind'],
    control: parseControl(view.control) ?? null,
    active: view.active === true,
    elements: stringArray(view.elements),
  };
}

function parseState(raw: unknown): ElementState {
  const record = asRecord(raw);
  if (!record) return {};
  const state: ElementState = {};
  for (const key of ['checked', 'selected', 'expanded', 'pressed', 'disabled'] as const) {
    if (typeof record[key] === 'boolean') state[key] = record[key];
  }
  if (isString(record.value)) state.value = record.value;
  return state;
}

function parseControl(raw: unknown): { role: string; name: string } | null {
  const record = asRecord(raw);
  if (!record || !isString(record.role) || !isString(record.name)) return null;
  return { role: record.role, name: record.name };
}

function isControl(value: { role: string; name: string } | null): value is {
  role: string;
  name: string;
} {
  return value !== null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

function stringOr(value: unknown, fallback: string): string {
  return isString(value) ? value : fallback;
}

function numberOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter(isString) : [];
}
