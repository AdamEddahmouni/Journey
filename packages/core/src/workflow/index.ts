/**
 * Workflow graph intelligence.
 *
 * Turns a bounded discovery result into a versioned semantic graph of pages,
 * routes, views, forms, controls and milestones, then derives deterministic
 * candidate workflows for an objective. The graph is local, inspectable data:
 * no graph database, no model and no new action protocol.
 *
 * Every relationship carries provenance and a documented confidence
 * heuristic. Observed means discovery directly saw it (a discovered page, an
 * activated view transition with evidence). Declared means DOM markup states
 * it (href, aria-controls, prerequisite structure). Inferred means Journey
 * derived it from structure or labels (form grouping, forward controls,
 * alternative links) - an inference never grants permission to act. Unknown
 * means the relationship could not be verified within discovery bounds.
 * Confidence values are fixed labels (1, 0.9, 0.5, 0.2), not probabilities.
 *
 * Planning only proposes safe, targetable, non-sensitive controls from the
 * existing closed action set; sensitive (consequential-looking or submit)
 * controls are always excluded, and a prerequisite that is unsafe blocks the
 * dependent action.
 */

import { createHash } from 'node:crypto';
import { stripFragment } from '../url.js';
import { canonicalJson } from '../replay/cache.js';
import { elementKey } from '../identity.js';
import { normalizeObjectiveTerm, objectiveTerms } from '../explorer/objective.js';
import type {
  DiscoveredElement,
  DiscoveredPage,
  DiscoveredView,
  DiscoveryResult,
} from '../explorer/index.js';

/** Bump when the graph shape or planning semantics change. */
export const WORKFLOW_GRAPH_VERSION = 1;

export type RelationshipProvenance = 'observed' | 'declared' | 'inferred' | 'unknown';

/** Fixed confidence labels per provenance class (not probabilities). */
export const PROVENANCE_CONFIDENCE: Record<RelationshipProvenance, number> = {
  observed: 1,
  declared: 0.9,
  inferred: 0.5,
  unknown: 0.2,
};

export type WorkflowNodeKind = 'page' | 'route' | 'view' | 'control' | 'form';
export type WorkflowEdgeKind =
  | 'located-at'
  | 'contains'
  | 'navigates'
  | 'reveals'
  | 'requires'
  | 'advances'
  | 'submits'
  | 'alternative';

export interface WorkflowNode {
  id: string;
  kind: WorkflowNodeKind;
  label: string;
  provenance: RelationshipProvenance;
  confidence: number;
  url?: string | undefined;
  pageUrl?: string | undefined;
  route?: string | undefined;
  role?: string | undefined;
  name?: string | undefined;
  controlKey?: string | undefined;
  action?: 'click' | 'type' | 'select' | undefined;
  targetable?: boolean | undefined;
  sensitive?: boolean | undefined;
  hidden?: boolean | undefined;
  viewId?: string | undefined;
  viewKind?: DiscoveredView['kind'] | undefined;
  active?: boolean | undefined;
  stateFingerprint?: string | undefined;
  headings?: string[] | undefined;
  evidence?: string[] | undefined;
}

export interface WorkflowEdge {
  id: string;
  from: string;
  to: string;
  kind: WorkflowEdgeKind;
  provenance: RelationshipProvenance;
  confidence: number;
  evidence: string[];
  control?: { role: string; name: string } | null | undefined;
}

export interface WorkflowMilestone {
  id: string;
  kind: 'entry' | 'view' | 'form' | 'action';
  label: string;
  pageUrl: string;
  /** Element keys (`role\0name`) involved in this milestone, in order. */
  controls: string[];
  provenance: RelationshipProvenance;
  confidence: number;
  evidence: string[];
}

export interface WorkflowGraphDiagnostics {
  pages: number;
  views: number;
  forms: number;
  controls: number;
  milestones: number;
  edgesByProvenance: Record<RelationshipProvenance, number>;
  unknownRelations: string[];
  duplicateRoutes: string[][];
  cycles: string[][];
}

export interface WorkflowGraph {
  version: typeof WORKFLOW_GRAPH_VERSION;
  startUrl: string;
  origin: string;
  stateFingerprints: Record<string, string>;
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
  milestones: WorkflowMilestone[];
  diagnostics: WorkflowGraphDiagnostics;
}

const FORWARD_FORM_CONTROL =
  /^(continue|next|proceed|review|finish|done|start|get started|save and continue|create|open|apply)$/i;
const FIELD_ROLES = new Set([
  'textbox',
  'searchbox',
  'spinbutton',
  'combobox',
  'checkbox',
  'radio',
  'switch',
]);

function hashMaterial(value: unknown): string {
  return createHash('sha256').update(canonicalJson(value)).digest('hex').slice(0, 32);
}

function shortId(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 16);
}

function urlKey(url: string): string {
  try {
    const parsed = new URL(stripFragment(url));
    return `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}${parsed.search}`;
  } catch {
    return url;
  }
}

/** Normalised route pathname; query strings are excluded. */
export function workflowRoutePath(url: string): string {
  try {
    return new URL(stripFragment(url)).pathname.replace(/\/+$/, '') || '/';
  } catch {
    return url;
  }
}

/**
 * Normalise text for stable structural fingerprints: lower-case, collapse
 * whitespace, replace URLs, random-looking ids and numeric runs with stable
 * placeholders, and cap the length. Volatile numbers and ids therefore do not
 * change a fingerprint, while a renamed control or heading does.
 */
export function normalizeWorkflowText(text: string, maxLength = 100): string {
  let value = text.toLowerCase();
  value = value.replace(/https?:\/\/\S+/g, '[url]');
  value = value.replace(/\b[0-9a-f]{8}-[0-9a-f-]{4,}\b/g, '[id]');
  value = value.replace(/\b[0-9a-f]{12,}\b/g, '[id]');
  value = value.replace(/\d+/g, '#');
  value = value.replace(/\s+/g, ' ').trim();
  return value.slice(0, maxLength);
}

function elementStateMaterial(element: DiscoveredElement): unknown {
  return {
    expanded: element.state.expanded,
    selected: element.state.selected,
    checked: element.state.checked,
    disabled: element.disabled,
  };
}

/**
 * Stable structural fingerprint of one discovered page state.
 *
 * Included: route path, normalised title and headings, landmarks, targetable
 * control identities (role, normalised name, section, state, hidden flag),
 * view names/kinds and active flags, dialog presence and form presence.
 * Deliberately excluded: raw DOM ids, full document hashes, timestamps,
 * numeric values, document order (controls are sorted) and volatile content
 * text. An unchanged fingerprint is not proof of visual equivalence.
 */
export function workflowStateFingerprint(
  page: DiscoveredPage,
  options: { route?: string | undefined } = {},
): string {
  const controls = page.elements
    .filter((element) => element.name.length > 0 && (element.targetable || element.role === 'tab'))
    .map((element) => ({
      role: element.role,
      name: normalizeWorkflowText(element.name, 80),
      section: element.section ? normalizeWorkflowText(element.section, 40) : null,
      hidden: element.hidden === true,
      state: elementStateMaterial(element),
    }))
    .map((entry) => canonicalJson(entry))
    .sort();
  const views = (page.views ?? [])
    .map((view) => ({
      kind: view.kind,
      name: normalizeWorkflowText(view.name, 60),
      active: view.active,
    }))
    .map((entry) => canonicalJson(entry))
    .sort();
  const headings = page.headingDetails.slice(0, 12).map((heading) => ({
    level: heading.level,
    text: normalizeWorkflowText(heading.text, 80),
  }));
  return hashMaterial({
    route: options.route ?? workflowRoutePath(page.url),
    title: normalizeWorkflowText(page.title, 80),
    headings,
    landmarks: page.landmarks.map((landmark) => ({
      role: normalizeWorkflowText(landmark.role, 20),
      name: normalizeWorkflowText(landmark.name, 60),
    })),
    controls,
    views,
    dialogOpen: (page.views ?? []).some((view) => view.kind === 'dialog' && view.active),
    formPresent: (page.sections ?? []).some((section) => section.role === 'form'),
  });
}

function actionForElement(element: DiscoveredElement): 'click' | 'type' | 'select' {
  if (element.role === 'combobox' || element.tag === 'select') return 'select';
  if (['textbox', 'searchbox', 'spinbutton'].includes(element.role)) return 'type';
  return 'click';
}

function controlNodeId(pageUrl: string, role: string, name: string): string {
  return `control:${shortId(`${pageUrl}\u0000${role}\u0000${name}`)}`;
}

/**
 * Build the versioned semantic workflow graph from one discovery result.
 * Pure and deterministic: the same discovery yields the same graph.
 */
export function buildWorkflowGraph(discovery: DiscoveryResult): WorkflowGraph {
  const startUrl = discovery.startUrl;
  const origin = (() => {
    try {
      return new URL(startUrl).origin;
    } catch {
      return '';
    }
  })();
  const nodes = new Map<string, WorkflowNode>();
  const edges: WorkflowEdge[] = [];
  const edgeIndex = new Map<string, number>();
  const milestones: WorkflowMilestone[] = [];
  const unknownRelations: string[] = [];
  const stateFingerprints: Record<string, string> = {};
  const pageByUrlKey = new Map<string, DiscoveredPage>();
  for (const page of discovery.pages) pageByUrlKey.set(urlKey(page.url), page);

  const addNode = (node: WorkflowNode): WorkflowNode => {
    const existing = nodes.get(node.id);
    if (existing) {
      // Upgrade an unknown placeholder route once a real page observes it.
      if (existing.provenance === 'unknown' && node.provenance !== 'unknown') {
        nodes.set(node.id, node);
        return node;
      }
      return existing;
    }
    nodes.set(node.id, node);
    return node;
  };

  const addEdge = (edge: Omit<WorkflowEdge, 'id'>): void => {
    const key = `${edge.from}|${edge.to}|${edge.kind}|${edge.control?.role ?? ''}\u0000${edge.control?.name ?? ''}`;
    const existingIndex = edgeIndex.get(key);
    if (existingIndex !== undefined) {
      const existing = edges[existingIndex]!;
      // Keep the strongest provenance and merge evidence.
      if (edge.confidence > existing.confidence) {
        existing.provenance = edge.provenance;
        existing.confidence = edge.confidence;
        existing.evidence = [...new Set([...existing.evidence, ...edge.evidence])].slice(0, 8);
      } else {
        existing.evidence = [...new Set([...existing.evidence, ...edge.evidence])].slice(0, 8);
      }
      return;
    }
    const id = `edge:${String(edges.length + 1).padStart(4, '0')}`;
    const stored: WorkflowEdge = { id, ...edge, evidence: [...new Set(edge.evidence)].slice(0, 8) };
    edgeIndex.set(key, edges.length);
    edges.push(stored);
  };

  const ensureRouteNode = (
    routePath: string,
    provenance: RelationshipProvenance,
    evidence: string[],
  ): WorkflowNode =>
    addNode({
      id: `route:${routePath}`,
      kind: 'route',
      label: routePath,
      route: routePath,
      provenance,
      confidence: PROVENANCE_CONFIDENCE[provenance],
      evidence,
    });

  const ensureControlNode = (
    page: DiscoveredPage,
    role: string,
    name: string,
    element?: DiscoveredElement,
  ): WorkflowNode => {
    const id = controlNodeId(page.url, role, name);
    const existing = nodes.get(id);
    if (existing) return existing;
    const evidence = element
      ? [`discovered element ${role} "${name}"`]
      : [`referenced by DOM markup on ${page.url}`];
    return addNode({
      id,
      kind: 'control',
      label: name || role,
      pageUrl: page.url,
      role,
      name,
      controlKey: elementKey({ role, name }),
      action: element ? actionForElement(element) : 'click',
      targetable: element?.targetable ?? false,
      sensitive: element?.sensitive ?? false,
      hidden: element?.hidden ?? false,
      ...(element?.view ? { viewId: element.view } : {}),
      provenance: element ? 'observed' : 'declared',
      confidence: element ? 1 : PROVENANCE_CONFIDENCE.declared,
      evidence,
    });
  };

  const pushUnknown = (message: string): void => {
    if (unknownRelations.length < 60 && !unknownRelations.includes(message)) {
      unknownRelations.push(message);
    }
  };

  for (const page of discovery.pages) {
    const routePath = workflowRoutePath(page.url);
    stateFingerprints[page.url] = workflowStateFingerprint(page, { route: routePath });
    const pageNodeId = `page:${page.url}`;
    const pageUrl = page.url;
    addNode({
      id: pageNodeId,
      kind: 'page',
      label: page.title || routePath,
      url: pageUrl,
      pageUrl,
      stateFingerprint: stateFingerprints[pageUrl],
      headings: page.headings.slice(0, 12),
      provenance: 'observed',
      confidence: 1,
      evidence: [`discovered page at depth ${page.depth}`],
    });
    const routeNode = ensureRouteNode(routePath, 'observed', [
      `page ${pageUrl} observed at ${routePath}`,
    ]);
    addEdge({
      from: pageNodeId,
      to: routeNode.id,
      kind: 'located-at',
      provenance: 'observed',
      confidence: 1,
      evidence: [`route ${routePath}`],
    });

    // Views and declared/observed reveals.
    const viewNodes = new Map<string, WorkflowNode>();
    for (const view of page.views ?? []) {
      const node = addNode({
        id: `view:${view.id}`,
        kind: 'view',
        label: view.name,
        pageUrl,
        viewId: view.id,
        viewKind: view.kind,
        active: view.active,
        provenance: 'observed',
        confidence: 1,
        evidence: [`${view.kind} view in page DOM (${view.active ? 'active' : 'inactive'})`],
      });
      viewNodes.set(view.id, node);
      addEdge({
        from: pageNodeId,
        to: node.id,
        kind: 'contains',
        provenance: 'observed',
        confidence: 1,
        evidence: [`view present in discovered DOM`],
      });
      if (!view.active && view.control === null) {
        pushUnknown(`${pageUrl}: view "${view.name}" is inactive and has no control`);
      }
      for (const prerequisite of view.controlRequires ?? []) {
        const prerequisiteNode = ensureControlNode(page, prerequisite.role, prerequisite.name);
        const controlNode =
          view.control === null
            ? undefined
            : ensureControlNode(page, view.control.role, view.control.name);
        if (controlNode) {
          addEdge({
            from: controlNode.id,
            to: prerequisiteNode.id,
            kind: 'requires',
            provenance: 'declared',
            confidence: PROVENANCE_CONFIDENCE.declared,
            evidence: [`view control requires ${prerequisite.role} "${prerequisite.name}"`],
            control: view.control,
          });
          if (!prerequisiteNode.targetable) {
            pushUnknown(
              `${pageUrl}: control "${view.control?.name}" has prerequisite "${prerequisite.role} ${prerequisite.name}" that is not targetable`,
            );
          }
        }
      }
    }
    for (const transition of page.transitions ?? []) {
      const viewNode =
        viewNodes.get(transition.to) ??
        addNode({
          id: `view:${transition.to}`,
          kind: 'view',
          label: transition.to,
          pageUrl,
          viewId: transition.to,
          provenance: 'declared',
          confidence: PROVENANCE_CONFIDENCE.declared,
          evidence: [`transition target ${transition.to}`],
        });
      const element = page.elements.find(
        (candidate) =>
          candidate.role === transition.control.role && candidate.name === transition.control.name,
      );
      const controlNode = ensureControlNode(
        page,
        transition.control.role,
        transition.control.name,
        element,
      );
      const provenance: RelationshipProvenance = transition.observed ? 'observed' : 'declared';
      const evidence = transition.evidence
        ? [
            `transition ${transition.from} -> ${transition.to}`,
            `fingerprint ${transition.evidence.before} -> ${transition.evidence.after}`,
            `changed=${transition.evidence.changed}, restored=${transition.evidence.restored}`,
          ]
        : [`declared transition by ${transition.control.role} "${transition.control.name}"`];
      addEdge({
        from: controlNode.id,
        to: viewNode.id,
        kind: 'reveals',
        provenance,
        confidence: PROVENANCE_CONFIDENCE[provenance],
        evidence,
        control: transition.control,
      });
    }

    // Controls, prerequisites, links and navigation.
    const linkTargetsByLabel = new Map<string, Set<string>>();
    for (const element of page.elements) {
      if (element.name.length === 0) continue;
      if (
        element.role === 'generic' ||
        element.role === 'none' ||
        element.role === 'presentation'
      ) {
        continue;
      }
      const node = ensureControlNode(page, element.role, element.name, element);
      if (element.hidden && !element.requires) {
        pushUnknown(`${pageUrl}: "${element.role} ${element.name}" is hidden with no prerequisite`);
      }
      if (!element.targetable && !element.sensitive && !element.hidden) {
        pushUnknown(
          `${pageUrl}: "${element.role} ${element.name}" cannot be targeted unambiguously`,
        );
      }
      for (const prerequisite of element.requiresChain ?? []) {
        const prerequisiteNode = ensureControlNode(page, prerequisite.role, prerequisite.name);
        addEdge({
          from: node.id,
          to: prerequisiteNode.id,
          kind: 'requires',
          provenance: 'declared',
          confidence: PROVENANCE_CONFIDENCE.declared,
          evidence: [`DOM prerequisite chain for "${element.name}"`],
          control: { role: element.role, name: element.name },
        });
        if (!prerequisiteNode.targetable) {
          pushUnknown(
            `${pageUrl}: "${element.role} ${element.name}" requires "${prerequisite.role} ${prerequisite.name}" that is not targetable`,
          );
        }
      }
      if (element.href !== null && (element.role === 'link' || element.tag === 'a')) {
        let href: string;
        try {
          href = stripFragment(element.href);
        } catch {
          continue;
        }
        let hrefOrigin: string;
        try {
          hrefOrigin = new URL(href).origin;
        } catch {
          continue;
        }
        if (hrefOrigin !== origin) {
          pushUnknown(
            `${pageUrl}: off-origin link "${element.name}" is not traversable by discovery`,
          );
          continue;
        }
        const targetPage = pageByUrlKey.get(urlKey(href));
        if (targetPage) {
          const observedFromHere = targetPage.parentUrl === page.url;
          const provenance: RelationshipProvenance = observedFromHere ? 'observed' : 'declared';
          addEdge({
            from: node.id,
            to: `page:${targetPage.url}`,
            kind: 'navigates',
            provenance,
            confidence: PROVENANCE_CONFIDENCE[provenance],
            evidence: [
              `href=${workflowRoutePath(href)}`,
              observedFromHere
                ? 'target page was discovered from this page'
                : 'declared link to a discovered page',
            ],
            control: { role: element.role, name: element.name },
          });
          const label = normalizeWorkflowText(element.name, 80);
          const targets = linkTargetsByLabel.get(label) ?? new Set<string>();
          targets.add(targetPage.url);
          linkTargetsByLabel.set(label, targets);
        } else {
          const targetRoute = workflowRoutePath(href);
          const targetRouteNode = ensureRouteNode(targetRoute, 'unknown', [
            `referenced by href on ${pageUrl}; target not discovered`,
          ]);
          addEdge({
            from: node.id,
            to: targetRouteNode.id,
            kind: 'navigates',
            provenance: 'unknown',
            confidence: PROVENANCE_CONFIDENCE.unknown,
            evidence: [
              `href=${targetRoute}`,
              'target not discovered within page, depth or time bounds',
            ],
            control: { role: element.role, name: element.name },
          });
          pushUnknown(
            `${pageUrl}: link "${element.name}" points to ${targetRoute}, not discovered`,
          );
        }
      }
    }

    // Infinitely bounded alternative routes: same visible label, different targets.
    for (const [label, targets] of linkTargetsByLabel) {
      const urls = [...targets];
      if (urls.length < 2) continue;
      for (let left = 0; left < urls.length; left += 1) {
        for (let right = left + 1; right < urls.length; right += 1) {
          addEdge({
            from: `page:${urls[left]}`,
            to: `page:${urls[right]}`,
            kind: 'alternative',
            provenance: 'inferred',
            confidence: PROVENANCE_CONFIDENCE.inferred,
            evidence: [`links labelled "${label}" lead to different pages`],
          });
        }
      }
    }

    // Forms: inferred grouping of controls inside a form landmark.
    let formIndex = 0;
    for (const section of page.sections ?? []) {
      if (section.role !== 'form') continue;
      formIndex += 1;
      const formNode = addNode({
        id: `form:${shortId(`${pageUrl}\u0000${formIndex}`)}`,
        kind: 'form',
        label: section.name || `Form ${formIndex}`,
        pageUrl,
        provenance: 'observed',
        confidence: 1,
        evidence: [`form landmark "${section.name || `Form ${formIndex}`}" in page DOM`],
      });
      const members = new Set(section.elements);
      const elementsInForm = page.elements.filter(
        (element) => element.name.length > 0 && members.has(elementKey(element)),
      );
      const fieldKeys: string[] = [];
      const advanceKeys: string[] = [];
      for (const element of elementsInForm) {
        const control = ensureControlNode(page, element.role, element.name, element);
        addEdge({
          from: formNode.id,
          to: control.id,
          kind: 'contains',
          provenance: 'inferred',
          confidence: PROVENANCE_CONFIDENCE.inferred,
          evidence: [`control "${element.name}" is inside the form landmark`],
        });
        if (FIELD_ROLES.has(element.role) || element.tag === 'select') {
          fieldKeys.push(elementKey(element));
          continue;
        }
        if (element.sensitive) {
          addEdge({
            from: formNode.id,
            to: control.id,
            kind: 'submits',
            provenance: 'inferred',
            confidence: PROVENANCE_CONFIDENCE.inferred,
            evidence: [`sensitive/submit control "${element.name}" inside form; not actionable`],
          });
          continue;
        }
        if (element.role === 'button' && FORWARD_FORM_CONTROL.test(element.name.trim())) {
          advanceKeys.push(elementKey(element));
          addEdge({
            from: formNode.id,
            to: control.id,
            kind: 'advances',
            provenance: 'inferred',
            confidence: 0.45,
            evidence: [`button "${element.name}" follows form fields in DOM order`],
          });
          if (control.targetable) {
            milestones.push({
              id: `milestone:action:${control.id}`,
              kind: 'action',
              label: element.name,
              pageUrl,
              controls: [elementKey(element)],
              provenance: 'inferred',
              confidence: 0.45,
              evidence: [`inferred forward control inside form "${formNode.label}"`],
            });
          }
        }
      }
      milestones.push({
        id: `milestone:form:${formNode.id}`,
        kind: 'form',
        label: `Form: ${formNode.label}`,
        pageUrl,
        controls: [...fieldKeys, ...advanceKeys],
        provenance: 'inferred',
        confidence: PROVENANCE_CONFIDENCE.inferred,
        evidence: [`field grouping inferred from form landmark "${formNode.label}"`],
      });
    }

    // Entry, view and action milestones (bounded).
    milestones.push({
      id: `milestone:entry:${pageUrl}`,
      kind: 'entry',
      label: `Open ${page.title || routePath}`,
      pageUrl,
      controls: [],
      provenance: 'observed',
      confidence: 1,
      evidence: [`discovered page ${pageUrl}`],
    });
    for (const view of page.views ?? []) {
      if (view.active || view.control === null) continue;
      const transition = (page.transitions ?? []).find(
        (candidate) =>
          candidate.to === view.id &&
          candidate.control.role === view.control?.role &&
          candidate.control.name === view.control.name,
      );
      const provenance: RelationshipProvenance = transition?.observed ? 'observed' : 'declared';
      milestones.push({
        id: `milestone:view:${view.id}`,
        kind: 'view',
        label: `Open ${view.name}`,
        pageUrl,
        controls: [elementKey(view.control)],
        provenance,
        confidence: PROVENANCE_CONFIDENCE[provenance],
        evidence: [`${view.kind} view revealed by ${view.control.role} "${view.control.name}"`],
      });
    }
    if (milestones.length < 120) {
      for (const element of page.elements) {
        if (milestones.length >= 120) break;
        if (element.role !== 'button' || !element.targetable || element.sensitive) continue;
        if (element.name.length === 0) continue;
        const control = ensureControlNode(page, element.role, element.name, element);
        const id = `milestone:action:${control.id}`;
        if (milestones.some((milestone) => milestone.id === id)) continue;
        milestones.push({
          id,
          kind: 'action',
          label: element.name,
          pageUrl,
          controls: [elementKey(element)],
          provenance: 'observed',
          confidence: 1,
          evidence: ['targetable non-sensitive button'],
        });
      }
    }
  }

  // Duplicate routes: same pathname under different discovered URLs.
  const byRoute = new Map<string, string[]>();
  for (const page of discovery.pages) {
    const route = workflowRoutePath(page.url);
    const list = byRoute.get(route) ?? [];
    list.push(page.url);
    byRoute.set(route, list);
  }
  const duplicateRoutes = [...byRoute.values()].filter((urls) => urls.length > 1);

  // Page-graph cycles through navigation edges.
  const adjacency = new Map<string, string[]>();
  const nodeById = nodes;
  for (const edge of edges) {
    if (edge.kind !== 'navigates') continue;
    const source = nodeById.get(edge.from);
    const target = nodeById.get(edge.to);
    if (source?.pageUrl && target?.kind === 'page' && target.url) {
      const list = adjacency.get(source.pageUrl) ?? [];
      if (!list.includes(target.url)) list.push(target.url);
      adjacency.set(source.pageUrl, list);
    }
  }
  const cycles: string[][] = [];
  const cycleKeys = new Set<string>();
  const color = new Map<string, 0 | 1 | 2>();
  const stack: string[] = [];
  const visit = (url: string): void => {
    if (cycles.length >= 5) return;
    color.set(url, 1);
    stack.push(url);
    for (const next of adjacency.get(url) ?? []) {
      const state = color.get(next) ?? 0;
      if (state === 1) {
        const start = stack.indexOf(next);
        const cycle = [...stack.slice(start), next];
        const key = [...new Set(cycle)].sort().join('|');
        if (!cycleKeys.has(key)) {
          cycleKeys.add(key);
          cycles.push(cycle);
        }
      } else if (state === 0) {
        visit(next);
      }
    }
    stack.pop();
    color.set(url, 2);
  };
  for (const page of discovery.pages) {
    if ((color.get(page.url) ?? 0) === 0) visit(page.url);
  }

  const edgesByProvenance: Record<RelationshipProvenance, number> = {
    observed: 0,
    declared: 0,
    inferred: 0,
    unknown: 0,
  };
  for (const edge of edges) edgesByProvenance[edge.provenance] += 1;

  const nodeList = [...nodes.values()];
  return {
    version: WORKFLOW_GRAPH_VERSION,
    startUrl,
    origin,
    stateFingerprints,
    nodes: nodeList,
    edges,
    milestones,
    diagnostics: {
      pages: discovery.pages.length,
      views: nodeList.filter((node) => node.kind === 'view').length,
      forms: nodeList.filter((node) => node.kind === 'form').length,
      controls: nodeList.filter((node) => node.kind === 'control').length,
      milestones: milestones.length,
      edgesByProvenance,
      unknownRelations: [...unknownRelations],
      duplicateRoutes,
      cycles,
    },
  };
}

// ---------------------------------------------------------------------------
// Workflow planning
// ---------------------------------------------------------------------------

export interface WorkflowAction {
  controlKey: string;
  role: string;
  name: string;
  pageUrl: string;
  action: 'click' | 'type' | 'select';
  milestoneId: string | null;
  prerequisiteKeys: string[];
  provenance: RelationshipProvenance;
  reasons: string[];
}

export interface WorkflowCandidate {
  id: string;
  kind: 'form' | 'page';
  pageUrl: string;
  score: number;
  matchedTerms: string[];
  milestones: WorkflowMilestone[];
  actions: WorkflowAction[];
  completion: { detected: boolean; matchedTerms: string[]; totalTerms: number };
  skippedSensitive: number;
}

export interface WorkflowPlan {
  objective: string;
  terms: string[];
  candidates: WorkflowCandidate[];
  selected: WorkflowCandidate | null;
  skipped: Array<{ role: string; name: string; pageUrl: string; reason: string }>;
}

export interface WorkflowPlanOptions {
  /** Upper bound for actions in one candidate. Default 8. */
  maxActions?: number | undefined;
}

export interface WorkflowPlanSummary {
  graphVersion: number;
  candidateCount: number;
  selectedCandidateId: string | null;
  selectedKind: 'form' | 'page' | null;
  selectedPageUrl: string | null;
  selectedActions: number;
  selectedMilestones: number;
  edgesByProvenance: Record<RelationshipProvenance, number>;
  skippedSensitive: number;
  completionDetected: boolean;
}

function tokens(text: string): Set<string> {
  return new Set((text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).map(normalizeObjectiveTerm));
}

function matchedIn(text: string, terms: readonly string[]): string[] {
  if (terms.length === 0) return [];
  const set = tokens(text);
  return terms.filter((term) => set.has(term));
}

interface GraphIndex {
  nodeById: Map<string, WorkflowNode>;
  requires: Map<string, string[]>;
  formContains: Map<string, string[]>;
  formAdvances: Map<string, string[]>;
  milestoneByControl: Map<string, WorkflowMilestone>;
}

function indexGraph(graph: WorkflowGraph): GraphIndex {
  const nodeById = new Map(graph.nodes.map((node) => [node.id, node]));
  const requires = new Map<string, string[]>();
  const formContains = new Map<string, string[]>();
  const formAdvances = new Map<string, string[]>();
  const milestoneByControl = new Map<string, WorkflowMilestone>();
  for (const edge of graph.edges) {
    if (edge.kind === 'requires') {
      const list = requires.get(edge.from) ?? [];
      list.push(edge.to);
      requires.set(edge.from, list);
    } else if (edge.kind === 'contains' && nodeById.get(edge.from)?.kind === 'form') {
      const list = formContains.get(edge.from) ?? [];
      list.push(edge.to);
      formContains.set(edge.from, list);
    } else if (edge.kind === 'advances' && nodeById.get(edge.from)?.kind === 'form') {
      const list = formAdvances.get(edge.from) ?? [];
      list.push(edge.to);
      formAdvances.set(edge.from, list);
    }
  }
  for (const milestone of graph.milestones) {
    for (const key of milestone.controls) {
      const existing = milestoneByControl.get(key);
      if (!existing || milestone.kind === 'form' || milestone.kind === 'view') {
        milestoneByControl.set(key, milestone);
      }
    }
  }
  return { nodeById, requires, formContains, formAdvances, milestoneByControl };
}

/** Prerequisite control nodes for a control, outermost first, bounded and acyclic. */
function prerequisiteNodes(index: GraphIndex, nodeId: string): WorkflowNode[] {
  const result: WorkflowNode[] = [];
  const seen = new Set<string>([nodeId]);
  const walk = (id: string): void => {
    for (const prerequisiteId of index.requires.get(id) ?? []) {
      if (seen.has(prerequisiteId) || result.length >= 6) continue;
      seen.add(prerequisiteId);
      // Visit the prerequisite's own prerequisites first (outermost first).
      walk(prerequisiteId);
      const node = index.nodeById.get(prerequisiteId);
      if (node) result.push(node);
    }
  };
  walk(nodeId);
  return result;
}

function buildActionsFor(
  index: GraphIndex,
  control: WorkflowNode,
  options: {
    reasons: string[];
    provenance: RelationshipProvenance;
    actions: WorkflowAction[];
    skipped: WorkflowPlan['skipped'];
    maxActions: number;
  },
): boolean {
  if (options.actions.length >= options.maxActions) return false;
  if (!control.targetable || control.sensitive || !control.name || !control.pageUrl) {
    options.skipped.push({
      role: control.role ?? 'control',
      name: control.name ?? control.label,
      pageUrl: control.pageUrl ?? '',
      reason: control.sensitive ? 'sensitive or consequential control' : 'not targetable',
    });
    return false;
  }
  const prerequisites: WorkflowAction[] = [];
  for (const prerequisite of prerequisiteNodes(index, control.id)) {
    if (!prerequisite.targetable || prerequisite.sensitive || !prerequisite.name) {
      const label = `${prerequisite.role ?? 'control'} "${prerequisite.name ?? prerequisite.label}"`;
      options.skipped.push({
        role: control.role ?? 'control',
        name: control.name,
        pageUrl: control.pageUrl,
        reason: prerequisite.sensitive
          ? `prerequisite ${label} is sensitive or consequential`
          : `prerequisite ${label} is not targetable`,
      });
      return false;
    }
    if (
      options.actions.some((action) => action.controlKey === prerequisite.controlKey) ||
      prerequisites.some((action) => action.controlKey === prerequisite.controlKey)
    ) {
      continue;
    }
    const milestone = index.milestoneByControl.get(prerequisite.controlKey ?? '');
    prerequisites.push({
      controlKey: prerequisite.controlKey ?? '',
      role: prerequisite.role ?? 'button',
      name: prerequisite.name,
      pageUrl: prerequisite.pageUrl ?? control.pageUrl,
      action: prerequisite.action ?? 'click',
      milestoneId: milestone?.id ?? null,
      prerequisiteKeys: [],
      provenance: 'declared',
      reasons: [`prerequisite for "${control.name}"`],
    });
  }
  if (control.hidden && prerequisites.length === 0) {
    options.skipped.push({
      role: control.role ?? 'control',
      name: control.name,
      pageUrl: control.pageUrl,
      reason: 'hidden in default state with no demonstrated prerequisite',
    });
    return false;
  }
  const needed = prerequisites.length + 1;
  if (options.actions.length + needed > options.maxActions) return false;
  const existingKeys = new Set(options.actions.map((action) => action.controlKey));
  for (const action of prerequisites) {
    if (!existingKeys.has(action.controlKey)) {
      options.actions.push(action);
      existingKeys.add(action.controlKey);
    }
  }
  if (existingKeys.has(control.controlKey ?? '')) return true;
  const milestone = index.milestoneByControl.get(control.controlKey ?? '');
  options.actions.push({
    controlKey: control.controlKey ?? '',
    role: control.role ?? 'button',
    name: control.name,
    pageUrl: control.pageUrl,
    action: control.action ?? 'click',
    milestoneId: milestone?.id ?? null,
    prerequisiteKeys: prerequisites.map((action) => action.controlKey),
    provenance: options.provenance,
    reasons: options.reasons,
  });
  return true;
}

function scoredCandidate(
  candidate: Omit<WorkflowCandidate, 'score' | 'matchedTerms' | 'completion'>,
  sources: Array<{ text: string; weight: number }>,
  terms: readonly string[],
): WorkflowCandidate {
  const weights = new Map<string, number>();
  for (const source of sources) {
    for (const term of matchedIn(source.text, terms)) {
      weights.set(term, Math.max(weights.get(term) ?? 0, source.weight));
    }
  }
  const matchedTerms = terms.filter((term) => weights.has(term));
  const score =
    matchedTerms.reduce((sum, term) => sum + (weights.get(term) ?? 0), 0) +
    candidate.actions.length * 0.01;
  return {
    ...candidate,
    score: Math.round(score * 1000) / 1000,
    matchedTerms,
    completion: {
      detected:
        candidate.actions.length > 0 &&
        (terms.length === 0 || matchedTerms.length === terms.length),
      matchedTerms,
      totalTerms: terms.length,
    },
  };
}

/**
 * Derive deterministic candidate workflows for an objective. Decisions are
 * transparent: each action has a reason and provenance, sensitive controls are
 * skipped with a reason, and milestones are bounded. Returns every candidate
 * sorted by score (ties: form before page, then id) and the selected one.
 */
export function planWorkflow(
  graph: WorkflowGraph,
  objective: string,
  options: WorkflowPlanOptions = {},
): WorkflowPlan {
  const maxActions = Math.max(1, Math.min(32, options.maxActions ?? 8));
  const text = objective.trim().slice(0, 500);
  const terms = objectiveTerms(text);
  const index = indexGraph(graph);
  const skipped: WorkflowPlan['skipped'] = [];
  const candidates: WorkflowCandidate[] = [];
  const controlNodes = graph.nodes.filter((node) => node.kind === 'control');
  const pageNodes = new Map(
    graph.nodes.filter((node) => node.kind === 'page').map((node) => [node.url ?? '', node]),
  );

  for (const [pageUrl, pageNode] of pageNodes) {
    const controls = controlNodes.filter((node) => node.pageUrl === pageUrl);
    const pageText = [pageNode.label, ...(pageNode.headings ?? [])].join(' ');
    const forms = graph.nodes.filter((node) => node.kind === 'form' && node.pageUrl === pageUrl);

    // 1. Form workflow candidate: fields in DOM order, then the first safe
    //    inferred forward control (if any).
    for (const form of forms) {
      const actions: WorkflowAction[] = [];
      const sources: Array<{ text: string; weight: number }> = [
        { text: pageText, weight: 1 },
        { text: form.label, weight: 2 },
      ];
      let skippedSensitive = 0;
      const fieldIds = index.formContains.get(form.id) ?? [];
      for (const controlId of fieldIds) {
        const control = index.nodeById.get(controlId);
        if (!control || !(FIELD_ROLES.has(control.role ?? '') || control.role === 'combobox')) {
          if (control?.sensitive) skippedSensitive += 1;
          continue;
        }
        if (control.sensitive) {
          skippedSensitive += 1;
          continue;
        }
        const reasons = ['form field in inferred DOM order'];
        if (
          buildActionsFor(index, control, {
            reasons,
            provenance: 'observed',
            actions,
            skipped,
            maxActions,
          })
        ) {
          sources.push({ text: control.name ?? '', weight: 2 });
        }
      }
      for (const controlId of index.formAdvances.get(form.id) ?? []) {
        const control = index.nodeById.get(controlId);
        if (!control) continue;
        if (control.sensitive) {
          skippedSensitive += 1;
          continue;
        }
        // Only one forward control per form candidate: a second click could
        // move through state the discovery snapshot never observed.
        const added = buildActionsFor(index, control, {
          reasons: ['inferred forward control after form fields'],
          provenance: 'inferred',
          actions,
          skipped,
          maxActions,
        });
        if (added) {
          sources.push({ text: control.name ?? '', weight: 2 });
          break;
        }
      }
      if (actions.length === 0) continue;
      const formMilestone = graph.milestones.find(
        (milestone) =>
          milestone.kind === 'form' && milestone.id.includes(form.id.slice('form:'.length)),
      );
      const milestones: WorkflowMilestone[] = [];
      if (formMilestone) milestones.push(formMilestone);
      for (const action of actions) {
        if (action.provenance !== 'inferred') continue;
        const milestone = graph.milestones.find(
          (entry) =>
            entry.kind === 'action' &&
            entry.pageUrl === pageUrl &&
            entry.controls.includes(action.controlKey),
        );
        if (milestone && !milestones.some((entry) => entry.id === milestone.id)) {
          milestones.push(milestone);
        }
      }
      candidates.push(
        scoredCandidate(
          {
            id: `form:${form.id}`,
            kind: 'form',
            pageUrl,
            milestones,
            actions,
            skippedSensitive,
          },
          sources,
          terms,
        ),
      );
    }

    // 2. Page candidate: safe controls whose labels match the objective,
    //    prerequisites first, no duplicate controls, no navigation links.
    {
      const actions: WorkflowAction[] = [];
      const sources: Array<{ text: string; weight: number }> = [{ text: pageText, weight: 1 }];
      let skippedSensitive = 0;
      const matchedControls = controls
        .map((control, order) => ({
          control,
          order,
          terms: matchedIn(`${control.name ?? ''} ${control.label}`, terms),
        }))
        .filter((entry) => entry.terms.length > 0 && entry.control.role !== 'link')
        .sort((left, right) => {
          const firstLeft = Math.min(...left.terms.map((term) => terms.indexOf(term)));
          const firstRight = Math.min(...right.terms.map((term) => terms.indexOf(term)));
          return (
            right.terms.length - left.terms.length ||
            firstLeft - firstRight ||
            left.order - right.order
          );
        });
      for (const entry of matchedControls) {
        if (entry.control.sensitive) {
          skippedSensitive += 1;
          continue;
        }
        const added = buildActionsFor(index, entry.control, {
          reasons: [`matches objective term(s): ${entry.terms.join(', ')}`],
          provenance: 'observed',
          actions,
          skipped,
          maxActions,
        });
        if (added) {
          sources.push({ text: entry.control.name ?? '', weight: 2 });
        }
      }
      if (actions.length > 0) {
        const milestones = graph.milestones
          .filter((milestone) =>
            milestone.controls.some((key) => actions.some((action) => action.controlKey === key)),
          )
          .slice(0, 6);
        candidates.push(
          scoredCandidate(
            {
              id: `page:${pageUrl}`,
              kind: 'page',
              pageUrl,
              milestones,
              actions,
              skippedSensitive,
            },
            sources,
            terms,
          ),
        );
      }
    }
  }

  candidates.sort(
    (left, right) =>
      right.score - left.score ||
      (left.kind === right.kind ? 0 : left.kind === 'form' ? -1 : 1) ||
      left.id.localeCompare(right.id),
  );
  const selected =
    terms.length === 0
      ? null
      : (candidates.find(
          (candidate) =>
            candidate.actions.length > 0 &&
            candidate.matchedTerms.length > 0 &&
            candidate.completion.detected,
        ) ??
        candidates.find(
          (candidate) => candidate.actions.length > 0 && candidate.matchedTerms.length > 0,
        ) ??
        null);
  return { objective: text, terms, candidates, selected, skipped: skipped.slice(0, 40) };
}

/** Compact summary attached to Director plans and CLI/CI output. */
export function summarizeWorkflowPlan(
  graph: WorkflowGraph,
  plan: WorkflowPlan,
): WorkflowPlanSummary {
  const selected = plan.selected;
  return {
    graphVersion: graph.version,
    candidateCount: plan.candidates.length,
    selectedCandidateId: selected?.id ?? null,
    selectedKind: selected?.kind ?? null,
    selectedPageUrl: selected?.pageUrl ?? null,
    selectedActions: selected?.actions.length ?? 0,
    selectedMilestones: selected?.milestones.length ?? 0,
    edgesByProvenance: { ...graph.diagnostics.edgesByProvenance },
    skippedSensitive: selected?.skippedSensitive ?? 0,
    completionDetected: selected?.completion.detected ?? false,
  };
}

/**
 * Safe forward controls inferred for a page's forms, in graph order. The
 * Director uses this to close a form scene with one bounded advance click;
 * callers must still verify the element is targetable, reachable and visible
 * on the live page snapshot before planning it.
 */
export function formAdvanceControls(
  graph: WorkflowGraph,
  pageUrl: string,
): Array<{
  controlKey: string;
  role: string;
  name: string;
  formId: string;
  formLabel: string;
  provenance: RelationshipProvenance;
  confidence: number;
}> {
  const index = indexGraph(graph);
  const result: Array<{
    controlKey: string;
    role: string;
    name: string;
    formId: string;
    formLabel: string;
    provenance: RelationshipProvenance;
    confidence: number;
  }> = [];
  for (const form of graph.nodes) {
    if (form.kind !== 'form' || form.pageUrl !== pageUrl) continue;
    for (const edge of graph.edges) {
      if (edge.kind !== 'advances' || edge.from !== form.id) continue;
      const control = index.nodeById.get(edge.to);
      if (!control || !control.targetable || control.sensitive || !control.controlKey) continue;
      if (result.some((entry) => entry.controlKey === control.controlKey)) continue;
      result.push({
        controlKey: control.controlKey,
        role: control.role ?? 'button',
        name: control.name ?? control.label,
        formId: form.id,
        formLabel: form.label,
        provenance: edge.provenance,
        confidence: edge.confidence,
      });
    }
  }
  return result;
}
