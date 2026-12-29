import { describe, expect, it } from 'vitest';
import { selectCandidateIndexByContext } from './target-context.js';

describe('context-aware target selection', () => {
  const candidates = [
    { region: 'form: Billing', context: 'Billing' },
    { region: 'form: Profile', context: 'Profile' },
  ];

  it('chooses the only candidate in the previous region', () => {
    expect(
      selectCandidateIndexByContext(candidates, { region: 'form: Billing', context: null }),
    ).toBe(0);
    expect(
      selectCandidateIndexByContext(candidates, { region: 'form: Profile', context: null }),
    ).toBe(1);
  });

  it('uses heading context when the region is absent or changed', () => {
    expect(selectCandidateIndexByContext(candidates, { region: null, context: 'Profile' })).toBe(1);
    expect(
      selectCandidateIndexByContext(candidates, { region: 'dialog: Settings', context: 'Profile' }),
    ).toBe(1);
  });

  it('prefers the region over a heading match, then the closer heading', () => {
    expect(
      selectCandidateIndexByContext(candidates, { region: 'form: Billing', context: 'Profile' }),
    ).toBe(0);
    const sameRegion = [
      { region: 'main', context: 'Billing' },
      { region: 'main', context: 'Profile' },
    ];
    expect(selectCandidateIndexByContext(sameRegion, { region: 'main', context: 'Profile' })).toBe(
      1,
    );
  });

  it('returns null for no context, no match or a tie', () => {
    expect(selectCandidateIndexByContext(candidates, null)).toBeNull();
    expect(selectCandidateIndexByContext(candidates, { region: null, context: null })).toBeNull();
    expect(
      selectCandidateIndexByContext(candidates, { region: 'form: Other', context: 'Other' }),
    ).toBeNull();
    const duplicate = [
      { region: 'form: Billing', context: 'Billing' },
      { region: 'form: Billing', context: 'Billing' },
    ];
    expect(
      selectCandidateIndexByContext(duplicate, { region: 'form: Billing', context: 'Billing' }),
    ).toBeNull();
  });
});
