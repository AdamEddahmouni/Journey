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

import { chromium, type Page } from 'playwright';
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
  elementKey,
  landmarkName,
  sectionLabel,
  type LandmarkIdentitySource,
} from '../identity.js';
import { parseAriaSnapshot } from './accessible.js';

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
  /**
   * Opt-in bounded state probing: activate at most this many safe view
   * controls per page (tabs, disclosures) to observe what they reveal.
   * Zero (the default) keeps discovery fully passive.
   */
  maxProbesPerPage?: number | undefined;
}

export const DEFAULT_EXPLORER_OPTIONS: ExplorerOptions = {
  maxPages: 10,
  maxDepth: 2,
  timeoutMs: 60_000,
  headless: true,
  settleMaxMs: 2_500,
};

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

/** The bounds that limited one discovery run. */
export interface DiscoveryLimits {
  maxPages: number;
  maxDepth: number;
  timeoutMs: number;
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
  stopReason: 'queue-empty' | 'page-limit' | 'timeout' | 'depth-limit' | 'cancelled';
  /** The configured bounds of this run, so a stop can name its exact limit. */
  limits: DiscoveryLimits;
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
}

export interface DiscoveryResult {
  startUrl: string;
  pages: DiscoveredPage[];
  /** Bounded-run accounting; optional so older callers keep working. */
  diagnostics?: DiscoveryDiagnostics;
}

/**
 * Describe scan truncation for a human, naming the exact limit and a larger
 * value for the matching CLI option. Returns null when discovery finished on
 * its own, was cancelled, or an older diagnostics object has no limits.
 */
export function discoveryTruncationMessage(
  diagnostics: DiscoveryDiagnostics | undefined,
): string | null {
  // Older discovery JSON predates `limits`; it cannot name the exact limit.
  const limits = diagnostics?.limits as DiscoveryLimits | undefined;
  if (!diagnostics || limits === undefined) return null;
  switch (diagnostics.stopReason) {
    case 'page-limit': {
      const retry = `--max-pages ${limits.maxPages * 2}`;
      return `Discovery stopped at the page limit (${limits.maxPages} page${limits.maxPages === 1 ? '' : 's'}); retry with ${retry} to scan more.`;
    }
    case 'timeout': {
      const seconds = Math.max(1, Math.round(limits.timeoutMs / 1_000));
      const retry = `--discovery-timeout ${seconds * 2}`;
      return `Discovery stopped at the discovery timeout (${seconds} s); retry with ${retry} to scan more.`;
    }
    case 'depth-limit': {
      const levels = `${limits.maxDepth} level${limits.maxDepth === 1 ? '' : 's'}`;
      const retry = `--max-depth ${limits.maxDepth + 1}`;
      return `Discovery stopped at the depth limit (${levels}); retry with ${retry} to scan more.`;
    }
    default:
      return null;
  }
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

/**
 * Inspect an application starting from `url`, staying on the same origin and
 * within the configured page, depth and time bounds. Never interacts with the
 * page beyond reading it.
 */
export async function discover(
  url: string,
  options: ExplorerOptions = DEFAULT_EXPLORER_OPTIONS,
): Promise<DiscoveryResult> {
  const startUrl = new URL(url).toString();
  const origin = new URL(startUrl).origin;
  const deadline = Date.now() + options.timeoutMs;
  options.signal?.throwIfAborted();
  parseRequestAllowlist(options.allowRequests ?? []);
  const browser = await chromium.launch({ headless: options.headless });

  try {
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
    const guard = requestGuardFor(context);
    const page = await context.newPage();
    const seen = new Set<string>();
    const queued = new Set<string>([startUrl]);
    const queue: Array<{ url: string; depth: number; parent: string | null }> = [
      { url: startUrl, depth: 0, parent: null },
    ];
    const pages: DiscoveredPage[] = [];
    let depthLimitReached = false;
    let pagesSkipped = 0;
    let linksDiscovered = 0;
    let linksQueued = 0;
    let linksFiltered = 0;
    let inaccessibleViews = 0;
    let inaccessibleHidden = 0;
    let probes: DiscoveryDiagnostics['probes'] | undefined;
    const unsupported = new Set<string>();

    while (queue.length > 0 && pages.length < options.maxPages && Date.now() < deadline) {
      options.signal?.throwIfAborted();
      const next = queue.shift();
      if (!next || seen.has(next.url)) continue;
      seen.add(next.url);

      try {
        const response = await page.goto(next.url, {
          waitUntil: 'domcontentloaded',
          timeout: Math.max(1_000, Math.min(15_000, deadline - Date.now())),
        });
        guard?.throwIfBlocked();
        if (response && !response.ok()) {
          pagesSkipped += 1;
          continue;
        }
        await page.waitForLoadState('networkidle', { timeout: 3_000 }).catch(() => {});
        guard?.throwIfBlocked();

        const settleBudget = Math.min(
          options.settleMaxMs ?? DEFAULT_EXPLORER_OPTIONS.settleMaxMs ?? 0,
          Math.max(0, deadline - Date.now() - 1_000),
        );
        const { dynamic, settleMs } = await settlePage(page, settleBudget);
        guard?.throwIfBlocked();

        const resolvedUrl = stripFragment(page.url());
        // A redirect may have normalised the URL: do not crawl the same
        // resolved page twice under two spellings.
        seen.add(resolvedUrl);
        if (pages.some((candidate) => candidate.url === resolvedUrl)) {
          pagesSkipped += 1;
          continue;
        }
        const info = await extractPage(page, deadline);
        guard?.throwIfBlocked();
        const state = await extractStateModel(page, resolvedUrl, info.elements);
        guard?.throwIfBlocked();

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

        // A link is only followed when every available signal says it is safe:
        // its full in-page label, its URL, and the resolved element identity.
        // A truncated accessible name cannot be proven safe, so it is skipped.
        const unsafeHrefs = new Set(
          info.elements
            .filter((element) => element.href && (element.sensitive || element.nameTruncated))
            .map((element) => element.href as string),
        );
        linksDiscovered += info.links.length;
        const links = info.links
          .filter(
            (link) =>
              !isPotentiallyDestructive(link.name) &&
              !isPotentiallyDestructiveUrl(link.href) &&
              !unsafeHrefs.has(link.href),
          )
          .map((link) => stripFragment(link.href))
          .filter((link) => new URL(link).origin === origin && !seen.has(link));
        linksFiltered += info.links.length - links.length;

        if (options.maxProbesPerPage && options.maxProbesPerPage > 0) {
          const probing = await probeViews(
            page,
            resolvedUrl,
            state.transitions,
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
          }
        }

        pages.push({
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
        });

        if (next.depth < options.maxDepth) {
          for (const link of links) {
            queued.add(link);
            queue.push({ url: link, depth: next.depth + 1, parent: resolvedUrl });
            linksQueued += 1;
          }
        } else if (links.some((link) => !queued.has(link))) {
          // At the depth bound, an unqueued same-origin link is a page that a
          // larger --max-depth would have reached.
          depthLimitReached = true;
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

    const stopReason: DiscoveryDiagnostics['stopReason'] = options.signal?.aborted
      ? 'cancelled'
      : pages.length >= options.maxPages && queue.length > 0
        ? 'page-limit'
        : queue.length > 0 && Date.now() >= deadline
          ? 'timeout'
          : depthLimitReached
            ? 'depth-limit'
            : 'queue-empty';
    return {
      startUrl,
      pages,
      diagnostics: {
        elapsedMs: Date.now() - (deadline - options.timeoutMs),
        pagesVisited: pages.length,
        pagesSkipped,
        linksDiscovered,
        linksQueued,
        linksFiltered,
        stopReason,
        limits: {
          maxPages: options.maxPages,
          maxDepth: options.maxDepth,
          timeoutMs: options.timeoutMs,
        },
        ...(probes ? { probes } : {}),
        inaccessible: {
          viewsWithoutControl: inaccessibleViews,
          hiddenElementsWithoutPrerequisite: inaccessibleHidden,
        },
        unsupportedInteractions: [...unsupported].slice(0, 40),
      },
    };
  } finally {
    await browser.close();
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
      let identity = parseAriaSnapshot(snapshot) ?? (await inferHiddenIdentity(page, rawElement));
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

  // Uniqueness mirrors how the Actor resolves a target: Playwright matches
  // role names by case-insensitive substring unless `exact` is set. An element
  // is targetable only when no other element of the same role has a name that
  // contains its name - "Save" is ambiguous next to "Save draft", while
  // "Save draft" itself is not.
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
      !['generic', 'none', 'presentation'].includes(element.role);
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
  }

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
}

/**
 * Elements inside a hidden view are absent from the accessibility tree, so
 * their aria snapshot is empty. Their identity is inferred from the control's
 * own semantics (tag, input type, label text) and accepted only when the
 * browser resolves exactly one element with that role and name - the same
 * resolution the Actor performs once the view is visible.
 */
async function inferHiddenIdentity(
  page: Page,
  raw: RawElement,
): Promise<{ role: string; name: string } | null> {
  const role = ((): string | null => {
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
        if (role === 'menu') return 'menu';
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

      return { landmarks, views, elementState };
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
    // A hidden control is mapped but never targeted on its own: it becomes a
    // target only when a planned prerequisite reveals it.
    if (element.hidden && !element.requires) element.targetable = false;
  });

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

  return { sections, views, transitions, featureGroups };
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
  transitions: DiscoveredTransition[],
  maxProbes: number,
  deadline: number,
  signal?: AbortSignal,
  elements: DiscoveredElement[] = [],
): Promise<ProbeOutcome> {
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
    // Only a control whose purpose is revealing content is activated: a
    // toggle, a tab or a native summary. An arbitrary aria-controls button
    // could POST, and a reload would not undo that.
    if (!mapped) continue;
    // A link navigates, and a sensitive control (a submit button, a field
    // that looks like credentials) is never activated by discovery.
    if (mapped.href || mapped.sensitive) continue;
    const isDisclosure =
      mapped.tag === 'summary' || mapped.state.expanded !== undefined || mapped.role === 'tab';
    if (!isDisclosure) continue;
    // A summary has a generic role but a resolvable text identity.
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
