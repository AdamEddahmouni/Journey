import { describe, expect, it } from 'vitest';
import { equivalentName, normalizeName } from './index.js';

/**
 * Equivalent identity is the only substitution replay recovery may make.
 * These rules decide whether two accessible names identify the same control,
 * so they are pinned independently of a browser.
 */
describe('equivalent accessible names', () => {
  it('normalizes case, whitespace and punctuation', () => {
    expect(normalizeName('  Save   Changes! ')).toBe('save changes');
    expect(normalizeName('Add-to-cart')).toBe('add to cart');
  });

  it('treats a trivial re-render as the same control', () => {
    expect(equivalentName(normalizeName('Save changes'), normalizeName('Save change'))).toBe(true);
    expect(equivalentName(normalizeName('Create project'), normalizeName('Create Project'))).toBe(
      true,
    );
    expect(equivalentName(normalizeName('Upload'), normalizeName('Uploads'))).toBe(true);
  });

  it('refuses merely related or one-word names', () => {
    expect(equivalentName(normalizeName('Delete'), normalizeName('Delete account'))).toBe(false);
    expect(equivalentName(normalizeName('Save'), normalizeName('Save draft'))).toBe(false);
    expect(equivalentName(normalizeName('Submit order'), normalizeName('Cancel order'))).toBe(
      false,
    );
    // Similar length is not similar identity: one name must extend the other.
    expect(equivalentName(normalizeName('Edit'), normalizeName('Exit'))).toBe(false);
    expect(equivalentName(normalizeName('Save'), normalizeName('Sale'))).toBe(false);
    expect(equivalentName(normalizeName('Next'), normalizeName('Text'))).toBe(false);
    // Short names only match exactly: there is no room for an edit-distance claim.
    expect(equivalentName(normalizeName('Go'), normalizeName('Go now'))).toBe(false);
    expect(equivalentName(normalizeName('On'), normalizeName('Off'))).toBe(false);
  });
});
