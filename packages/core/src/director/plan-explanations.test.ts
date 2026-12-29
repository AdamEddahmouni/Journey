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
});
