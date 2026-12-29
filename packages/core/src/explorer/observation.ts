/**
 * Menu and view observation.
 *
 * Models a page's stateful structure without activating anything: which views
 * exist (tab panels, dialogs, menus, disclosures, trees and listboxes), which
 * controls reveal them and which prerequisite controls gate them. Opt-in
 * bounded probing activates safe disclosure controls, fingerprints the
 * visible state before and after, and reloads to prove the default state was
 * restored.
 */

import type { Page } from 'playwright';
import { elementKey, landmarkName } from '../identity.js';
import { isPotentiallyDestructive } from '../safety/index.js';
import type { DiscoveryBudget } from './budgets.js';
import { CANDIDATE_SELECTOR, MAX_CANDIDATES } from './page-identity.js';
import type {
  DiscoveredElement,
  DiscoveredFeatureGroup,
  DiscoveredSection,
  DiscoveredTransition,
  DiscoveredView,
} from './types.js';

interface StateModel {
  sections: DiscoveredSection[];
  views: DiscoveredView[];
  transitions: DiscoveredTransition[];
  featureGroups: DiscoveredFeatureGroup[];
}

/**
 * Model the page's stateful structure without activating anything: which
 * views exist (tab panels, dialogs, named regions), which controls reveal
 * them, which elements they contain and which controls are prerequisites.
 * All of this is read from the DOM, so hidden views are mapped too.
 */
export async function extractStateModel(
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
export async function probeViews(
  page: Page,
  pageUrl: string,
  transitions: DiscoveredTransition[],
  maxProbes: number,
  budget: DiscoveryBudget,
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
    if (probes >= maxProbes || !budget.canStartProbe()) break;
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
