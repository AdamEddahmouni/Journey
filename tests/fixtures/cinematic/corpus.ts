/**
 * Fixed evaluation corpus for deterministic cinematic direction.
 *
 * These are synthetic application maps and recorded timelines, not third-party
 * applications. They stay fixed so before/after measurements compare the same
 * inputs, and they carry no fixture-specific inputs for the planner: the
 * planner sees only the same DiscoveryResult a real run would give it.
 */
import type {
  DiscoveredElement,
  DiscoveredPage,
  DiscoveredView,
  DiscoveryResult,
} from '../../../packages/core/src/explorer/index.js';
import type { Box, TimelineEvent } from '../../../packages/core/src/timeline.js';

type ElementInput = Partial<DiscoveredElement> & Pick<DiscoveredElement, 'role' | 'name'>;

export function el(overrides: ElementInput): DiscoveredElement {
  return {
    text: overrides.name,
    sensitive: false,
    href: null,
    tag: overrides.role === 'link' ? 'a' : overrides.role === 'textbox' ? 'input' : 'button',
    inputType: null,
    disabled: false,
    inViewport: true,
    unique: true,
    targetable: true,
    nameTruncated: false,
    section: 'main',
    top: 100,
    state: {},
    ...overrides,
  };
}

type PageInput = Partial<DiscoveredPage> & Pick<DiscoveredPage, 'url'>;

export function pg(overrides: PageInput): DiscoveredPage {
  return {
    parentUrl: null,
    depth: 0,
    title: '',
    headings: [],
    headingDetails: [],
    landmarks: [],
    elements: [],
    links: [],
    dynamic: false,
    settleMs: 0,
    viewport: { width: 1440, height: 900 },
    ...overrides,
  };
}

const origin = 'http://localhost:3000';

const saasHome = pg({
  url: `${origin}/`,
  title: 'Acme Analytics',
  headings: ['Welcome', 'Features', 'Pricing'],
  headingDetails: [
    { text: 'Welcome', level: 1, top: 80 },
    { text: 'Features', level: 2, top: 1_000 },
    { text: 'Pricing', level: 2, top: 1_800 },
  ],
  elements: [
    el({
      role: 'link',
      name: 'Features',
      href: `${origin}/features`,
      section: 'nav: Main',
      top: 40,
    }),
    el({ role: 'link', name: 'Pricing', href: `${origin}/pricing`, section: 'nav: Main', top: 40 }),
    el({ role: 'link', name: 'Read the guide', href: `${origin}/features`, top: 320 }),
    el({ role: 'button', name: 'Start free', top: 380 }),
    el({ role: 'textbox', name: 'Work email', inputType: 'email', top: 470 }),
    el({
      role: 'checkbox',
      name: 'Accept terms',
      top: 540,
      state: { checked: false },
    }),
    el({ role: 'button', name: 'Delete workspace', sensitive: true, top: 620 }),
  ],
  links: [`${origin}/features`, `${origin}/pricing`],
});

const saasFeatures = pg({
  url: `${origin}/features`,
  title: 'Features',
  depth: 1,
  parentUrl: `${origin}/`,
  headings: ['Features', 'Automations'],
  headingDetails: [
    { text: 'Features', level: 1, top: 60 },
    { text: 'Automations', level: 2, top: 1_000 },
  ],
  elements: [
    el({ role: 'link', name: 'Pricing', href: `${origin}/pricing`, section: 'nav: Main', top: 40 }),
    el({ role: 'link', name: 'Read the guide', href: `${origin}/docs`, top: 330 }),
    el({ role: 'textbox', name: 'Filter features', top: 400 }),
    el({
      role: 'checkbox',
      name: 'Email me product updates',
      top: 500,
      state: { checked: false },
    }),
    el({ role: 'button', name: 'Run automation', top: 600 }),
  ],
  links: [`${origin}/pricing`, `${origin}/docs`],
});

const saasPricing = pg({
  url: `${origin}/pricing`,
  title: 'Pricing',
  depth: 1,
  parentUrl: `${origin}/`,
  headings: ['Plans', 'Compare plans'],
  headingDetails: [
    { text: 'Plans', level: 1, top: 60 },
    { text: 'Compare plans', level: 2, top: 1_000 },
  ],
  elements: [
    el({ role: 'link', name: 'Docs', href: `${origin}/docs`, section: 'main', top: 300 }),
    el({ role: 'textbox', name: 'Team size', inputType: 'number', top: 360 }),
    el({ role: 'checkbox', name: 'Annual billing', top: 440, state: { checked: false } }),
  ],
  links: [`${origin}/docs`],
});

const saasDocs = pg({
  url: `${origin}/docs`,
  title: 'Docs',
  depth: 1,
  parentUrl: `${origin}/`,
  headings: ['Guides'],
  headingDetails: [{ text: 'Guides', level: 1, top: 60 }],
  elements: [
    el({ role: 'link', name: 'Pricing', href: `${origin}/pricing`, section: 'nav: Main', top: 40 }),
    el({ role: 'searchbox', name: 'Search docs', top: 220 }),
  ],
  links: [`${origin}/pricing`],
});

const saas: DiscoveryResult = {
  startUrl: `${origin}/`,
  pages: [saasHome, saasFeatures, saasPricing, saasDocs],
};

const reportTab = el({ role: 'tab', name: 'Reports', state: { selected: false }, top: 60 });

const dashboardViews: DiscoveredView[] = [
  {
    id: `${origin}/dashboard#tabpanel-0`,
    name: 'Overview',
    kind: 'tabpanel',
    control: { role: 'tab', name: 'Overview' },
    active: true,
    elements: [
      'textbox\\u0000Filter rows',
      'checkbox\\u0000Live updates',
      'button\\u0000Refresh data',
    ],
  },
  {
    id: `${origin}/dashboard#tabpanel-1`,
    name: 'Reports',
    kind: 'tabpanel',
    control: { role: 'tab', name: 'Reports' },
    active: false,
    elements: [
      'textbox\\u0000Report name',
      'textbox\\u0000Owner email',
      'checkbox\\u0000Include archived',
      'select\\u0000Date range',
      'textbox\\u0000Filter rows by region',
    ],
  },
];

const dashboard = pg({
  url: `${origin}/dashboard`,
  title: 'Operations Dashboard',
  headings: ['Overview', 'Reports', 'Activity'],
  headingDetails: [
    { text: 'Overview', level: 1, top: 60 },
    { text: 'Reports', level: 2, top: 900 },
    { text: 'Activity', level: 2, top: 1_600 },
  ],
  elements: [
    el({ role: 'tab', name: 'Overview', state: { selected: true }, top: 60 }),
    reportTab,
    el({ role: 'textbox', name: 'Filter rows', top: 180, view: dashboardViews[0]!.id }),
    el({
      role: 'checkbox',
      name: 'Live updates',
      top: 300,
      state: { checked: false },
      view: dashboardViews[0]!.id,
    }),
    el({ role: 'button', name: 'Refresh data', top: 220, view: dashboardViews[0]!.id }),
    el({
      role: 'checkbox',
      name: 'Include archived',
      top: 380,
      state: { checked: false },
      view: dashboardViews[1]!.id,
    }),
    el({
      role: 'textbox',
      name: 'Report name',
      top: 180,
      view: dashboardViews[1]!.id,
    }),
    el({
      role: 'textbox',
      name: 'Owner email',
      inputType: 'email',
      top: 230,
      view: dashboardViews[1]!.id,
    }),
    el({
      role: 'select',
      name: 'Date range',
      tag: 'select',
      options: ['Last 7 days', 'Last 30 days', 'This quarter'],
      state: { value: 'Last 7 days' },
      top: 280,
      view: dashboardViews[1]!.id,
    }),
    el({
      role: 'textbox',
      name: 'Filter rows by region',
      top: 330,
      view: dashboardViews[1]!.id,
    }),
    el({ role: 'button', name: 'Export report', top: 620 }),
    el({ role: 'button', name: 'Delete dashboard', sensitive: true, top: 700 }),
  ],
  views: dashboardViews,
});

const dashboardApp: DiscoveryResult = { startUrl: dashboard.url, pages: [dashboard] };

const billing = pg({
  url: `${origin}/billing`,
  title: 'Billing',
  headings: ['Billing details', 'Payment methods'],
  headingDetails: [
    { text: 'Billing details', level: 2, top: 950 },
    { text: 'Payment methods', level: 2, top: 1_700 },
  ],
  elements: [
    el({ role: 'textbox', name: 'Full name on the billing account', top: 100 }),
    el({ role: 'textbox', name: 'Company billing address line one', top: 180 }),
    el({ role: 'textbox', name: 'Purchase order reference number', top: 260 }),
    el({
      role: 'select',
      name: 'Country or region',
      tag: 'select',
      options: ['United States', 'Canada', 'Germany'],
      state: { value: 'United States' },
      top: 340,
    }),
    el({
      role: 'checkbox',
      name: 'I agree to the billing terms',
      top: 420,
      state: { checked: false },
    }),
    el({ role: 'textbox', name: 'Billing contact email', inputType: 'email', top: 500 }),
    el({ role: 'textbox', name: 'Card number', sensitive: true, top: 580 }),
  ],
});

const billingApp: DiscoveryResult = { startUrl: billing.url, pages: [billing] };

const guidesHome = pg({
  url: `${origin}/guides`,
  title: 'Guide Hub',
  headings: ['Getting started', 'Advanced topics'],
  headingDetails: [
    { text: 'Getting started', level: 2, top: 1_000 },
    { text: 'Advanced topics', level: 2, top: 1_800 },
  ],
  elements: [
    el({ role: 'link', name: 'Read the guide', href: `${origin}/guides/basics`, top: 300 }),
    el({ role: 'link', name: 'API reference', href: `${origin}/guides/advanced`, top: 300 }),
    el({ role: 'button', name: 'Start the tour', top: 540 }),
  ],
  links: [`${origin}/guides/basics`, `${origin}/guides/advanced`],
});

const guidesBasics = pg({
  url: `${origin}/guides/basics`,
  title: 'Basics',
  depth: 1,
  parentUrl: `${origin}/guides`,
  headings: ['Basics'],
  headingDetails: [{ text: 'Basics', level: 1, top: 60 }],
  elements: [
    // Both links lead to the same page. The repeated label is first in the
    // document, so only a repetition-aware ranker picks the other one.
    el({ role: 'link', name: 'Read the guide', href: `${origin}/guides/advanced`, top: 300 }),
    el({ role: 'link', name: 'API reference', href: `${origin}/guides/advanced`, top: 300 }),
    el({ role: 'textbox', name: 'Search basics', top: 420 }),
  ],
  links: [`${origin}/guides/advanced`],
});

const guidesAdvanced = pg({
  url: `${origin}/guides/advanced`,
  title: 'Advanced',
  depth: 1,
  parentUrl: `${origin}/guides`,
  headings: ['Advanced'],
  headingDetails: [{ text: 'Advanced', level: 1, top: 60 }],
  elements: [el({ role: 'searchbox', name: 'Search archive', top: 420 })],
});

const guides: DiscoveryResult = {
  startUrl: guidesHome.url,
  pages: [guidesHome, guidesBasics, guidesAdvanced],
};

export interface CinematicPlanCase {
  id: string;
  description: string;
  discovery: DiscoveryResult;
  goal?: string;
  maxSteps: number;
  targetDurationMs?: number;
}

export const PLAN_CASES: CinematicPlanCase[] = [
  {
    id: 'saas-overview',
    description: 'Multi-page marketing site with repeated link labels and sections.',
    discovery: saas,
    maxSteps: 16,
  },
  {
    id: 'dashboard-workflow',
    description: 'Tabbed dashboard; objective names two fields in a specific order.',
    discovery: dashboardApp,
    goal: 'set the owner email and name the report',
    maxSteps: 16,
    targetDurationMs: 20_000,
  },
  {
    id: 'dashboard-overview',
    description: 'Tabbed dashboard with no objective.',
    discovery: dashboardApp,
    maxSteps: 16,
  },
  {
    id: 'billing-default',
    description: 'Long-label form with no target duration, to measure default pacing.',
    discovery: billingApp,
    maxSteps: 16,
  },
  {
    id: 'billing-goal-budget',
    description: 'Long-label form focused on a section with a 24 s target.',
    discovery: billingApp,
    goal: 'billing details',
    maxSteps: 16,
    targetDurationMs: 24_000,
  },
  {
    id: 'guides-overview',
    description: 'Guide hub where the repeated "Read the guide" link competes with a fresh label.',
    discovery: guides,
    maxSteps: 16,
  },
  {
    id: 'guides-objective',
    description: 'The same guide hub with an objective naming a guide section.',
    discovery: guides,
    goal: 'advanced topics',
    maxSteps: 16,
  },
];

/** Transparency checks for the exported candidate ranking function. */
export interface RankingCheck {
  id: string;
  description: string;
  /** Which candidate the ranker must prefer. */
  prefer: 'candidate' | 'rival';
  candidate: DiscoveredElement;
  rival: DiscoveredElement;
  context?: {
    goal?: string;
    goalControls?: readonly string[];
    shownNames?: readonly string[];
    index?: number;
    total?: number;
  };
}

export const RANKING_CHECKS: RankingCheck[] = [
  {
    id: 'objective-partial-relevance',
    description: 'A control that shares a word with the objective outranks an unrelated one.',
    prefer: 'candidate',
    candidate: el({ role: 'textbox', name: 'Report owner', top: 300 }),
    rival: el({ role: 'textbox', name: 'Workspace theme', top: 100 }),
    context: { goal: 'export report', index: 1, total: 2 },
  },
  {
    id: 'novelty-repeated-label',
    description: 'A fresh label outranks a label already demonstrated earlier.',
    prefer: 'candidate',
    candidate: el({ role: 'link', name: 'API reference', href: `${origin}/docs/api`, top: 300 }),
    rival: el({ role: 'link', name: 'Read the guide', href: `${origin}/docs/guide`, top: 100 }),
    context: { shownNames: ['read the guide'], index: 1, total: 2 },
  },
  {
    id: 'confidence-truncated-label',
    description: 'A truncated accessible name ranks below an equally descriptive complete one.',
    prefer: 'rival',
    candidate: el({
      role: 'button',
      name: 'Open advanced configuration',
      nameTruncated: true,
      top: 100,
    }),
    rival: el({ role: 'button', name: 'Open workspace settings', top: 100 }),
    context: { index: 0, total: 2 },
  },
  {
    id: 'safety-consequential-label',
    description: 'A consequential action ranks below a benign action of the same role.',
    prefer: 'rival',
    candidate: el({ role: 'button', name: 'Delete workspace', sensitive: true, top: 100 }),
    rival: el({ role: 'button', name: 'Open workspace settings', top: 100 }),
    context: { index: 0, total: 2 },
  },
];

const box = (x: number, y: number, width: number, height: number): Box => ({
  x,
  y,
  width,
  height,
});

const pointer = (
  type: 'click' | 'hover' | 'type' | 'select' | 'focus',
  tMs: number,
  target: Box,
  label: string | null = null,
): TimelineEvent => ({
  type,
  tMs,
  x: target.x + target.width / 2,
  y: target.y + target.height / 2,
  box: target,
  label,
});

export interface CinematicMotionCase {
  id: string;
  description: string;
  viewport: { width: number; height: number };
  events: TimelineEvent[];
  /** End of the measured window; the planner's outro is included. */
  endMs: number;
}

export const MOTION_CASES: CinematicMotionCase[] = [
  {
    id: 'far-pans',
    description: 'Three targets far apart with long idle gaps between them.',
    viewport: { width: 1_600, height: 900 },
    events: [
      { type: 'navigate', tMs: 0, url: 'http://localhost:3000/' },
      pointer('click', 1_000, box(180, 140, 180, 48), 'Create report'),
      pointer('click', 5_000, box(1_360, 690, 180, 48), 'Export report'),
      pointer('click', 9_000, box(260, 640, 200, 44), 'Share dashboard'),
    ],
    endMs: 11_000,
  },
  {
    id: 'near-burst',
    description: 'Nearby interactions that share a stable shot.',
    viewport: { width: 1_600, height: 900 },
    events: [
      { type: 'navigate', tMs: 0, url: 'http://localhost:3000/' },
      pointer('type', 1_000, box(100, 200, 240, 40), 'Work email'),
      pointer('type', 1_800, box(360, 200, 240, 40), 'Company name'),
      pointer('click', 2_400, box(630, 210, 130, 40), 'Create account'),
    ],
    endMs: 4_200,
  },
  {
    id: 'scroll-and-navigate',
    description: 'A mixed scenario with a scroll, a long jump and a page change.',
    viewport: { width: 1_600, height: 900 },
    events: [
      { type: 'navigate', tMs: 0, url: 'http://localhost:3000/' },
      pointer('type', 700, box(180, 200, 300, 40), 'Search'),
      pointer('click', 1_700, box(1_200, 690, 100, 34), 'Open'),
      { type: 'scroll', tMs: 2_300, fromY: 0, toY: 600, durationMs: 400 },
      pointer('click', 3_000, box(400, 100, 140, 40), 'Details'),
      { type: 'navigate', tMs: 4_300, url: 'http://localhost:3000/next' },
      pointer('click', 5_700, box(1_000, 400, 160, 44), 'Continue'),
    ],
    endMs: 7_500,
  },
  {
    id: 'long-labels',
    description: 'Action labels of different reading lengths with ample time.',
    viewport: { width: 1_600, height: 900 },
    events: [
      { type: 'navigate', tMs: 0, url: 'http://localhost:3000/' },
      pointer('click', 1_000, box(500, 200, 240, 48), 'Save'),
      pointer(
        'click',
        4_000,
        box(900, 420, 420, 52),
        'Save and publish the workspace to all team members',
      ),
      pointer(
        'click',
        7_500,
        box(300, 620, 460, 52),
        'Export the quarterly revenue report for finance',
      ),
    ],
    endMs: 10_000,
  },
  {
    id: 'two-target-pair',
    description: 'Two quick interactions across the page whose combined frame fits comfortably.',
    viewport: { width: 1_600, height: 900 },
    events: [
      { type: 'navigate', tMs: 0, url: 'http://localhost:3000/' },
      pointer('click', 1_000, box(200, 300, 300, 48), 'Edit details'),
      pointer('click', 1_500, box(1_000, 360, 240, 48), 'Save changes'),
    ],
    endMs: 3_200,
  },
  {
    id: 'label-pacing',
    description:
      'A long first label followed closely by another action, measuring camera reading hold.',
    viewport: { width: 1_600, height: 900 },
    events: [
      { type: 'navigate', tMs: 0, url: 'http://localhost:3000/' },
      pointer(
        'click',
        1_000,
        box(200, 200, 260, 48),
        'Save and publish the workspace to all team members',
      ),
      pointer('click', 2_200, box(1_200, 650, 180, 44), 'Continue'),
    ],
    endMs: 4_200,
  },
  {
    id: 'portrait-form',
    description: 'Portrait stage framing a sequence of full-width form fields.',
    viewport: { width: 1_080, height: 1_920 },
    events: [
      { type: 'navigate', tMs: 0, url: 'http://localhost:3000/' },
      pointer('type', 1_000, box(140, 300, 800, 56), 'Full name on the billing account'),
      pointer('type', 2_300, box(140, 520, 800, 56), 'Billing contact email'),
      pointer('click', 3_800, box(140, 1_500, 360, 64), 'Save billing details'),
    ],
    endMs: 5_600,
  },
];
