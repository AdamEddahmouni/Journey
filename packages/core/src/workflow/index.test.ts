import { describe, expect, it } from 'vitest';
import {
  elementKey,
  type DiscoveredElement,
  type DiscoveredPage,
  type DiscoveryResult,
} from '../explorer/index.js';
import {
  buildWorkflowGraph,
  formAdvanceControls,
  planWorkflow,
  summarizeWorkflowPlan,
  WORKFLOW_GRAPH_VERSION,
  workflowStateFingerprint,
} from './index.js';

const base = 'http://localhost:3010';

function el(
  partial: Partial<DiscoveredElement> & { role: string; name: string },
): DiscoveredElement {
  return {
    text: partial.name,
    sensitive: false,
    href: null,
    tag: partial.role === 'link' ? 'a' : partial.role === 'button' ? 'button' : 'input',
    inputType: null,
    disabled: false,
    inViewport: true,
    unique: true,
    targetable: true,
    nameTruncated: false,
    section: null,
    top: 0,
    state: {},
    ...partial,
  };
}

function page(url: string, partial: Partial<DiscoveredPage> = {}): DiscoveredPage {
  const elements = partial.elements ?? [];
  const headings =
    elements.length > 0 ? (partial.headings ?? ['Workspace']) : (partial.headings ?? []);
  return {
    url,
    parentUrl: partial.parentUrl ?? null,
    depth: partial.depth ?? 0,
    title: partial.title ?? 'Page',
    headings,
    headingDetails: partial.headingDetails ?? headings.map((text) => ({ text, level: 1, top: 0 })),
    landmarks: partial.landmarks ?? [],
    elements,
    links: partial.links ?? [],
    dynamic: false,
    settleMs: 0,
    viewport: { width: 1440, height: 900 },
    ...partial,
  };
}

function discovery(pages: DiscoveredPage[]): DiscoveryResult {
  return { startUrl: pages[0]?.url ?? base, pages };
}

function homePage(): DiscoveredPage {
  const workspaceField = el({
    role: 'textbox',
    name: 'Workspace name',
    section: 'form: Create workspace',
  });
  const planField = el({
    role: 'combobox',
    name: 'Plan',
    tag: 'select',
    section: 'form: Create workspace',
  });
  const continueButton = el({
    role: 'button',
    name: 'Continue',
    section: 'form: Create workspace',
  });
  const submitButton = el({
    role: 'button',
    name: 'Submit request',
    sensitive: true,
    section: 'form: Create workspace',
  });
  const recoveryField = el({
    role: 'textbox',
    name: 'Recovery secret',
    sensitive: true,
    section: 'form: Create workspace',
  });
  const deleteButton = el({ role: 'button', name: 'Delete workspace', sensitive: true });
  const pricingLink = el({ role: 'link', name: 'Pricing', href: `${base}/pricing` });
  const compareA = el({ role: 'link', name: 'Compare', href: `${base}/pricing?annual=1` });
  const compareB = el({ role: 'link', name: 'Compare', href: `${base}/pricing` });
  const docsLink = el({ role: 'link', name: 'Docs', href: `${base}/docs` });
  const externalLink = el({
    role: 'link',
    name: 'External',
    href: 'https://example.com/elsewhere',
  });
  const compareButton = el({ role: 'button', name: 'Compare plans' });
  const showAdvanced = el({ role: 'button', name: 'Show advanced' });
  const advancedSettings = el({
    role: 'button',
    name: 'Advanced settings',
    requiresChain: [{ role: 'button', name: 'Show advanced' }],
  });
  const billingTab = el({ role: 'tab', name: 'Billing' });
  const elements = [
    pricingLink,
    compareA,
    compareB,
    docsLink,
    externalLink,
    compareButton,
    showAdvanced,
    advancedSettings,
    billingTab,
    workspaceField,
    planField,
    recoveryField,
    continueButton,
    submitButton,
    deleteButton,
  ];
  const formElements = [workspaceField, planField, recoveryField, continueButton, submitButton].map(
    (entry) => elementKey(entry),
  );
  const billingViewId = `${base}/#tab-billing`;
  const advancedViewId = `${base}/#disclosure-advanced`;
  return page(`${base}/`, {
    title: 'Acme workspace',
    headings: ['Set up your workspace'],
    elements,
    links: [
      `${base}/pricing`,
      `${base}/pricing?annual=1`,
      `${base}/docs`,
      'https://example.com/elsewhere',
    ],
    sections: [
      { role: 'main', name: 'Main', headings: ['Set up your workspace'], elements: [] },
      { role: 'form', name: 'Create workspace', headings: [], elements: formElements },
    ],
    views: [
      {
        id: billingViewId,
        name: 'Billing',
        kind: 'tabpanel',
        control: { role: 'tab', name: 'Billing' },
        active: false,
        elements: [],
      },
      {
        id: advancedViewId,
        name: 'Advanced options',
        kind: 'disclosure',
        control: { role: 'button', name: 'Show advanced' },
        active: false,
        elements: [],
      },
      {
        id: `${base}/#dialog-help`,
        name: 'Help dialog',
        kind: 'dialog',
        control: null,
        active: false,
        elements: [],
      },
    ],
    transitions: [
      {
        control: { role: 'tab', name: 'Billing' },
        from: `${base}/`,
        to: billingViewId,
        observed: true,
        revealed: [],
        evidence: {
          before: 'fp-before',
          after: 'fp-after',
          changed: true,
          restored: true,
          revealedLinks: [],
          revealedRoute: null,
        },
      },
      {
        control: { role: 'button', name: 'Show advanced' },
        from: `${base}/`,
        to: advancedViewId,
        observed: false,
        revealed: [],
      },
    ],
  });
}

function pricingPage(): DiscoveredPage {
  return page(`${base}/pricing`, {
    parentUrl: `${base}/`,
    depth: 1,
    title: 'Pricing plans',
    headings: ['Choose a plan'],
    elements: [
      el({ role: 'link', name: 'Home', href: `${base}/` }),
      el({ role: 'button', name: 'Upgrade plan' }),
    ],
  });
}

function billingPage(): DiscoveredPage {
  return page(`${base}/pricing?annual=1`, {
    parentUrl: `${base}/docs`,
    depth: 2,
    title: 'Billing plans',
    headings: ['Annual billing'],
    elements: [el({ role: 'button', name: 'Switch billing' })],
  });
}

function settingsPage(): DiscoveredPage {
  const reveal = el({ role: 'button', name: 'Reveal details', section: 'form: Settings details' });
  const company = el({
    role: 'textbox',
    name: 'Company details',
    hidden: true,
    section: 'form: Settings details',
    requires: { role: 'button', name: 'Reveal details' },
    requiresChain: [{ role: 'button', name: 'Reveal details' }],
  });
  const hidden = el({
    role: 'textbox',
    name: 'Region',
    hidden: true,
    section: 'form: Settings details',
  });
  const exportButton = el({
    role: 'button',
    name: 'Export data',
    requiresChain: [{ role: 'button', name: 'Locked export' }],
  });
  return page(`${base}/settings`, {
    parentUrl: `${base}/`,
    depth: 1,
    title: 'Workspace settings',
    headings: ['Settings'],
    elements: [reveal, company, hidden, exportButton],
    sections: [
      {
        role: 'form',
        name: 'Settings details',
        headings: [],
        elements: [reveal, company, hidden].map((entry) => elementKey(entry)),
      },
    ],
  });
}

describe('workflow graph', () => {
  it('models pages, routes, views, forms, controls and provenance without speculation as observed', () => {
    const graph = buildWorkflowGraph(
      discovery([homePage(), pricingPage(), billingPage(), settingsPage()]),
    );
    expect(graph.version).toBe(WORKFLOW_GRAPH_VERSION);
    expect(graph.stateFingerprints[`${base}/`]).toMatch(/^[0-9a-f]{32}$/);

    const pricingEdge = graph.edges.find(
      (edge) =>
        edge.kind === 'navigates' &&
        edge.provenance === 'observed' &&
        edge.control?.name === 'Pricing' &&
        edge.to === `page:${base}/pricing`,
    );
    expect(pricingEdge).toBeDefined();
    expect(pricingEdge?.confidence).toBe(1);

    // The same label "Compare" points at pricing (observed from this page) and
    // billing (declared, because billing was discovered elsewhere), plus an
    // inferred alternative between the two pages.
    const compareEdges = graph.edges.filter(
      (edge) => edge.kind === 'navigates' && edge.control?.name === 'Compare',
    );
    expect(compareEdges.map((edge) => edge.provenance).sort()).toEqual(['declared', 'observed']);
    const alternative = graph.edges.find((edge) => edge.kind === 'alternative');
    expect(alternative?.provenance).toBe('inferred');
    expect(alternative?.confidence).toBe(0.5);

    // Reveals: observed when probing recorded evidence, declared from markup.
    const billingReveal = graph.edges.find(
      (edge) => edge.kind === 'reveals' && edge.to === `view:${base}/#tab-billing`,
    );
    expect(billingReveal?.provenance).toBe('observed');
    const advancedReveal = graph.edges.find(
      (edge) => edge.kind === 'reveals' && edge.to === `view:${base}/#disclosure-advanced`,
    );
    expect(advancedReveal?.provenance).toBe('declared');

    // Unknown links keep unknown provenance and are listed; off-origin links
    // are never traversed or upgraded.
    const docsEdge = graph.edges.find(
      (edge) => edge.kind === 'navigates' && edge.control?.name === 'Docs',
    );
    expect(docsEdge?.provenance).toBe('unknown');
    expect(docsEdge?.confidence).toBe(0.2);
    expect(
      graph.diagnostics.unknownRelations.some((entry) =>
        entry.includes('off-origin link "External"'),
      ),
    ).toBe(true);
    expect(
      graph.diagnostics.unknownRelations.some((entry) => entry.includes('view "Help dialog"')),
    ).toBe(true);
    expect(graph.diagnostics.edgesByProvenance.unknown).toBeGreaterThan(0);

    // Forms group controls as inferred edges; sensitive submit stays marked.
    const form = graph.nodes.find((node) => node.kind === 'form');
    expect(form?.label).toBe('Create workspace');
    const formContains = graph.edges.filter(
      (edge) => edge.kind === 'contains' && edge.from === form?.id,
    );
    expect(formContains.length).toBe(5);
    expect(formContains.every((edge) => edge.provenance === 'inferred')).toBe(true);
    const submitEdge = graph.edges.find(
      (edge) => edge.kind === 'submits' && edge.from === form?.id,
    );
    expect(submitEdge).toBeDefined();
    const advanceEdge = graph.edges.find(
      (edge) => edge.kind === 'advances' && edge.from === form?.id,
    );
    expect(advanceEdge?.provenance).toBe('inferred');
    expect(advanceEdge?.confidence).toBe(0.45);

    // Duplicate routes and navigation cycles are diagnostics, not merged pages.
    expect(graph.diagnostics.duplicateRoutes).toEqual([
      [`${base}/pricing`, `${base}/pricing?annual=1`],
    ]);
    expect(graph.diagnostics.cycles.length).toBeGreaterThan(0);
    expect(graph.nodes.filter((node) => node.kind === 'page').length).toBe(4);
    expect(graph.milestones.some((milestone) => milestone.kind === 'entry')).toBe(true);
    expect(graph.milestones.some((milestone) => milestone.kind === 'view')).toBe(true);
    expect(graph.milestones.some((milestone) => milestone.kind === 'form')).toBe(true);
  });

  it('is deterministic for the same discovery input', () => {
    const input = discovery([homePage(), pricingPage(), billingPage(), settingsPage()]);
    expect(buildWorkflowGraph(input)).toEqual(buildWorkflowGraph(input));
    const graph = buildWorkflowGraph(input);
    expect(planWorkflow(graph, 'create workspace plan continue')).toEqual(
      planWorkflow(graph, 'create workspace plan continue'),
    );
  });
});

describe('workflow state fingerprints', () => {
  const basePage = page(`${base}/orders`, {
    title: 'Orders 2026',
    headings: ['Order #1234', 'Updated 2026-12-26T10:00:00Z'],
    headingDetails: [
      { text: 'Order #1234', level: 1, top: 0 },
      { text: 'Updated 2026-12-26T10:00:00Z', level: 2, top: 40 },
    ],
    elements: [
      el({ role: 'button', name: 'Open order 1234' }),
      el({ role: 'link', name: 'Request a1b2c3d4e5f6', href: `${base}/x` }),
    ],
  });

  it('is stable across volatile numbers, timestamps, ids and element order', () => {
    const variant = page(`${base}/orders`, {
      title: 'Orders 9999',
      headings: ['Order #98765', 'Updated 2027-01-02T11:30:00Z'],
      headingDetails: [
        { text: 'Order #98765', level: 1, top: 0 },
        { text: 'Updated 2027-01-02T11:30:00Z', level: 2, top: 40 },
      ],
      elements: [
        el({ role: 'link', name: 'Request f6e5d4c3b2a1', href: `${base}/x` }),
        el({ role: 'button', name: 'Open order 98765' }),
      ],
    });
    expect(workflowStateFingerprint(variant)).toBe(workflowStateFingerprint(basePage));
    expect(workflowStateFingerprint(basePage, { route: '/other' })).not.toBe(
      workflowStateFingerprint(basePage),
    );
  });

  it('changes when named controls, title or active dialog change', () => {
    const renamed = page(`${base}/orders`, {
      ...basePage,
      elements: [el({ role: 'button', name: 'Archive order' }), ...basePage.elements.slice(1)],
    });
    expect(workflowStateFingerprint(renamed)).not.toBe(workflowStateFingerprint(basePage));
    const retitled = { ...basePage, title: 'Invoices' };
    expect(workflowStateFingerprint(retitled)).not.toBe(workflowStateFingerprint(basePage));
    const dialog = {
      ...basePage,
      views: [
        {
          id: 'dlg',
          name: 'Confirm',
          kind: 'dialog' as const,
          control: null,
          active: true,
          elements: [],
        },
      ],
    };
    expect(workflowStateFingerprint(dialog)).not.toBe(workflowStateFingerprint(basePage));
  });
});

describe('workflow planning', () => {
  const input = discovery([homePage(), pricingPage(), billingPage(), settingsPage()]);
  const graph = buildWorkflowGraph(input);

  it('selects the form workflow, orders fields before the inferred advance, and excludes sensitive controls', () => {
    const plan = planWorkflow(graph, 'create workspace plan continue');
    expect(plan.selected?.kind).toBe('form');
    expect(plan.selected?.pageUrl).toBe(`${base}/`);
    expect(plan.selected?.actions.map((action) => action.name)).toEqual([
      'Workspace name',
      'Plan',
      'Continue',
    ]);
    expect(plan.selected?.actions.map((action) => action.action)).toEqual([
      'type',
      'select',
      'click',
    ]);
    expect(plan.selected?.actions[0]?.provenance).toBe('observed');
    expect(plan.selected?.actions[2]?.provenance).toBe('inferred');
    expect(plan.selected?.actions.some((action) => action.name === 'Submit request')).toBe(false);
    expect(plan.selected?.actions.some((action) => action.name === 'Recovery secret')).toBe(false);
    expect(plan.selected?.skippedSensitive).toBeGreaterThanOrEqual(2);
    expect(plan.selected?.completion.detected).toBe(true);
    expect(plan.selected?.milestones.some((milestone) => milestone.kind === 'form')).toBe(true);
    expect(
      plan.selected?.milestones.some(
        (milestone) =>
          milestone.kind === 'action' &&
          milestone.controls.includes(elementKey({ role: 'button', name: 'Continue' })),
      ),
    ).toBe(true);
    const summary = summarizeWorkflowPlan(graph, plan);
    expect(summary.graphVersion).toBe(1);
    expect(summary.selectedKind).toBe('form');
    expect(summary.selectedActions).toBe(3);
    expect(summary.completionDetected).toBe(true);
    expect(summary.skippedSensitive).toBeGreaterThanOrEqual(2);
  });

  it('returns no selection for an empty objective but still lists candidates deterministically', () => {
    const plan = planWorkflow(graph, '');
    expect(plan.terms).toEqual([]);
    expect(plan.selected).toBeNull();
    expect(plan.candidates.length).toBeGreaterThan(0);
  });

  it('expands prerequisites before dependents and skips hidden or non-targetable chains with reasons', () => {
    const settings = planWorkflow(graph, 'company details');
    expect(settings.selected?.kind).toBe('form');
    expect(settings.selected?.pageUrl).toBe(`${base}/settings`);
    expect(settings.selected?.actions.map((action) => action.name)).toEqual([
      'Reveal details',
      'Company details',
    ]);
    expect(settings.selected?.actions[0]?.provenance).toBe('declared');
    expect(settings.selected?.actions[1]?.prerequisiteKeys).toEqual([
      elementKey({ role: 'button', name: 'Reveal details' }),
    ]);
    expect(settings.selected?.actions[1]?.action).toBe('type');

    // Hidden Region has no prerequisite; Export data's prerequisite is not
    // targetable. Neither may be planned, and each skip has a reason.
    const exportPlan = planWorkflow(graph, 'export data');
    expect(exportPlan.selected).toBeNull();
    expect(
      exportPlan.skipped.some(
        (entry) => entry.name === 'Export data' && entry.reason.startsWith('prerequisite '),
      ),
    ).toBe(true);
    const region = planWorkflow(graph, 'region settings details');
    expect(region.selected?.actions.some((action) => action.name === 'Region')).toBe(false);
    expect(
      region.skipped.some(
        (entry) =>
          entry.name === 'Region' &&
          entry.reason === 'hidden in default state with no demonstrated prerequisite',
      ),
    ).toBe(true);
  });

  it('selects matching safe page controls and preserves declared prerequisite order', () => {
    const plan = planWorkflow(graph, 'advanced settings');
    expect(plan.selected?.kind).toBe('page');
    expect(plan.selected?.actions.map((action) => action.name)).toEqual([
      'Show advanced',
      'Advanced settings',
    ]);
    expect(plan.selected?.actions[1]?.prerequisiteKeys).toEqual([
      elementKey({ role: 'button', name: 'Show advanced' }),
    ]);
    const compare = planWorkflow(graph, 'compare plans');
    expect(
      compare.candidates.some((candidate) =>
        candidate.actions.some((action) => action.name === 'Compare plans'),
      ),
    ).toBe(true);
  });

  it('keeps inferred form advancement limited to safe targetable forward controls', () => {
    const advances = formAdvanceControls(graph, `${base}/`);
    expect(advances.map((advance) => advance.name)).toEqual(['Continue']);
    expect(advances[0]?.provenance).toBe('inferred');
    expect(advances[0]?.confidence).toBe(0.45);
    expect(formAdvanceControls(graph, `${base}/pricing`)).toEqual([]);
  });
});
