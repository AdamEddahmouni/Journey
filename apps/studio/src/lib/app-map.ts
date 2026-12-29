/**
 * Application-map helpers: how a discovered element is classified for the
 * editor, and what a user action on it means. Pure, so the map's behavior is
 * tested without a browser.
 */
import type { DiscoveryResult } from '@journey/core';
import type { JourneyStep } from '@journey/protocol';

/** The subset of a discovered element the Studio map reads from the API. */
export interface MapElement {
  role: string;
  name: string;
  tag: string;
  sensitive: boolean;
  targetable: boolean;
  requires?: { role: string; name: string } | undefined;
  targetStrategy?: 'role' | 'text' | undefined;
}

export type MapCategory = 'reachable' | 'prerequisite' | 'blocked' | 'unsupported';

export type MapViewKind = 'tabpanel' | 'dialog' | 'menu' | 'disclosure' | 'region';

/** One view as the Studio map shows it; element identities are not needed. */
export interface MapView {
  id: string;
  name: string;
  kind: MapViewKind;
  active: boolean;
  elementCount: number;
}

/** One discovered page reduced to the fields the Studio map renders. */
export interface MapPage {
  url: string;
  parentUrl: string | null;
  depth: number;
  title: string;
  headings: string[];
  elements: MapElement[];
  links: string[];
  views: MapView[];
}

/** The compact map snapshot the Studio renders and caches. */
export interface MapSnapshot {
  startUrl: string;
  pages: MapPage[];
}

/** Keep only the discovery fields the Studio map uses. */
export function snapshotFromDiscovery(discovery: DiscoveryResult): MapSnapshot {
  return {
    startUrl: discovery.startUrl,
    pages: discovery.pages.map((page) => ({
      url: page.url,
      parentUrl: page.parentUrl,
      depth: page.depth,
      title: page.title,
      headings: [...page.headings],
      links: [...page.links],
      elements: page.elements.map((element) => ({
        role: element.role,
        name: element.name,
        tag: element.tag,
        sensitive: element.sensitive,
        targetable: element.targetable,
        ...(element.requires ? { requires: { ...element.requires } } : {}),
        ...(element.targetStrategy ? { targetStrategy: element.targetStrategy } : {}),
      })),
      views: (page.views ?? []).map((view) => ({
        id: view.id,
        name: view.name,
        kind: view.kind,
        active: view.active,
        elementCount: view.elements.length,
      })),
    })),
  };
}

/** Honest classification: what the map can say about an element today. */
export function categorize(element: MapElement): MapCategory {
  if (element.sensitive) return 'blocked';
  if (!element.targetable) return 'unsupported';
  if (element.requires) return 'prerequisite';
  return 'reachable';
}

/**
 * The target identity the planner uses for exclusion. It is exactly the
 * serialized target a step stores, so an excluded element is filtered from
 * planning by identity, not by a display label.
 */
export function targetIdentity(element: MapElement): string {
  return element.targetStrategy === 'text'
    ? JSON.stringify({ strategy: 'text', text: element.name })
    : JSON.stringify({ strategy: 'role', role: element.role, name: element.name });
}

/**
 * A grounded step for an element, or null when the map cannot honestly act on
 * it. Only things the element itself supports: a click for activatable
 * controls, a focus for inputs (no invented text), a scroll for headings.
 */
export function stepForElement(element: MapElement, id: string): JourneyStep | null {
  if (element.sensitive || !element.targetable) return null;
  const target =
    element.targetStrategy === 'text'
      ? ({ strategy: 'text', text: element.name } as const)
      : ({ strategy: 'role', role: element.role, name: element.name } as const);
  if (['textbox', 'searchbox', 'spinbutton'].includes(element.role)) {
    return { id, action: 'focus', target };
  }
  if (element.role === 'combobox' || element.tag === 'select') {
    return { id, action: 'focus', target };
  }
  if (element.role === 'heading') {
    return { id, action: 'scroll', target: { strategy: 'heading', name: element.name } };
  }
  if (
    [
      'button',
      'link',
      'tab',
      'checkbox',
      'radio',
      'switch',
      'menuitem',
      'menuitemcheckbox',
      'menuitemradio',
      'summary',
      'option',
      'treeitem',
    ].includes(element.role) ||
    element.tag === 'summary'
  ) {
    return { id, action: 'click', target };
  }
  return null;
}

/** Pages a project already navigates to, by pathname, for the planned badge. */
export function plannedPaths(steps: JourneyStep[]): Set<string> {
  const paths = new Set<string>();
  for (const step of steps) {
    if (step.action !== 'navigate') continue;
    try {
      paths.add(new URL(step.url).pathname.replace(/\/+$/, '') || '/');
    } catch {
      // An invalid stored URL simply matches nothing.
    }
  }
  return paths;
}
