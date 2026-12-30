/**
 * Page inspection and element identity.
 *
 * Reads one page's DOM facts, settles bounded client rendering and resolves
 * each candidate control through Playwright's accessibility snapshot. An
 * element is targetable only when its role and accessible name identify
 * exactly one enabled control, matching how the Actor resolves targets later.
 */

import type { Page } from 'playwright';
import {
  isPotentiallyDestructive,
  isPotentiallyDestructiveUrl,
  isSensitiveField,
} from '../safety/index.js';
import { landmarkName, sectionLabel, type LandmarkIdentitySource } from '../identity.js';
import { parseAriaSnapshot } from './accessible.js';
import type { DiscoveryBudget } from './budgets.js';
import type { DiscoveredElement, ElementState, HeadingInfo, LandmarkInfo } from './types.js';

/** Candidate controls inspected on each page. */
export const CANDIDATE_SELECTOR = [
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

/** Cap on candidates inspected on one page. */
export const MAX_CANDIDATES = 120;

/** Probe attribute used only while discovery maps one page, then removed. */
const PROBE_ATTRIBUTE = 'data-journey-probe';

/** The accessible name is stored up to this length; longer names are not targetable. */
const MAX_NAME_LENGTH = 300;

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
  /** Explicit ARIA role attribute, if the author declared one. */
  role: string | null;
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
 * Give a page a bounded chance to finish rendering client-side content.
 * Resolves after `quietMs` without DOM mutations, or after the budget. The
 * returned mutation flag and elapsed time let the Director pace a demo for an
 * application whose content really arrives late.
 */
export async function settlePage(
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

export async function extractPage(page: Page, budget: DiscoveryBudget): Promise<PageInfo> {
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
          role: el.getAttribute('role'),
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
      const remainingMs = budget.remainingMs();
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
  const inferredRole = ((): string | null => {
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
  // An explicit ARIA role wins over tag inference: a hidden `<button
  // role="menuitem">` resolves as a menuitem, not as a plain button, so the
  // Actor can click it once its menu is open.
  const candidates = [raw.role, inferredRole].filter(
    (value): value is string =>
      typeof value === 'string' &&
      value.trim() !== '' &&
      !['generic', 'none', 'presentation'].includes(value.trim()),
  );
  const name = raw.labelText || raw.text;
  if (candidates.length === 0 || !name) return null;
  for (const role of [...new Set(candidates)]) {
    const matches = await page
      .getByRole(role as Parameters<Page['getByRole']>[0], {
        name,
        exact: true,
        includeHidden: true,
      })
      .count()
      .catch(() => 0);
    if (matches === 1) return { role, name };
  }
  return null;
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
