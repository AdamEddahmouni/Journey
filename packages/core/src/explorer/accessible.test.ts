import { describe, expect, it } from 'vitest';
import { parseAriaSnapshot } from './accessible.js';

describe('parseAriaSnapshot', () => {
  it('reads the role and accessible name from Playwright output', () => {
    expect(parseAriaSnapshot('- button "Buy now"')).toEqual({ role: 'button', name: 'Buy now' });
    expect(parseAriaSnapshot('- textbox "Name" [value="Ada"]')).toEqual({
      role: 'textbox',
      name: 'Name',
    });
    expect(parseAriaSnapshot('- link "Pricing"')).toEqual({ role: 'link', name: 'Pricing' });
  });

  it('keeps names with escaped quotes intact', () => {
    expect(parseAriaSnapshot('- button "Say \\"hello\\""')).toEqual({
      role: 'button',
      name: 'Say "hello"',
    });
  });

  it('returns an empty name when the element has none', () => {
    expect(parseAriaSnapshot('- textbox')).toEqual({ role: 'textbox', name: '' });
  });

  it('rejects snapshots without a role line', () => {
    expect(parseAriaSnapshot('')).toBeNull();
    expect(parseAriaSnapshot('- text: some content')).toBeNull();
  });
});
