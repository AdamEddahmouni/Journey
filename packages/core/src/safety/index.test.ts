import { describe, expect, it } from 'vitest';
import {
  assertActionAllowed,
  assertApprovedNavigation,
  createSafetyPolicy,
  isApprovedUrl,
  isPotentiallyDestructive,
  isPotentiallyDestructiveUrl,
  parseRequestAllowlist,
  SafetyError,
  SideEffectBlockedError,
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

  it('parses allow-request entries with one method and an origin/path pattern', () => {
    const [entry] = parseRequestAllowlist(['post http://localhost:3000/api/*']);
    expect(entry?.method).toBe('POST');
    expect(entry?.origin).toBe('http://localhost:3000');
    expect(entry?.pathPattern).toBe('/api/*');
    expect(entry?.pathRegex.test('/api/save')).toBe(true);
    expect(entry?.pathRegex.test('/api/a/b')).toBe(true);
    expect(entry?.pathRegex.test('/other')).toBe(false);
    expect(
      parseRequestAllowlist(['PUT https://app.example/items/1'])[0]?.pathRegex.test('/items/1'),
    ).toBe(true);
    expect(parseRequestAllowlist([])).toEqual([]);
  });

  it('rejects malformed allow-request entries', () => {
    expect(() => parseRequestAllowlist(['POST'])).toThrow(/expected "METHOD origin\/path"/);
    expect(() => parseRequestAllowlist(['POST ftp://localhost/a'])).toThrow(/http\(s\)/);
    expect(() => parseRequestAllowlist(['POST http://u:p@localhost/a'])).toThrow(/credentials/);
    expect(() => parseRequestAllowlist(['POST http://localhost/a?token=secret'])).toThrow(
      /no query or fragment/,
    );
    expect(() => parseRequestAllowlist(['POST http://localhost/a#frag'])).toThrow(
      /no query or fragment/,
    );
  });

  it('does not echo credentials or query strings in allowlist validation errors', () => {
    for (const entry of [
      'POST http://user:pass@localhost/a?token=sekret',
      'POST http://user:pass@localhost/a',
      'POST http://localhost/a?token=sekret',
    ]) {
      let caught: unknown;
      try {
        parseRequestAllowlist([entry]);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(Error);
      const message = (caught as Error).message;
      expect(message).not.toContain('user');
      expect(message).not.toContain('pass');
      expect(message).not.toContain('sekret');
      expect(message).not.toContain('token');
    }
  });

  it('classifies a blocked side effect as a safety error without query data', () => {
    const error = new SideEffectBlockedError([
      { method: 'POST', origin: 'http://localhost:3000', path: '/api/save' },
    ]);
    expect(error).toBeInstanceOf(SafetyError);
    expect(error.name).toBe('SideEffectBlockedError');
    expect(error.message).toContain('POST http://localhost:3000/api/save');
    expect(error.blockedRequests).toEqual([
      { method: 'POST', origin: 'http://localhost:3000', path: '/api/save' },
    ]);
  });
});
