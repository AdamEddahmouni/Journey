import { describe, expect, it } from 'vitest';
import type { DiscoveredElement, DiscoveredPage, DiscoveryResult } from '../explorer/index.js';
import { extractOutcomeRequirements, plan, planNarrativeDeterministic } from './index.js';

function element(
  overrides: Partial<DiscoveredElement> & Pick<DiscoveredElement, 'role' | 'name'>,
): DiscoveredElement {
  return {
    text: overrides.name,
    sensitive: false,
    href: null,
    tag: 'button',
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

function page(overrides: Partial<DiscoveredPage> & Pick<DiscoveredPage, 'url'>): DiscoveredPage {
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

const GOAL =
  'Review the operations dashboard health and switch the time range to the last 24 hours';

function dashboardDiscovery(extra: DiscoveredElement[] = []): DiscoveryResult {
  const dashboard = page({
    url: 'http://localhost:3000/?from=now-6h&to=now',
    title: 'Grafana',
    headings: ['Operations dashboard'],
    headingDetails: [{ text: 'Operations dashboard', level: 1, top: 80 }],
    elements: [
      element({
        role: 'link',
        name: 'Dashboards',
        href: 'http://localhost:3000/dashboards',
        top: 112,
      }),
      element({
        role: 'button',
        name: 'Time range selected: Last 6 hours',
        state: { expanded: false },
        ariaHasPopup: 'menu',
        top: 96,
      }),
      element({ role: 'button', name: 'Zoom out time range', top: 96 }),
      element({
        role: 'button',
        name: 'Choose refresh time interval with current interval 30 seconds selected',
        top: 96,
      }),
      ...extra,
    ],
    links: ['http://localhost:3000/dashboards'],
  });
  const dashboards = page({
    url: 'http://localhost:3000/dashboards',
    title: 'Dashboards - Grafana',
    headings: ['Dashboards'],
    headingDetails: [{ text: 'Dashboards', level: 1, top: 80 }],
    elements: [
      element({ role: 'combobox', name: 'Tag filter', top: 195 }),
      element({ role: 'textbox', name: 'Search for dashboards', tag: 'input', top: 150 }),
    ],
  });
  return { startUrl: dashboard.url, pages: [dashboard, dashboards] };
}

describe('outcome-aware planning', () => {
  it('extracts explicit change and selection requirements without inventing them for advisory goals', () => {
    expect(extractOutcomeRequirements(GOAL)).toEqual([
      {
        clause: 'switch the time range to the last 24 hours',
        subject: 'time range',
        desiredValue: 'last 24 hours',
        subjectTerms: ['time', 'range'],
        desiredTerms: ['last', '24', 'hour'],
        polarity: null,
      },
    ]);
    expect(extractOutcomeRequirements('Review the operations dashboard health')).toEqual([]);
    expect(extractOutcomeRequirements('Select Last 24 hours')).toEqual([
      {
        clause: 'Select Last 24 hours',
        subject: null,
        desiredValue: 'Last 24 hours',
        subjectTerms: ['last', '24', 'hour'],
        desiredTerms: ['last', '24', 'hour'],
        polarity: null,
      },
    ]);
    expect(extractOutcomeRequirements('Enable compact mode')).toEqual([
      {
        clause: 'Enable compact mode',
        subject: null,
        desiredValue: 'compact mode',
        subjectTerms: ['compact', 'mode'],
        desiredTerms: ['compact', 'mode'],
        polarity: 'enable',
      },
    ]);
    expect(extractOutcomeRequirements('Disable compact mode')[0]?.polarity).toBe('disable');
    expect(extractOutcomeRequirements('Filter the time range to the last 24 hours')).toEqual([
      {
        clause: 'Filter the time range to the last 24 hours',
        subject: 'time range',
        desiredValue: 'last 24 hours',
        subjectTerms: ['time', 'range'],
        desiredTerms: ['last', '24', 'hour'],
        polarity: null,
      },
    ]);
  });

  it('blocks the Grafana-style objective when the required option is hidden and stops after the related control', () => {
    const discovery = dashboardDiscovery();
    const narrative = planNarrativeDeterministic(discovery, 16, GOAL);
    expect(narrative.outcome?.status).toBe('blocked');
    expect(narrative.outcome?.disposition).toBe('failure');
    expect(narrative.outcome?.proof).toBe('none');
    expect(narrative.outcome?.executionObserved).toBe(false);
    expect(narrative.outcome?.explanation).toContain('last 24 hours');
    expect(narrative.outcome?.explanation).toContain('Time range selected: Last 6 hours');
    expect(narrative.outcome?.explanation).toContain('collapsed');
    const requirement = narrative.outcome?.requirements[0];
    expect(requirement).toMatchObject({
      status: 'unavailable',
      desiredValue: 'last 24 hours',
      stepIds: [],
    });
    const clicks = narrative.steps.filter((step) => step.action === 'click');
    // Only the related time-range opener is clicked; no unrelated controls.
    expect(clicks).toHaveLength(1);
    expect(clicks[0]).toMatchObject({
      target: { strategy: 'role', role: 'button', name: 'Time range selected: Last 6 hours' },
    });
    expect(
      narrative.steps.some(
        (step) =>
          step.action === 'click' &&
          step.target.strategy === 'role' &&
          ['Zoom out time range', 'Dashboards', 'Tag filter'].includes(step.target.name),
      ),
    ).toBe(false);
    expect(narrative.notes.some((note) => note.startsWith('Outcome not verified:'))).toBe(true);
  });

  it('verifies the objective when the required option is discovered and selected', () => {
    const discovery = dashboardDiscovery([
      element({
        role: 'status',
        name: 'Current range: Last 6 hours',
        targetable: false,
        top: 150,
      }),
      element({ role: 'button', name: 'Last 24 hours', top: 140 }),
    ]);
    const narrative = planNarrativeDeterministic(discovery, 16, GOAL);
    expect(narrative.outcome?.status).toBe('verified');
    expect(narrative.outcome?.disposition).toBe('success');
    expect(narrative.outcome?.proof).toBe('plan-time');
    expect(narrative.outcome?.executionObserved).toBe(false);
    const requirement = narrative.outcome?.requirements[0];
    expect(requirement?.status).toBe('satisfied');
    expect(requirement?.stepIds.length).toBeGreaterThan(0);
    const selected = narrative.steps.filter(
      (step) =>
        step.action === 'click' &&
        step.target.strategy === 'role' &&
        step.target.name === 'Last 24 hours',
    );
    expect(selected).toHaveLength(1);
    expect(requirement?.stepIds).toContain(selected[0]!.id);
    expect(narrative.steps.some((step) => step.action === 'assert')).toBe(true);
    expect(requirement?.identity).toMatchObject({ role: 'button', name: 'Last 24 hours' });
  });

  it('reports unverified when the option is discovered but the plan budget ends before selecting it', () => {
    const discovery = dashboardDiscovery([
      element({ role: 'button', name: 'Last 24 hours', top: 140 }),
    ]);
    const narrative = planNarrativeDeterministic(discovery, 1, GOAL);
    expect(narrative.outcome?.status).toBe('unverified');
    expect(narrative.outcome?.requirements[0]?.status).toBe('unplanned');
    expect(narrative.steps.filter((step) => step.action === 'click')).toHaveLength(0);
  });

  it('flags ambiguous and misleading current-value objectives explicitly', () => {
    const discovery = dashboardDiscovery();
    const vague = planNarrativeDeterministic(
      discovery,
      16,
      'switch the time range to a better one',
    );
    expect(vague.outcome?.status).toBe('blocked');
    expect(vague.outcome?.disposition).toBe('review');
    expect(vague.outcome?.requirements[0]).toMatchObject({ status: 'ambiguous' });
    expect(vague.outcome?.explanation).toContain('not a concrete observable value');

    const already = planNarrativeDeterministic(
      discovery,
      16,
      'switch the time range to last 6 hours',
    );
    expect(already.outcome?.status).toBe('verified');
    expect(already.outcome?.disposition).toBe('success');
    expect(already.outcome?.requirements[0]).toMatchObject({
      status: 'already-satisfied',
    });
    expect(already.outcome?.executionObserved).toBe(false);
    expect(
      already.steps.some(
        (step) =>
          step.action === 'click' &&
          step.target.strategy === 'role' &&
          step.target.name === 'Time range selected: Last 6 hours',
      ),
    ).toBe(false);
    expect(already.steps.some((step) => step.action === 'assert')).toBe(true);
  });

  it('does not claim outcome verification for advisory goals', () => {
    const narrative = planNarrativeDeterministic(
      dashboardDiscovery(),
      16,
      'Review the operations dashboard health',
    );
    expect(narrative.outcome?.status).toBe('not-requested');
    expect(narrative.outcome?.disposition).toBe('not-requested');
    expect(narrative.outcome?.explanation).toContain('not treated as completion evidence');
  });

  it('returns the outcome through the async plan() entry point', async () => {
    const discovery = dashboardDiscovery();
    const result = await plan({
      url: discovery.startUrl,
      goal: GOAL,
      mode: 'automatic',
      discovery,
    });
    expect(result.planner).toBe('automatic');
    expect(result.outcome?.status).toBe('blocked');
    expect(result.narrative?.outcome?.status).toBe('blocked');
  });

  it('does not turn page-opening goals into blocked requirements or suppress the tour', () => {
    const discovery = dashboardDiscovery([
      element({ role: 'button', name: 'Refresh dashboard', top: 140 }),
    ]);
    for (const goal of [
      'Open the operations dashboard',
      'Show the operations dashboard',
      'Go to the operations dashboard',
    ]) {
      const narrative = planNarrativeDeterministic(discovery, 16, goal);
      expect(extractOutcomeRequirements(goal)).toEqual([]);
      expect(narrative.outcome?.status).toBe('not-requested');
      expect(narrative.steps.some((step) => step.action === 'click')).toBe(true);
      expect(narrative.steps.length).toBeGreaterThan(1);
    }
  });

  it('never selects a destructive control for a blocked requirement and keeps narrative steps in sync', async () => {
    const discovery = dashboardDiscovery([
      element({ role: 'button', name: 'Delete workspace', top: 140 }),
    ]);
    const goal = 'change the workspace to the enterprise plan';
    const narrative = planNarrativeDeterministic(discovery, 16, goal);
    expect(narrative.outcome?.status).toBe('blocked');
    const clicks = narrative.steps.filter((step) => step.action === 'click');
    expect(
      clicks.every((step) => step.target.strategy !== 'role' || !/delete/i.test(step.target.name)),
    ).toBe(true);
    expect(narrative.steps.filter((step) => step.action === 'navigate')).toHaveLength(1);

    const result = await plan({
      url: discovery.startUrl,
      goal,
      mode: 'automatic',
      discovery,
    });
    expect(result.steps.some((step) => step.id === 'step-002' && step.action === 'click')).toBe(
      false,
    );
    expect(result.narrative?.steps.map((step) => step.id)).toEqual(
      result.steps.map((step) => step.id),
    );
    expect(result.outcome?.status).toBe('blocked');
    expect(result.narrative?.outcome?.status).toBe('blocked');
  });

  it('treats already-selected values as idempotent success without clicking', () => {
    const discovery = dashboardDiscovery([
      element({ role: 'button', name: 'Last 24 hours currently selected', top: 140 }),
    ]);
    const narrative = planNarrativeDeterministic(discovery, 16, 'Select Last 24 hours');
    expect(narrative.outcome?.status).toBe('verified');
    expect(narrative.outcome?.disposition).toBe('success');
    expect(narrative.outcome?.requirements[0]).toMatchObject({ status: 'already-satisfied' });
    expect(narrative.outcome?.proof).toBe('plan-time');
    expect(narrative.outcome?.executionObserved).toBe(false);
    expect(
      narrative.steps.some(
        (step) =>
          step.action === 'click' &&
          step.target.strategy === 'role' &&
          step.target.name === 'Last 24 hours currently selected',
      ),
    ).toBe(false);
    expect(narrative.steps.some((step) => step.action === 'assert')).toBe(true);
  });

  it('distinguishes enable from disable using observed toggle state', () => {
    const off = dashboardDiscovery([
      element({
        role: 'switch',
        name: 'Compact mode',
        state: { checked: false },
        top: 140,
      }),
    ]);
    const enable = planNarrativeDeterministic(off, 16, 'Enable compact mode');
    expect(enable.outcome?.requirements[0]?.polarity).toBe('enable');
    expect(enable.outcome?.status).toBe('verified');
    expect(
      enable.steps.some(
        (step) =>
          step.action === 'click' &&
          step.target.strategy === 'role' &&
          step.target.name === 'Compact mode',
      ),
    ).toBe(true);

    const on = dashboardDiscovery([
      element({
        role: 'switch',
        name: 'Compact mode',
        state: { checked: true },
        top: 140,
      }),
    ]);
    const disable = planNarrativeDeterministic(on, 16, 'Disable compact mode');
    expect(disable.outcome?.requirements[0]?.polarity).toBe('disable');
    expect(disable.outcome?.status).toBe('verified');
    expect(
      disable.steps.some(
        (step) =>
          step.action === 'click' &&
          step.target.strategy === 'role' &&
          step.target.name === 'Compact mode',
      ),
    ).toBe(true);
  });

  it('fails closed when toggle state is unknown', () => {
    const discovery = dashboardDiscovery([
      element({ role: 'switch', name: 'Compact mode', top: 140 }),
    ]);
    const narrative = planNarrativeDeterministic(discovery, 16, 'Enable compact mode');
    expect(narrative.outcome?.status).toBe('blocked');
    expect(narrative.outcome?.disposition).toBe('failure');
    expect(narrative.outcome?.explanation).toContain('Toggle state');
  });

  it('plans a hidden option after its prerequisite and does not treat the opener click as proof', () => {
    const discovery = dashboardDiscovery([
      element({
        role: 'status',
        name: 'Current range: Last 6 hours',
        targetable: false,
        top: 160,
      }),
      element({
        role: 'menuitem',
        name: 'Last 24 hours',
        hidden: true,
        targetable: true,
        unique: true,
        requires: { role: 'button', name: 'Time range selected: Last 6 hours' },
        requiresChain: [{ role: 'button', name: 'Time range selected: Last 6 hours' }],
        top: 140,
      }),
    ]);
    const narrative = planNarrativeDeterministic(discovery, 16, GOAL);
    expect(narrative.outcome?.status).toBe('verified');
    expect(narrative.outcome?.disposition).toBe('success');
    expect(narrative.outcome?.proof).toBe('plan-time');
    expect(narrative.outcome?.executionObserved).toBe(false);
    const opener = narrative.steps.findIndex(
      (step) =>
        step.action === 'click' &&
        step.target.strategy === 'role' &&
        step.target.name === 'Time range selected: Last 6 hours',
    );
    const option = narrative.steps.findIndex(
      (step) =>
        (step.action === 'click' || step.action === 'assert') &&
        'target' in step &&
        ((step.target.strategy === 'text' && step.target.text === 'Last 24 hours') ||
          (step.target.strategy === 'role' && step.target.name === 'Last 24 hours')),
    );
    expect(opener).toBeGreaterThanOrEqual(0);
    expect(option).toBeGreaterThan(opener);
    expect(narrative.steps.some((step) => step.action === 'assert')).toBe(true);
    const openerOnly = planNarrativeDeterministic(dashboardDiscovery(), 16, GOAL);
    expect(openerOnly.outcome?.disposition).toBe('failure');
    expect(
      openerOnly.steps.some(
        (step) =>
          step.action === 'click' &&
          step.target.strategy === 'role' &&
          step.target.name === 'Time range selected: Last 6 hours',
      ),
    ).toBe(true);
  });

  it('refuses unlockable options when a prerequisite opener name is ambiguous', () => {
    const discovery = dashboardDiscovery([
      element({
        role: 'status',
        name: 'Current range: Last 6 hours',
        targetable: false,
        top: 160,
      }),
      element({
        role: 'button',
        name: 'Time range selected: Last 6 hours',
        state: { expanded: false },
        ariaHasPopup: 'menu',
        top: 96,
      }),
      element({
        role: 'button',
        name: 'Time range selected: Last 6 hours',
        state: { expanded: false },
        ariaHasPopup: 'menu',
        top: 97,
      }),
      element({
        role: 'menuitem',
        name: 'Last 24 hours',
        hidden: true,
        targetable: true,
        unique: true,
        requiresChain: [{ role: 'button', name: 'Time range selected: Last 6 hours' }],
        top: 140,
      }),
    ]);
    const narrative = planNarrativeDeterministic(discovery, 16, GOAL);
    expect(narrative.outcome?.disposition).toBe('failure');
    expect(narrative.outcome?.requirements[0]?.status).toBe('unavailable');
    expect(
      narrative.steps.some(
        (step) =>
          step.action === 'click' &&
          step.target.strategy === 'role' &&
          step.target.name === 'Last 24 hours',
      ),
    ).toBe(false);
  });

  it('asks for review when two discovered controls offer the same desired value', () => {
    const discovery = dashboardDiscovery([
      element({ role: 'button', name: 'Last 24 hours', top: 140 }),
      element({ role: 'menuitem', name: 'Last 24 hours window', top: 180 }),
    ]);
    const narrative = planNarrativeDeterministic(discovery, 16, 'Select Last 24 hours');
    expect(narrative.outcome?.status).toBe('blocked');
    expect(narrative.outcome?.disposition).toBe('review');
    expect(narrative.outcome?.requirements[0]?.status).toBe('ambiguous');
    expect(narrative.outcome?.proof).toBe('none');
  });
});
