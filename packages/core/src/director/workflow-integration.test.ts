import { describe, expect, it } from 'vitest';
import {
  elementKey,
  type DiscoveredElement,
  type DiscoveredPage,
  type DiscoveryResult,
} from '../explorer/index.js';
import { planNarrativeDeterministic } from './index.js';

function element(
  overrides: Partial<DiscoveredElement> & Pick<DiscoveredElement, 'role' | 'name'>,
): DiscoveredElement {
  return {
    text: overrides.name,
    sensitive: false,
    href: null,
    tag: overrides.role === 'textbox' ? 'input' : 'button',
    inputType: null,
    disabled: false,
    inViewport: true,
    unique: true,
    targetable: true,
    nameTruncated: false,
    section: 'form: Create workspace',
    top: 100,
    state: {},
    ...overrides,
  };
}

function formDiscovery(advanceSensitive = false): DiscoveryResult {
  const field = element({ role: 'textbox', name: 'Workspace name' });
  const advance = element({
    role: 'button',
    name: 'Continue',
    sensitive: advanceSensitive,
  });
  const submit = element({ role: 'button', name: 'Submit request', sensitive: true });
  const page: DiscoveredPage = {
    url: 'http://localhost:3000/onboarding',
    parentUrl: null,
    depth: 0,
    title: 'Set up your workspace',
    headings: ['Create workspace'],
    headingDetails: [{ text: 'Create workspace', level: 1, top: 40 }],
    landmarks: [],
    elements: [field, advance, submit],
    links: [],
    sections: [
      {
        role: 'form',
        name: 'Create workspace',
        headings: [],
        elements: [field, advance, submit].map((entry) => elementKey(entry)),
      },
    ],
    dynamic: false,
    settleMs: 0,
    viewport: { width: 1440, height: 900 },
  };
  return { startUrl: page.url, pages: [page] };
}

describe('Director workflow graph integration', () => {
  it('adds one inferred form advance click after fields and reports the workflow summary', () => {
    const discovery = formDiscovery();
    const narrative = planNarrativeDeterministic(discovery, 16, 'create workspace');
    expect(narrative.steps.map((step) => step.action)).toEqual(['navigate', 'type', 'click']);
    const click = narrative.steps[2];
    expect(click).toMatchObject({
      action: 'click',
      target: { strategy: 'role', role: 'button', name: 'Continue' },
    });
    expect(narrative.workflow).toMatchObject({
      graphVersion: 1,
      selectedKind: 'form',
      completionDetected: true,
      skippedSensitive: 1,
    });
    expect(narrative.workflow?.selectedCandidateId).toMatch(/^form:form:/);
    expect(narrative.diagnostics.workflow).toEqual(narrative.workflow);
    expect(narrative.steps.some((step) => JSON.stringify(step).includes('Submit request'))).toBe(
      false,
    );
  });

  it('does not add the graph advance when workflowGraph is false', () => {
    const discovery = formDiscovery();
    const baseline = planNarrativeDeterministic(discovery, 16, 'create workspace', {
      workflowGraph: false,
    });
    expect(baseline.steps.map((step) => step.action)).toEqual(['navigate', 'type']);
    expect(baseline.workflow).toBeUndefined();
    expect(baseline.diagnostics.workflow).toBeUndefined();
  });

  it('never clicks a sensitive control even if it is named like a forward control', () => {
    const discovery = formDiscovery(true);
    const narrative = planNarrativeDeterministic(discovery, 16, 'create workspace');
    expect(narrative.steps.map((step) => step.action)).toEqual(['navigate', 'type']);
    expect(narrative.steps.some((step) => JSON.stringify(step).includes('Continue'))).toBe(false);
    expect(narrative.workflow?.selectedActions).toBe(1);
    expect(narrative.workflow?.skippedSensitive).toBeGreaterThanOrEqual(2);
  });

  it('uses graph-selected safe page controls and never graph-selected sensitive ones', () => {
    const compare = element({ role: 'button', name: 'Compare plans', section: 'main: Plans' });
    const remove = element({
      role: 'button',
      name: 'Delete workspace',
      sensitive: true,
      section: 'main: Plans',
    });
    const display = element({ role: 'textbox', name: 'Display name', section: 'main: Plans' });
    const url = 'http://localhost:3000/plans';
    const fixture: DiscoveryResult = {
      startUrl: url,
      pages: [
        {
          url,
          parentUrl: null,
          depth: 0,
          title: 'Plans',
          headings: ['Plans'],
          headingDetails: [{ text: 'Plans', level: 1, top: 40 }],
          landmarks: [],
          elements: [compare, remove, display],
          links: [],
          dynamic: false,
          settleMs: 0,
          viewport: { width: 1440, height: 900 },
        },
      ],
    };
    const guided = planNarrativeDeterministic(fixture, 16, 'compare plans');
    expect(guided.steps.map((step) => step.action)).toEqual(['navigate', 'click']);
    expect(guided.steps[1]).toMatchObject({
      action: 'click',
      target: { strategy: 'role', role: 'button', name: 'Compare plans' },
    });
    const baseline = planNarrativeDeterministic(fixture, 16, 'compare plans', {
      workflowGraph: false,
    });
    expect(baseline.steps.map((step) => step.action)).toEqual(['navigate']);
    const guarded = planNarrativeDeterministic(fixture, 16, 'delete workspace');
    expect(JSON.stringify(guarded.steps)).not.toContain('Delete workspace');
  });
});
