import { describe, expect, it } from 'vitest';
import type { DiscoveredElement } from '../explorer/index.js';
import {
  bestCandidate,
  compareCandidateOrder,
  decisionRuleFor,
  describeElement,
  rankCandidates,
  rejectionReasonFor,
  scoreCandidate,
  successConditionFor,
} from './scoring.js';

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

describe('candidate scoring dimensions', () => {
  it('splits the total into visibility, novelty, content value and risk', () => {
    const tab = element({
      role: 'tab',
      name: 'Billing settings',
      state: { selected: false },
    });
    const scored = scoreCandidate(tab);
    expect(scored.dimensions).toEqual({
      visibility: 1,
      novelty: 0,
      contentValue: 6,
      risk: 1,
    });
    expect(scored.score).toBe(8);
    expect(scored.reasons).toEqual(
      expect.arrayContaining([
        'reveals a view',
        'descriptive label',
        'already in view',
        'unambiguous',
      ]),
    );
  });

  it('penalizes a control that was already demonstrated as novelty', () => {
    const link = element({ role: 'link', name: 'Pricing' });
    const fresh = scoreCandidate(link);
    const repeated = scoreCandidate(link, { shown: true });
    expect(repeated.dimensions.novelty).toBeLessThan(fresh.dimensions.novelty);
    expect(repeated.score).toBe(fresh.score - 4);
    expect(repeated.reasons).toContain('already demonstrated');
  });

  it('scores visibility, content value and risk separately', () => {
    const base = element({ role: 'button', name: 'Generate summary report' });
    const plain = scoreCandidate(base);
    const offscreen = scoreCandidate({ ...base, inViewport: false });
    expect(offscreen.dimensions.visibility).toBe(plain.dimensions.visibility - 1);
    expect(offscreen.dimensions.contentValue).toBe(plain.dimensions.contentValue);
    expect(offscreen.dimensions.risk).toBe(plain.dimensions.risk);

    const matched = scoreCandidate(base, { goalControls: ['button\u0000Generate summary report'] });
    expect(matched.dimensions.contentValue).toBe(plain.dimensions.contentValue + 4);
    expect(matched.reasons).toContain('matches the objective');

    const gated = scoreCandidate({
      ...base,
      requires: { role: 'tab', name: 'Advanced' },
    });
    expect(gated.dimensions.risk).toBe(plain.dimensions.risk - 2);
    expect(gated.reasons).toContain('needs a prerequisite');

    const ambiguous = scoreCandidate({ ...base, unique: false });
    expect(ambiguous.dimensions.risk).toBe(plain.dimensions.risk - 1);
  });

  it('rewards earlier content without changing the control kind', () => {
    const textbox = element({ role: 'textbox', name: 'Workspace name', tag: 'input' });
    const first = scoreCandidate(textbox, { index: 0, total: 4 });
    const last = scoreCandidate(textbox, { index: 3, total: 4 });
    expect(first.dimensions.contentValue - last.dimensions.contentValue).toBeCloseTo(0.75, 5);
  });
});

describe('stable candidate ranking', () => {
  it('orders by score, then document position, then name, then input order', () => {
    const low = { element: element({ role: 'link', name: 'Docs', top: 100 }), score: 2 };
    const samePositionA = {
      element: element({ role: 'button', name: 'Alpha', top: 100 }),
      score: 5,
    };
    const samePositionB = {
      element: element({ role: 'button', name: 'Beta', top: 100 }),
      score: 5,
    };
    const lower = { element: element({ role: 'button', name: 'Lower', top: 200 }), score: 5 };
    const higher = { element: element({ role: 'button', name: 'Higher', top: 20 }), score: 7 };
    const ranked = rankCandidates([low, samePositionB, samePositionA, lower, higher]);
    expect(ranked.map((entry) => entry.element.name)).toEqual([
      'Higher',
      'Alpha',
      'Beta',
      'Lower',
      'Docs',
    ]);
  });

  it('keeps the original order when every ranking key is equal', () => {
    const first = { element: element({ role: 'button', name: 'Continue' }), score: 5 };
    const second = { element: element({ role: 'button', name: 'Continue' }), score: 5 };
    const third = { element: element({ role: 'button', name: 'Continue' }), score: 5 };
    const inputs = [first, second, third];
    const ranked = rankCandidates(inputs);
    expect(ranked).toEqual([first, second, third]);
    expect(ranked).not.toBe(inputs);
  });

  it('lets an objective clause rank override a higher score', () => {
    const laterClause = {
      element: element({ role: 'textbox', name: 'Second clause' }),
      score: 9,
      rank: 1,
    };
    const firstClause = {
      element: element({ role: 'textbox', name: 'First clause' }),
      score: 4,
      rank: 0,
    };
    expect(compareCandidateOrder(firstClause, laterClause)).toBeLessThan(0);
    expect(bestCandidate([laterClause, firstClause])?.element.name).toBe('First clause');
    expect(bestCandidate([])).toBeUndefined();
  });
});

describe('interaction explanations', () => {
  it('describes a target by role and accessible name', () => {
    expect(describeElement(element({ role: 'textbox', name: 'Workspace name' }))).toBe(
      'textbox "Workspace name"',
    );
  });

  it('states a concrete success condition for each ranked interaction kind', () => {
    expect(successConditionFor(element({ role: 'textbox', name: 'Workspace name' }), 'type')).toBe(
      'The field textbox "Workspace name" contains the entered value.',
    );
    expect(successConditionFor(element({ role: 'combobox', name: 'Plan' }), 'select')).toBe(
      'The control combobox "Plan" selects its planned option.',
    );
    expect(successConditionFor(element({ role: 'checkbox', name: 'Weekly digest' }), 'click')).toBe(
      'The control checkbox "Weekly digest" changes to its selected state.',
    );
    expect(
      successConditionFor(
        element({ role: 'tab', name: 'Billing', state: { selected: false } }),
        'click',
      ),
    ).toBe('The view controlled by tab "Billing" becomes visible.');
    expect(
      successConditionFor(
        element({ role: 'button', name: 'Advanced', state: { expanded: false } }),
        'click',
      ),
    ).toBe('The disclosure button "Advanced" opens.');
    expect(
      successConditionFor(
        element({ role: 'link', name: 'Pricing', href: 'http://localhost:3000/pricing' }),
        'click',
      ),
    ).toBe('The page at http://localhost:3000/pricing opens.');
    expect(successConditionFor(element({ role: 'button', name: 'Export report' }), 'click')).toBe(
      'The action of button "Export report" completes.',
    );
    expect(successConditionFor(element({ role: 'heading', name: 'Features' }), 'scroll')).toBe(
      'The section heading "Features" is in view.',
    );
    expect(successConditionFor(element({ role: 'menuitem', name: 'Export' }), 'click')).toBe(
      'The menu item menuitem "Export" activates its command.',
    );
    expect(
      successConditionFor(element({ role: 'menuitemcheckbox', name: 'Compact mode' }), 'click'),
    ).toBe('The menu item menuitemcheckbox "Compact mode" changes to its selected state.');
  });
});

describe('deterministic decision rules', () => {
  const candidate = (
    overrides: Partial<DiscoveredElement> & Pick<DiscoveredElement, 'role' | 'name'>,
    score = 5,
    rank?: number,
  ) => ({ element: element(overrides), score, ...(rank === undefined ? {} : { rank }) });

  it('names the rule that breaks a tie', () => {
    const chosen = candidate({ role: 'textbox', name: 'Alpha field', top: 100 }, 5, 0);
    expect(decisionRuleFor(chosen, undefined)).toBe('only-candidate');
    expect(
      decisionRuleFor(
        candidate({ role: 'tab', name: 'Billing invoices', top: 50 }, 5, 0),
        candidate({ role: 'tab', name: 'Team members', top: 20 }, 9, 1),
      ),
    ).toBe('objective-order');
    expect(
      decisionRuleFor(
        candidate({ role: 'button', name: 'Export report', top: 200 }, 7),
        candidate({ role: 'button', name: 'Save', top: 50 }, 5),
      ),
    ).toBe('highest-score');
    expect(
      decisionRuleFor(
        candidate({ role: 'button', name: 'Zeta action', top: 50 }, 5),
        candidate({ role: 'button', name: 'Alpha action', top: 100 }, 5),
      ),
    ).toBe('document-order');
    expect(
      decisionRuleFor(
        candidate({ role: 'button', name: 'Alpha action', top: 50 }, 5),
        candidate({ role: 'button', name: 'Beta action', top: 50 }, 5),
      ),
    ).toBe('alphabetical-name');
    expect(
      decisionRuleFor(
        candidate({ role: 'button', name: 'Continue', top: 50 }, 5),
        candidate({ role: 'button', name: 'Continue', top: 50 }, 5),
      ),
    ).toBe('discovery-order');
  });

  it('states why each losing alternative was rejected', () => {
    const chosen = candidate({ role: 'button', name: 'Export report', top: 100 }, 8);
    expect(
      rejectionReasonFor(chosen, candidate({ role: 'button', name: 'Save', top: 100 }, 5)),
    ).toBe('lower score');
    expect(
      rejectionReasonFor(chosen, candidate({ role: 'button', name: 'Save', top: 220 }, 8)),
    ).toBe('later in document order');
    expect(
      rejectionReasonFor(chosen, candidate({ role: 'button', name: 'Archive', top: 100 }, 8)),
    ).toBe('alphabetical tie-break');
    expect(
      rejectionReasonFor(chosen, candidate({ role: 'button', name: 'Export report', top: 100 }, 8)),
    ).toBe('later discovery order');
  });
});
