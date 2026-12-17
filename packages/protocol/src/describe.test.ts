import { describe, expect, it } from 'vitest';
import { describeTarget } from './describe.js';

describe('describeTarget', () => {
  it('names every strategy in one shared wording', () => {
    expect(describeTarget({ strategy: 'role', role: 'button', name: 'Save' })).toBe(
      'button "Save"',
    );
    expect(describeTarget({ strategy: 'label', name: 'Email' })).toBe('label "Email"');
    expect(describeTarget({ strategy: 'heading', name: 'Pricing' })).toBe('heading "Pricing"');
    expect(describeTarget({ strategy: 'testId', value: 'submit' })).toBe('test id "submit"');
    expect(describeTarget({ strategy: 'text', text: 'Continue' })).toBe('text "Continue"');
    expect(describeTarget({ strategy: 'css', selector: '#go' })).toBe('css "#go"');
  });
});
