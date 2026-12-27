import { describe, expect, it } from 'vitest';
import {
  evaluateObjective,
  normalizeObjectiveTerm,
  objectiveTerms,
  scoreElementRelevance,
  scoreLinkRelevance,
} from './objective.js';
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
    top: 0,
    state: {},
    ...overrides,
  };
}

function page(url: string, overrides: Partial<DiscoveredPage> = {}): DiscoveredPage {
  return {
    url,
    parentUrl: null,
    depth: 0,
    title: 'Page',
    headings: [],
    headingDetails: [],
    landmarks: [],
    elements: [],
    links: [],
    dynamic: false,
    settleMs: 0,
    viewport: { width: 1_920, height: 1_080 },
    ...overrides,
  };
}

describe('objective terms and scoring', () => {
  it('normalises terms, drops stop words and removes duplicates', () => {
    expect(normalizeObjectiveTerm('Plans')).toBe('plan');
    expect(normalizeObjectiveTerm('Pricing')).toBe('pricing');
    expect(objectiveTerms('Show the pricing and billing plans page')).toEqual([
      'pricing',
      'billing',
      'plan',
    ]);
    expect(objectiveTerms('a an to for with')).toEqual([]);
    expect(objectiveTerms('')).toEqual([]);
    // Bounded: at most 24 terms, first appearance order.
    const many = Array.from({ length: 40 }, (_, index) => `feature${index}`).join(' ');
    expect(objectiveTerms(many)).toHaveLength(24);
  });

  it('scores link labels twice and URL path words once, explaining matches', () => {
    const terms = objectiveTerms('enterprise pricing and billing');
    const label = scoreLinkRelevance('Enterprise pricing', 'http://127.0.0.1/docs.html', terms);
    expect(label).toEqual({ score: 4, matchedTerms: ['enterprise', 'pricing'] });
    const url = scoreLinkRelevance('Read more', 'http://127.0.0.1/billing.html?pricing=1', terms);
    expect(url).toEqual({ score: 1, matchedTerms: ['billing'] });
    const both = scoreLinkRelevance('Billing', 'http://127.0.0.1/billing.html', terms);
    expect(both.score).toBe(3);
    expect(both.matchedTerms).toEqual(['billing']);
    expect(scoreLinkRelevance('Company', 'http://127.0.0.1/company.html', terms)).toEqual({
      score: 0,
      matchedTerms: [],
    });
    expect(scoreLinkRelevance('Company', 'not a url billing', terms)).toEqual({
      score: 0,
      matchedTerms: [],
    });
  });

  it('gives each distinct term its highest weight in an element', () => {
    const terms = objectiveTerms('pricing billing');
    expect(
      scoreElementRelevance(
        { name: 'Pricing overview', text: 'Billing and pricing details', section: 'main: Pricing' },
        terms,
      ),
    ).toEqual({ score: 3, matchedTerms: ['pricing', 'billing'] });
    expect(scoreElementRelevance({ name: 'Company', text: 'About', section: null }, terms)).toEqual(
      {
        score: 0,
        matchedTerms: [],
      },
    );
  });
});

describe('objective coverage report', () => {
  it('reports relevant targets, coverage, missing terms and stable ordering', () => {
    const pages = [
      page('http://127.0.0.1:3000/', {
        title: 'Acme',
        elements: [element({ role: 'link', name: 'Company', text: 'Company', section: null })],
      }),
      page('http://127.0.0.1:3000/pricing', {
        title: 'Plans',
        headings: ['Enterprise pricing'],
        elements: [
          element({ name: 'Compare plans', section: 'main: Enterprise pricing' }),
          element({ name: 'Pricing FAQ', section: 'main: Enterprise pricing' }),
        ],
      }),
      page('http://127.0.0.1:3000/billing', {
        title: 'Billing',
        elements: [element({ name: 'View billing history', section: 'main: Billing' })],
      }),
    ];
    const report = evaluateObjective(pages, 'Enterprise pricing and billing');
    expect(report.terms).toEqual(['enterprise', 'pricing', 'billing']);
    expect(report.matchedTerms).toEqual(['enterprise', 'pricing', 'billing']);
    expect(report.missingTerms).toEqual([]);
    expect(report.coverage).toBe(1);
    expect(report.relevantPages).toEqual([
      'http://127.0.0.1:3000/pricing',
      'http://127.0.0.1:3000/billing',
    ]);
    // All three controls match. "Pricing FAQ" scores 3 (name pricing 2 +
    // section enterprise 1); the two score-2 controls keep page/element order.
    expect(report.relevantTargetCount).toBe(3);
    expect(report.relevantTargets.map((target) => target.name)).toEqual([
      'Pricing FAQ',
      'Compare plans',
      'View billing history',
    ]);
    // Calling again is deterministic.
    expect(evaluateObjective(pages, 'Enterprise pricing and billing')).toEqual(report);
  });

  it('counts title and heading matches for coverage and reports missing terms', () => {
    const report = evaluateObjective(
      [
        page('http://127.0.0.1:3000/pricing', {
          title: 'Pricing',
          headings: ['Pricing'],
          elements: [element({ name: 'Compare plans', section: null })],
        }),
      ],
      'show enterprise pricing and analytics',
    );
    // "show" and "and" are stop words; enterprise/analytics are missing.
    expect(report.terms).toEqual(['enterprise', 'pricing', 'analytic']);
    expect(report.matchedTerms).toEqual(['pricing']);
    expect(report.missingTerms).toEqual(['enterprise', 'analytic']);
    expect(report.coverage).toBeCloseTo(0.333, 3);
    // The heading matched pricing, so the page counts even though the only
    // control ("Compare plans") matched a different term from its section.
    expect(report.relevantPages).toContain('http://127.0.0.1:3000/pricing');
  });

  it('returns zero coverage for an objective with no usable terms', () => {
    const report = evaluateObjective([page('http://127.0.0.1:3000/')], 'show the page');
    expect(report.terms).toEqual([]);
    expect(report.coverage).toBe(0);
    expect(report.matchedTerms).toEqual([]);
    expect(report.missingTerms).toEqual([]);
    expect(report.relevantTargets).toEqual([]);
  });

  it('lists at most 100 relevant targets and reports truncation', () => {
    const many = Array.from({ length: 105 }, (_, index) =>
      element({ name: `Pricing control ${index}` }),
    );
    const report = evaluateObjective(
      [page('http://127.0.0.1:3000/pricing', { elements: many })],
      'pricing',
    );
    expect(report.relevantTargetCount).toBe(105);
    expect(report.relevantTargets).toHaveLength(100);
    expect(report.targetsTruncated).toBe(true);
  });
});
