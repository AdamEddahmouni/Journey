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

/**
 * A compact plan over three pages, a view control, fields, a toggle and an
 * end-anchored target. Any change to deterministic planning order shows up in
 * this snapshot, so scoring refactors can prove they preserve behavior.
 */
describe('deterministic plan snapshots', () => {
  it('keeps the planned steps, scenes, notes and diagnostics stable', () => {
    const home = page({
      url: 'http://localhost:3000/',
      title: 'Atlas home',
      headings: ['Atlas workspace'],
      headingDetails: [{ text: 'Atlas workspace', level: 1, top: 20 }],
      elements: [
        element({ role: 'tab', name: 'Overview', state: { selected: false }, top: 60 }),
        element({
          role: 'textbox',
          name: 'Workspace name',
          tag: 'input',
          inputType: 'text',
          top: 160,
        }),
        element({
          role: 'link',
          name: 'Features',
          href: 'http://localhost:3000/features',
          top: 300,
        }),
        element({ role: 'button', name: 'Export report', top: 360 }),
      ],
      links: ['http://localhost:3000/features'],
    });
    const features = page({
      url: 'http://localhost:3000/features',
      title: 'Features',
      headings: ['Features'],
      headingDetails: [{ text: 'Features', level: 1, top: 20 }],
      elements: [
        element({
          role: 'textbox',
          name: 'Filter features',
          tag: 'input',
          inputType: 'text',
          top: 140,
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
        element({
          role: 'checkbox',
          name: 'Enable weekly digest',
          state: { checked: false },
          top: 220,
        }),
        element({
          role: 'button',
          name: 'Show billing details',
          state: { expanded: false },
          top: 300,
        }),
      ],
    });
    const discovery: DiscoveryResult = {
      startUrl: home.url,
      pages: [home, features, pricing],
    };
    expect(planNarrativeDeterministic(discovery, 20)).toMatchSnapshot();
  });
});
