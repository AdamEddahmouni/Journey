import { describe, expect, it } from 'vitest';
import {
  assertActionAllowed,
  assertApprovedNavigation,
  createSafetyPolicy,
  isApprovedUrl,
  isPotentiallyDestructive,
  isPotentiallyDestructiveUrl,
  SafetyError,
} from './index.js';

describe('safety policy', () => {
  it('flags purchase and destructive labels', () => {
    expect(isPotentiallyDestructive('Buy now')).toBe(true);
    expect(isPotentiallyDestructive('Delete account')).toBe(true);
    expect(isPotentiallyDestructive('Place order')).toBe(true);
    expect(isPotentiallyDestructive('Wipe data')).toBe(true);
    expect(isPotentiallyDestructive('Upgrade plan')).toBe(true);
    expect(isPotentiallyDestructive('Subscribe now')).toBe(true);
    // Benign uses of the same words are not purchases.
    expect(isPotentiallyDestructive('Subscribe')).toBe(false);
    expect(isPotentiallyDestructive('Upgrade guide')).toBe(false);
    expect(isPotentiallyDestructive('Read more')).toBe(false);
  });

  it('flags destructive URL shapes even when the label is innocent', () => {
    expect(isPotentiallyDestructiveUrl('http://localhost:3000/account/delete')).toBe(true);
    expect(isPotentiallyDestructiveUrl('http://localhost:3000/checkout')).toBe(true);
    expect(isPotentiallyDestructiveUrl('http://localhost:3000/logout')).toBe(true);
    expect(isPotentiallyDestructiveUrl('http://localhost:3000/docs/delete-a-project')).toBe(true);
    expect(isPotentiallyDestructiveUrl('http://localhost:3000/shop/delete.html')).toBe(true);
    expect(isPotentiallyDestructiveUrl('http://localhost:3000/account/reset.password')).toBe(true);
    expect(isPotentiallyDestructiveUrl('http://localhost:3000/cart/buy')).toBe(true);
    expect(isPotentiallyDestructiveUrl('http://localhost:3000/orders/refund')).toBe(true);
    expect(isPotentiallyDestructiveUrl('http://localhost:3000/probe/wipe.html')).toBe(true);
    expect(isPotentiallyDestructiveUrl('http://localhost:3000/docs/getting-started')).toBe(false);
    expect(isPotentiallyDestructiveUrl('http://localhost:3000/payment-methods')).toBe(false);
    expect(isPotentiallyDestructiveUrl('not a url')).toBe(false);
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
