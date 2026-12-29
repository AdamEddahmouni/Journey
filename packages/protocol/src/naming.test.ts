import { describe, expect, it } from 'vitest';
import { slug } from './naming.js';

describe('slug', () => {
  it('keeps a name filesystem-safe and bounded', () => {
    expect(slug('My Project!', 'demo')).toBe('my-project');
    expect(slug('a'.repeat(50), 'demo')).toBe('a'.repeat(40));
  });

  it('falls back when nothing usable is left', () => {
    expect(slug('  --  ', 'demo')).toBe('demo');
  });

  it('trims long dash runs linearly without changing the result', () => {
    expect(slug(`${'-'.repeat(5000)}x`, 'demo')).toBe('x');
    expect(slug(`${'x'.repeat(40)}${'-'.repeat(5000)}`, 'demo')).toBe('x'.repeat(40));
    expect(slug(`---a${'-'.repeat(5000)}b---`, 'demo')).toBe('a-b');
  });
});
