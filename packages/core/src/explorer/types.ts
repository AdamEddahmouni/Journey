/**
 * Public Explorer types and options.
 *
 * These describe the semantic application map returned by discovery, the
 * bounded-run diagnostics and the caller-facing options. They contain no
 * browser or DOM logic.
 */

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
