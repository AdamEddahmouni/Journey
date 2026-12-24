import { stepSchema, type JourneyStep } from '@journey/protocol';
import { describe, expect, it } from 'vitest';
import { stepsChangeKey } from './steps.js';

const click = (id: string, name = 'Save'): JourneyStep =>
  stepSchema.parse({ id, action: 'click', target: { strategy: 'role', role: 'button', name } });

describe('stepsChangeKey', () => {
  it('groups continuous edits of one field on one step', () => {
    const before = [click('a'), click('b')];
    const first = [click('a'), click('b', 'Save draft')];
    const second = [click('a'), click('b', 'Save draft now')];
    const key = stepsChangeKey(before, first);
    expect(key).toBe('b:target');
    expect(stepsChangeKey(first, second)).toBe(key);
  });

  it('separates another field, another step or a replaced step', () => {
    const before = [click('a'), click('b')];
    const nameChange = [click('a'), click('b', 'Other')];
    const otherStep = [click('a', 'Cancel'), click('b')];
    const replaced = [click('a'), click('c')];
    expect(stepsChangeKey(before, nameChange)).not.toBe(stepsChangeKey(before, otherStep));
    expect(stepsChangeKey(before, replaced)).toBeNull();
  });

  it('does not coalesce structural edits', () => {
    const before = [click('a')];
    expect(stepsChangeKey(before, [click('a'), click('b')])).toBeNull();
    expect(stepsChangeKey(before, [])).toBeNull();
    expect(stepsChangeKey([click('a'), click('b')], [click('b'), click('a')])).toBeNull();
  });

  it('returns null when nothing changed', () => {
    const steps = [click('a')];
    expect(stepsChangeKey(steps, [...steps])).toBeNull();
    expect(stepsChangeKey(steps, steps)).toBeNull();
  });
});
