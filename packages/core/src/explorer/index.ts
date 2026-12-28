/**
 * Explorer - bounded application discovery.
 *
 * Inspects a running web application through its DOM, accessible elements,
 * visible content and navigation structure, and returns a semantic map for
 * the Director. Discovery is inspection-first: it never submits forms or
 * clicks destructive controls.
 *
 * Element identity comes from Playwright's own accessibility snapshot, so a
 * discovered target is exactly a role/name pair the Actor can resolve later.
 * Display text is kept separately for humans and prompts.
 */

import type { BrowserContext, Page } from 'playwright';
import type { RequestGuardHandle } from '../actor/containment.js';
import {
  isPotentiallyDestructive,
  isPotentiallyDestructiveUrl,
  isSensitiveField,
  parseRequestAllowlist,
} from '../safety/index.js';
import { stripFragment } from '../url.js';
import { APPLICATION_VIEWPORT } from '../timeline.js';
import { newJourneyContext, requestGuardFor } from '../browser.js';
import {
  launchResolvedBrowser,
  resolveBrowserEngine,
  type BrowserEngineSelection,
  type ResolvedBrowserEngine,
} from '../browser-engine.js';
import {
  elementKey,
  landmarkName,
  sectionLabel,
  type LandmarkIdentitySource,
} from '../identity.js';
import { parseAriaSnapshot } from './accessible.js';
import {
  DiscoveryCache,
  discoveryCacheKey,
  type DiscoveredLinkObservation,
  type DiscoveryCacheHit,
  type DiscoveryCacheOptions,
} from './cache.js';
import {
  duplicateContentGroups,
  fingerprintPage,
  type DuplicateContentGroup,
  type PageFingerprints,
} from './fingerprint.js';
import {
  evaluateObjective,
  objectiveTerms,
  scoreLinkRelevance,
  type ObjectiveReport,
} from './objective.js';

export {
  comparePageFingerprints,
  duplicateContentGroups,
  fingerprintContent,
  fingerprintPage,
  type DuplicateContentGroup,
  type PageFingerprintDiff,
  type PageFingerprints,
} from './fingerprint.js';
export {
  evaluateObjective,
  normalizeObjectiveTerm,
  objectiveTerms,
  scoreElementRelevance,
  scoreLinkRelevance,
  type ObjectiveReport,
  type RelevantObjectiveTarget,
  type TextRelevance,
} from './objective.js';

export interface ExplorerOptions {
  /** Maximum number of same-origin pages to visit. */
  maxPages: number;
  /** Maximum navigation depth from the start URL. */
  maxDepth: number;
  /** Overall discovery budget. */
  timeoutMs: number;
  /** Run the browser invisibly. */
  headless: boolean;
  /** How long one page may keep changing before discovery reads it. */
  settleMaxMs?: number | undefined;
  /** Authorized session state file for applications behind a login. */
  storageState?: string | undefined;
  /** Opt-in no-side-effects guard: block state-changing requests and stop. */
  noSideEffects?: boolean | undefined;
  /** Explicit `METHOD origin/path` allowlist entries for the guard. */
  allowRequests?: readonly string[] | undefined;
  /** Cancels discovery between pages and after the current page settles. */
  signal?: AbortSignal | undefined;
  /** Browser engine (ADR 0011); Chromium unless explicitly requested. */
  browserEngine?: BrowserEngineSelection | undefined;
  /** Blood CDP discovery URL when the Blood engine is selected. */
  bloodCdpUrl?: string | undefined;
  /**
   * Opt-in bounded state probing: activate at most this many safe view
   * controls per page (tabs, disclosures) to observe what they reveal.
   * Zero (the default) keeps discovery fully passive.
   *
   * Probing mutates the page, so it always runs sequentially. Passive page
   * reads can use `maxConcurrency` isolated contexts (bounded to 4); see the
   * parallel-discovery notes on that option.
   */
  maxProbesPerPage?: number | undefined;
  /**
   * Bounded parallel read-only discovery of cache misses (1-4, default 1).
   * Each worker owns an isolated browser context and page inside one guarded
   * browser, so cookies, history and DOM state never overlap. Only passive
   * reads qualify: state probing, a stored session, a headed browser and
   * non-Chromium engines always fall back to the sequential path, and worker
   * startup failure also falls back. The frontier, page ordering, safety
   * filters, bounds and cache format are unchanged; results are committed in
   * deterministic frontier order.
   */
  maxConcurrency?: number | undefined;
  /**
   * Maximum pages loading at once for one origin (default `maxConcurrency`).
   * Discovery stays on one origin, so this caps the same worker pool today;
   * it exists so a future multi-origin frontier cannot exceed it.
   */
  perOriginConcurrency?: number | undefined;
  /**
   * Per-navigation timeout in milliseconds (default 15,000). Each page has
   * its own timeout; it is still capped by the overall discovery deadline and
   * a failed or slow page only skips that page.
   */
  navigationTimeoutMs?: number | undefined;
  /**
   * Persistent local page cache (Phase 4). Disabled when a stored session is
   * used: authenticated page maps are never read from or written to disk.
   */
  discoveryCache?: DiscoveryCacheOptions | undefined;
  /** Bypass cached pages for this run; freshly read pages are still stored. */
  refreshDiscovery?: boolean | undefined;
  /**
   * Bypass only these cached page URLs (normalised without fragments) for this
   * run; other cached pages are still reused and refreshed pages are stored.
   */
  refreshUrls?: readonly string[] | undefined;
  /**
   * Optional demonstration objective for transparent frontier ranking. When
   * set, queued links are ordered by objective term matches (label weight 2,
   * URL path word weight 1; ties keep discovery order); safety filters and
   * page/depth/time bounds are unchanged. Absent keeps the plain crawl order.
   */
  objective?: string | undefined;
}

export const DEFAULT_EXPLORER_OPTIONS: ExplorerOptions = {
  maxPages: 10,
  maxDepth: 2,
  timeoutMs: 60_000,
  headless: true,
  settleMaxMs: 2_500,
};

/** Hard upper bound for parallel read-only discovery workers. */
export const MAX_DISCOVERY_CONCURRENCY = 4;
/** Default per-navigation timeout for one discovered page. */
export const DEFAULT_DISCOVERY_NAVIGATION_TIMEOUT_MS = 15_000;

// Control identity lives in `identity.ts`; re-exported for existing importers.
export { elementKey };

/** Element state observed without interacting with it. */
export interface ElementState {
  checked?: boolean;
  selected?: boolean;
  expanded?: boolean;
  pressed?: boolean;
  disabled?: boolean;
  value?: string;
}

export interface DiscoveredElement {
  /** ARIA role resolved by the browser's accessibility engine. */
  role: string;
  /** Accessible name, used as the locator identity (capped for storage). */
  name: string;
  /** Visible label/text as authored, for humans and AI prompts. */
  text: string;
  /** True when the label, URL or input semantics look sensitive. */
  sensitive: boolean;
  /** Absolute href for links, otherwise null. */
  href: string | null;
  tag: string;
  inputType: string | null;
  disabled: boolean;
  /** Visible in the initial viewport (no scrolling needed). */
  inViewport: boolean;
  /** Role+name identify exactly one element on this page. */
  unique: boolean;
  /** Safe to use as a role/name locator: named, unique, enabled, not cut off. */
  targetable: boolean;
  /** The stored name was capped; the original was longer. */
  nameTruncated: boolean;
  /** Nearest landmark/section context, e.g. `nav: Main`. */
  section: string | null;
  /** Distance from the top of the document, in CSS pixels. */
  top: number;
  state: ElementState;
  /** Available values for a select, in document order. */
  options?: string[];
  /** Not rendered in the default state (inside a hidden view or disclosure). */
  hidden?: boolean;
  /** Present when the control sits inside a form element. */
  inForm?: boolean;
  /** True when activating the control would submit a parent form. */
  submit?: boolean;
  /** Normalized `aria-haspopup` when the author set one. */
  ariaHasPopup?: string | null;
  /** View this element lives in (tab panel, dialog); absent when always shown. */
  view?: string;
  /** The nearest control that must be activated before this element is reachable. */
  requires?: { role: string; name: string };
  /** Every prerequisite, outermost first (`requires` is the last one). */
  requiresChain?: Array<{ role: string; name: string }>;
  /**
   * How a plan should locate this element. Absent means `role` (the default).
   * `text` is used for a real control whose computed role is generic (a native
   * summary): its unique visible text is the only stable identity the Actor
   * can resolve.
   */
  targetStrategy?: 'role' | 'text';
}

/**
 * One distinct UI view on a page: a tab panel, an open dialog or a labelled
 * region. Views exist in the DOM even while hidden, so discovery can model
 * what a control reveals without activating it.
 */
export interface DiscoveredView {
  /** Stable identity: `<page url>#<kind>-<index>`. */
  id: string;
  /** Human-readable name (panel heading, dialog title, tab label). */
  name: string;
  kind: 'tabpanel' | 'dialog' | 'menu' | 'disclosure' | 'region';
  /** The control that reveals this view, when it is a discovered element. */
  control: { role: string; name: string } | null;
  /**
   * Controls that must be activated before this view's control is reachable,
   * outermost first (a dialog inside a collapsed section, for example).
   */
  controlRequires?: Array<{ role: string; name: string }>;
  /** Visible in the page's default state. */
  active: boolean;
  /** Element keys (`elementKey`: role and name) that live in this view. */
  elements: string[];
}

/** A semantic grouping of related controls: a section, a view or a page. */
export interface DiscoveredFeatureGroup {
  id: string;
  name: string;
  kind: 'section' | 'view' | 'page';
  /** Element keys (`elementKey`) in this group; groups may overlap. */
  elements: string[];
}

/** A landmark-level grouping of headings and controls. */
export interface DiscoveredSection {
  role: string;
  name: string;
  headings: string[];
  /** Element keys inside this section. */
  elements: string[];
}

/**
 * A navigation relationship between views. Declared transitions are read
 * from the DOM (a tab's `aria-controls`); observed ones were actually
 * activated during bounded state probing.
 */
export interface DiscoveredTransition {
  control: { role: string; name: string };
  from: string;
  to: string;
  /** `declared` from markup, `observed` by activating the control. */
  observed: boolean;
  /** Element keys that became reachable through this transition. */
  revealed: string[];
  /** Prerequisites of the control itself, outermost first. */
  controlRequires?: Array<{ role: string; name: string }>;
  /**
   * What bounded probing saw: a deterministic fingerprint of the visible
   * state before and after, whether it changed, and whether a reload restored
   * the default state. Absent without probing.
   */
  evidence?: {
    before: string;
    after: string;
    changed: boolean;
    restored: boolean;
    /** Same-origin links that became visible only after activating the control. */
    revealedLinks: string[];
    /** Route the control moved to (SPA history or redirect), if any. */
    revealedRoute: string | null;
  };
}

export interface HeadingInfo {
  text: string;
  level: number;
  /** Distance from the top of the document, in CSS pixels. */
  top: number;
  /**
   * The heading's accessible name may differ from its text (aria-label,
   * labelledby or labelled descendants), so it is not used as a target.
   */
  override?: boolean;
}

export interface LandmarkInfo {
  role: string;
  name: string;
}

export interface DiscoveredPage {
  url: string;
  /** Page that linked here; null for the start page. */
  parentUrl: string | null;
  /** Link distance from the start page (0 for the start page itself). */
  depth: number;
  title: string;
  headings: string[];
  headingDetails: HeadingInfo[];
  landmarks: LandmarkInfo[];
  elements: DiscoveredElement[];
  links: string[];
  /** Landmark-level sections with their headings and controls. */
  sections?: DiscoveredSection[];
  /** Distinct views (tab panels, dialogs, menus, disclosures) on this page. */
  views?: DiscoveredView[];
  /** Declared (and, when probing is enabled, observed) view transitions. */
  transitions?: DiscoveredTransition[];
  /** Semantic groupings of controls: sections, views and the page itself. */
  featureGroups?: DiscoveredFeatureGroup[];
  /** The page kept changing while it settled (client-rendered content). */
  dynamic: boolean;
  /** How long the page took to become quiet. */
  settleMs: number;
  viewport: { width: number; height: number };
}

/** What bounded discovery did, why it stopped and what it could not model. */
export interface DiscoveryDiagnostics {
  elapsedMs: number;
  pagesVisited: number;
  /** Pages that failed to load, timed out or resolved to an already seen URL. */
  pagesSkipped: number;
  linksDiscovered: number;
  linksQueued: number;
  /** Unsafe, off-origin or duplicate links that were not followed. */
  linksFiltered: number;
  stopReason: 'queue-empty' | 'page-limit' | 'timeout' | 'cancelled';
  /** Present when state probing was enabled. */
  probes?: {
    attempted: number;
    observed: number;
    restored: number;
    failedRestore: number;
  };
  inaccessible: {
    /** Inactive views with no control discovery could identify. */
    viewsWithoutControl: number;
    /** Hidden controls with no known prerequisite to reveal them. */
    hiddenElementsWithoutPrerequisite: number;
  };
  /** Interactions the current model cannot reach, with a reason each. */
  unsupportedInteractions: string[];
  /** Cache accounting, present when a discovery cache was active. */
  cache?: DiscoveryCacheDiagnostics | undefined;
  /** Content and per-view fingerprints for every returned page, keyed by URL. */
  fingerprints?: Record<string, PageFingerprints> | undefined;
  /** Groups of pages with identical semantic content under different URLs. */
  duplicateContent?: DuplicateContentGroup[] | undefined;
  /** Present when an objective was supplied; explains the ranking outcome. */
  objective?: ObjectiveReport | undefined;
  /** Present when `maxConcurrency` was set explicitly, even when it ran sequentially. */
  parallel?: ParallelDiscoveryDiagnostics | undefined;
}

/** What the bounded parallel scheduler did, including any sequential fallback. */
export interface ParallelDiscoveryDiagnostics {
  /** Concurrency the caller requested (1-4). */
  requested: number;
  /** Concurrency actually used for read-only page loads (1 when fallen back). */
  concurrency: number;
  /** Per-origin cap in force (all crawls are single-origin today). */
  perOriginConcurrency: number;
  /** Isolated browser contexts opened for parallel workers. */
  workersOpened: number;
  /** Frontier batches dispatched (a batch holds at most `concurrency` pages). */
  batches: number;
  /** Largest number of pages loading at once in one batch. */
  maxActive: number;
  /** Why the request ran sequentially instead of in parallel. */
  fallbackReason?:
    'engine' | 'state-probing' | 'session-state' | 'headed' | 'worker-startup' | undefined;
  /** When the first page map was committed, in milliseconds from start. */
  firstPageMs?: number | undefined;
  /**
   * When the first non-start page was committed, in milliseconds from start;
   * with an objective, the first non-start page matching an objective term.
   */
  firstRelevantMs?: number | undefined;
}

/** Cache accounting and freshness reported when a discovery cache is active. */
export interface DiscoveryCacheDiagnostics {
  hits: number;
  /** Cache did not serve the page (missing, stale, invalid or forcibly refreshed). */
  misses: number;
  writes: number;
  /** Expired entries found and removed. */
  stale: number;
  /** Corrupt or mismatched entries found and removed. */
  invalid: number;
  /** Pages bypassed on request through `refreshDiscovery` or `refreshUrls`. */
  refreshed: number;
  /** Freshness lifetime the cache applies (when a cache was active). */
  ttlMs?: number | undefined;
  /** Age range of pages served from cache in this run. */
  oldestHitAgeMs?: number | undefined;
  newestHitAgeMs?: number | undefined;
  /** Earliest time a page served in this run stops being fresh (ISO time). */
  earliestExpiryAt?: string | undefined;
}

export interface DiscoveryResult {
  startUrl: string;
  pages: DiscoveredPage[];
  /** Bounded-run accounting; optional so older callers keep working. */
  diagnostics?: DiscoveryDiagnostics;
  /** Which browser engine was selected and why (ADR 0011); additive. */
  engine?: ResolvedBrowserEngine | undefined;
}

/** Probe attribute used only while discovery maps one page, then removed. */
const PROBE_ATTRIBUTE = 'data-journey-probe';

/** The accessible name is stored up to this length; longer names are not targetable. */
const MAX_NAME_LENGTH = 300;

const CANDIDATE_SELECTOR = [
  'a[href]',
  'button',
  'summary',
  'input:not([type="hidden"])',
  'select',
  'textarea',
  '[role="button"]',
  '[role="link"]',
  '[role="tab"]',
  '[role="menuitem"]',
  '[role="menuitemcheckbox"]',
  '[role="menuitemradio"]',
  '[role="switch"]',
  '[role="checkbox"]',
  '[role="radio"]',
  '[role="combobox"]',
  '[role="option"]',
  '[role="treeitem"]',
  '[role="slider"]',
  '[role="spinbutton"]',
  '[role="searchbox"]',
  '[role="status"]',
].join(', ');

const MAX_CANDIDATES = 120;

/**
 * Landmark facts as read from the DOM. The name is resolved in Node by the one
 * shared rule in `identity.ts`, so every Explorer pass agrees on it.
 */
interface RawLandmark extends LandmarkIdentitySource {
  tag: string;
  role: string | null;
}

interface RawElement {
  index: number;
  tag: string;
  inputType: string | null;
  text: string;
  /** Visible text content, independent of the accessible name. */
  visibleText: string;
  href: string | null;
  disabled: boolean;
  inViewport: boolean;
  section: RawLandmark | null;
  top: number;
  state: ElementState;
  options?: string[];
  /** Concatenated id/name/label text used to recognize sensitive fields. */
  fieldHint: string;
  /** Text an input actually labels itself with (for hidden-view identity). */
  labelText: string;
  /** Not rendered in the default state. */
  hidden: boolean;
  /** A control that would submit a form if activated. */
  submit: boolean;
  /** Explicit ARIA role attribute, when the author set one. */
  explicitRole: string | null;
  /** Present when the control sits inside a form element. */
  inForm: boolean;
  /** Normalized `aria-haspopup` when the author set one. */
  ariaHasPopup: string | null;
}

interface PageInfo {
  title: string;
  headings: string[];
  headingDetails: HeadingInfo[];
  landmarks: LandmarkInfo[];
  elements: DiscoveredElement[];
  links: Array<{ href: string; name: string }>;
  viewport: { width: number; height: number };
}

/** One isolated parallel worker: its own context, guarded page and guard handle. */
interface ParallelWorker {
  context: BrowserContext;
  page: Page;
  guard: RequestGuardHandle | undefined;
}

/** A live page read, ready to commit in deterministic frontier order. */
type FreshObservation =
  | {
      ok: true;
      resolvedUrl: string;
      info: PageInfo;
      state: StateModel;
      dynamic: boolean;
      settleMs: number;
      /** When the page read finished, before deterministic order commit. */
      observedAtMs: number;
    }
  | { ok: false };

/**
 * Inspect an application starting from `url`, staying on the same origin and
 * within the configured page, depth and time bounds. Never interacts with the
 * page beyond reading it.
 */
export async function discover(
  url: string,
  options: ExplorerOptions = DEFAULT_EXPLORER_OPTIONS,
): Promise<DiscoveryResult> {
  const probeBudget = options.maxProbesPerPage ?? 0;
  if (probeBudget > 0 && options.noSideEffects !== true) {
    options = { ...options, noSideEffects: true };
  }
  const startUrl = new URL(url).toString();
  const origin = new URL(startUrl).origin;
  const deadline = Date.now() + options.timeoutMs;
  options.signal?.throwIfAborted();
  parseRequestAllowlist(options.allowRequests ?? []);
  // Resolve the engine up front (pure, or one loopback probe for `auto`) but
  // launch/attach only on the first cache miss, so a fully cached discovery
  // needs no browser at all.
  const engine = await resolveBrowserEngine({
    engine: options.browserEngine,
    bloodCdpUrl: options.bloodCdpUrl,
    operation: 'discover',
    headed: !options.headless,
    storageState: options.storageState,
    noSideEffects: options.noSideEffects,
    allowRequests: options.allowRequests,
  });
  let browser: Awaited<ReturnType<typeof launchResolvedBrowser>> | null = null;
  let page: Page | null = null;
  let workerPool: Array<ParallelWorker | undefined> = [];
  const abortBrowser = (): void => {
    void browser?.close().catch(() => {});
  };
  options.signal?.addEventListener('abort', abortBrowser, { once: true });

  try {
    // A stored session means authenticated content: such maps are never read
    // from or written to the local cache.
    const cache =
      options.discoveryCache !== undefined && options.storageState === undefined
        ? new DiscoveryCache(options.discoveryCache)
        : null;
    const refreshCache = options.refreshDiscovery === true;
    const refreshUrls = new Set<string>();
    for (const entry of options.refreshUrls ?? []) {
      try {
        refreshUrls.add(stripFragment(entry));
      } catch {
        refreshUrls.add(entry);
      }
    }
    const objectiveText = options.objective?.trim() ?? '';
    const objectiveQueryTerms = objectiveText.length > 0 ? objectiveTerms(objectiveText) : [];
    const cacheStats: DiscoveryCacheDiagnostics | undefined = cache
      ? { hits: 0, misses: 0, writes: 0, stale: 0, invalid: 0, refreshed: 0 }
      : undefined;
    const cacheKeyFor = (pageUrl: string): string =>
      discoveryCacheKey({
        url: pageUrl,
        browserEngine: engine.engine,
        probes: options.maxProbesPerPage ?? 0,
        noSideEffects: options.noSideEffects === true,
        settleMaxMs: options.settleMaxMs ?? DEFAULT_EXPLORER_OPTIONS.settleMaxMs,
        allowRequests: options.allowRequests ?? [],
      });
    let guard: ReturnType<typeof requestGuardFor> | undefined;
    const ensurePage = async (): Promise<Page> => {
      if (browser === null) browser = await launchResolvedBrowser(engine, options.headless);
      if (page === null) {
        const context = await newJourneyContext(browser, {
          viewport: APPLICATION_VIEWPORT,
          storageState: options.storageState,
          // Discovery is read-only and same-origin by contract: a redirect must
          // not carry the crawl to another origin, and the opt-in side-effect
          // guard applies to discovery pages too.
          guard: {
            approvedOrigins: new Set([origin]),
            noSideEffects: options.noSideEffects,
            allowRequests: options.allowRequests,
          },
        });
        guard = requestGuardFor(context);
        page = await context.newPage();
      }
      return page;
    };
    const seen = new Set<string>();
    interface FrontierEntry {
      url: string;
      depth: number;
      parent: string | null;
      /** Objective relevance of the link that queued this page (0 without objective). */
      score: number;
      /** Insertion order: deterministic tie-break for equal scores. */
      order: number;
    }
    let nextOrder = 1;
    let frontierScored = 0;
    const queue: FrontierEntry[] = [{ url: startUrl, depth: 0, parent: null, score: 0, order: 0 }];
    const enqueue = (entry: Omit<FrontierEntry, 'order'>): void => {
      queue.push({ ...entry, order: nextOrder });
      nextOrder += 1;
      linksQueued += 1;
      if (objectiveQueryTerms.length > 0) frontierScored += 1;
    };
    const pages: DiscoveredPage[] = [];
    const fingerprintsByUrl: Record<string, PageFingerprints> = {};
    let pagesSkipped = 0;
    let linksDiscovered = 0;
    let linksQueued = 0;
    let linksFiltered = 0;
    let inaccessibleViews = 0;
    let inaccessibleHidden = 0;
    let probes: DiscoveryDiagnostics['probes'] | undefined;
    const unsupported = new Set<string>();
    const linkScore = (name: string, href: string): number =>
      objectiveQueryTerms.length === 0
        ? 0
        : scoreLinkRelevance(name, href, objectiveQueryTerms).score;

    // -----------------------------------------------------------------------
    // Bounded parallel read-only scheduling
    // -----------------------------------------------------------------------
    const startedAt = Date.now();
    const requestedConcurrency = options.maxConcurrency ?? 1;
    if (
      !Number.isInteger(requestedConcurrency) ||
      requestedConcurrency < 1 ||
      requestedConcurrency > MAX_DISCOVERY_CONCURRENCY
    ) {
      throw new Error(`maxConcurrency must be an integer from 1 to ${MAX_DISCOVERY_CONCURRENCY}.`);
    }
    const requestedPerOrigin = options.perOriginConcurrency ?? requestedConcurrency;
    if (
      !Number.isInteger(requestedPerOrigin) ||
      requestedPerOrigin < 1 ||
      requestedPerOrigin > MAX_DISCOVERY_CONCURRENCY
    ) {
      throw new Error(
        `perOriginConcurrency must be an integer from 1 to ${MAX_DISCOVERY_CONCURRENCY}.`,
      );
    }
    const navigationTimeoutMs =
      options.navigationTimeoutMs ?? DEFAULT_DISCOVERY_NAVIGATION_TIMEOUT_MS;
    if (
      !Number.isInteger(navigationTimeoutMs) ||
      navigationTimeoutMs < 250 ||
      navigationTimeoutMs > 120_000
    ) {
      throw new Error('navigationTimeoutMs must be an integer from 250 to 120000.');
    }
    let concurrency = Math.min(requestedConcurrency, requestedPerOrigin);
    let parallelFallbackReason: ParallelDiscoveryDiagnostics['fallbackReason'];
    if (requestedConcurrency > 1) {
      // Only passive Chromium reads qualify. Probing mutates state, a stored
      // session is authenticated, a headed browser is visible and Blood is a
      // separate engine with different context semantics: all stay sequential.
      if (engine.engine !== 'chromium') {
        concurrency = 1;
        parallelFallbackReason = 'engine';
      } else if ((options.maxProbesPerPage ?? 0) > 0) {
        concurrency = 1;
        parallelFallbackReason = 'state-probing';
      } else if (options.storageState !== undefined) {
        concurrency = 1;
        parallelFallbackReason = 'session-state';
      } else if (options.headless === false) {
        concurrency = 1;
        parallelFallbackReason = 'headed';
      }
    }
    const parallelStats: ParallelDiscoveryDiagnostics | undefined =
      options.maxConcurrency !== undefined
        ? {
            requested: requestedConcurrency,
            concurrency,
            perOriginConcurrency: requestedPerOrigin,
            workersOpened: 0,
            batches: 0,
            maxActive: 0,
            ...(parallelFallbackReason === undefined
              ? {}
              : { fallbackReason: parallelFallbackReason }),
          }
        : undefined;
    const parallelActive = concurrency > 1;

    const markCommitted = (discovered: DiscoveredPage, observedAtMs?: number): void => {
      if (!parallelStats) return;
      const elapsed = observedAtMs ?? Date.now() - startedAt;
      if (parallelStats.firstPageMs === undefined) parallelStats.firstPageMs = elapsed;
      if (discovered.url !== startUrl && parallelStats.firstRelevantMs === undefined) {
        if (objectiveQueryTerms.length === 0) parallelStats.firstRelevantMs = elapsed;
        else if (evaluateObjective([discovered], objectiveText).matchedTerms.length > 0) {
          parallelStats.firstRelevantMs = elapsed;
        }
      }
    };

    /** Highest-scoring queued entry; ties keep insertion order. */
    const takeNextFrontier = (): FrontierEntry | undefined => {
      if (queue.length === 0) return undefined;
      if (objectiveQueryTerms.length === 0) return queue.shift();
      let bestIndex = 0;
      for (let index = 1; index < queue.length; index += 1) {
        if (queue[index]!.score > queue[bestIndex]!.score) bestIndex = index;
      }
      return queue.splice(bestIndex, 1)[0];
    };

    /** Commit one fresh cache hit, applying this run's traversal state again. */
    const commitCachedHit = (cached: DiscoveryCacheHit, next: FrontierEntry): void => {
      if (!cache || !cacheStats) throw new Error('cache hit without a cache');
      seen.add(next.url);
      const unsafeHrefs = new Set(
        cached.page.elements
          .filter((element) => element.href && (element.sensitive || element.nameTruncated))
          .map((element) => element.href as string),
      );
      const originLinks: DiscoveredLinkObservation[] = [];
      for (const link of cached.linkDetails) {
        let href: string;
        try {
          href = stripFragment(link.href);
          if (new URL(href).origin !== origin) continue;
        } catch {
          continue;
        }
        if (isPotentiallyDestructive(link.name) || isPotentiallyDestructiveUrl(href)) continue;
        if (unsafeHrefs.has(link.href) || unsafeHrefs.has(href)) continue;
        originLinks.push({ href, name: link.name });
      }
      const traversalLinks = originLinks.filter((link) => !seen.has(link.href));
      const cachedPage: DiscoveredPage = {
        ...cached.page,
        parentUrl: next.parent,
        depth: next.depth,
        links: [...new Set(traversalLinks.map((link) => link.href))],
      };
      seen.add(cachedPage.url);
      pages.push(cachedPage);
      fingerprintsByUrl[cachedPage.url] = cached.fingerprints;
      cacheStats.hits += 1;
      cacheStats.oldestHitAgeMs =
        cacheStats.oldestHitAgeMs === undefined
          ? cached.ageMs
          : Math.max(cacheStats.oldestHitAgeMs, cached.ageMs);
      cacheStats.newestHitAgeMs =
        cacheStats.newestHitAgeMs === undefined
          ? cached.ageMs
          : Math.min(cacheStats.newestHitAgeMs, cached.ageMs);
      if (
        cacheStats.earliestExpiryAt === undefined ||
        cached.expiresAt < cacheStats.earliestExpiryAt
      ) {
        cacheStats.earliestExpiryAt = cached.expiresAt;
      }
      if (cached.linkStats !== undefined) {
        linksDiscovered += cached.linkStats.discovered;
        linksFiltered +=
          cached.linkStats.filtered + (cached.linkDetails.length - traversalLinks.length);
      } else {
        linksDiscovered += cached.linkDetails.length;
        linksFiltered += cached.linkDetails.length - traversalLinks.length;
      }
      markCommitted(cachedPage);
      if (next.depth < options.maxDepth) {
        const cachedNames = new Map<string, string>();
        for (const link of originLinks) {
          if (!cachedNames.has(link.href)) cachedNames.set(link.href, link.name);
        }
        for (const link of traversalLinks) {
          enqueue({
            url: link.href,
            depth: next.depth + 1,
            parent: cachedPage.url,
            score: linkScore(cachedNames.get(link.href) ?? '', link.href),
          });
        }
      }
    };

    /** Navigate, settle and extract one passive page read on a guarded page. */
    const observeOnPage = async (
      activePage: Page,
      activeGuard: RequestGuardHandle | undefined,
      entry: FrontierEntry,
    ): Promise<FreshObservation> => {
      try {
        const response = await activePage.goto(entry.url, {
          waitUntil: 'domcontentloaded',
          timeout: Math.max(1_000, Math.min(navigationTimeoutMs, deadline - Date.now())),
        });
        activeGuard?.throwIfBlocked();
        if (response && !response.ok()) return { ok: false };
        await activePage.waitForLoadState('networkidle', { timeout: 3_000 }).catch(() => {});
        activeGuard?.throwIfBlocked();
        const settleBudget = Math.min(
          options.settleMaxMs ?? DEFAULT_EXPLORER_OPTIONS.settleMaxMs ?? 0,
          Math.max(0, deadline - Date.now() - 1_000),
        );
        const { dynamic, settleMs } = await settlePage(activePage, settleBudget);
        activeGuard?.throwIfBlocked();
        const resolvedUrl = stripFragment(activePage.url());
        const info = await extractPage(activePage, deadline);
        activeGuard?.throwIfBlocked();
        const state = await extractStateModel(activePage, resolvedUrl, info.elements);
        activeGuard?.throwIfBlocked();
        return {
          ok: true,
          resolvedUrl,
          info,
          state,
          dynamic,
          settleMs,
          observedAtMs: Math.round(Date.now() - startedAt),
        };
      } catch {
        // A guard block or cancellation is never isolated as a page failure.
        activeGuard?.throwIfBlocked();
        options.signal?.throwIfAborted();
        return { ok: false };
      }
    };

    /** Commit one live read in deterministic frontier order (same rules as sequential). */
    const commitObservation = (observation: FreshObservation, next: FrontierEntry): void => {
      seen.add(next.url);
      if (!observation.ok) {
        pagesSkipped += 1;
        return;
      }
      const { resolvedUrl, info, state, dynamic, settleMs } = observation;
      // A redirect may have normalised the URL: do not crawl the same resolved
      // page twice under two spellings.
      seen.add(resolvedUrl);
      if (pages.some((candidate) => candidate.url === resolvedUrl)) {
        pagesSkipped += 1;
        return;
      }
      for (const view of state.views) {
        if (view.active || view.control) continue;
        inaccessibleViews += 1;
        unsupported.add(`view "${view.name}" is inactive and no control was found`);
      }
      for (const element of info.elements) {
        if (!element.hidden || element.view || element.requires) continue;
        inaccessibleHidden += 1;
        unsupported.add(`"${element.role} ${element.name}" is hidden with no known prerequisite`);
      }
      for (const transition of state.transitions) {
        const control = info.elements.find(
          (element) =>
            element.role === transition.control.role && element.name === transition.control.name,
        );
        if (control && !control.targetable) {
          unsupported.add(
            `control "${transition.control.name}" (${transition.control.role}) cannot be resolved as a target`,
          );
        }
      }
      for (const opener of state.popupControls) {
        const revealed = info.elements.some(
          (element) =>
            element.requires?.role === opener.role && element.requires.name === opener.name,
        );
        if (!revealed) {
          unsupported.add(
            `menu opener "${opener.name}" has no observed items; injected options need bounded state probing`,
          );
        }
      }
      const unsafeHrefs = new Set(
        info.elements
          .filter((element) => element.href && (element.sensitive || element.nameTruncated))
          .map((element) => element.href as string),
      );
      linksDiscovered += info.links.length;
      const originLinks: DiscoveredLinkObservation[] = [];
      for (const link of info.links) {
        if (isPotentiallyDestructive(link.name) || isPotentiallyDestructiveUrl(link.href)) continue;
        if (unsafeHrefs.has(link.href)) continue;
        let href: string;
        try {
          href = stripFragment(link.href);
          if (new URL(href).origin !== origin) continue;
        } catch {
          continue;
        }
        originLinks.push({ href, name: link.name });
      }
      const links = originLinks.map((link) => link.href).filter((href) => !seen.has(href));
      linksFiltered += info.links.length - links.length;
      const linkNames = new Map<string, string>();
      for (const link of originLinks) {
        if (!linkNames.has(link.href)) linkNames.set(link.href, link.name);
      }
      const discoveredPage: DiscoveredPage = {
        url: resolvedUrl,
        parentUrl: next.parent,
        depth: next.depth,
        title: info.title,
        headings: info.headings,
        headingDetails: info.headingDetails,
        landmarks: info.landmarks,
        elements: info.elements,
        links: [...new Set(links)],
        sections: state.sections,
        views: state.views,
        transitions: state.transitions,
        featureGroups: state.featureGroups,
        dynamic,
        settleMs,
        viewport: info.viewport,
      };
      pages.push(discoveredPage);
      const canonicalPage: DiscoveredPage = {
        ...discoveredPage,
        parentUrl: null,
        depth: 0,
        links: [...new Set(originLinks.map((link) => link.href))],
      };
      fingerprintsByUrl[discoveredPage.url] = fingerprintPage(canonicalPage);
      if (cache && cacheStats) {
        cache.put(
          resolvedUrl,
          cacheKeyFor(resolvedUrl),
          canonicalPage,
          { discovered: info.links.length, filtered: info.links.length - originLinks.length },
          originLinks,
        );
        cacheStats.writes += 1;
      }
      markCommitted(discoveredPage, observation.observedAtMs);
      if (next.depth < options.maxDepth) {
        for (const link of links) {
          enqueue({
            url: link,
            depth: next.depth + 1,
            parent: resolvedUrl,
            score: linkScore(linkNames.get(link) ?? '', link),
          });
        }
      }
    };

    if (!parallelActive) {
      while (queue.length > 0 && pages.length < options.maxPages && Date.now() < deadline) {
        options.signal?.throwIfAborted();
        if (parallelStats) {
          parallelStats.batches += 1;
          parallelStats.maxActive = Math.max(parallelStats.maxActive, 1);
        }
        // Without an objective this is a plain FIFO queue. With one, pick the
        // highest-scoring link (ties keep insertion order) so relevant pages are
        // reached within the same page, depth and time bounds.
        let next: FrontierEntry | undefined;
        if (objectiveQueryTerms.length === 0) {
          next = queue.shift();
        } else {
          let bestIndex = 0;
          for (let index = 1; index < queue.length; index += 1) {
            const candidate = queue[index]!;
            const best = queue[bestIndex]!;
            if (candidate.score > best.score) bestIndex = index;
          }
          [next] = queue.splice(bestIndex, 1);
        }
        if (!next || seen.has(next.url)) continue;
        seen.add(next.url);

        if (cache && cacheStats) {
          const requestedUrl = stripFragment(next.url);
          const cacheKey = cacheKeyFor(requestedUrl);
          const forcedRefresh = refreshCache || refreshUrls.has(requestedUrl);
          let cached: DiscoveryCacheHit | null = null;
          if (forcedRefresh) {
            cacheStats.refreshed += 1;
          } else {
            const lookup = cache.lookup(requestedUrl, cacheKey);
            if (lookup.hit) {
              cached = lookup.hit;
            } else if (lookup.reason === 'stale') {
              cacheStats.stale += 1;
            } else if (lookup.reason === 'invalid') {
              cacheStats.invalid += 1;
            }
          }
          if (cached && cached.page.url === requestedUrl) {
            try {
              // The cache is local state, not proof of safety: re-apply the
              // same-origin, destructive-link and unsafe-element filters to
              // the complete label-bearing observation before following it.
              const unsafeHrefs = new Set(
                cached.page.elements
                  .filter((element) => element.href && (element.sensitive || element.nameTruncated))
                  .map((element) => element.href as string),
              );
              const originLinks: DiscoveredLinkObservation[] = [];
              for (const link of cached.linkDetails) {
                let href: string;
                try {
                  href = stripFragment(link.href);
                  if (new URL(href).origin !== origin) continue;
                } catch {
                  continue;
                }
                if (isPotentiallyDestructive(link.name) || isPotentiallyDestructiveUrl(href)) {
                  continue;
                }
                if (unsafeHrefs.has(link.href) || unsafeHrefs.has(href)) continue;
                originLinks.push({ href, name: link.name });
              }
              // Apply this run's traversal state only now, never in the cache.
              const traversalLinks = originLinks.filter((link) => !seen.has(link.href));
              const cachedPage: DiscoveredPage = {
                ...cached.page,
                parentUrl: next.parent,
                depth: next.depth,
                links: [...new Set(traversalLinks.map((link) => link.href))],
              };
              seen.add(cachedPage.url);
              pages.push(cachedPage);
              markCommitted(cachedPage);
              fingerprintsByUrl[cachedPage.url] = cached.fingerprints;
              cacheStats.hits += 1;
              cacheStats.oldestHitAgeMs =
                cacheStats.oldestHitAgeMs === undefined
                  ? cached.ageMs
                  : Math.max(cacheStats.oldestHitAgeMs, cached.ageMs);
              cacheStats.newestHitAgeMs =
                cacheStats.newestHitAgeMs === undefined
                  ? cached.ageMs
                  : Math.min(cacheStats.newestHitAgeMs, cached.ageMs);
              if (
                cacheStats.earliestExpiryAt === undefined ||
                cached.expiresAt < cacheStats.earliestExpiryAt
              ) {
                cacheStats.earliestExpiryAt = cached.expiresAt;
              }
              if (cached.linkStats !== undefined) {
                linksDiscovered += cached.linkStats.discovered;
                linksFiltered +=
                  cached.linkStats.filtered + (cached.linkDetails.length - traversalLinks.length);
              } else {
                linksDiscovered += cached.linkDetails.length;
                linksFiltered += cached.linkDetails.length - traversalLinks.length;
              }
              if (next.depth < options.maxDepth) {
                const cachedNames = new Map<string, string>();
                for (const link of originLinks) {
                  if (!cachedNames.has(link.href)) cachedNames.set(link.href, link.name);
                }
                for (const link of traversalLinks) {
                  enqueue({
                    url: link.href,
                    depth: next.depth + 1,
                    parent: cachedPage.url,
                    score: linkScore(cachedNames.get(link.href) ?? '', link.href),
                  });
                }
              }
              continue;
            } catch {
              // A corrupt cached entry is a miss, not a discovery failure.
            }
          }
          cacheStats.misses += 1;
        }

        // Launch/attach only now that a page is actually missing from the cache:
        // failures here propagate instead of counting as a skipped page.
        const activePage = await ensurePage();
        try {
          const response = await activePage.goto(next.url, {
            waitUntil: 'domcontentloaded',
            timeout: Math.max(1_000, Math.min(navigationTimeoutMs, deadline - Date.now())),
          });
          guard?.throwIfBlocked();
          if (response && !response.ok()) {
            pagesSkipped += 1;
            continue;
          }
          await activePage.waitForLoadState('networkidle', { timeout: 3_000 }).catch(() => {});
          guard?.throwIfBlocked();

          const settleBudget = Math.min(
            options.settleMaxMs ?? DEFAULT_EXPLORER_OPTIONS.settleMaxMs ?? 0,
            Math.max(0, deadline - Date.now() - 1_000),
          );
          const { dynamic, settleMs } = await settlePage(activePage, settleBudget);
          guard?.throwIfBlocked();

          const resolvedUrl = stripFragment(activePage.url());
          // A redirect may have normalised the URL: do not crawl the same
          // resolved page twice under two spellings.
          seen.add(resolvedUrl);
          if (pages.some((candidate) => candidate.url === resolvedUrl)) {
            pagesSkipped += 1;
            continue;
          }
          const info = await extractPage(activePage, deadline);
          guard?.throwIfBlocked();
          const state = await extractStateModel(activePage, resolvedUrl, info.elements);
          guard?.throwIfBlocked();

          for (const view of state.views) {
            if (view.active || view.control) continue;
            inaccessibleViews += 1;
            unsupported.add(`view "${view.name}" is inactive and no control was found`);
          }
          for (const element of info.elements) {
            if (!element.hidden || element.view || element.requires) continue;
            inaccessibleHidden += 1;
            unsupported.add(
              `"${element.role} ${element.name}" is hidden with no known prerequisite`,
            );
          }
          for (const transition of state.transitions) {
            const control = info.elements.find(
              (element) =>
                element.role === transition.control.role &&
                element.name === transition.control.name,
            );
            if (control && !control.targetable) {
              unsupported.add(
                `control "${transition.control.name}" (${transition.control.role}) cannot be resolved as a target`,
              );
            }
          }

          // A link is only followed when every available signal says it is safe:
          // its full in-page label, its URL, and the resolved element identity.
          // A truncated accessible name cannot be proven safe, so it is skipped.
          const unsafeHrefs = new Set(
            info.elements
              .filter((element) => element.href && (element.sensitive || element.nameTruncated))
              .map((element) => element.href as string),
          );
          linksDiscovered += info.links.length;
          // The complete same-origin observation (with every incoming label and
          // duplicate) is independent of this run's seen set, so it is what the
          // cache stores. Traversal filters are applied to a copy below.
          const originLinks: DiscoveredLinkObservation[] = [];
          for (const link of info.links) {
            if (isPotentiallyDestructive(link.name) || isPotentiallyDestructiveUrl(link.href)) {
              continue;
            }
            if (unsafeHrefs.has(link.href)) continue;
            let href: string;
            try {
              href = stripFragment(link.href);
              if (new URL(href).origin !== origin) continue;
            } catch {
              continue;
            }
            originLinks.push({ href, name: link.name });
          }
          const links = originLinks.map((link) => link.href).filter((href) => !seen.has(href));
          const linksFilteredThisPage = info.links.length - links.length;
          linksFiltered += linksFilteredThisPage;
          // Cold and warm reads rank from the same stored labels.
          const linkNames = new Map<string, string>();
          for (const link of originLinks) {
            if (!linkNames.has(link.href)) linkNames.set(link.href, link.name);
          }

          if (options.maxProbesPerPage && options.maxProbesPerPage > 0) {
            const probing = await probeViews(
              activePage,
              resolvedUrl,
              state,
              options.maxProbesPerPage,
              deadline,
              options.signal,
              info.elements,
            );
            guard?.throwIfBlocked();
            // Probing returns quietly when cancelled; the run as a whole must
            // still reject instead of handing back a partial map.
            options.signal?.throwIfAborted();
            probes ??= { attempted: 0, observed: 0, restored: 0, failedRestore: 0 };
            probes.attempted += probing.attempted;
            probes.observed += probing.observed;
            probes.restored += probing.restored;
            probes.failedRestore += probing.failedRestore;
            // Navigation revealed only by safe interaction joins the normal
            // same-origin queue. Links pass the same label and URL filters.
            const discovered = [
              ...probing.revealedLinks.map((link) => ({
                href: stripFragment(link.href),
                name: link.name,
              })),
              ...(probing.revealedRoute
                ? [{ href: stripFragment(probing.revealedRoute), name: '' }]
                : []),
            ];
            for (const extra of discovered) {
              if (new URL(extra.href).origin !== origin) continue;
              if (isPotentiallyDestructive(extra.name) || isPotentiallyDestructiveUrl(extra.href))
                continue;
              if (seen.has(extra.href) || links.includes(extra.href)) continue;
              links.push(extra.href);
              originLinks.push({ href: extra.href, name: extra.name });
              if (!linkNames.has(extra.href)) linkNames.set(extra.href, extra.name);
            }
          }

          for (const opener of state.popupControls) {
            const revealed = info.elements.some(
              (element) =>
                element.requires?.role === opener.role && element.requires.name === opener.name,
            );
            if (!revealed) {
              unsupported.add(
                `menu opener "${opener.name}" has no observed items; injected options need bounded state probing`,
              );
            }
          }

          const discoveredPage: DiscoveredPage = {
            url: resolvedUrl,
            parentUrl: next.parent,
            depth: next.depth,
            title: info.title,
            headings: info.headings,
            headingDetails: info.headingDetails,
            landmarks: info.landmarks,
            elements: info.elements,
            links: [...new Set(links)],
            sections: state.sections,
            views: state.views,
            transitions: state.transitions,
            featureGroups: state.featureGroups,
            dynamic,
            settleMs,
            viewport: info.viewport,
          };
          pages.push(discoveredPage);
          markCommitted(discoveredPage);
          // Fingerprints and the cached page use the traversal-independent
          // observation (complete safe links), not the seen-pruned returned map.
          const canonicalPage: DiscoveredPage = {
            ...discoveredPage,
            parentUrl: null,
            depth: 0,
            links: [...new Set(originLinks.map((link) => link.href))],
          };
          fingerprintsByUrl[discoveredPage.url] = fingerprintPage(canonicalPage);
          if (cache && cacheStats) {
            cache.put(
              resolvedUrl,
              cacheKeyFor(resolvedUrl),
              canonicalPage,
              {
                discovered: info.links.length,
                filtered: info.links.length - originLinks.length,
              },
              originLinks,
            );
            cacheStats.writes += 1;
          }

          if (next.depth < options.maxDepth) {
            for (const link of links) {
              enqueue({
                url: link,
                depth: next.depth + 1,
                parent: resolvedUrl,
                score: linkScore(linkNames.get(link) ?? '', link),
              });
            }
          }
        } catch {
          // A guard block or cancellation is not a page failure: it must
          // propagate instead of returning a partial map that planning would
          // happily use.
          guard?.throwIfBlocked();
          options.signal?.throwIfAborted();
          pagesSkipped += 1;
        }
      }
    } else {
      // Parallel batch scheduler: select up to `concurrency` frontier entries
      // in deterministic priority order, load them in isolated contexts, then
      // commit results in selection order. Cache hits resolve synchronously so
      // a warm run never starts a browser and keeps exact sequential priority.
      const claimed = new Set<string>();
      interface BatchItem {
        entry: FrontierEntry;
        cached: DiscoveryCacheHit | null;
      }
      const closeWorkers = async (): Promise<void> => {
        const workers = workerPool.splice(0);
        for (const worker of workers) {
          await worker?.context.close().catch(() => {});
        }
      };
      const openWorker = async (slot: number): Promise<ParallelWorker> => {
        const existing = workerPool[slot];
        if (existing) return existing;
        if (browser === null) browser = await launchResolvedBrowser(engine, options.headless);
        const context = await newJourneyContext(browser, {
          viewport: APPLICATION_VIEWPORT,
          // Same same-origin containment and optional side-effect guard as the
          // sequential context; isolation is per worker so state never mixes.
          guard: {
            approvedOrigins: new Set([origin]),
            noSideEffects: options.noSideEffects,
            allowRequests: options.allowRequests,
          },
        });
        const workerGuard = requestGuardFor(context);
        try {
          const workerPage = await context.newPage();
          const created: ParallelWorker = { context, page: workerPage, guard: workerGuard };
          workerPool[slot] = created;
          if (parallelStats) parallelStats.workersOpened += 1;
          return created;
        } catch (error) {
          await context.close().catch(() => {});
          throw error;
        }
      };

      while (queue.length > 0 && pages.length < options.maxPages && Date.now() < deadline) {
        options.signal?.throwIfAborted();
        const batch: BatchItem[] = [];
        while (
          batch.length < concurrency &&
          queue.length > 0 &&
          pages.length + batch.length < options.maxPages
        ) {
          if (Date.now() >= deadline) break;
          const next = takeNextFrontier();
          if (!next) break;
          if (seen.has(next.url) || claimed.has(next.url)) continue;
          let cached: DiscoveryCacheHit | null = null;
          if (cache && cacheStats) {
            const requestedUrl = stripFragment(next.url);
            const cacheKey = cacheKeyFor(requestedUrl);
            const forcedRefresh = refreshCache || refreshUrls.has(requestedUrl);
            if (forcedRefresh) {
              cacheStats.refreshed += 1;
            } else {
              const lookup = cache.lookup(requestedUrl, cacheKey);
              if (lookup.hit) {
                cached = lookup.hit;
              } else if (lookup.reason === 'stale') {
                cacheStats.stale += 1;
              } else if (lookup.reason === 'invalid') {
                cacheStats.invalid += 1;
              }
            }
            if (cached && cached.page.url !== requestedUrl) cached = null;
            if (cached === null) cacheStats.misses += 1;
          }
          claimed.add(next.url);
          batch.push({ entry: next, cached });
        }
        if (batch.length === 0) continue;

        // Only entries that need a live read can open workers; hits keep their
        // batch position so ordering stays deterministic and a fully warm
        // batch never starts a browser.
        const liveItems = batch.filter((item) => item.cached === null);
        let liveObservations: FreshObservation[] = [];
        if (liveItems.length > 0) {
          if (concurrency > 1) {
            try {
              liveObservations = await Promise.all(
                liveItems.map(async (item, slot) => {
                  const worker = await openWorker(slot);
                  return observeOnPage(worker.page, worker.guard, item.entry);
                }),
              );
            } catch {
              // Safety and cancellation errors propagate. Any other worker
              // startup failure falls back to the sequential scheduler for the
              // same entries; nothing is lost or counted twice.
              options.signal?.throwIfAborted();
              for (const worker of workerPool) worker?.guard?.throwIfBlocked();
              await closeWorkers();
              for (const item of batch) claimed.delete(item.entry.url);
              if (cacheStats) cacheStats.misses -= liveItems.length;
              concurrency = 1;
              parallelFallbackReason = 'worker-startup';
              if (parallelStats) {
                parallelStats.concurrency = 1;
                parallelStats.fallbackReason = parallelFallbackReason;
              }
              queue.unshift(...batch.map((item) => item.entry));
              continue;
            }
          } else {
            // Per-origin cap of 1 (or startup fallback): one entry at a time on
            // the shared sequential page. No probes run in this path because a
            // probe request starts with concurrency 1.
            const activePage = await ensurePage();
            liveObservations = [await observeOnPage(activePage, guard, liveItems[0]!.entry)];
          }
        }
        if (parallelStats) {
          parallelStats.batches += 1;
          parallelStats.maxActive = Math.max(
            parallelStats.maxActive,
            concurrency > 1 ? liveItems.length : liveItems.length > 0 ? 1 : 0,
          );
        }
        let liveIndex = 0;
        for (const item of batch) {
          claimed.delete(item.entry.url);
          if (item.cached !== null) {
            try {
              commitCachedHit(item.cached, item.entry);
            } catch {
              // A corrupt cached entry is a miss, not a discovery failure.
              commitObservation({ ok: false }, item.entry);
            }
          } else {
            commitObservation(liveObservations[liveIndex]!, item.entry);
            liveIndex += 1;
          }
        }
        options.signal?.throwIfAborted();
      }
    }

    const stopReason: DiscoveryDiagnostics['stopReason'] = options.signal?.aborted
      ? 'cancelled'
      : pages.length >= options.maxPages && queue.length > 0
        ? 'page-limit'
        : queue.length > 0 && Date.now() >= deadline
          ? 'timeout'
          : 'queue-empty';
    const duplicateContent = duplicateContentGroups(pages, fingerprintsByUrl);
    const objectiveReport =
      objectiveText.length > 0 ? evaluateObjective(pages, objectiveText) : undefined;
    return {
      startUrl,
      pages,
      engine,
      diagnostics: {
        elapsedMs: Date.now() - (deadline - options.timeoutMs),
        pagesVisited: pages.length,
        pagesSkipped,
        linksDiscovered,
        linksQueued,
        linksFiltered,
        stopReason,
        ...(probes ? { probes } : {}),
        inaccessible: {
          viewsWithoutControl: inaccessibleViews,
          hiddenElementsWithoutPrerequisite: inaccessibleHidden,
        },
        unsupportedInteractions: [...unsupported].slice(0, 40),
        ...(cacheStats && cache ? { cache: { ...cacheStats, ttlMs: cache.ttlMs } } : {}),
        ...(Object.keys(fingerprintsByUrl).length > 0 ? { fingerprints: fingerprintsByUrl } : {}),
        ...(duplicateContent.length > 0 ? { duplicateContent } : {}),
        ...(objectiveReport ? { objective: { ...objectiveReport, frontierScored } } : {}),
        ...(parallelStats ? { parallel: { ...parallelStats } } : {}),
      },
    };
  } finally {
    options.signal?.removeEventListener('abort', abortBrowser);
    for (const worker of workerPool) {
      await worker?.context.close().catch(() => {});
    }
    workerPool = [];
    if (browser !== null) await browser.close();
  }
}

/**
 * Give a page a bounded chance to finish rendering client-side content.
 * Resolves after `quietMs` without DOM mutations, or after the budget. The
 * returned mutation flag and elapsed time let the Director pace a demo for an
 * application whose content really arrives late.
 */
async function settlePage(
  page: Page,
  budgetMs: number,
): Promise<{ dynamic: boolean; settleMs: number }> {
  if (budgetMs < 100) return { dynamic: false, settleMs: 0 };
  const started = Date.now();
  const mutations = await page.evaluate(
    ({ cap, quiet }) =>
      new Promise<number>((resolve) => {
        let settled = false;
        let count = 0;
        let quietTimer: ReturnType<typeof setTimeout> | undefined;
        // Assigned once, but `finish` closes over them before assignment.
        // eslint-disable-next-line prefer-const
        let capTimer: ReturnType<typeof setTimeout> | undefined;
        // eslint-disable-next-line prefer-const
        let observer: MutationObserver | undefined;
        let sawMutation = false;
        // A page that shows a loading indicator is expected to change; give it
        // the whole bounded window instead of trusting the first quiet moment.
        const looksLoading = (): boolean =>
          document.querySelector('[aria-busy="true"]') !== null ||
          /(^|\W)(loading|please wait)(\W|$)/i.test(
            (document.body?.innerText ?? '').slice(0, 3_000),
          );
        const finish = () => {
          if (settled) return;
          settled = true;
          observer?.disconnect();
          clearTimeout(capTimer);
          resolve(count);
        };
        const scheduleQuiet = () => {
          clearTimeout(quietTimer);
          quietTimer = setTimeout(finish, sawMutation || !looksLoading() ? quiet : cap);
        };
        observer = new MutationObserver(() => {
          count += 1;
          sawMutation = true;
          scheduleQuiet();
        });
        observer.observe(document.documentElement, {
          subtree: true,
          childList: true,
          attributes: true,
          characterData: true,
        });
        scheduleQuiet();
        capTimer = setTimeout(finish, cap);
      }),
    { cap: budgetMs, quiet: 250 },
  );
  return { dynamic: mutations > 0, settleMs: Date.now() - started };
}

async function extractPage(page: Page, deadline: number): Promise<PageInfo> {
  const raw = await page.evaluate(
    ({ selector, probe, cap }) => {
      const clean = (value: string | null | undefined): string =>
        (value ?? '').replace(/\s+/g, ' ').trim();

      const landmarkFacts = (
        el: Element,
        headingSelector: string,
        withLegend: boolean,
      ): RawLandmark => ({
        tag: el.tagName.toLowerCase(),
        role: el.getAttribute('role'),
        ariaLabel: clean(el.getAttribute('aria-label')),
        heading: clean(el.querySelector(headingSelector)?.textContent),
        legend: withLegend ? clean(el.querySelector('legend')?.textContent) : '',
      });

      const sectionOf = (el: Element): RawLandmark | null => {
        const landmark = el.closest(
          'header, nav, main, footer, aside, section, form, dialog, [role="dialog"], [role="navigation"], [role="main"], [role="region"], [role="search"]',
        );
        return landmark ? landmarkFacts(landmark, 'h1, h2, h3, h4, h5, h6', true) : null;
      };

      const stateOf = (el: Element): ElementState => {
        const state: ElementState = {};
        const attr = (name: string) => clean(el.getAttribute(name));
        if (attr('aria-selected')) state.selected = attr('aria-selected') === 'true';
        if (attr('aria-expanded')) state.expanded = attr('aria-expanded') === 'true';
        if (attr('aria-pressed')) state.pressed = attr('aria-pressed') === 'true';
        if (attr('aria-checked')) state.checked = attr('aria-checked') === 'true';
        if (attr('aria-disabled') === 'true') state.disabled = true;
        if (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')) {
          state.checked = el.checked;
        }
        if (el instanceof HTMLOptionElement && el.selected) state.selected = true;
        if (el instanceof HTMLSelectElement) state.value = el.value;
        return state;
      };

      const fieldHint = (el: Element): string =>
        [
          el.getAttribute('id'),
          el.getAttribute('name'),
          el.getAttribute('aria-label'),
          el.getAttribute('placeholder'),
          el.getAttribute('autocomplete'),
        ]
          .filter(Boolean)
          .join(' ');

      const elements = Array.from(document.querySelectorAll(selector)).slice(0, cap);
      const viewport = { width: window.innerWidth, height: window.innerHeight };
      const rawElements = elements.map((el, index) => {
        el.setAttribute(probe, String(index));
        const rect = el.getBoundingClientRect();
        const input = el instanceof HTMLInputElement ? el : null;
        const button = el instanceof HTMLButtonElement ? el : null;
        const select = el instanceof HTMLSelectElement ? el : null;
        const inForm = el.closest('form') !== null;
        return {
          index,
          tag: el.tagName.toLowerCase(),
          inputType: input ? input.type : null,
          text:
            clean(el.getAttribute('aria-label')) ||
            clean(el.textContent) ||
            clean(input?.placeholder),
          visibleText: clean(el.textContent),
          href: el instanceof HTMLAnchorElement ? el.href : null,
          disabled:
            (el as HTMLButtonElement).disabled === true ||
            el.getAttribute('aria-disabled') === 'true',
          inViewport: rect.top < viewport.height && rect.bottom > 0,
          section: sectionOf(el),
          top: Math.round(rect.top + window.scrollY),
          state: stateOf(el),
          ...(select
            ? { options: Array.from(select.options).map((option) => option.value || option.text) }
            : {}),
          fieldHint: fieldHint(el),
          hidden: (() => {
            const style = getComputedStyle(el);
            return (
              el.getAttribute('hidden') !== null ||
              style.display === 'none' ||
              style.visibility === 'hidden' ||
              el.getClientRects().length === 0
            );
          })(),
          labelText: clean(
            (el as HTMLInputElement).labels?.[0]?.textContent ??
              el.getAttribute('aria-label') ??
              (el.getAttribute('aria-labelledby') ?? '')
                .split(/\s+/)
                .map((id) => document.getElementById(id)?.textContent ?? '')
                .join(' '),
          ),
          submit:
            (inForm && (button?.type === 'submit' || input?.type === 'submit')) ||
            input?.type === 'submit' ||
            input?.type === 'image',
          explicitRole: clean(el.getAttribute('role')) || null,
          inForm,
          ariaHasPopup: clean(el.getAttribute('aria-haspopup')) || null,
        };
      });

      const headingDetails = Array.from(document.querySelectorAll('h1, h2, h3, h4, h5, h6'))
        .map((el) => ({
          text: clean(el.textContent),
          level: Number(el.tagName.slice(1)),
          top: Math.round(el.getBoundingClientRect().top + window.scrollY),
          override: Boolean(
            el.getAttribute('aria-label') ||
            el.getAttribute('aria-labelledby') ||
            el.querySelector('[aria-label], img[alt], svg title'),
          ),
        }))
        .filter((heading) => heading.text.length > 0)
        .slice(0, 60);

      const landmarks = Array.from(
        document.querySelectorAll(
          'header, nav, main, footer, aside, [role="banner"], [role="navigation"], [role="main"], [role="contentinfo"], [role="complementary"], [role="search"], [role="dialog"]',
        ),
      )
        .map((el) => landmarkFacts(el, 'h1, h2, h3', false))
        .slice(0, 20);

      const links = Array.from(document.querySelectorAll('a[href]'))
        .map((anchor) => {
          // Safety uses everything a viewer could read as the link's purpose:
          // its own text plus labels carried by descendants (an icon's alt
          // text is often the only visible label).
          const descendants = Array.from(
            anchor.querySelectorAll('img[alt], svg title, [aria-label]'),
          ).map(
            (child) =>
              child.getAttribute('alt') ??
              child.getAttribute('aria-label') ??
              child.textContent ??
              '',
          );
          return {
            href: (anchor as HTMLAnchorElement).href,
            name: clean(
              [
                anchor.getAttribute('aria-label'),
                anchor.textContent,
                ...descendants,
                anchor.getAttribute('title'),
              ]
                .filter(Boolean)
                .join(' '),
            ),
          };
        })
        .filter((link) => link.href.startsWith('http'));

      return {
        title: document.title,
        headings: headingDetails.map((heading) => heading.text),
        headingDetails,
        landmarks,
        elements: rawElements,
        links,
        viewport,
      };
    },
    { selector: CANDIDATE_SELECTOR, probe: PROBE_ATTRIBUTE, cap: MAX_CANDIDATES },
  );

  const elements: DiscoveredElement[] = [];
  try {
    for (const rawElement of raw.elements) {
      const remainingMs = deadline - Date.now();
      if (remainingMs < 250) {
        // The discovery budget is a real bound, not a hint: stop resolving
        // names and keep the element with an unresolved identity.
        elements.push(toDiscoveredElement(rawElement, null));
        continue;
      }
      const snapshot = await page
        .locator(`[${PROBE_ATTRIBUTE}="${rawElement.index}"]`)
        .ariaSnapshot({ timeout: Math.min(2_000, remainingMs) })
        .catch(() => '');
      let identity = parseAriaSnapshot(snapshot);
      let textTarget = false;
      // A summary is an interactive disclosure, but the accessibility snapshot
      // may expose it as generic. Prefer a role the Actor can resolve; if there
      // is none, the visible text is the only identity - and it is used only
      // when the browser proves it resolves to exactly one element.
      if (
        rawElement.tag === 'summary' &&
        (!identity || identity.role === 'generic' || identity.role === 'none')
      ) {
        const name = identity?.name || rawElement.text;
        if (name) {
          const asButton = await page
            .getByRole('button', { name, exact: true })
            .count()
            .catch(() => 0);
          if (asButton === 1) {
            identity = { role: 'button', name };
          } else {
            const asText = await page
              .getByText(name, { exact: true })
              .count()
              .catch(() => 0);
            textTarget = asText === 1;
          }
        }
      }
      // Hidden controls are often absent from the accessibility tree, so the
      // snapshot is empty or generic. Infer the role the Actor will resolve
      // once a prerequisite reveals the control, including explicit ARIA roles
      // such as menuitem. Never keep a generic identity when that inference
      // uniquely matches.
      if (
        rawElement.explicitRole === 'status' &&
        rawElement.text &&
        (!identity || identity.role !== 'status')
      ) {
        identity = { role: 'status', name: rawElement.text };
      }
      if (rawElement.tag !== 'summary') {
        if (!identity) {
          identity = await inferHiddenIdentity(page, rawElement);
        } else if (rawElement.hidden && GENERIC_IDENTITY_ROLES.has(identity.role)) {
          identity = (await inferHiddenIdentity(page, rawElement)) ?? identity;
        }
      }
      const element = toDiscoveredElement(rawElement, identity);
      if (textTarget) element.targetStrategy = 'text';
      elements.push(element);
    }
  } finally {
    await page
      .evaluate((probe) => {
        for (const el of document.querySelectorAll(`[${probe}]`)) el.removeAttribute(probe);
      }, PROBE_ATTRIBUTE)
      .catch(() => {});
  }

  applyElementTargetability(elements);

  return {
    title: raw.title,
    headings: raw.headings,
    headingDetails: raw.headingDetails,
    landmarks: raw.landmarks.map((landmark) => ({
      role: landmark.role || landmark.tag,
      name: landmarkName(landmark),
    })),
    elements,
    links: raw.links,
    viewport: raw.viewport,
  };
}

interface StateModel {
  sections: DiscoveredSection[];
  views: DiscoveredView[];
  transitions: DiscoveredTransition[];
  featureGroups: DiscoveredFeatureGroup[];
  /** Visible popup/menu openers that may inject options only after activation. */
  popupControls: Array<{ role: string; name: string }>;
}

const GENERIC_IDENTITY_ROLES = new Set(['generic', 'none', 'presentation']);

/** Roles discovery may infer for a hidden control from markup, then verify. */
const PROBE_MENU_HASPOPUP = new Set(['menu', 'listbox', 'tree']);

/** Labels discovery must not activate during bounded state probing. */
function isProbeBlockedLabel(label: string): boolean {
  return (
    isPotentiallyDestructive(label) ||
    /\b(save|sign out|sign-out|signout|log out|logout|share)\b/i.test(label)
  );
}

/**
 * Positive allowlist for bounded state probing. A generic `aria-haspopup`
 * attribute alone is never sufficient.
 */
export function isSafeProbeTarget(element: DiscoveredElement): boolean {
  if (element.sensitive || element.disabled || element.href) return false;
  if (element.submit || element.inForm) return false;
  if (element.role === 'link' || element.tag === 'a') return false;
  if (isProbeBlockedLabel(`${element.name} ${element.text}`)) return false;
  if (element.tag === 'summary') return true;
  if (element.role === 'tab') return true;
  const popup = element.ariaHasPopup?.toLowerCase();
  if (
    (element.tag === 'button' || element.role === 'button') &&
    popup !== undefined &&
    popup !== null &&
    popup !== 'false' &&
    PROBE_MENU_HASPOPUP.has(popup)
  ) {
    return true;
  }
  if (
    (element.tag === 'button' || element.role === 'button') &&
    element.state?.expanded !== undefined
  ) {
    return true;
  }
  return false;
}

const INFERRED_IDENTITY_ROLES = new Set([
  'button',
  'link',
  'tab',
  'menuitem',
  'menuitemcheckbox',
  'menuitemradio',
  'switch',
  'checkbox',
  'radio',
  'combobox',
  'option',
  'treeitem',
  'slider',
  'spinbutton',
  'searchbox',
  'textbox',
]);

/**
 * Uniqueness mirrors how the Actor resolves a target: Playwright matches
 * role names by case-insensitive substring unless `exact` is set. An element
 * is targetable only when no other element of the same role has a name that
 * contains its name - "Save" is ambiguous next to "Save draft", while
 * "Save draft" itself is not.
 */
function applyElementTargetability(elements: DiscoveredElement[]): void {
  const forcedUntargetable = new Set(
    elements
      .filter((element) => !element.targetable && element.hidden && !element.requires)
      .map(elementKey),
  );
  for (const element of elements) {
    if (element.name.length === 0) {
      element.unique = false;
      continue;
    }
    const needle = element.name.toLowerCase();
    const matches = elements.filter(
      (other) =>
        other.role === element.role &&
        other.name.length > 0 &&
        other.name.toLowerCase().includes(needle),
    );
    element.unique = matches.length === 1;
  }
  for (const element of elements) {
    element.targetable =
      element.unique &&
      !element.disabled &&
      !element.nameTruncated &&
      !GENERIC_IDENTITY_ROLES.has(element.role);
    // A native summary is a real disclosure control whose computed role is
    // generic. Text targeting was already verified as unique against the live
    // page, so it can be planned even though its role identity is not unique.
    if (
      !element.targetable &&
      element.tag === 'summary' &&
      element.targetStrategy === 'text' &&
      !element.disabled &&
      !element.nameTruncated &&
      element.name.length > 0
    ) {
      element.targetable = true;
    }
    if (forcedUntargetable.has(elementKey(element))) {
      element.targetable = false;
    }
    if (element.hidden && !element.requires) element.targetable = false;
  }
}

/**
 * Elements inside a hidden view are absent from the accessibility tree, so
 * their aria snapshot is empty or generic. Identity is inferred from an
 * explicit ARIA role or the control's own semantics (tag, input type, label
 * text) and accepted only when the browser resolves exactly one element with
 * that role and name - the same resolution the Actor performs once the view
 * is visible.
 */
async function inferHiddenIdentity(
  page: Page,
  raw: RawElement,
): Promise<{ role: string; name: string } | null> {
  const role = ((): string | null => {
    if (raw.explicitRole && INFERRED_IDENTITY_ROLES.has(raw.explicitRole)) {
      return raw.explicitRole;
    }
    if (raw.tag === 'button') return 'button';
    if (raw.tag === 'a') return 'link';
    if (raw.tag === 'select') return 'combobox';
    if (raw.tag === 'textarea') return 'textbox';
    if (raw.tag === 'input') {
      switch (raw.inputType) {
        case 'checkbox':
          return 'checkbox';
        case 'radio':
          return 'radio';
        case 'submit':
        case 'button':
          return 'button';
        case 'search':
          return 'searchbox';
        case 'number':
          return 'spinbutton';
        default:
          return 'textbox';
      }
    }
    return null;
  })();
  const name = raw.labelText || raw.text;
  if (!role || !name) return null;
  const matches = await page
    .getByRole(role as Parameters<Page['getByRole']>[0], { name, exact: true, includeHidden: true })
    .count()
    .catch(() => 0);
  return matches === 1 ? { role, name } : null;
}

/**
 * Model the page's stateful structure without activating anything: which
 * views exist (tab panels, dialogs, named regions), which controls reveal
 * them, which elements they contain and which controls are prerequisites.
 * All of this is read from the DOM, so hidden views are mapped too.
 */
async function extractStateModel(
  page: Page,
  pageUrl: string,
  elements: DiscoveredElement[],
): Promise<StateModel> {
  const raw = await page.evaluate(
    ({ selector, cap }) => {
      const clean = (value: string | null | undefined): string =>
        (value ?? '').replace(/\s+/g, ' ').trim();
      const isVisible = (el: Element): boolean => {
        if ((el as HTMLElement).hidden) return false;
        const style = getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden') return false;
        return el.getClientRects().length > 0;
      };

      const candidates = Array.from(document.querySelectorAll(selector)).slice(0, cap);
      const candidateIndex = new Map<Element, number>(
        candidates.map((element, index) => [element, index]),
      );

      const landmarkSelector =
        'header, nav, main, footer, aside, section, form, dialog, [role="dialog"], [role="navigation"], [role="main"], [role="region"], [role="search"], [role="complementary"], [role="contentinfo"], [role="banner"]';
      const landmarkElements = Array.from(document.querySelectorAll(landmarkSelector));
      const landmarks = landmarkElements.map((el) => ({
        tag: el.tagName.toLowerCase(),
        role: el.getAttribute('role'),
        ariaLabel: clean(el.getAttribute('aria-label')),
        heading: clean(el.querySelector('h1, h2, h3, h4, h5, h6')?.textContent),
        legend: clean(el.querySelector('legend')?.textContent),
        headings: Array.from(el.querySelectorAll('h1, h2, h3, h4, h5, h6'))
          .map((heading) => clean(heading.textContent))
          .filter((text) => text.length > 0)
          .slice(0, 20),
        elementIndexes: candidates
          .map((candidate, index) => (el.contains(candidate) ? index : -1))
          .filter((index) => index >= 0),
      }));

      // Every container that can hold an alternative view or collapsed
      // content. Menus, trees and listboxes are popups with the same shape.
      const controllers = Array.from(
        document.querySelectorAll('[aria-controls], [aria-expanded], summary'),
      );
      const controlledIds = (element: Element): string[] =>
        (element.getAttribute('aria-controls') ?? '').split(/\s+/).filter(Boolean);
      const viewElements = Array.from(
        document.querySelectorAll(
          '[role="tabpanel"], [role="dialog"], [role="alertdialog"], [role="menu"], [role="tree"], [role="listbox"], details, dialog',
        ),
      );
      // Any other element a control declares is a disclosure region, so
      // collapsed content is modeled explicitly instead of only inferred.
      for (const controller of controllers) {
        for (const id of controlledIds(controller)) {
          const target = document.getElementById(id);
          if (target && !viewElements.includes(target) && viewElements.length < 40) {
            viewElements.push(target);
          }
        }
      }
      const kindOf = (
        element: Element,
      ): 'tabpanel' | 'dialog' | 'menu' | 'disclosure' | 'region' => {
        const role = element.getAttribute('role');
        // A native dialog has no role attribute but is still a modal surface.
        if (role === 'dialog' || role === 'alertdialog' || element.tagName === 'DIALOG') {
          return 'dialog';
        }
        if (role === 'menu' || element.tagName === 'MENU') return 'menu';
        if (role === 'tabpanel') return 'tabpanel';
        if (role === 'tree' || role === 'listbox') return 'region';
        return 'disclosure';
      };

      /**
       * Prerequisite controls between an element and the document root,
       * outermost first. A control is never its own prerequisite: the summary
       * of a details element sits inside it and would otherwise form a cycle.
       */
      const ancestorChain = (element: Element): number[] => {
        const chain: number[] = [];
        let ancestor = element.parentElement;
        while (ancestor) {
          if (ancestor.tagName === 'DETAILS' && !(ancestor as HTMLDetailsElement).open) {
            const summary = ancestor.querySelector(':scope > summary');
            const index = summary && summary !== element ? candidateIndex.get(summary) : undefined;
            if (index !== undefined) chain.unshift(index);
          }
          for (const controller of controllers) {
            if (controller === element) continue;
            if (controller.getAttribute('aria-expanded') !== 'false') continue;
            const ids = controlledIds(controller);
            if (!ids.some((id) => document.getElementById(id) === ancestor)) continue;
            const index = candidateIndex.get(controller);
            if (index !== undefined && !chain.includes(index)) chain.unshift(index);
          }
          ancestor = ancestor.parentElement;
        }
        return chain;
      };

      /** DOM nesting depth, used to pick the most precise containing view. */
      const domDepth = (element: Element): number => {
        let depth = 0;
        let parent = element.parentElement;
        while (parent) {
          depth += 1;
          parent = parent.parentElement;
        }
        return depth;
      };

      const views = viewElements.map((panel, index) => {
        const controller =
          panel.tagName === 'DETAILS'
            ? panel.querySelector(':scope > summary')
            : panel.id
              ? controllers.find((candidate) => controlledIds(candidate).includes(panel.id))
              : undefined;
        const heading = panel.querySelector('h1, h2, h3, h4, h5, h6');
        return {
          index,
          name:
            clean(panel.getAttribute('aria-label')) ||
            clean(heading?.textContent) ||
            clean(controller?.textContent) ||
            clean(panel.textContent).slice(0, 60),
          kind: kindOf(panel),
          depth: domDepth(panel),
          controlIndex: controller ? (candidateIndex.get(controller) ?? -1) : -1,
          controlChain: controller ? ancestorChain(controller) : [],
          active:
            panel.tagName === 'DETAILS' ? (panel as HTMLDetailsElement).open : isVisible(panel),
          // The control is not content of the view it opens.
          elementIndexes: candidates
            .map((candidate, elementIndex) =>
              panel.contains(candidate) && candidate !== controller ? elementIndex : -1,
            )
            .filter((elementIndex) => elementIndex >= 0),
        };
      });

      const elementState = candidates.map((element, index) => {
        // The most deeply nested containing view is the most precise one (a
        // dialog inside a collapsed section). Array order is not nesting order:
        // aria-controls targets are appended after the DOM-ordered views.
        const view = views
          .filter((candidate) => candidate.elementIndexes.includes(index))
          .sort((a, b) => a.depth - b.depth || a.index - b.index)
          .at(-1);
        const chain: number[] = [];
        const push = (value: number | undefined) => {
          if (value !== undefined && value >= 0 && !chain.includes(value)) chain.push(value);
        };
        // Reaching an inactive view means activating its control first, and
        // that control may itself be behind another disclosure.
        if (view && !view.active) {
          for (const prerequisite of view.controlChain) push(prerequisite);
          push(view.controlIndex);
        }
        for (const prerequisite of ancestorChain(element)) push(prerequisite);
        return { viewIndex: view ? view.index : -1, chain };
      });

      const popupControlIndexes = candidates
        .map((element, index) => {
          if (!isVisible(element)) return -1;
          const tag = element.tagName.toLowerCase();
          if (tag === 'a') return -1;
          if (element.closest('form')) return -1;
          const button = element instanceof HTMLButtonElement ? element : null;
          const input = element instanceof HTMLInputElement ? element : null;
          if (button?.type === 'submit' || input?.type === 'submit') return -1;
          const popup = clean(element.getAttribute('aria-haspopup'))?.toLowerCase() ?? '';
          const role = clean(element.getAttribute('role'));
          if (tag === 'summary' || role === 'tab') return index;
          if (
            tag === 'button' &&
            popup.length > 0 &&
            popup !== 'false' &&
            (popup === 'menu' || popup === 'listbox' || popup === 'tree')
          ) {
            return index;
          }
          const controls = clean(element.getAttribute('aria-controls'));
          if (tag === 'button' && controls && element.getAttribute('aria-expanded') !== null) {
            return index;
          }
          return -1;
        })
        .filter((index) => index >= 0);

      return { landmarks, views, elementState, popupControlIndexes };
    },
    { selector: CANDIDATE_SELECTOR, cap: MAX_CANDIDATES },
  );

  const identityOf = (index: number): { role: string; name: string } | null => {
    const element = elements[index];
    return element ? { role: element.role, name: element.name } : null;
  };
  const chainOf = (indexes: number[]): Array<{ role: string; name: string }> =>
    indexes
      .map(identityOf)
      .filter((identity): identity is { role: string; name: string } => identity !== null);

  const views: DiscoveredView[] = raw.views.map((view) => {
    const control = view.controlIndex >= 0 ? elements[view.controlIndex] : undefined;
    const controlRequires = chainOf(view.controlChain);
    return {
      id: `${pageUrl}#view-${view.index}`,
      name: view.name || `View ${view.index + 1}`,
      kind: view.kind as DiscoveredView['kind'],
      control: control ? { role: control.role, name: control.name } : null,
      ...(controlRequires.length > 0 ? { controlRequires } : {}),
      active: view.active,
      elements: view.elementIndexes
        .map((index) => elements[index])
        .filter((element): element is DiscoveredElement => Boolean(element))
        .map(elementKey),
    };
  });

  const activeView = views.find((view) => view.active);
  const transitions: DiscoveredTransition[] = views
    .filter((view) => !view.active && view.control !== null)
    .map((view) => ({
      control: view.control as { role: string; name: string },
      from: activeView?.id ?? `${pageUrl}#default`,
      to: view.id,
      observed: false,
      revealed: view.elements,
      ...(view.controlRequires ? { controlRequires: view.controlRequires } : {}),
    }));

  raw.elementState.forEach((state, index) => {
    const element = elements[index];
    if (!element) return;
    const view = views[state.viewIndex];
    if (view) element.view = view.id;
    const chain = chainOf(state.chain);
    const nearest = chain[chain.length - 1];
    if (chain.length > 0 && nearest) {
      element.requiresChain = chain;
      element.requires = nearest;
    }
  });

  applyElementTargetability(elements);
  for (const element of elements) {
    if (element.hidden && !element.requires) element.targetable = false;
  }

  const sections: DiscoveredSection[] = raw.landmarks.map((landmark) => ({
    role: landmark.role || landmark.tag,
    name: landmarkName(landmark),
    headings: landmark.headings,
    elements: landmark.elementIndexes
      .map((index) => elements[index])
      .filter((element): element is DiscoveredElement => Boolean(element))
      .map(elementKey),
  }));

  // Feature groups are the semantic units a demonstration can talk about:
  // a landmark section ("main: Workspace") or a view ("Members"). They may
  // overlap, because one control can belong to both.
  const featureGroups: DiscoveredFeatureGroup[] = [
    ...sections
      .filter((section) => section.elements.length > 0)
      .map((section, index) => ({
        id: `${pageUrl}#section-${index}`,
        name: section.name || section.role,
        kind: 'section' as const,
        elements: section.elements,
      })),
    ...views
      .filter((view) => view.elements.length > 0)
      .map((view) => ({
        id: view.id,
        name: view.name,
        kind: 'view' as const,
        elements: view.elements,
      })),
  ];

  const declaredControls = new Set(
    transitions.map((transition) => `${transition.control.role}\u0000${transition.control.name}`),
  );
  const popupControls: Array<{ role: string; name: string }> = [];
  for (const index of raw.popupControlIndexes) {
    const identity = identityOf(index);
    if (!identity || identity.name.length === 0) continue;
    popupControls.push(identity);
    const key = `${identity.role}\u0000${identity.name}`;
    if (declaredControls.has(key)) continue;
    declaredControls.add(key);
    // A menu opener may inject its items only after activation, so passive
    // markup has no view to declare. Record a transition the probe can observe.
    transitions.push({
      control: identity,
      from: activeView?.id ?? `${pageUrl}#default`,
      to: `${pageUrl}#popup-${transitions.length}`,
      observed: false,
      revealed: [],
    });
  }

  return { sections, views, transitions, featureGroups, popupControls };
}

interface ProbeOutcome {
  attempted: number;
  observed: number;
  restored: number;
  failedRestore: number;
  revealedLinks: Array<{ href: string; name: string }>;
  revealedRoute: string | null;
}

/**
 * Bounded, opt-in state probing: activate one safe view control at a time,
 * fingerprint what was visible before and after, and reload to verify the
 * default state is restored. Never clicks links, submits forms or touches
 * sensitive controls; the navigation guard remains installed throughout, and
 * a reload is the only revert that is exact.
 */
async function probeViews(
  page: Page,
  pageUrl: string,
  state: StateModel,
  maxProbes: number,
  deadline: number,
  signal?: AbortSignal,
  elements: DiscoveredElement[] = [],
): Promise<ProbeOutcome> {
  const transitions = state.transitions;
  const outcome: ProbeOutcome = {
    attempted: 0,
    observed: 0,
    restored: 0,
    failedRestore: 0,
    revealedLinks: [],
    revealedRoute: null,
  };
  let probes = 0;
  for (const transition of transitions) {
    // Cancellation is user intent: stop probing and let the caller's signal
    // propagate instead of finishing the remaining controls.
    if (signal?.aborted) return outcome;
    if (probes >= maxProbes || Date.now() >= deadline - 1_000) break;
    if (transition.observed) continue;
    const { role, name } = transition.control;
    if (isPotentiallyDestructive(name)) continue;
    const mapped = elements.find((element) => element.role === role && element.name === name);
    if (!mapped || !isSafeProbeTarget(mapped)) continue;
    const control =
      mapped.targetStrategy === 'text'
        ? page.getByText(name, { exact: true })
        : page.getByRole(role as Parameters<Page['getByRole']>[0], { name, exact: true });
    if ((await control.count().catch(() => 0)) !== 1) continue;
    if (!(await control.isVisible().catch(() => false))) continue;

    const before = await pageFingerprint(page);
    const linksBefore = await visibleLinks(page);
    const urlBefore = page.url();
    outcome.attempted += 1;
    await control.click({ timeout: 3_000 }).catch(() => {});
    await page.waitForTimeout(250);
    const urlAfterClick = page.url();
    if (urlAfterClick !== urlBefore) {
      probes += 1;
      outcome.revealedRoute = urlAfterClick;
      await page.goto(pageUrl, { waitUntil: 'domcontentloaded', timeout: 10_000 }).catch(() => {});
      await page.waitForLoadState('networkidle', { timeout: 2_000 }).catch(() => {});
      const restored = await pageFingerprint(page);
      const isRestored = restored.hash === before.hash;
      if (isRestored) outcome.restored += 1;
      else outcome.failedRestore += 1;
      transition.evidence = {
        before: before.hash,
        after: before.hash,
        changed: false,
        restored: isRestored,
        revealedLinks: [],
        revealedRoute: urlAfterClick,
      };
      continue;
    }
    await observeOpenedControls(page, deadline, mapped, transition, state, elements);
    const after = await pageFingerprint(page);
    const linksAfter = await visibleLinks(page);
    const urlAfter = page.url();
    probes += 1;

    const changed = before.hash !== after.hash;
    if (changed) {
      transition.observed = true;
      outcome.observed += 1;
    }
    const knownHrefs = new Set(linksBefore.map((link) => link.href));
    const revealedLinks = linksAfter.filter((link) => !knownHrefs.has(link.href));
    const revealedRoute = urlAfter === urlBefore ? null : urlAfter;
    if (revealedRoute) outcome.revealedRoute = revealedRoute;
    outcome.revealedLinks.push(...revealedLinks);

    // Restore the default state, then prove it: the fingerprint after the
    // reload must equal the one before the probe.
    await page.goto(pageUrl, { waitUntil: 'domcontentloaded', timeout: 10_000 }).catch(() => {});
    await page.waitForLoadState('networkidle', { timeout: 2_000 }).catch(() => {});
    const restored = await pageFingerprint(page);
    const isRestored = restored.hash === before.hash;
    if (isRestored) outcome.restored += 1;
    else outcome.failedRestore += 1;

    transition.evidence = {
      before: before.hash,
      after: after.hash,
      changed,
      restored: isRestored,
      revealedLinks: revealedLinks.map((link) => link.href),
      revealedRoute,
    };
  }
  return outcome;
}

function replaceModeledKey(state: StateModel, previous: string, next: string): void {
  if (previous === next) return;
  const swap = (keys: string[]) => {
    const index = keys.indexOf(previous);
    if (index >= 0) keys[index] = next;
  };
  for (const section of state.sections) swap(section.elements);
  for (const view of state.views) swap(view.elements);
  for (const group of state.featureGroups) swap(group.elements);
  for (const transition of state.transitions) swap(transition.revealed);
}

function attachRevealedElement(
  state: StateModel,
  opener: DiscoveredElement,
  transition: DiscoveredTransition,
  revealed: DiscoveredElement,
): void {
  const openerIdentity = { role: opener.role, name: opener.name };
  revealed.hidden = true;
  revealed.requires = openerIdentity;
  revealed.requiresChain = [...(opener.requiresChain ?? []), openerIdentity];
  revealed.view = transition.to;
  revealed.inViewport = false;

  let view = state.views.find((candidate) => candidate.id === transition.to);
  if (!view) {
    view = {
      id: transition.to,
      name: opener.name,
      kind: 'menu',
      control: openerIdentity,
      active: false,
      elements: [],
    };
    state.views.push(view);
    state.featureGroups.push({
      id: view.id,
      name: view.name,
      kind: 'view',
      elements: view.elements,
    });
  }
  const key = elementKey(revealed);
  if (!view.elements.includes(key)) view.elements.push(key);
  if (!transition.revealed.includes(key)) transition.revealed.push(key);
  const group = state.featureGroups.find((candidate) => candidate.id === view.id);
  if (group && !group.elements.includes(key)) group.elements.push(key);
}

/**
 * After a safe probe opens a control, map newly visible options and refresh
 * identities that were generic while hidden. Discovery still never activates
 * the revealed items themselves.
 */
async function observeOpenedControls(
  page: Page,
  deadline: number,
  opener: DiscoveredElement,
  transition: DiscoveredTransition,
  state: StateModel,
  elements: DiscoveredElement[],
): Promise<void> {
  if (Date.now() >= deadline - 500) return;
  const opened = await extractPage(page, deadline).catch(() => null);
  if (!opened) return;

  const unmatched = [...elements];
  const takeMatch = (candidate: DiscoveredElement): DiscoveredElement | undefined => {
    const index = unmatched.findIndex((element) => {
      if (element.tag !== candidate.tag) return false;
      if (element.name.length > 0 && candidate.name.length > 0 && element.name === candidate.name) {
        return true;
      }
      if (element.text.length > 0 && candidate.text.length > 0 && element.text === candidate.text) {
        return true;
      }
      return false;
    });
    if (index < 0) return undefined;
    return unmatched.splice(index, 1)[0];
  };

  const popupRootIds = await openedPopupRootIds(page, opener);
  const MENU_ITEM_ROLES = new Set([
    'menuitem',
    'menuitemcheckbox',
    'menuitemradio',
    'option',
    'treeitem',
  ]);

  for (const candidate of opened.elements) {
    if (candidate.hidden) continue;
    if (candidate.role === opener.role && candidate.name === opener.name) {
      takeMatch(candidate);
      continue;
    }
    const existing = takeMatch(candidate);
    if (existing) {
      if (
        GENERIC_IDENTITY_ROLES.has(existing.role) &&
        !GENERIC_IDENTITY_ROLES.has(candidate.role)
      ) {
        const previous = elementKey(existing);
        existing.role = candidate.role;
        existing.name = candidate.name;
        existing.unique = candidate.unique;
        existing.targetable = candidate.targetable;
        replaceModeledKey(state, previous, elementKey(existing));
      }
      continue;
    }
    if (!MENU_ITEM_ROLES.has(candidate.role)) continue;
    if (
      popupRootIds.size > 0 &&
      !(await candidateInsidePopupRoots(page, candidate, popupRootIds))
    ) {
      continue;
    }
    const revealed: DiscoveredElement = { ...candidate };
    attachRevealedElement(state, opener, transition, revealed);
    elements.push(revealed);
  }

  applyElementTargetability(elements);
}

/** Visible menu/dialog roots tied to the opener via aria-controls/owns. */
async function openedPopupRootIds(page: Page, opener: DiscoveredElement): Promise<Set<string>> {
  const ids = await page
    .evaluate(
      ({ role, name }) => {
        const clean = (value: string | null | undefined) =>
          (value ?? '').replace(/\s+/g, ' ').trim();
        const isVisible = (el: Element) => (el as HTMLElement).getClientRects().length > 0;
        const controls = Array.from(
          document.querySelectorAll('button, summary, [role="tab"], [role="button"]'),
        );
        const match = controls.find((el) => {
          const r = clean(el.getAttribute('role')) || el.tagName.toLowerCase();
          const n = clean(
            el.getAttribute('aria-label') || (el as HTMLElement).innerText || el.textContent,
          );
          return r === role && n === name;
        });
        if (!match) return [] as string[];
        const roots = new Set<string>();
        for (const attr of ['aria-controls', 'aria-owns'] as const) {
          const value = clean(match.getAttribute(attr));
          if (!value) continue;
          for (const id of value.split(/\s+/)) {
            const target = document.getElementById(id);
            if (target && isVisible(target)) roots.add(id);
          }
        }
        let sibling = match.nextElementSibling;
        while (sibling) {
          if (sibling.getAttribute('role') === 'menu' || sibling.querySelector('[role="menu"]')) {
            if (sibling.id) roots.add(sibling.id);
            const inner = sibling.querySelector('[id][role="menu"]') as HTMLElement | null;
            if (inner?.id) roots.add(inner.id);
            break;
          }
          sibling = sibling.nextElementSibling;
        }
        return [...roots];
      },
      { role: opener.role, name: opener.name },
    )
    .catch(() => [] as string[]);
  return new Set(ids);
}

async function candidateInsidePopupRoots(
  page: Page,
  candidate: DiscoveredElement,
  rootIds: Set<string>,
): Promise<boolean> {
  return page
    .evaluate(
      ({ name, text, roots }) => {
        const clean = (value: string | null | undefined) =>
          (value ?? '').replace(/\s+/g, ' ').trim();
        for (const id of roots) {
          const root = document.getElementById(id);
          if (!root) continue;
          const nodes = root.querySelectorAll('[role="menuitem"], [role="option"], button');
          for (const node of nodes) {
            const label = clean(node.textContent);
            if (label === name || label === text) return true;
          }
        }
        return false;
      },
      { name: candidate.name, text: candidate.text, roots: [...rootIds] },
    )
    .catch(() => false);
}

interface PageFingerprint {
  hash: string;
  textLength: number;
  visibleControls: number;
  openViews: number;
}

/**
 * A deterministic fingerprint of the visible state: visible text, the number
 * of visible candidate controls and of open views. Comparing two fingerprints
 * says whether a probe changed anything and whether a reload restored it,
 * without storing page content.
 */
async function pageFingerprint(page: Page): Promise<PageFingerprint> {
  return page
    .evaluate((selector) => {
      const isVisible = (element: Element): boolean => {
        if ((element as HTMLElement).hidden) return false;
        const style = getComputedStyle(element);
        if (style.display === 'none' || style.visibility === 'hidden') return false;
        return element.getClientRects().length > 0;
      };
      const text = (document.body?.innerText ?? '').replace(/\s+/g, ' ').trim().slice(0, 50_000);
      const visibleControls = Array.from(document.querySelectorAll(selector)).filter(
        isVisible,
      ).length;
      const openViews = Array.from(
        document.querySelectorAll('[role="tabpanel"], [role="dialog"], [role="menu"], details'),
      ).filter((view) =>
        view.tagName === 'DETAILS' ? (view as HTMLDetailsElement).open : isVisible(view),
      ).length;
      let hash = 2166136261;
      for (let index = 0; index < text.length; index += 1) {
        hash ^= text.charCodeAt(index);
        hash = Math.imul(hash, 16777619);
      }
      for (const value of [visibleControls, openViews]) {
        hash ^= value;
        hash = Math.imul(hash, 16777619);
      }
      return {
        hash: (hash >>> 0).toString(16).padStart(8, '0'),
        textLength: text.length,
        visibleControls,
        openViews,
      };
    }, CANDIDATE_SELECTOR)
    .catch(() => ({ hash: 'unavailable', textLength: 0, visibleControls: 0, openViews: 0 }));
}

/** Visible same-page links, with the label safety needs. */
function visibleLinks(page: Page): Promise<Array<{ href: string; name: string }>> {
  return page
    .evaluate(() =>
      Array.from(document.querySelectorAll('a[href]'))
        .filter((anchor) => (anchor as HTMLElement).getClientRects().length > 0)
        .map((anchor) => ({
          href: (anchor as HTMLAnchorElement).href,
          name: [
            anchor.getAttribute('aria-label'),
            anchor.textContent,
            anchor.getAttribute('title'),
          ]
            .filter(Boolean)
            .join(' ')
            .replace(/\s+/g, ' ')
            .trim(),
        }))
        .filter((link) => link.href.startsWith('http')),
    )
    .catch(() => []);
}

function toDiscoveredElement(
  raw: RawElement,
  identity: { role: string; name: string } | null,
): DiscoveredElement {
  const fullName = identity?.name ?? raw.text ?? '';
  const nameTruncated = fullName.length > MAX_NAME_LENGTH;
  const name = nameTruncated ? fullName.slice(0, MAX_NAME_LENGTH) : fullName;
  const href = raw.href;
  // The Actor checks aria-label plus visible text at run time; discovery must
  // not call a control safe when the visible text says otherwise.
  const sensitive =
    raw.submit ||
    isPotentiallyDestructive(`${fullName} ${raw.visibleText}`) ||
    isProbeBlockedLabel(`${fullName} ${raw.visibleText}`) ||
    (href !== null && isPotentiallyDestructiveUrl(href)) ||
    raw.inputType === 'password' ||
    raw.inputType === 'file' ||
    isSensitiveField(`${fullName} ${raw.visibleText} ${raw.fieldHint}`);

  return {
    role: identity?.role ?? 'generic',
    name,
    text: raw.text.slice(0, 200),
    sensitive,
    href,
    tag: raw.tag,
    inputType: raw.inputType,
    disabled: raw.disabled,
    inViewport: raw.inViewport,
    inForm: raw.inForm,
    submit: raw.submit,
    ariaHasPopup: raw.ariaHasPopup,
    unique: false,
    targetable: false,
    nameTruncated,
    section: raw.section ? sectionLabel(raw.section.tag, raw.section) : null,
    top: raw.top,
    state: raw.state,
    hidden: raw.hidden,
    ...(raw.options ? { options: raw.options.slice(0, 50) } : {}),
  };
}
