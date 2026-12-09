import { describe, expect, it } from 'vitest';
import {
  assertActionAllowed,
  assertApprovedNavigation,
  createSafetyPolicy,
  isApprovedUrl,
  isPotentiallyDestructive,
  SafetyError,
} from './index.js';

describe('safety policy', () => {
  it('flags purchase and destructive labels', () => {
    expect(isPotentiallyDestructive('Buy now')).toBe(true);
    expect(isPotentiallyDestructive('Delete account')).toBe(true);
    expect(isPotentiallyDestructive('Place order')).toBe(true);
    expect(isPotentiallyDestructive('Read more')).toBe(false);
  });

  it('refuses navigation outside the approved origin', () => {
    const policy = createSafetyPolicy('http://localhost:3000');
    expect(isApprovedUrl('http://localhost:3000/pricing', policy.approvedOrigins)).toBe(true);
    expect(isApprovedUrl('http://evil.example/', policy.approvedOrigins)).toBe(false);
    expect(() => assertApprovedNavigation('http://evil.example/', policy)).toThrow(SafetyError);
    expect(() => assertApprovedNavigation('http://localhost:3000/docs', policy)).not.toThrow();
  });

  it('blocks consequential actions unless explicitly allowed', () => {
    const strict = createSafetyPolicy('http://localhost:3000');
    expect(() => assertActionAllowed('Delete account', strict)).toThrow(SafetyError);
    const relaxed = createSafetyPolicy('http://localhost:3000', {
      allowConsequentialActions: true,
    });
    expect(() => assertActionAllowed('Delete account', relaxed)).not.toThrow();
  });
});
