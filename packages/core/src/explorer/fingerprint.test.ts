import { describe, expect, it } from 'vitest';
import {
  comparePageFingerprints,
  duplicateContentGroups,
  fingerprintContent,
  fingerprintPage,
} from './fingerprint.js';
import type { DiscoveredElement, DiscoveredPage } from './index.js';

function element(overrides: Partial<DiscoveredElement> = {}): DiscoveredElement {
  return {
    role: 'button',
    name: 'Compare plans',
    text: 'Compare plans',
    sensitive: false,
    href: null,
    tag: 'button',
    inputType: null,
    disabled: false,
    inViewport: true,
    unique: true,
    targetable: true,
    nameTruncated: false,
    section: 'main: Pricing',
    top: 120,
    state: {},
    ...overrides,
  };
}

function page(url: string, overrides: Partial<DiscoveredPage> = {}): DiscoveredPage {
  return {
    url,
    parentUrl: null,
    depth: 0,
    title: 'Pricing plans',
    headings: ['Pricing plans'],
    headingDetails: [{ text: 'Pricing plans', level: 1, top: 20 }],
    landmarks: [{ role: 'main', name: 'Pricing' }],
    elements: [element()],
    links: [],
    views: [
      {
        id: `${url}#view-0`,
        name: 'Monthly',
        kind: 'tabpanel',
        control: { role: 'tab', name: 'Monthly' },
        active: true,
        elements: ['button:Compare plans'],
      },
    ],
    dynamic: false,
    settleMs: 12,
    viewport: { width: 1_920, height: 1_080 },
    ...overrides,
  };
}

describe('page fingerprints', () => {
  it('ignores URL, crawl position, viewport, timing and element position', () => {
    const a = page('http://127.0.0.1:3000/a', {
      parentUrl: null,
      depth: 0,
      dynamic: false,
      settleMs: 5,
      viewport: { width: 1_920, height: 1_080 },
    });
    const b = page('http://127.0.0.1:3000/b', {
      parentUrl: 'http://127.0.0.1:3000/',
      depth: 2,
      dynamic: true,
      settleMs: 900,
      viewport: { width: 1_280, height: 720 },
      elements: [element({ top: 800, inViewport: false, unique: false })],
    });
    expect(fingerprintContent(a)).toBe(fingerprintContent(b));
    expect(fingerprintPage(a).content).toBe(fingerprintPage(b).content);
    // View ids contain the URL, so the two maps have distinct keys but the
    // same view fingerprint value.
    expect(Object.values(fingerprintPage(a).views)).toEqual(
      Object.values(fingerprintPage(b).views),
    );
  });

  it('changes when observed state, elements or views change', () => {
    const base = page('http://127.0.0.1:3000/a');
    const before = fingerprintPage(base);

    const checked = page('http://127.0.0.1:3000/a', {
      elements: [element({ state: { pressed: true } })],
    });
    expect(fingerprintContent(checked)).not.toBe(before.content);
    expect(comparePageFingerprints(before, fingerprintPage(checked)).contentChanged).toBe(true);

    const renamed = page('http://127.0.0.1:3000/a', {
      elements: [element({ name: 'Request a quote' })],
    });
    expect(fingerprintContent(renamed)).not.toBe(before.content);

    const viewChanged = page('http://127.0.0.1:3000/a', {
      views: [
        {
          id: 'http://127.0.0.1:3000/a#view-0',
          name: 'Monthly',
          kind: 'tabpanel',
          control: { role: 'tab', name: 'Monthly' },
          active: false,
          elements: ['button:Compare plans', 'button:Request a quote'],
        },
      ],
    });
    const diff = comparePageFingerprints(before, fingerprintPage(viewChanged));
    expect(diff.contentChanged).toBe(true);
    expect(diff.changedViews).toEqual(['http://127.0.0.1:3000/a#view-0']);
    expect(fingerprintPage(base).views['http://127.0.0.1:3000/a#view-0']).not.toBe(
      fingerprintPage(viewChanged).views['http://127.0.0.1:3000/a#view-0'],
    );
  });

  it('reports added and removed views deterministically', () => {
    const before = page('http://127.0.0.1:3000/a');
    const after = page('http://127.0.0.1:3000/a', {
      views: [
        {
          id: 'http://127.0.0.1:3000/a#view-1',
          name: 'Annual',
          kind: 'tabpanel',
          control: { role: 'tab', name: 'Annual' },
          active: false,
          elements: [],
        },
      ],
    });
    const diff = comparePageFingerprints(fingerprintPage(before), fingerprintPage(after));
    expect(diff.addedViews).toEqual(['http://127.0.0.1:3000/a#view-1']);
    expect(diff.removedViews).toEqual(['http://127.0.0.1:3000/a#view-0']);
    expect(diff.changedViews).toEqual([]);
  });

  it('groups duplicate content across routes and keeps unique pages out', () => {
    const a = page('http://127.0.0.1:3000/tour-a', { links: [] });
    const b = page('http://127.0.0.1:3000/tour-b', { links: [] });
    const other = page('http://127.0.0.1:3000/pricing', {
      title: 'Different',
      headings: ['Different'],
      headingDetails: [{ text: 'Different', level: 1, top: 0 }],
    });
    const groups = duplicateContentGroups([a, other, b]);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.urls).toEqual([
      'http://127.0.0.1:3000/tour-a',
      'http://127.0.0.1:3000/tour-b',
    ]);
    expect(groups[0]?.fingerprint).toBe(fingerprintContent(a));
    // A stored fingerprint wins over recomputing from a trimmed page.
    const trimmed = page('http://127.0.0.1:3000/tour-b', { links: ['http://x/changed'] });
    expect(duplicateContentGroups([a, trimmed])).toHaveLength(0);
    expect(
      duplicateContentGroups([a, trimmed], {
        [a.url]: fingerprintPage(a),
        [trimmed.url]: fingerprintPage(a),
      }),
    ).toHaveLength(1);
  });
});
