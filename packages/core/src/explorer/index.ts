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
import { installNavigationGuard } from '../actor/containment.js';
import {
  isPotentiallyDestructive,
  isPotentiallyDestructiveUrl,
  isSensitiveField,
} from '../safety/index.js';
import { stripFragment } from '../url.js';
import { APPLICATION_VIEWPORT } from '../timeline.js';
import { newJourneyContext } from '../browser.js';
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

/**
 * Stable identity of a control: its role and accessible name. One definition
 * keeps reference keys comparable across the Explorer and the Director.
 */
export function elementKey(element: { role: string; name: string }): string {
  return `${element.role}\u0000${element.name}`;
}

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
  /** The control that must be activated before this element is reachable. */
  requires?: { role: string; name: string };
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
  kind: 'tabpanel' | 'dialog';
  /** The control that reveals this view, when it is a discovered element. */
  control: { role: string; name: string } | null;
  /** Visible in the page's default state. */
  active: boolean;
  /** Element keys (`elementKey`: role and name) that live in this view. */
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
  /** Distinct views (tab panels, dialogs, regions) on this page. */
  views?: DiscoveredView[];
  /** Declared (and, when probing is enabled, observed) view transitions. */
  transitions?: DiscoveredTransition[];
  /** The page kept changing while it settled (client-rendered content). */
  dynamic: boolean;
  /** How long the page took to become quiet. */
  settleMs: number;
  viewport: { width: number; height: number };
}

export interface DiscoveryResult {
  startUrl: string;
  pages: DiscoveredPage[];
}

/** Probe attribute used only while discovery maps one page, then removed. */
const PROBE_ATTRIBUTE = 'data-journey-probe';

/** The accessible name is stored up to this length; longer names are not targetable. */
const MAX_NAME_LENGTH = 300;

const CANDIDATE_SELECTOR = [
  'a[href]',
  'button',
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
  section: string | null;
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
  const browser = await chromium.launch({ headless: options.headless });

  try {
    const context = await newJourneyContext(browser, {
      viewport: APPLICATION_VIEWPORT,
      storageState: options.storageState,
    });
    // Discovery is read-only and same-origin by contract: a redirect must not
    // carry the crawl to another origin.
    await installNavigationGuard(context, { approvedOrigins: new Set([origin]) });
    const page = await context.newPage();
    const seen = new Set<string>();
    const queue: Array<{ url: string; depth: number; parent: string | null }> = [
      { url: startUrl, depth: 0, parent: null },
    ];
    const pages: DiscoveredPage[] = [];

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
        if (response && !response.ok()) continue;
        await page.waitForLoadState('networkidle', { timeout: 3_000 }).catch(() => {});

        const settleBudget = Math.min(
          options.settleMaxMs ?? DEFAULT_EXPLORER_OPTIONS.settleMaxMs ?? 0,
          Math.max(0, deadline - Date.now() - 1_000),
        );
        const { dynamic, settleMs } = await settlePage(page, settleBudget);

        const resolvedUrl = stripFragment(page.url());
        // A redirect may have normalised the URL: do not crawl the same
        // resolved page twice under two spellings.
        seen.add(resolvedUrl);
        if (pages.some((candidate) => candidate.url === resolvedUrl)) continue;
        const info = await extractPage(page, deadline);
        const state = await extractStateModel(page, resolvedUrl, info.elements);

        // A link is only followed when every available signal says it is safe:
        // its full in-page label, its URL, and the resolved element identity.
        // A truncated accessible name cannot be proven safe, so it is skipped.
        const unsafeHrefs = new Set(
          info.elements
            .filter((element) => element.href && (element.sensitive || element.nameTruncated))
            .map((element) => element.href as string),
        );
        const links = info.links
          .filter(
            (link) =>
              !isPotentiallyDestructive(link.name) &&
              !isPotentiallyDestructiveUrl(link.href) &&
              !unsafeHrefs.has(link.href),
          )
          .map((link) => stripFragment(link.href))
          .filter((link) => new URL(link).origin === origin && !seen.has(link));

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
          dynamic,
          settleMs,
          viewport: info.viewport,
        });

        if (options.maxProbesPerPage && options.maxProbesPerPage > 0) {
          await probeViews(
            page,
            resolvedUrl,
            state.transitions,
            options.maxProbesPerPage,
            deadline,
          );
        }

        if (next.depth < options.maxDepth) {
          for (const link of links) {
            queue.push({ url: link, depth: next.depth + 1, parent: resolvedUrl });
          }
        }
      } catch {
        // Unreachable or timed-out page: skip it and keep the discovery bounded.
        // A cancellation is not a page failure: it must propagate instead of
        // returning a partial map that planning would happily use.
        options.signal?.throwIfAborted();
      }
    }

    return { startUrl, pages };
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

      const sectionOf = (el: Element): string | null => {
        const landmark = el.closest(
          'header, nav, main, footer, aside, section, form, dialog, [role="dialog"], [role="navigation"], [role="main"], [role="region"], [role="search"]',
        );
        if (!landmark) return null;
        const tag = landmark.tagName.toLowerCase();
        const label =
          clean(landmark.getAttribute('aria-label')) ||
          clean(landmark.querySelector('h1, h2, h3, h4, h5, h6')?.textContent) ||
          clean(landmark.querySelector('legend')?.textContent);
        return (label ? `${tag}: ${label}` : tag).slice(0, 100);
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
        .map((el) => ({
          role: el.getAttribute('role') || el.tagName.toLowerCase(),
          name:
            clean(el.getAttribute('aria-label')) ||
            clean(el.querySelector('h1, h2, h3')?.textContent),
        }))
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
      const identity = parseAriaSnapshot(snapshot) ?? (await inferHiddenIdentity(page, rawElement));
      elements.push(toDiscoveredElement(rawElement, identity));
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
  }

  return {
    title: raw.title,
    headings: raw.headings,
    headingDetails: raw.headingDetails,
    landmarks: raw.landmarks,
    elements,
    links: raw.links,
    viewport: raw.viewport,
  };
}

interface StateModel {
  sections: DiscoveredSection[];
  views: DiscoveredView[];
  transitions: DiscoveredTransition[];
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
        role: el.getAttribute('role') || el.tagName.toLowerCase(),
        name:
          clean(el.getAttribute('aria-label')) ||
          clean(el.querySelector('h1, h2, h3, h4, h5, h6')?.textContent) ||
          clean(el.querySelector('legend')?.textContent),
        headings: Array.from(el.querySelectorAll('h1, h2, h3, h4, h5, h6'))
          .map((heading) => clean(heading.textContent))
          .filter((text) => text.length > 0)
          .slice(0, 20),
        elementIndexes: candidates
          .map((candidate, index) => (el.contains(candidate) ? index : -1))
          .filter((index) => index >= 0),
      }));

      const tabs = Array.from(document.querySelectorAll('[role="tab"]'));
      const viewElements = Array.from(
        document.querySelectorAll('[role="tabpanel"], [role="dialog"]'),
      );
      const views = viewElements.map((panel, index) => {
        const controllingTab =
          tabs.find((tab) => {
            const controls = tab.getAttribute('aria-controls');
            return controls !== null && document.getElementById(controls) === panel;
          }) ?? null;
        const heading = panel.querySelector('h1, h2, h3, h4, h5, h6');
        return {
          index,
          name:
            clean(panel.getAttribute('aria-label')) ||
            clean(heading?.textContent) ||
            clean(panel.textContent).slice(0, 60),
          kind: panel.getAttribute('role') === 'dialog' ? 'dialog' : 'tabpanel',
          controlIndex: controllingTab ? (candidateIndex.get(controllingTab) ?? -1) : -1,
          active: isVisible(panel),
          elementIndexes: candidates
            .map((candidate, elementIndex) => (panel.contains(candidate) ? elementIndex : -1))
            .filter((elementIndex) => elementIndex >= 0),
        };
      });

      const elementState = candidates.map((element, index) => {
        const view = views.find((candidate) => candidate.elementIndexes.includes(index));
        if (view && !view.active) {
          return { viewIndex: view.index, requiresIndex: view.controlIndex };
        }
        // A control that is hidden behind a collapsed disclosure has the
        // disclosure as its prerequisite, even outside a tab panel.
        const controllers = Array.from(
          document.querySelectorAll('[aria-controls][aria-expanded="false"]'),
        );
        let requiresIndex = -1;
        let ancestor: Element | null = element.parentElement;
        while (ancestor && requiresIndex < 0) {
          const controller = controllers.find((candidate) => {
            const controlled = document.getElementById(
              candidate.getAttribute('aria-controls') ?? '',
            );
            return controlled === ancestor;
          });
          if (controller) requiresIndex = candidateIndex.get(controller) ?? -1;
          ancestor = ancestor.parentElement;
        }
        return { viewIndex: view ? view.index : -1, requiresIndex };
      });

      return { landmarks, views, elementState };
    },
    { selector: CANDIDATE_SELECTOR, cap: MAX_CANDIDATES },
  );

  const views: DiscoveredView[] = raw.views.map((view) => {
    const control = view.controlIndex >= 0 ? elements[view.controlIndex] : undefined;
    return {
      id: `${pageUrl}#view-${view.index}`,
      name: view.name || `View ${view.index + 1}`,
      kind: view.kind as DiscoveredView['kind'],
      control: control ? { role: control.role, name: control.name } : null,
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
    }));

  raw.elementState.forEach((state, index) => {
    const element = elements[index];
    if (!element) return;
    const view = views[state.viewIndex];
    if (view) element.view = view.id;
    const control = state.requiresIndex >= 0 ? elements[state.requiresIndex] : undefined;
    if (control) element.requires = { role: control.role, name: control.name };
    // A hidden control is mapped but never targeted on its own: it becomes a
    // target only when a planned prerequisite reveals it.
    if (element.hidden && !element.requires) element.targetable = false;
  });

  const sections: DiscoveredSection[] = raw.landmarks.map((landmark) => ({
    role: landmark.role,
    name: landmark.name,
    headings: landmark.headings,
    elements: landmark.elementIndexes
      .map((index) => elements[index])
      .filter((element): element is DiscoveredElement => Boolean(element))
      .map(elementKey),
  }));

  return { sections, views, transitions };
}

/**
 * Bounded, opt-in state probing: activate one safe view control at a time,
 * observe whether the page content actually changed, and reload to restore
 * the default state. Never clicks links, submits forms or touches sensitive
 * controls; the navigation guard remains installed throughout.
 */
async function probeViews(
  page: Page,
  pageUrl: string,
  transitions: DiscoveredTransition[],
  maxProbes: number,
  deadline: number,
): Promise<void> {
  let probes = 0;
  for (const transition of transitions) {
    if (probes >= maxProbes || Date.now() >= deadline - 1_000) break;
    if (transition.observed) continue;
    const { role, name } = transition.control;
    if (isPotentiallyDestructive(name)) continue;
    const control = page.getByRole(role as Parameters<Page['getByRole']>[0], {
      name,
      exact: true,
    });
    if ((await control.count().catch(() => 0)) !== 1) continue;
    if (!(await control.isVisible().catch(() => false))) continue;

    const before = await visibleText(page);
    await control.click({ timeout: 3_000 }).catch(() => {});
    await page.waitForTimeout(250);
    const after = await visibleText(page);
    probes += 1;
    if (after !== before) transition.observed = true;

    // Restore the default state: a reload is the only revert that is exact.
    await page.goto(pageUrl, { waitUntil: 'domcontentloaded', timeout: 10_000 }).catch(() => {});
    await page.waitForLoadState('networkidle', { timeout: 2_000 }).catch(() => {});
  }
}

function visibleText(page: Page): Promise<string> {
  return page
    .evaluate(() => (document.body?.innerText ?? '').replace(/\s+/g, ' ').trim())
    .catch(() => '');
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
    section: raw.section,
    top: raw.top,
    state: raw.state,
    hidden: raw.hidden,
    ...(raw.options ? { options: raw.options.slice(0, 50) } : {}),
  };
}
