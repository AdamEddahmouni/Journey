import { describe, expect, it } from 'vitest';
import type { DiscoveredElement, DiscoveredPage, DiscoveryResult } from '../explorer/index.js';
import {
  describeGoalProgress,
  describePrerequisiteChains,
  pruneGoalDiagnostics,
  type GoalDiagnosticFields,
} from './goal-progress.js';
import { planNarrativeDeterministic } from './index.js';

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

function targetName(step: unknown): string | null {
  if (typeof step !== 'object' || step === null || !('target' in step)) return null;
  const target = (step as { target?: { strategy?: string; name?: string } }).target;
  return target?.strategy === 'role' ? (target.name ?? null) : null;
}

describe('goal progress and prerequisite chains', () => {
  it('separates an already satisfied goal from executed changes and stops wandering', () => {
    const settings = page({
      url: 'http://localhost:3000/settings',
      title: 'Settings',
      headings: ['Settings'],
      headingDetails: [{ text: 'Settings', level: 1, top: 20 }],
      elements: [
        element({
          role: 'checkbox',
          name: 'Enable beta',
          tag: 'input',
          top: 120,
          state: { checked: true },
        }),
        element({
          role: 'link',
          name: 'More',
          href: 'http://localhost:3000/more',
          top: 220,
        }),
      ],
      links: ['http://localhost:3000/more'],
    });
    const more = page({
      url: 'http://localhost:3000/more',
      title: 'More',
      elements: [element({ role: 'textbox', name: 'Note', tag: 'input' })],
    });
    const narrative = planNarrativeDeterministic(
      { startUrl: settings.url, pages: [settings, more] } satisfies DiscoveryResult,
      16,
      'enable beta',
    );
    expect(narrative.steps.some((step) => targetName(step) === 'Enable beta')).toBe(false);
    expect(narrative.steps.some((step) => targetName(step) === 'More')).toBe(false);
    expect(narrative.scenes.map((scene) => scene.pageUrl)).toEqual([settings.url]);
    expect(narrative.diagnostics.goals).toEqual([
      expect.objectContaining({
        key: 'checkbox\u0000Enable beta',
        role: 'checkbox',
        name: 'Enable beta',
        pageUrl: settings.url,
        status: 'satisfied-before',
        stepIds: [],
      }),
    ]);
    expect(narrative.diagnostics.goals?.[0]?.prerequisites).toBeUndefined();
  });

  it('records prerequisite chains in order and keeps them out of the goal steps', () => {
    const outerId = 'http://localhost:3000/#view-0';
    const innerId = 'http://localhost:3000/#view-1';
    const app = page({
      url: 'http://localhost:3000/',
      elements: [
        element({ role: 'button', name: 'Outer', state: { expanded: false }, top: 100 }),
        element({
          role: 'button',
          name: 'Inner',
          state: { expanded: false },
          hidden: true,
          requires: { role: 'button', name: 'Outer' },
          requiresChain: [{ role: 'button', name: 'Outer' }],
          view: outerId,
          top: 150,
        }),
        element({
          role: 'checkbox',
          name: 'Enable beta',
          tag: 'input',
          hidden: true,
          requires: { role: 'button', name: 'Inner' },
          requiresChain: [
            { role: 'button', name: 'Outer' },
            { role: 'button', name: 'Inner' },
          ],
          view: innerId,
          top: 300,
          state: { checked: false },
        }),
      ],
      views: [
        {
          id: outerId,
          name: 'Outer',
          kind: 'disclosure',
          control: { role: 'button', name: 'Outer' },
          active: false,
          elements: ['button\u0000Inner'],
        },
        {
          id: innerId,
          name: 'Inner',
          kind: 'disclosure',
          control: { role: 'button', name: 'Inner' },
          controlRequires: [{ role: 'button', name: 'Outer' }],
          active: false,
          elements: ['checkbox\u0000Enable beta'],
        },
      ],
    });
    const narrative = planNarrativeDeterministic(
      { startUrl: app.url, pages: [app] } satisfies DiscoveryResult,
      16,
      'enable beta',
    );
    const position = (name: string): number =>
      narrative.steps.findIndex((step) => targetName(step) === name);
    const outer = position('Outer');
    const inner = position('Inner');
    const beta = position('Enable beta');
    expect(outer).toBeGreaterThanOrEqual(0);
    expect(inner).toBeGreaterThan(outer);
    expect(beta).toBeGreaterThan(inner);
    const outerStep = narrative.steps[outer]!;
    const innerStep = narrative.steps[inner]!;
    const betaStep = narrative.steps[beta]!;
    const goal = narrative.diagnostics.goals?.find((candidate) => candidate.name === 'Enable beta');
    expect(goal).toMatchObject({ status: 'executed', stepIds: [betaStep.id] });
    expect(goal?.prerequisites).toEqual([
      { role: 'button', name: 'Outer', stepId: outerStep.id },
      { role: 'button', name: 'Inner', stepId: innerStep.id },
    ]);
    const chain = narrative.diagnostics.prerequisiteChains?.find(
      (candidate) =>
        candidate.target.role === 'checkbox' && candidate.target.name === 'Enable beta',
    );
    expect(chain?.pageUrl).toBe(app.url);
    expect(chain?.steps).toEqual(goal?.prerequisites);
  });

  it('marks an excluded goal as excluded instead of satisfied or executed', () => {
    const app = page({
      url: 'http://localhost:3000/settings',
      title: 'Settings',
      elements: [
        element({
          role: 'checkbox',
          name: 'Enable beta',
          tag: 'input',
          state: { checked: false },
        }),
      ],
    });
    const narrative = planNarrativeDeterministic(
      { startUrl: app.url, pages: [app] } satisfies DiscoveryResult,
      16,
      'enable beta',
      {
        exclude: [JSON.stringify({ strategy: 'role', role: 'checkbox', name: 'Enable beta' })],
      },
    );
    expect(narrative.steps.some((step) => targetName(step) === 'Enable beta')).toBe(false);
    expect(narrative.diagnostics.goals).toEqual([
      expect.objectContaining({
        key: 'checkbox\u0000Enable beta',
        status: 'excluded',
        stepIds: [],
      }),
    ]);
  });

  it('does not click an active tab whose view is already open', () => {
    const tabId = 'http://localhost:3000/#view-0';
    const app = page({
      url: 'http://localhost:3000/reports',
      title: 'Reports',
      headings: ['Reports'],
      headingDetails: [{ text: 'Reports', level: 1, top: 20 }],
      elements: [
        element({ role: 'tab', name: 'Export report', state: {}, top: 100 }),
        element({
          role: 'textbox',
          name: 'Format',
          tag: 'input',
          view: tabId,
          top: 200,
        }),
      ],
      views: [
        {
          id: tabId,
          name: 'Export report',
          kind: 'tabpanel',
          control: { role: 'tab', name: 'Export report' },
          active: true,
          elements: ['textbox\u0000Format'],
        },
      ],
    });
    const narrative = planNarrativeDeterministic(
      { startUrl: app.url, pages: [app] } satisfies DiscoveryResult,
      16,
      'export report',
    );
    expect(narrative.steps.some((step) => targetName(step) === 'Export report')).toBe(false);
    expect(narrative.diagnostics.goals).toEqual([
      expect.objectContaining({
        key: 'tab\u0000Export report',
        role: 'tab',
        name: 'Export report',
        status: 'satisfied-before',
        stepIds: [],
      }),
    ]);
  });

  it('does not click pressed or expanded goal controls that are already satisfied', () => {
    const app = page({
      url: 'http://localhost:3000/reports',
      title: 'Reports',
      headings: ['Reports'],
      headingDetails: [{ text: 'Reports', level: 1, top: 20 }],
      elements: [
        element({ role: 'button', name: 'Pin report', state: { pressed: true }, top: 120 }),
        element({ role: 'button', name: 'Show details', state: { expanded: true }, top: 200 }),
      ],
    });
    const narrative = planNarrativeDeterministic(
      { startUrl: app.url, pages: [app] } satisfies DiscoveryResult,
      16,
      'pin report and show details',
    );
    expect(narrative.steps.some((step) => targetName(step) === 'Pin report')).toBe(false);
    expect(narrative.steps.some((step) => targetName(step) === 'Show details')).toBe(false);
    expect(narrative.diagnostics.goals).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'Pin report', status: 'satisfied-before', stepIds: [] }),
        expect.objectContaining({
          name: 'Show details',
          status: 'satisfied-before',
          stepIds: [],
        }),
      ]),
    );
  });

  it('scopes prerequisite chains and goal prerequisites to the action page', () => {
    const pageA = 'http://localhost:3000/a';
    const pageB = 'http://localhost:3000/b';
    const advanced = element({ role: 'button', name: 'Advanced' });
    const target = (name: string): DiscoveredElement =>
      element({
        role: 'checkbox',
        name,
        tag: 'input',
        requiresChain: [{ role: 'button', name: 'Advanced' }],
      });
    const targetA = target('Enable beta');
    const targetB = target('Enable gamma');
    const actions = [
      { pageUrl: pageA, element: advanced, stepId: 'step-001' },
      { pageUrl: pageA, element: targetA, stepId: 'step-002' },
      { pageUrl: pageB, element: targetB, stepId: 'step-003' },
    ];
    expect(describePrerequisiteChains(actions)).toEqual([
      {
        pageUrl: pageA,
        target: { role: 'checkbox', name: 'Enable beta' },
        steps: [{ role: 'button', name: 'Advanced', stepId: 'step-001' }],
      },
    ]);
    const goals = describeGoalProgress({
      controls: ['checkbox\u0000Enable gamma'],
      pages: [
        page({ url: pageA, elements: [advanced, targetA] }),
        page({ url: pageB, elements: [targetB] }),
      ],
      actions,
      isExcluded: () => false,
    });
    expect(goals).toEqual([
      expect.objectContaining({
        pageUrl: pageB,
        status: 'executed',
        stepIds: ['step-003'],
        prerequisites: [{ role: 'button', name: 'Advanced' }],
      }),
    ]);
  });

  it('prunes missing goal steps and incomplete chains consistently', () => {
    const diagnostics: GoalDiagnosticFields = {
      goals: [
        {
          key: 'checkbox\u0000Enable beta',
          role: 'checkbox',
          name: 'Enable beta',
          pageUrl: 'http://localhost:3000/settings',
          status: 'executed',
          stepIds: ['step-002'],
          prerequisites: [{ role: 'button', name: 'Advanced', stepId: 'step-001' }],
        },
      ],
      prerequisiteChains: [
        {
          pageUrl: 'http://localhost:3000/settings',
          target: { role: 'checkbox', name: 'Enable beta' },
          steps: [{ role: 'button', name: 'Advanced', stepId: 'step-001' }],
        },
      ],
    };
    const keptGoalOnly = pruneGoalDiagnostics(diagnostics, new Set(['step-002']));
    expect(keptGoalOnly.goals?.[0]).toMatchObject({
      status: 'executed',
      stepIds: ['step-002'],
    });
    expect(keptGoalOnly.goals?.[0]?.prerequisites).toEqual([{ role: 'button', name: 'Advanced' }]);
    expect(keptGoalOnly.prerequisiteChains).toBeUndefined();
    // The narrative pruning path spreads this result over the original
    // diagnostics; the removed chain must not survive the merge.
    const merged = { ...diagnostics, ...keptGoalOnly };
    expect(merged.prerequisiteChains).toBeUndefined();
    expect(merged.goals?.[0]?.prerequisites).toEqual([{ role: 'button', name: 'Advanced' }]);

    const keptAll = pruneGoalDiagnostics(diagnostics, new Set(['step-001', 'step-002']));
    expect(keptAll.prerequisiteChains).toEqual(diagnostics.prerequisiteChains);
    expect(keptAll.goals?.[0]?.prerequisites).toEqual([
      { role: 'button', name: 'Advanced', stepId: 'step-001' },
    ]);

    const droppedGoal = pruneGoalDiagnostics({ goals: diagnostics.goals }, new Set());
    expect(droppedGoal.goals?.[0]).toMatchObject({ status: 'not-planned', stepIds: [] });
    expect(droppedGoal.goals?.[0]?.prerequisites).toEqual([{ role: 'button', name: 'Advanced' }]);
    expect(droppedGoal.prerequisiteChains).toBeUndefined();
  });
});
