import { describe, expect, it } from 'vitest';
import type { DiscoveredElement, DiscoveredPage, DiscoveryResult } from '../explorer/index.js';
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

function appWithLinks(): DiscoveryResult {
  const home = page({
    url: 'http://localhost:3000/',
    title: 'Atlas home',
    headings: ['Atlas'],
    headingDetails: [{ text: 'Atlas', level: 1, top: 20 }],
    elements: [
      element({ role: 'tab', name: 'Billing settings', state: { selected: false }, top: 60 }),
      element({ role: 'tab', name: 'Overview', state: { selected: false }, top: 90 }),
      element({
        role: 'textbox',
        name: 'Workspace name',
        tag: 'input',
        inputType: 'text',
        top: 160,
      }),
      element({
        role: 'textbox',
        name: 'Workspace region',
        tag: 'input',
        inputType: 'text',
        top: 180,
      }),
      element({
        role: 'textbox',
        name: 'Primary contact email',
        tag: 'input',
        inputType: 'email',
        top: 200,
      }),
      element({
        role: 'link',
        name: 'Pricing',
        href: 'http://localhost:3000/pricing',
        top: 300,
      }),
      element({
        role: 'link',
        name: 'Docs',
        href: 'http://localhost:3000/docs',
        top: 320,
      }),
      element({
        role: 'link',
        name: 'Changelog',
        href: 'http://localhost:3000/changelog',
        top: 340,
      }),
    ],
    links: [
      'http://localhost:3000/pricing',
      'http://localhost:3000/docs',
      'http://localhost:3000/changelog',
    ],
  });
  const pricing = page({
    url: 'http://localhost:3000/pricing',
    title: 'Pricing',
    headings: ['Pricing'],
    headingDetails: [{ text: 'Pricing', level: 1, top: 20 }],
    elements: [
      element({
        role: 'textbox',
        name: 'Team size',
        tag: 'input',
        inputType: 'text',
        top: 140,
      }),
    ],
  });
  const docs = page({ url: 'http://localhost:3000/docs', title: 'Docs' });
  const changelog = page({ url: 'http://localhost:3000/changelog', title: 'Changelog' });
  return { startUrl: home.url, pages: [home, pricing, docs, changelog] };
}

describe('interaction explanations', () => {
  it('records the chosen interaction, alternatives and success condition for each step', () => {
    const narrative = planNarrativeDeterministic(appWithLinks(), 20);
    const stepIds = new Set(narrative.steps.map((step) => step.id));
    const interactions = narrative.diagnostics.interactions;
    expect(interactions.length).toBeGreaterThanOrEqual(4);
    for (const interaction of interactions) {
      expect(stepIds.has(interaction.stepId), interaction.stepId).toBe(true);
      expect(interaction.chosen.target.length).toBeGreaterThan(0);
      expect(interaction.chosen.reasons.length).toBeGreaterThan(0);
      expect(interaction.successCondition.endsWith('.')).toBe(true);
      expect(interaction.successConditionStatus).toBe('predicted');
      for (const alternative of interaction.alternatives) {
        expect(alternative.target.length).toBeGreaterThan(0);
        expect(alternative.reasons.length).toBeGreaterThan(0);
      }
    }
    const stepById = new Map(narrative.steps.map((step) => [step.id, step]));
    for (const interaction of interactions) {
      expect(stepById.get(interaction.stepId)?.action).toBe(interaction.action);
    }
  });

  it('explains the view switch that won over the other tab', () => {
    const narrative = planNarrativeDeterministic(appWithLinks(), 20);
    const billing = narrative.diagnostics.interactions.find(
      (entry) => entry.chosen.target === 'tab "Billing settings"',
    );
    expect(billing).toMatchObject({
      action: 'click',
      successCondition: 'The view controlled by tab "Billing settings" becomes visible.',
    });
    expect(billing?.chosen.reasons).toEqual(
      expect.arrayContaining(['reveals a view', 'descriptive label']),
    );
    expect(billing?.alternatives.map((alternative) => alternative.target)).toContain(
      'tab "Overview"',
    );
    const overview = narrative.diagnostics.interactions.find(
      (entry) => entry.chosen.target === 'tab "Overview"',
    );
    expect(overview?.action).toBe('click');
    expect(overview?.alternatives).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ target: 'tab "Billing settings"' })]),
    );
  });

  it('explains a field step and the page transition that follows it', () => {
    const narrative = planNarrativeDeterministic(appWithLinks(), 20);
    const field = narrative.diagnostics.interactions.find(
      (entry) => entry.chosen.target === 'textbox "Workspace name"',
    );
    expect(field).toMatchObject({
      action: 'type',
      pageUrl: 'http://localhost:3000/',
      successCondition: 'The field textbox "Workspace name" contains the entered value.',
    });
    expect(field?.chosen.reasons).toContain('accepts input');
    expect(field?.alternatives.map((alternative) => alternative.target)).toEqual(
      expect.arrayContaining(['textbox "Workspace region"', 'textbox "Primary contact email"']),
    );

    const transition = narrative.diagnostics.interactions.find(
      (entry) => entry.chosen.target === 'link "Pricing"',
    );
    expect(transition).toMatchObject({
      action: 'click',
      successCondition: 'The page at http://localhost:3000/pricing opens.',
    });
    expect(transition?.chosen.reasons.join(' ')).toContain('/pricing');
    const alternativeTargets = transition?.alternatives.map((item) => item.target) ?? [];
    expect(alternativeTargets).toContain('http://localhost:3000/docs');
    expect(alternativeTargets).toContain('http://localhost:3000/changelog');
  });

  it('redacts sensitive accessible names and URLs from shared explanations', () => {
    const home = page({
      url: 'http://localhost:3000/?access_token=CANARY_PAGE_TOKEN&tab=billing',
      title: 'Atlas home',
      headings: ['Atlas'],
      headingDetails: [{ text: 'Atlas', level: 1, top: 20 }],
      elements: [
        element({ role: 'textbox', name: 'Workspace name', tag: 'input', top: 120 }),
        element({
          role: 'textbox',
          name: 'Notify alice@example.test',
          tag: 'input',
          inputType: 'text',
          top: 140,
        }),
        element({
          role: 'link',
          name: 'Pricing',
          href: 'http://localhost:3000/pricing?access_token=CANARY_LINK_TOKEN&view=plans',
          top: 200,
        }),
      ],
      links: ['http://localhost:3000/pricing?access_token=CANARY_LINK_TOKEN&view=plans'],
    });
    const pricing = page({
      url: 'http://localhost:3000/pricing?access_token=CANARY_LINK_TOKEN&view=plans',
      title: 'Pricing',
      elements: [element({ role: 'button', name: 'Export report', top: 120 })],
    });
    const narrative = planNarrativeDeterministic(
      { startUrl: home.url, pages: [home, pricing] },
      20,
    );
    const serialized = JSON.stringify(narrative.diagnostics.interactions);
    expect(serialized).not.toContain('alice@example.test');
    expect(serialized).not.toContain('CANARY_PAGE_TOKEN');
    expect(serialized).not.toContain('CANARY_LINK_TOKEN');
    const field = narrative.diagnostics.interactions.find(
      (entry) => entry.chosen.target === 'textbox "Notify [redacted]"',
    );
    expect(field).toBeDefined();
    const transition = narrative.diagnostics.interactions.find(
      (entry) => entry.chosen.target === 'link "Pricing"',
    );
    expect(transition?.successCondition).toBe(
      'The page at http://localhost:3000/pricing?access_token=[redacted]&view=plans opens.',
    );
    expect(transition?.pageUrl).toBe('http://localhost:3000/?access_token=[redacted]&tab=billing');
  });

  it('records the page decision when a committing field closes the scene', () => {
    const home = page({
      url: 'http://localhost:3000/',
      title: 'Atlas home',
      headings: ['Atlas'],
      headingDetails: [{ text: 'Atlas', level: 1, top: 20 }],
      elements: [
        element({
          role: 'checkbox',
          name: 'Enable weekly digest',
          state: { checked: false },
          top: 120,
        }),
        element({
          role: 'link',
          name: 'Pricing',
          href: 'http://localhost:3000/pricing',
          top: 220,
        }),
      ],
      links: ['http://localhost:3000/pricing'],
    });
    const pricing = page({
      url: 'http://localhost:3000/pricing',
      title: 'Pricing',
      elements: [element({ role: 'button', name: 'Export report', top: 120 })],
    });
    const narrative = planNarrativeDeterministic(
      { startUrl: home.url, pages: [home, pricing] },
      20,
    );
    expect(narrative.diagnostics.decisions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          fromPage: home.url,
          chosen: expect.objectContaining({ pageUrl: pricing.url }),
        }),
      ]),
    );
    const checkbox = narrative.diagnostics.interactions.find(
      (entry) => entry.chosen.target === 'checkbox "Enable weekly digest"',
    );
    expect(checkbox?.successCondition).toBe(
      'The control checkbox "Enable weekly digest" changes to its selected state.',
    );
    expect(
      narrative.steps.some((step) => step.action === 'navigate' && step.url === pricing.url),
    ).toBe(true);
  });

  it('explains the rule that broke a tie and why the runner-up lost', () => {
    const app = page({
      url: 'http://localhost:3000/ties',
      elements: [
        element({ role: 'tab', name: 'Beta view', state: { selected: false }, top: 100 }),
        element({ role: 'tab', name: 'Alpha view', state: { selected: false }, top: 100 }),
      ],
    });
    const narrative = planNarrativeDeterministic({ startUrl: app.url, pages: [app] }, 20);
    const first = narrative.diagnostics.interactions.find(
      (entry) => entry.chosen.target === 'tab "Alpha view"',
    );
    expect(first?.decisionRule).toBe('alphabetical-name');
    const loser = first?.alternatives.find((entry) => entry.target === 'tab "Beta view"');
    expect(loser?.rejectionReason).toBe('alphabetical tie-break');
    expect(first?.alternatives.every((entry) => entry.rejectionReason !== undefined)).toBe(true);
  });

  it('prefers document order before an alphabetical tie-break', () => {
    const app = page({
      url: 'http://localhost:3000/order',
      elements: [
        element({ role: 'tab', name: 'Beta view', state: { selected: false }, top: 80 }),
        element({ role: 'tab', name: 'Alpha view', state: { selected: false }, top: 120 }),
      ],
    });
    const narrative = planNarrativeDeterministic({ startUrl: app.url, pages: [app] }, 20);
    const first = narrative.diagnostics.interactions.find(
      (entry) => entry.chosen.target === 'tab "Beta view"',
    );
    expect(first?.decisionRule).toBe('document-order');
    expect(
      first?.alternatives.find((entry) => entry.target === 'tab "Alpha view"')?.rejectionReason,
    ).toBe('later in document order');
  });

  it('follows the objective clause order even when a later tab has a higher score', () => {
    const app = page({
      url: 'http://localhost:3000/objective',
      elements: [
        element({ role: 'tab', name: 'Team members', state: { selected: false }, top: 60 }),
        element({ role: 'tab', name: 'Billing invoices', state: { selected: false }, top: 120 }),
      ],
    });
    const narrative = planNarrativeDeterministic(
      { startUrl: app.url, pages: [app] },
      20,
      'billing invoices and team members',
    );
    const first = narrative.diagnostics.interactions.find(
      (entry) => entry.chosen.target === 'tab "Billing invoices"',
    );
    expect(first?.decisionRule).toBe('objective-order');
    expect(
      first?.alternatives.find((entry) => entry.target === 'tab "Team members"')?.rejectionReason,
    ).toBe('later objective clause');
  });

  it('records excluded, duplicate, hidden, disabled and sensitive controls with reasons', () => {
    const home = page({
      url: 'http://localhost:3000/?access_token=CANARY_PAGE_TOKEN&tab=billing',
      elements: [
        element({ role: 'textbox', name: 'Workspace name', tag: 'input', top: 100 }),
        element({
          role: 'checkbox',
          name: 'Enable beta',
          state: { checked: false },
          top: 120,
        }),
        element({ role: 'button', name: 'Duplicate', unique: false, targetable: false, top: 140 }),
        element({ role: 'button', name: 'Duplicate', unique: false, targetable: false, top: 160 }),
        element({
          role: 'button',
          name: 'Disabled action',
          disabled: true,
          targetable: false,
          top: 180,
        }),
        element({
          role: 'button',
          name: 'Hidden action',
          hidden: true,
          targetable: false,
          top: 200,
        }),
        element({
          role: 'button',
          name: 'Delete account for alice@example.test',
          sensitive: true,
          top: 220,
        }),
        element({ role: 'tab', name: 'Overview', state: { selected: true }, top: 40 }),
      ],
    });
    const narrative = planNarrativeDeterministic(
      { startUrl: home.url, pages: [home] },
      20,
      undefined,
      {
        exclude: [JSON.stringify({ strategy: 'role', role: 'checkbox', name: 'Enable beta' })],
      },
    );
    const excluded = narrative.diagnostics.excludedInteractions ?? [];
    expect(excluded).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          target: 'checkbox "Enable beta"',
          reasons: expect.arrayContaining(['viewer-excluded']),
          count: 1,
        }),
        expect.objectContaining({
          target: 'button "Duplicate"',
          reasons: expect.arrayContaining(['ambiguous-duplicate']),
          count: 2,
        }),
        expect.objectContaining({
          target: 'button "Disabled action"',
          reasons: expect.arrayContaining(['disabled']),
        }),
        expect.objectContaining({
          target: 'button "Hidden action"',
          reasons: expect.arrayContaining(['hidden-without-prerequisite']),
        }),
        expect.objectContaining({
          target: 'button "Delete account for [redacted]"',
          reasons: expect.arrayContaining(['sensitive']),
        }),
        expect.objectContaining({
          target: 'tab "Overview"',
          reasons: expect.arrayContaining(['already-satisfied']),
        }),
      ]),
    );
    const serialized = JSON.stringify(narrative.diagnostics);
    expect(serialized).not.toContain('http://localhost:3000/?access_token=CANARY_PAGE_TOKEN');
    expect(serialized).not.toContain('alice@example.test');
    const planActions = JSON.stringify(
      narrative.diagnostics.interactions.map((entry) => entry.chosen),
    );
    expect(planActions).not.toContain('Enable beta');
    expect(planActions).not.toContain('Disabled action');
    expect(planActions).not.toContain('Hidden action');
    expect(planActions).not.toContain('Duplicate');
    expect(planActions).not.toContain('Delete account');
  });

  it('explains opening a dynamic menu and choosing its strongest item', () => {
    const menuId = 'http://localhost:3000/#view-0';
    const home = page({
      url: 'http://localhost:3000/',
      headings: ['Actions demo'],
      headingDetails: [{ text: 'Actions demo', level: 1, top: 20 }],
      elements: [
        element({ role: 'button', name: 'Actions', state: { expanded: false }, top: 100 }),
        element({
          role: 'menuitem',
          name: 'Export',
          hidden: true,
          requires: { role: 'button', name: 'Actions' },
          requiresChain: [{ role: 'button', name: 'Actions' }],
          view: menuId,
          top: 200,
        }),
        element({
          role: 'menuitem',
          name: 'Duplicate',
          hidden: true,
          requires: { role: 'button', name: 'Actions' },
          requiresChain: [{ role: 'button', name: 'Actions' }],
          view: menuId,
          top: 220,
        }),
      ],
      views: [
        {
          id: menuId,
          name: 'Actions menu',
          kind: 'menu',
          control: { role: 'button', name: 'Actions' },
          active: false,
          elements: ['menuitem\u0000Export', 'menuitem\u0000Duplicate'],
        },
      ],
    });
    const narrative = planNarrativeDeterministic({ startUrl: home.url, pages: [home] }, 20);
    const open = narrative.diagnostics.interactions.find(
      (entry) => entry.chosen.target === 'button "Actions"',
    );
    expect(open).toMatchObject({
      decisionRule: 'only-candidate',
      successCondition: 'The disclosure button "Actions" opens.',
    });
    const item = narrative.diagnostics.interactions.find(
      (entry) => entry.chosen.target === 'menuitem "Export"',
    );
    expect(item).toMatchObject({
      decisionRule: 'highest-score',
      successCondition: 'The menu item menuitem "Export" activates its command.',
      successConditionStatus: 'predicted',
    });
    expect(
      item?.alternatives.find((entry) => entry.target === 'menuitem "Duplicate"')?.rejectionReason,
    ).toBe('lower score');
    expect(
      narrative.steps.some(
        (step) =>
          step.action === 'click' &&
          step.target.strategy === 'role' &&
          step.target.name === 'Export',
      ),
    ).toBe(true);
  });

  it('explains prerequisite interactions and the activated chain', () => {
    const app = page({
      url: 'http://localhost:3000/',
      elements: [
        element({ role: 'button', name: 'Outer', top: 100 }),
        element({ role: 'button', name: 'Inner', top: 150 }),
        element({
          role: 'textbox',
          name: 'Deep value',
          tag: 'input',
          hidden: true,
          requires: { role: 'button', name: 'Inner' },
          requiresChain: [
            { role: 'button', name: 'Outer' },
            { role: 'button', name: 'Inner' },
          ],
          top: 300,
        }),
      ],
    });
    const narrative = planNarrativeDeterministic({ startUrl: app.url, pages: [app] }, 20);
    const chain = narrative.diagnostics.prerequisiteChains?.find(
      (entry) => entry.target.name === 'Deep value',
    );
    expect(chain?.target).toEqual({ role: 'textbox', name: 'Deep value' });
    expect(chain?.steps.map((step) => step.name)).toEqual(['Outer', 'Inner']);
    for (const name of ['Outer', 'Inner']) {
      const interaction = narrative.diagnostics.interactions.find(
        (entry) =>
          entry.chosen.target === `button "${name}"` &&
          entry.chosen.reasons.some((reason) => reason.includes('required prerequisite')),
      );
      expect(interaction?.decisionRule).toBe('prerequisite');
      expect(interaction?.successConditionStatus).toBe('predicted');
      expect(chain?.steps.some((step) => step.stepId === interaction?.stepId)).toBe(true);
    }
    const deep = narrative.diagnostics.interactions.find(
      (entry) => entry.chosen.target === 'textbox "Deep value"',
    );
    expect(deep?.decisionRule).toBe('only-candidate');
    expect(deep?.successCondition).toBe(
      'The field textbox "Deep value" contains the entered value.',
    );
    expect(JSON.stringify(narrative.diagnostics.interactions)).not.toContain('observedOutcome');
    expect(JSON.stringify(narrative.diagnostics.interactions)).not.toContain('"verified"');
  });

  it('explains page transition alternatives and the navigation page limit', () => {
    const home = page({
      url: 'http://localhost:3000/',
      title: 'Home',
      elements: [
        element({
          role: 'link',
          name: 'Features',
          href: 'http://localhost:3000/features',
          top: 100,
        }),
        element({ role: 'link', name: 'Docs', href: 'http://localhost:3000/docs', top: 200 }),
      ],
      links: ['http://localhost:3000/features', 'http://localhost:3000/docs'],
    });
    const features = page({
      url: 'http://localhost:3000/features',
      title: 'Features',
      parentUrl: home.url,
      depth: 1,
      elements: [
        element({ role: 'link', name: 'Pricing', href: 'http://localhost:3000/pricing', top: 100 }),
      ],
      links: ['http://localhost:3000/pricing'],
    });
    const pricing = page({
      url: 'http://localhost:3000/pricing',
      title: 'Pricing',
      parentUrl: features.url,
      depth: 2,
      elements: [
        element({ role: 'link', name: 'Docs', href: 'http://localhost:3000/docs', top: 100 }),
      ],
      links: ['http://localhost:3000/docs'],
    });
    const docs = page({
      url: 'http://localhost:3000/docs',
      title: 'Docs',
      parentUrl: pricing.url,
      depth: 3,
    });
    const narrative = planNarrativeDeterministic(
      { startUrl: home.url, pages: [home, features, pricing, docs] },
      40,
    );
    expect(narrative.diagnostics.pagesVisited).toHaveLength(3);
    expect(narrative.diagnostics.budget.pageLimit).toBe(3);
    expect(narrative.diagnostics.stoppedBecause).toBe('page-limit');
    const decision = narrative.diagnostics.decisions[0];
    expect(decision?.chosen).toBeDefined();
    expect(
      decision?.considered.some(
        (entry) =>
          entry.pageUrl !== decision.chosen?.pageUrl && entry.rejectionReason !== undefined,
      ),
    ).toBe(true);
    const transition = narrative.diagnostics.interactions.find(
      (entry) => entry.decisionRule === 'page-transition',
    );
    expect(transition?.action).toBe('click');
    expect(transition?.successConditionStatus).toBe('predicted');
    expect(transition?.alternatives.every((entry) => entry.rejectionReason !== undefined)).toBe(
      true,
    );
  });
});
