import type { ElementQuery, GroundingEvidence } from '@journey/protocol';
import type { AxNode, AxSnapshot, AxSource } from './perception/ax.js';
import type { DesktopWindow } from './surface.js';

/** A point in physical screen pixels. Negative coordinates are valid off the primary monitor. */
export interface GroundingPoint {
  x: number;
  y: number;
}

/** A rectangle in physical screen pixels, relative to the screen origin. */
export interface GroundingBounds extends GroundingPoint {
  width: number;
  height: number;
}

/**
 * The fine-grained evidence level of one resolution, mirroring the journal's
 * strategy enum. This AX resolver returns the first three; the vision resolver
 * returns the last two.
 */
export type GroundingStrategy = GroundingEvidence['strategy'];

/** Coarse confidence recorded next to a strategy in the journal. */
export type GroundingConfidence = GroundingEvidence['confidence'];

/**
 * Why a target could not be resolved to exactly one usable point. `offscreen`
 * covers both a matching node scrolled out of view and a front window outside
 * the captured screen frame.
 */
export type GroundingRefusalKind =
  'not-found' | 'ambiguous' | 'disabled' | 'offscreen' | 'stale-window';

/** The part of a matched node safe to journal or show back to a model. */
export interface AxNodeExcerpt {
  role: string;
  name: string;
  bounds: GroundingBounds;
  automationId?: string;
}

/** A target resolved to one concrete point. */
export interface GroundingSuccess {
  ok: true;
  /** Center of the matched node's bounds, rounded to whole pixels. */
  point: GroundingPoint;
  node: AxNodeExcerpt;
  strategy: GroundingStrategy;
  confidence: GroundingConfidence;
}

/** A target that was refused instead of guessed. */
export interface GroundingRefusal {
  ok: false;
  kind: GroundingRefusalKind;
  /** Why it was refused; safe to journal or feed back to a model. */
  detail: string;
  /** Every usable identity match, in tree order, when the refusal is ambiguity. */
  candidates?: AxNodeExcerpt[];
}

export type GroundingResult = GroundingSuccess | GroundingRefusal;

/**
 * Whether an accessibility refusal may degrade to the pixel fallback.
 *
 * Only `not-found` is eligible: the tree had no usable answer for the target.
 * A tree that found the target and refused it - ambiguous, disabled, offscreen
 * or a stale window - is a disagreement the weaker pixel path must not
 * override by picking a winner or rewriting the reason.
 */
export function allowsVisionFallback(refusal: GroundingRefusal): boolean {
  return refusal.kind === 'not-found';
}

/**
 * How much to trust each strategy. An AX match with a role is strong evidence,
 * a name-only match is weaker, and a vision match is only as good as its
 * verifier.
 */
const CONFIDENCE_BY_STRATEGY: Record<GroundingStrategy, GroundingConfidence> = {
  'ax-exact': 'high',
  'ax-normalized': 'high',
  'ax-unique-name': 'medium',
  'vision-verified': 'medium',
  'vision-unverified': 'low',
};

/** The coarse confidence the journal records for a strategy. */
export function confidenceForStrategy(strategy: GroundingStrategy): GroundingConfidence {
  return CONFIDENCE_BY_STRATEGY[strategy];
}

/**
 * Remove Windows accelerator markers while keeping literal ampersands. `&&`
 * displays one literal "&"; a single "&" before a non-space character marks an
 * accelerator unless it sits between two word characters. "Properties (&P)"
 * keeps "P" and "R&D" stays distinct from "RD". A mid-word accelerator such
 * as "E&xit" is treated as a literal ampersand.
 */
function stripAccelerators(name: string): string {
  return name.replace(/&&|(?<!\w)&(?=\S)/g, (match) => (match === '&&' ? '&' : ''));
}

/**
 * Normalize an accessible name for semantic comparison. Real toolkits differ in
 * ways that do not change meaning: casing, runs of whitespace, accelerator
 * markers and a trailing ellipsis that means "opens a dialog". Literal
 * ampersands are kept, so two different names stay different - the comparison
 * is equality after normalization, never fuzzy matching.
 */
export function normalizeAxName(name: string): string {
  return stripAccelerators(name)
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/(?:\.\.\.|\u2026)$/, '')
    .trimEnd()
    .toLowerCase();
}

function normalizeWindowTitle(title: string): string {
  return title.replace(/\s+/g, ' ').trim().toLowerCase();
}

/** Window titles are matched as a case-insensitive substring, like window actions. */
function titleMatches(title: string, match: string): boolean {
  return normalizeWindowTitle(title).includes(normalizeWindowTitle(match));
}

/** Application identities compare case-insensitively; they are names, not paths. */
function sameApp(left: string, right: string): boolean {
  return left.toLowerCase() === right.toLowerCase();
}

/** Two window records describe the same window: same app, and same handle when both know it. */
export function sameWindowIdentity(left: DesktopWindow, right: DesktopWindow): boolean {
  if (!sameApp(left.app, right.app)) return false;
  if (left.handle !== undefined && right.handle !== undefined && left.handle !== right.handle) {
    return false;
  }
  return true;
}

/** Every node of a tree, parents before children. */
export function flattenAxNodes(nodes: AxNode[]): AxNode[] {
  return nodes.flatMap((node) => [node, ...flattenAxNodes(node.children)]);
}

/** The part of a node safe to journal or show back to a model. */
export function excerptOfNode(node: AxNode): AxNodeExcerpt {
  return {
    role: node.role,
    name: node.name,
    bounds: { ...node.bounds },
    ...(node.automationId === undefined ? {} : { automationId: node.automationId }),
  };
}

function centerOf(bounds: AxNode['bounds']): GroundingPoint {
  return {
    x: Math.round(bounds.x + bounds.width / 2),
    y: Math.round(bounds.y + bounds.height / 2),
  };
}

/** Whether a node's role and normalized name agree with an element query. */
export function matchesElementQuery(node: AxNode, query: ElementQuery): boolean {
  if (query.role !== undefined && node.role !== query.role) return false;
  return normalizeAxName(node.name) === normalizeAxName(query.name);
}

/**
 * `automationId` narrows an ambiguous name match, never creates one: with a
 * single match it is ignored, and a value that matches nothing leaves the
 * ambiguity intact so the refusal still carries every candidate (the model
 * repair prompt shows a bounded number of them).
 */
function breakTieByAutomationId(matches: AxNode[], automationId: string | undefined): AxNode[] {
  if (automationId === undefined || matches.length <= 1) return matches;
  const narrowed = matches.filter((node) => node.automationId === automationId);
  return narrowed.length > 0 ? narrowed : matches;
}

/** How many live snapshot reads one resolution may spend before calling the window stale. */
const MAX_SNAPSHOT_READS = 2;

interface FreshSnapshot {
  snapshot?: AxSnapshot;
  stale: boolean;
}

/**
 * Read the live tree, discarding a snapshot that belongs to another window - a
 * stale excerpt left over from before a focus change - and trying once more.
 * A provider that reports the tree unavailable is not retried: it has already
 * answered, and the caller must degrade to pixels.
 */
async function readFreshSnapshot(source: AxSource, window: DesktopWindow): Promise<FreshSnapshot> {
  for (let attempt = 0; attempt < MAX_SNAPSHOT_READS; attempt++) {
    const snapshot = await source.axSnapshot(window);
    if (snapshot === undefined) return { stale: false };
    if (sameWindowIdentity(snapshot.window, window)) return { snapshot, stale: false };
  }
  return { stale: true };
}

/**
 * Refuse an unusable match without pretending it was usable. An enabled but
 * offscreen node is reported as offscreen because scrolling can recover it; a
 * disabled node is reported as disabled because nothing can.
 */
function unusableRefusal(matches: AxNode[]): GroundingRefusal {
  const allDisabled = matches.every((node) => !node.enabled);
  const anyEnabledOffscreen = matches.some((node) => node.enabled && node.offscreen);
  if (!allDisabled && anyEnabledOffscreen) {
    return { ok: false, kind: 'offscreen', detail: 'The matching node is scrolled out of view.' };
  }
  return { ok: false, kind: 'disabled', detail: 'The matching node is disabled.' };
}

/**
 * Record which evidence resolved the match. A role plus a raw name is exact; a
 * role plus a normalized name is normalized; without a role the name alone
 * identifies the node, unless a tie was broken by automationId.
 */
function strategyFor(query: ElementQuery, node: AxNode, nameMatches: number): GroundingStrategy {
  if (query.role === undefined) {
    return nameMatches === 1 ? 'ax-unique-name' : 'ax-normalized';
  }
  return node.name === query.name ? 'ax-exact' : 'ax-normalized';
}

/**
 * Resolve one element query to a concrete point using the live accessibility
 * tree of the front window. The tree is read immediately before matching, so
 * bounds and ids from an earlier excerpt are never trusted; a snapshot that
 * belongs to another window is re-read once and otherwise refused as stale.
 *
 * The query is semantic identity only: app, optional window title, exact role
 * when given, and a normalized name. The result is either one point or a typed
 * refusal - ambiguity is never resolved by picking the first match.
 */
export async function resolveElement(
  source: AxSource,
  window: DesktopWindow,
  query: ElementQuery,
): Promise<GroundingResult> {
  if (!sameApp(query.app, window.app)) {
    return {
      ok: false,
      kind: 'stale-window',
      detail: 'The proposed application is not the front window.',
    };
  }

  const { snapshot, stale } = await readFreshSnapshot(source, window);
  if (stale) {
    return {
      ok: false,
      kind: 'stale-window',
      detail: 'The accessibility tree kept reporting a different window.',
    };
  }
  if (snapshot === undefined) {
    return {
      ok: false,
      kind: 'not-found',
      detail: 'No accessibility tree is available for the front window.',
    };
  }
  if (
    query.windowTitleMatch !== undefined &&
    !titleMatches(snapshot.window.title, query.windowTitleMatch)
  ) {
    return {
      ok: false,
      kind: 'stale-window',
      detail: 'The front window title no longer matches the proposal.',
    };
  }

  const matches = flattenAxNodes(snapshot.nodes).filter((node) => matchesElementQuery(node, query));
  const narrowed = breakTieByAutomationId(matches, query.automationId);
  if (narrowed.length === 0) {
    return { ok: false, kind: 'not-found', detail: 'No accessibility node matched the query.' };
  }

  const candidates = narrowed.filter((node) => node.enabled && !node.offscreen);
  if (candidates.length > 1) {
    return {
      ok: false,
      kind: 'ambiguous',
      detail: `${candidates.length} nodes matched; refusing to pick one.`,
      candidates: candidates.map(excerptOfNode),
    };
  }
  const node = candidates[0];
  if (node === undefined) {
    return unusableRefusal(narrowed);
  }

  const strategy = strategyFor(query, node, matches.length);
  return {
    ok: true,
    point: centerOf(node.bounds),
    node: excerptOfNode(node),
    strategy,
    confidence: confidenceForStrategy(strategy),
  };
}

/** Produces one corrected query from a refusal, or undefined to give up. */
export type GroundingReproposal = (refusal: GroundingRefusal) => Promise<ElementQuery | undefined>;

export interface ResolveElementOptions {
  /** One repair: asked once, and only after a refusal. */
  repropose?: GroundingReproposal;
}

/**
 * Resolve a query with at most one repair. The repair sees the typed refusal -
 * including the candidate list for ambiguity - and returns a corrected query
 * or undefined to stop. It mirrors the single repair in the proposal flow:
 * never a free-form retry loop.
 */
export async function resolveElementWithRepair(
  source: AxSource,
  window: DesktopWindow,
  query: ElementQuery,
  options: ResolveElementOptions = {},
): Promise<GroundingResult> {
  const first = await resolveElement(source, window, query);
  if (first.ok || options.repropose === undefined) return first;
  const repaired = await options.repropose(first);
  if (repaired === undefined) return first;
  return resolveElement(source, window, repaired);
}
