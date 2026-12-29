/**
 * Application-map helpers: how a discovered element is classified for the
 * editor, and what a user action on it means. Pure, so the map's behavior is
 * tested without a browser.
 */
import type { DiscoveryResult } from '@journey/core';
import type { JourneyStep } from '@journey/protocol';
import { z } from 'zod';

/** The subset of a discovered element the Studio map reads from the API. */
export const mapElementSchema = z.object({
  role: z.string(),
  name: z.string(),
  tag: z.string(),
  sensitive: z.boolean(),
  targetable: z.boolean(),
  requires: z.object({ role: z.string(), name: z.string() }).optional(),
  targetStrategy: z.enum(['role', 'text']).optional(),
});
export type MapElement = z.infer<typeof mapElementSchema>;

export type MapCategory = 'reachable' | 'prerequisite' | 'blocked' | 'unsupported';

export const mapViewKindSchema = z.enum(['tabpanel', 'dialog', 'menu', 'disclosure', 'region']);
export type MapViewKind = z.infer<typeof mapViewKindSchema>;

/** One view as the Studio map shows it; element identities are not needed. */
export const mapViewSchema = z.object({
  id: z.string(),
  name: z.string(),
  kind: mapViewKindSchema,
  active: z.boolean(),
  elementCount: z.number().int().nonnegative(),
});
export type MapView = z.infer<typeof mapViewSchema>;

/** One discovered page reduced to the fields the Studio map renders. */
export const mapPageSchema = z.object({
  url: z.string(),
  parentUrl: z.string().nullable(),
  depth: z.number().finite(),
  title: z.string(),
  headings: z.array(z.string()),
  elements: z.array(mapElementSchema),
  links: z.array(z.string()),
  views: z.array(mapViewSchema),
});
export type MapPage = z.infer<typeof mapPageSchema>;

/** The compact map snapshot the Studio renders and caches. */
export const mapSnapshotSchema = z.object({
  startUrl: z.string(),
  pages: z.array(mapPageSchema),
});
export type MapSnapshot = z.infer<typeof mapSnapshotSchema>;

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
