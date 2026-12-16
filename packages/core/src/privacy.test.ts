import { describe, expect, it } from 'vitest';
import {
  createAiUrlRedaction,
  looksSensitiveValue,
  redactObjectiveForAi,
  redactSensitiveValue,
  redactTextForAi,
  redactUrlForAi,
} from './privacy.js';

describe('AI URL redaction', () => {
  it('keeps ordinary navigation parameters and drops userinfo and fragments', () => {
    expect(redactUrlForAi('http://localhost:3000/pricing?tab=pro&page=2#plans')).toBe(
      'http://localhost:3000/pricing?tab=pro&page=2',
    );
    expect(redactUrlForAi('http://user:pass@localhost:3000/')).toBe('http://localhost:3000/');
  });

  it('redacts sensitive parameter names and values that look like identifiers', () => {
    const redacted = redactUrlForAi(
      'https://example.com/account?token=abc123&email=ada%40example.com&q=my+search&tab=settings&id=abcdef0123456789abcdef0123456789',
    );
    expect(redacted).toContain('token=[redacted]');
    expect(redacted).toContain('email=[redacted]');
    expect(redacted).toContain('q=[redacted]');
    expect(redacted).toContain('id=[redacted]');
    expect(redacted).toContain('tab=settings');
    expect(redacted).not.toContain('abc123');
    expect(redacted).not.toContain('ada%40example.com');
  });

  it('redacts encoded, duplicated and mixed-case parameters', () => {
    const redacted = redactUrlForAi(
      'https://example.com/cb?Token=abc&token=def&next=https%3A%2F%2Fapp.example%2Fcallback%3Ftoken%3Dinner-secret&tag=a&tag=b',
    );
    expect(redacted).toContain('Token=[redacted]');
    expect(redacted).toContain('token=[redacted]');
    expect(redacted).toContain('tag=a');
    expect(redacted).toContain('tag=b');
    // A nested URL keeps its shape, but its own sensitive parameters go too.
    expect(redacted).toContain(
      'next=https%3A%2F%2Fapp.example%2Fcallback%3Ftoken%3D%5Bredacted%5D',
    );
    expect(redacted).not.toContain('inner-secret');
  });

  it('redacts token-like and address-like path segments', () => {
    expect(redactUrlForAi('https://example.com/user/ada@example.com/profile')).toBe(
      'https://example.com/user/[redacted]/profile',
    );
    expect(redactUrlForAi('https://example.com/reset/abcdef0123456789abcdef0123456789')).toBe(
      'https://example.com/reset/[redacted]',
    );
    // A normal hyphenated slug is not a token.
    expect(redactUrlForAi('https://example.com/understanding-your-product-analytics')).toBe(
      'https://example.com/understanding-your-product-analytics',
    );
  });

  it('handles an unparseable URL without echoing it', () => {
    expect(redactUrlForAi('not a url with token=abc')).toBe('[invalid URL]');
  });

  it('redacts only high-confidence substrings in free text', () => {
    expect(redactTextForAi('Contact ada@example.com about the Pro plan')).toBe(
      'Contact [redacted] about the Pro plan',
    );
    expect(redactTextForAi('Card 4111 1111 1111 1111')).toBe('Card [redacted]');
    expect(redactTextForAi('Welcome back, Ada')).toBe('Welcome back, Ada');
  });

  it('redacts URLs embedded in the objective and keeps the rest of the text', () => {
    expect(
      redactObjectiveForAi(
        'Show billing at https://example.com/account?token=abc123&tab=settings.',
      ),
    ).toBe('Show billing at https://example.com/account?token=[redacted]&tab=settings.');
    expect(redactObjectiveForAi('Show the onboarding flow')).toBe('Show the onboarding flow');
  });

  it('classifies whole values for options and control state', () => {
    expect(redactSensitiveValue('Free')).toBe('Free');
    expect(redactSensitiveValue('Password')).toBe('[redacted]');
    expect(redactSensitiveValue('ada@example.com')).toBe('[redacted]');
    expect(redactSensitiveValue('4111 1111 1111 1111')).toBe('[redacted]');
    expect(looksSensitiveValue('Pro plan')).toBe(false);
  });

  it('restores an echoed redacted URL to its single original', () => {
    const redaction = createAiUrlRedaction();
    const original = 'http://localhost:3000/dashboard?token=abc123';
    const redacted = redaction.redact(original);
    expect(redacted).toBe('http://localhost:3000/dashboard?token=[redacted]');
    expect(redaction.restore(redacted)).toBe(original);
    expect(redaction.restore('http://localhost:3000/other')).toBe('http://localhost:3000/other');
  });

  it('refuses to restore a redaction shared by two originals', () => {
    const redaction = createAiUrlRedaction();
    redaction.redact('http://localhost:3000/dashboard?token=first');
    redaction.redact('http://localhost:3000/dashboard?token=second');
    const shared = 'http://localhost:3000/dashboard?token=[redacted]';
    // Ambiguous: returning either original would be a guess.
    expect(redaction.restore(shared)).toBe(shared);
  });
});
