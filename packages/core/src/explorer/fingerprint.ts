/**
 * Content and view fingerprints for discovered page maps.
 *
 * A URL is not a guarantee that an application state is unchanged: client
 * rendered views, tabs and toggles can change content at the same address.
 * The fingerprints here hash the semantic content discovery observed - not the
 * URL, crawl position, viewport or transient timing - so callers can compare
 * two readings and say whether the content or a specific view changed, and can
 * detect the same content published under different routes.
 *
 * Fingerprints are local diagnostics and cache metadata, not proof about an
 * application: a hidden state that discovery did not observe (a view behind an
 * unactivated control, server-side personalisation or time-dependent data)
 * cannot change a fingerprint. The cache TTL and key rules still bound reuse.
 */

import { createHash } from 'node:crypto';
import { canonicalJson } from '../replay/cache.js';
import type { DiscoveredElement, DiscoveredPage } from './index.js';

/** Content hash of a page and one hash per discovered view, keyed by view id. */
export interface PageFingerprints {
  /** Semantic page content, ignoring URL, crawl depth, viewport and timing. */
  content: string;
  /** Per-view element fingerprints keyed by `DiscoveredView.id`. */
  views: Record<string, string>;
}

/** What changed between two readings of the same page. */
export interface PageFingerprintDiff {
  contentChanged: boolean;
  changedViews: string[];
  addedViews: string[];
  removedViews: string[];
}

/** The content of a page that serves the same material under another URL. */
export interface DuplicateContentGroup {
  fingerprint: string;
  urls: string[];
}

function hashMaterial(value: unknown): string {
  return createHash('sha256').update(canonicalJson(value)).digest('hex').slice(0, 32);
}

function elementMaterial(element: DiscoveredElement): unknown {
  return {
    role: element.role,
    name: element.name,
    text: element.text,
    sensitive: element.sensitive,
    href: element.href,
    tag: element.tag,
    inputType: element.inputType,
    disabled: element.disabled,
    state: element.state,
    ...(element.options === undefined ? {} : { options: element.options }),
    hidden: element.hidden === true,
    ...(element.view === undefined ? {} : { view: element.view }),
    ...(element.requires === undefined ? {} : { requires: element.requires }),
    ...(element.requiresChain === undefined ? {} : { requiresChain: element.requiresChain }),
    ...(element.targetStrategy === undefined ? {} : { targetStrategy: element.targetStrategy }),
    section: element.section,
  };
}

/**
 * Hash the semantic page content. Deliberately excluded: URL, parent URL,
 * depth, dynamic/settle timing, viewport, element document position and
 * viewport visibility, and derived uniqueness flags. Included: observed element
 * state and hidden/view membership, so a state change changes the fingerprint.
 */
export function fingerprintContent(page: DiscoveredPage): string {
  return hashMaterial({
    title: page.title,
    headings: page.headings,
    headingDetails: page.headingDetails.map((heading) => ({
      text: heading.text,
      level: heading.level,
      override: heading.override === true,
    })),
    landmarks: page.landmarks,
    elements: page.elements.map(elementMaterial),
    links: [...new Set(page.links)].sort(),
    sections: page.sections ?? [],
    views: (page.views ?? []).map((view) => ({
      name: view.name,
      kind: view.kind,
      control: view.control,
      active: view.active,
      elements: [...view.elements].sort(),
    })),
    transitions: (page.transitions ?? []).map((transition) => ({
      control: transition.control,
      observed: transition.observed,
      revealed: [...transition.revealed].sort(),
    })),
    featureGroups: (page.featureGroups ?? []).map((group) => ({
      name: group.name,
      kind: group.kind,
      elements: [...group.elements].sort(),
    })),
  });
}

/** Fingerprint one view from its declared element keys and member elements. */
function viewFingerprint(
  page: DiscoveredPage,
  view: NonNullable<DiscoveredPage['views']>[number],
): string {
  const members = page.elements.filter((element) => element.view === view.id);
  return hashMaterial({
    name: view.name,
    kind: view.kind,
    control: view.control,
    active: view.active,
    keys: [...view.elements].sort(),
    elements: members.map(elementMaterial),
  });
}

/** Compute the content fingerprint and every view fingerprint of one page. */
export function fingerprintPage(page: DiscoveredPage): PageFingerprints {
  const views: Record<string, string> = {};
  for (const view of page.views ?? []) {
    views[view.id] = viewFingerprint(page, view);
  }
  return { content: fingerprintContent(page), views };
}

/** Compare two readings of the same page at content and view level. */
export function comparePageFingerprints(
  before: PageFingerprints,
  after: PageFingerprints,
): PageFingerprintDiff {
  const changedViews: string[] = [];
  const addedViews: string[] = [];
  const removedViews: string[] = [];
  for (const [id, hash] of Object.entries(after.views)) {
    if (!(id in before.views)) addedViews.push(id);
    else if (before.views[id] !== hash) changedViews.push(id);
  }
  for (const id of Object.keys(before.views)) {
    if (!(id in after.views)) removedViews.push(id);
  }
  changedViews.sort();
  addedViews.sort();
  removedViews.sort();
  return {
    contentChanged: before.content !== after.content,
    changedViews,
    addedViews,
    removedViews,
  };
}

/**
 * Group discovered pages that have identical semantic content under different
 * URLs. Only groups with two or more URLs are returned, in first-seen order;
 * URLs inside a group keep discovery order.
 */
export function duplicateContentGroups(
  pages: readonly DiscoveredPage[],
  fingerprints?: Readonly<Record<string, PageFingerprints>>,
): DuplicateContentGroup[] {
  const byFingerprint = new Map<string, string[]>();
  for (const page of pages) {
    // Returned pages may show a traversal-trimmed link list (links already
    // seen are removed), so prefer the canonical content fingerprint.
    const fingerprint = fingerprints?.[page.url]?.content ?? fingerprintContent(page);
    const urls = byFingerprint.get(fingerprint);
    if (urls) {
      if (!urls.includes(page.url)) urls.push(page.url);
    } else {
      byFingerprint.set(fingerprint, [page.url]);
    }
  }
  return [...byFingerprint.entries()]
    .filter(([, urls]) => urls.length > 1)
    .map(([fingerprint, urls]) => ({ fingerprint, urls }));
}
