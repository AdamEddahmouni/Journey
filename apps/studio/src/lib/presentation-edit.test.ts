import { describe, expect, it } from 'vitest';
import { elementEditCoalesceKey, presentationCoalesceKey } from './presentation-edit.js';

describe('presentation edit coalescing keys', () => {
  it('makes structural actions separate undo steps with coalesce null', () => {
    expect(presentationCoalesceKey({ elements: [] }, { coalesce: null })).toBeNull();
    expect(presentationCoalesceKey({ width: 1080 }, { coalesce: null })).toBeNull();
  });

  it('uses a stable key for continuous field edits and honours a caller key', () => {
    expect(presentationCoalesceKey({ width: 1080, height: 1920 })).toBe(
      'presentation:height,width',
    );
    expect(presentationCoalesceKey({ width: 1080 }, { coalesce: 'brand-name' })).toBe('brand-name');
  });

  it('separates one element field from another and from other elements', () => {
    expect(elementEditCoalesceKey('title-1', { text: 'Hello', subtitle: 'World' })).toBe(
      'presentation:element:title-1:subtitle,text',
    );
    expect(elementEditCoalesceKey('title-1', { text: 'Hello' })).not.toBe(
      elementEditCoalesceKey('title-1', { subtitle: 'World' }),
    );
    expect(elementEditCoalesceKey('title-1', { text: 'Hello' })).not.toBe(
      elementEditCoalesceKey('title-2', { text: 'Hello' }),
    );
  });
});
