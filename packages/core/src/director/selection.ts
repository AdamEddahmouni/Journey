/**
 * Candidate selection, exclusions and page-transition scoring for the tour.
 *
 * Pure helpers shared by the narrative planner and the page tour. Keeping
 * them separate makes the choice rules reviewable without planning a page.
 */

import { targetSchema, type ElementTarget } from '@journey/protocol';
import type { DiscoveredElement, DiscoveredPage } from '../explorer/index.js';
import { elementKey } from '../identity.js';
import { isSensitiveField } from '../safety/index.js';
import { urlKey, wordOverlap } from './goal-intent.js';
import { pruneGoalDiagnostics } from './goal-progress.js';
import type { NarrativePlan, PlanContext, PushStep } from './narrative-types.js';
import { bestCandidate, isToggle, isViewSwitch, scoreCandidate } from './scoring.js';

export function addFieldStep(push: PushStep, element: DiscoveredElement, pageUrl: string): boolean {
  if (isSensitiveField(element.name)) return false;
  const source = { pageUrl, element };

  if (element.role === 'checkbox' || element.role === 'radio' || element.role === 'switch') {
    if (element.state.checked !== false) return false;
    return push({ action: 'click', target: targetFor(element) }, source);
  }

  if (element.role === 'combobox' || element.tag === 'select') {
    const options = element.options ?? [];
    const current = element.state.value;
    const choice = options.find(
      (option) => option.length > 0 && option.length <= 200 && option !== current,
    );
    if (!choice) return false;
    return push({ action: 'select', target: targetFor(element), value: choice }, source);
  }

  if (['textbox', 'searchbox', 'spinbutton'].includes(element.role)) {
    const text = syntheticValueFor(element);
    if (!text) return false;
    return push({ action: 'type', target: targetFor(element), text }, source);
  }

  return false;
}

/** Synthetic demonstration text. Never used for a sensitive field. */
export function syntheticValueFor(element: DiscoveredElement): string | null {
  const name = element.name.toLowerCase();
  const type = element.inputType;
  if (type === 'password' || type === 'file' || isSensitiveField(element.name)) return null;
  if (type === 'email' || /\bemail\b/.test(name)) return 'demo@example.com';
  if (type === 'tel' || /\bphone\b/.test(name)) return '555-0100';
  if (type === 'number' || element.role === 'spinbutton') return '42';
  if (type === 'url') return 'https://example.com';
  if (type === 'date') return '2024-01-01';
  if (type === 'search' || element.role === 'searchbox') return 'analytics';
  if (element.tag === 'textarea' || /\b(bio|message|comment|description|notes?)\b/.test(name)) {
    return 'Journey demonstrates this field with synthetic text.';
  }
  return 'Journey demo';
}

export function targetFor(element: DiscoveredElement): ElementTarget {
  // A generic-role control (a native summary) is located by its unique text.
  if (element.targetStrategy === 'text') {
    return { strategy: 'text', text: element.name };
  }
  return { strategy: 'role', role: element.role, name: element.name };
}

/** Stable identity of a planned target, independent of its locator strategy. */
export function targetIdentity(target: ElementTarget): string {
  switch (target.strategy) {
    case 'role':
      return `role\u0000${target.role}\u0000${target.name}`;
    case 'label':
      return `label\u0000${target.name}`;
    case 'heading':
      return `heading\u0000${target.name}`;
    case 'text':
      return `text\u0000${target.text}`;
    case 'testId':
      return `testId\u0000${target.value}`;
    case 'css':
      return `css\u0000${target.selector}`;
  }
}

/**
 * Turn the user's exclusion entries (serialized step targets) into identities.
 * An entry that is not a valid target excludes nothing rather than failing the
 * whole plan.
 */
export function excludedIdentities(exclude: readonly string[] | undefined): Set<string> {
  const identities = new Set<string>();
  for (const raw of exclude ?? []) {
    try {
      identities.add(targetIdentity(targetSchema.parse(JSON.parse(raw))));
    } catch {
      // Ignored: an exclusion is a preference, not plan input that can be
      // malformed into an error.
    }
  }
  return identities;
}

/**
 * Whether the user excluded this element's planned target. Matched on the
 * normalized target identity, so a role target and an equivalent text target
 * for the same control exclude together.
 */
export function isExcluded(context: PlanContext, element: DiscoveredElement): boolean {
  return context.excluded.has(targetIdentity(targetFor(element)));
}

/** Whether a goal control is out of the plan because the viewer excluded it. */
export function controlExcluded(context: PlanContext, key: string): boolean {
  return context.discovery.pages.some((page) =>
    page.elements.some((element) => elementKey(element) === key && isExcluded(context, element)),
  );
}

/** Remove narrative references to steps that validation dropped from the plan. */
export function pruneNarrative(
  narrative: NarrativePlan,
  keptIds: ReadonlySet<string>,
): NarrativePlan {
  return {
    ...narrative,
    scenes: narrative.scenes
      .map((scene) => ({
        ...scene,
        stepIds: scene.stepIds.filter((id) => keptIds.has(id)),
      }))
      .filter((scene) => scene.stepIds.length > 0),
    diagnostics: {
      ...narrative.diagnostics,
      ...pruneGoalDiagnostics(narrative.diagnostics, keptIds),
    },
  };
}

/** Targetable, non-sensitive elements, deduplicated by locator identity. */
export function uniqueTargets(
  page: DiscoveredPage,
  activated: ReadonlySet<string> = new Set(),
  shown: ReadonlySet<string> = new Set(),
): DiscoveredElement[] {
  const seen = new Set<string>();
  const result: DiscoveredElement[] = [];
  for (const element of page.elements) {
    if (!element.targetable || element.sensitive) continue;
    // An element behind an inactive view is not reachable until the control
    // that reveals it has been activated in this tour; planning it earlier
    // would produce a step the viewer cannot see and replay cannot find.
    if (element.requires && !activated.has(elementKey(element.requires))) continue;
    const key = elementKey(element);
    // Every prerequisite of a nested disclosure must be open, not just the
    // nearest: the chain is ordered outermost first.
    if (
      element.requiresChain?.slice(0, -1).some((control) => !activated.has(elementKey(control)))
    ) {
      continue;
    }
    if (seen.has(key) || shown.has(key)) continue;
    seen.add(key);
    result.push(element);
  }
  return result;
}

/**
 * A field whose activation commits application state beyond its own value.
 *
 * Discovery records a select's options and a checkbox's checked state, and a
 * search box exists to filter; none of their post-activation DOM is modeled,
 * so a target planned after one could be an element it removed. Plain text
 * entry is deliberately not included: it accumulates a value without by
 * itself restructuring the page's controls. A live filter typed into a plain
 * textbox is still covered by the Actor's bounded recovery and its explicit
 * error.
 */
export function commitsState(element: DiscoveredElement): boolean {
  if (element.role === 'combobox' || element.tag === 'select') return true;
  if (element.role === 'checkbox' || element.role === 'radio' || element.role === 'switch') {
    return true;
  }
  return element.role === 'searchbox' || element.inputType === 'search';
}

export function isDemonstrableField(element: DiscoveredElement): boolean {
  if (isViewSwitch(element) || isToggle(element)) return false;
  if (element.role === 'checkbox' || element.role === 'radio' || element.role === 'switch') {
    return element.state.checked === false;
  }
  if (element.role === 'combobox' || element.tag === 'select')
    return (element.options ?? []).length > 1;
  if (['textbox', 'searchbox', 'spinbutton'].includes(element.role)) {
    return syntheticValueFor(element) !== null;
  }
  return false;
}

/** Highest demonstration value with the same stable order as `rankCandidates`. */
export function bestByScore(
  elements: readonly DiscoveredElement[],
  goalControls: readonly string[],
): DiscoveredElement | undefined {
  return bestCandidate(
    elements.map((element, index) => ({
      element,
      ...scoreCandidate(element, { goalControls, index, total: elements.length }),
    })),
  )?.element;
}

/**
 * Headings worth scrolling to: unique text, section level, below the viewport
 * so the scroll actually moves, and spread far enough apart that one scroll
 * does not already reveal the next one.
 */
export function meaningfulSections(
  page: DiscoveredPage,
): Array<{ text: string; level: number; top: number }> {
  const threshold = page.viewport.height * 0.9;
  const candidates = page.headingDetails
    .filter(
      (heading) =>
        heading.text.length > 0 &&
        heading.text.length <= 90 &&
        heading.level >= 2 &&
        heading.top > threshold &&
        // An overridden accessible name would not match the text target.
        heading.override !== true,
    )
    .sort((a, b) => a.top - b.top);

  const chosen: typeof candidates = [];
  for (const heading of candidates) {
    const needle = heading.text.toLowerCase();
    // The Actor matches headings by case-insensitive substring across the
    // whole page: skip a heading whose text also matches any other heading,
    // including one that was filtered out (h1, above the fold, overridden).
    const matches = page.headingDetails.filter((other) =>
      other.text.toLowerCase().includes(needle),
    );
    if (matches.length > 1) continue;
    // A sub-heading right below a chosen section heading is part of that
    // section, not a separate stop.
    if (chosen.some((prev) => prev.level < heading.level && heading.top - prev.top < 800)) {
      continue;
    }
    const last = chosen[chosen.length - 1];
    // Parking a heading at the upper quarter already shows most of the next
    // viewport; scrolling to a heading that is visible anyway would not move.
    if (last && heading.top - last.top < page.viewport.height * 0.6) continue;
    chosen.push(heading);
  }
  return chosen;
}

/** Feature groups with at least one control the viewer has not seen yet. */
function freshFeatureGroups(page: DiscoveredPage, shown: ReadonlySet<string>): number {
  return (page.featureGroups ?? []).filter((group) => group.elements.some((key) => !shown.has(key)))
    .length;
}

/**
 * Pick one related discovered page. The score balances where the link lives
 * (main content over navigation and footer), how well the page matches the
 * objective, how much of it is new, and how far the viewer would travel.
 */
export function chooseNextPage(
  context: PlanContext,
  page: DiscoveredPage,
  activated: ReadonlySet<string> = new Set(),
  fromTop = 0,
  isReachable: (element: DiscoveredElement) => boolean = () => true,
): {
  link: DiscoveredElement;
  page: DiscoveredPage;
  score: number;
  reason: string;
  considered: Array<{ pageUrl: string; score: number; reason: string }>;
} | null {
  const byUrl = new Map(
    context.discovery.pages.map((candidate) => [urlKey(candidate.url), candidate]),
  );
  // What the viewer has already been shown: a page that only repeats these
  // controls adds length, not understanding.
  const shown = new Set<string>();
  for (const visitedUrl of context.visited) {
    const visitedPage = context.discovery.pages.find(
      (candidate) => urlKey(candidate.url) === urlKey(visitedUrl),
    );
    for (const element of visitedPage?.elements ?? []) {
      if (element.targetable && !element.sensitive) shown.add(elementKey(element));
    }
  }
  let best: {
    link: DiscoveredElement;
    page: DiscoveredPage;
    score: number;
    reason: string;
  } | null = null;
  // Every page that was eligible, with the best link found to it, so a
  // reviewer can see what the chosen transition beat.
  const considered = new Map<string, { pageUrl: string; score: number; reason: string }>();

  for (const element of page.elements) {
    if (!element.targetable || element.sensitive || !element.href) continue;
    // The user chose not to demonstrate this control.
    if (isExcluded(context, element)) continue;
    // A link behind an unopened view cannot be clicked yet.
    if (element.requires && !activated.has(elementKey(element.requires))) continue;
    // Nor can one in a view that was opened and then superseded.
    if (!isReachable(element)) continue;
    const targetPage = byUrl.get(urlKey(element.href));
    if (!targetPage || context.visited.has(targetPage.url)) continue;

    let score = 0;
    const reasons: string[] = [];
    const section = element.section ?? '';
    if (/^(main|article|section)/.test(section)) {
      score += 20;
      reasons.push('main content');
    } else if (/^nav|^header/.test(section)) {
      score -= 5;
      reasons.push('navigation chrome');
    } else if (/^footer/.test(section)) {
      score -= 20;
      reasons.push('footer');
    }

    const goalRank = context.intent.pages.indexOf(targetPage.url);
    if (goalRank >= 0) {
      score += Math.max(5, 30 - goalRank * 5);
      reasons.push('matches the objective');
    }
    score += wordOverlap(element.name, targetPage.title) * 4;
    const fresh = targetPage.elements.filter(
      (candidate) =>
        candidate.targetable && !candidate.sensitive && !shown.has(elementKey(candidate)),
    ).length;
    // Feature groups say what the page is *about*: two new controls in one
    // form are one feature, two controls in two sections are two.
    const freshGroups = freshFeatureGroups(targetPage, shown);
    if (freshGroups > 0 || fresh > 0) {
      score += Math.min(12, freshGroups * 4 + Math.min(4, Math.ceil(fresh / 3)));
      reasons.push(
        freshGroups > 0
          ? `${freshGroups} new feature group${freshGroups === 1 ? '' : 's'}`
          : `${fresh} new controls`,
      );
    } else {
      score -= 10;
      reasons.push('nothing new');
    }
    // One bounded step of lookahead: a page that opens onto more new content
    // is worth more than one that dead-ends. This is a tie-breaker, not a
    // search - each candidate's links are read once.
    let lookahead = 0;
    for (const onward of targetPage.elements) {
      if (!onward.targetable || onward.sensitive || !onward.href) continue;
      const beyond = byUrl.get(urlKey(onward.href));
      if (!beyond || context.visited.has(beyond.url)) continue;
      if (urlKey(beyond.url) === urlKey(targetPage.url)) continue;
      lookahead = Math.max(lookahead, freshFeatureGroups(beyond, shown));
    }
    if (lookahead > 0) {
      score += Math.min(6, lookahead * 2);
      reasons.push(`${lookahead} group${lookahead === 1 ? '' : 's'} beyond`);
    }
    // Travel cost: a link far from where the tour ended costs a scroll (and
    // an upward trip is more jarring than continuing down the page).
    const distance = Math.abs(element.top - fromTop) / Math.max(1, page.viewport.height);
    const cost = Math.min(8, distance * 4) + (element.top < fromTop ? 2 : 0);
    if (cost > 0) {
      score -= cost;
      reasons.push('scroll cost');
    }
    if (targetPage.dynamic) score += 2;

    const path = (() => {
      try {
        return new URL(targetPage.url).pathname;
      } catch {
        return targetPage.url;
      }
    })();
    const reason = `${path}: ${reasons.join(', ') || 'related page'}`;
    const previous = considered.get(targetPage.url);
    if (!previous || score > previous.score) {
      considered.set(targetPage.url, { pageUrl: targetPage.url, score, reason });
    }
    if (
      !best ||
      score > best.score ||
      (score === best.score &&
        (element.top < best.link.top ||
          (element.top === best.link.top && element.name.localeCompare(best.link.name) < 0)))
    ) {
      best = { link: element, page: targetPage, score, reason };
    }
  }

  if (!best) return null;
  return {
    ...best,
    // Stable tie break: when two pages score the same, the URL order keeps
    // the recorded alternatives deterministic.
    considered: [...considered.values()].sort(
      (a, b) => b.score - a.score || a.pageUrl.localeCompare(b.pageUrl),
    ),
  };
}
