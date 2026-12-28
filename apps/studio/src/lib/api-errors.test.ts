import { describe, expect, it } from 'vitest';
import {
  formatStudioApiErrorMessage,
  isFetchAbortError,
  isProxyOrGatewayUnreachable,
  isStudioApiJsonBody,
  looksLikeHtmlDocument,
  sanitizeApiErrorMessage,
  sanitizeStudioApiJsonMessage,
  studioApiErrorFromNetwork,
  studioApiErrorFromResponse,
  studioApiFailureKind,
  studioApiRecoveryHint,
  studioApiUserMessage,
  VITE_DEV_PROXY_API_DOWN,
} from './api-errors.js';

describe('studio API errors', () => {
  it('preserves sanitized gateway HTML and real server JSON messages', () => {
    const gateway = studioApiErrorFromResponse('/api/projects', 502, 'upstream refused', {
      rawBody: '<html><body>upstream refused</body></html>',
      studioApiJson: false,
    });
    expect(gateway.kind).toBe('unreachable');
    expect(gateway.message).toContain('upstream refused');

    const server = studioApiErrorFromResponse('/api/health', 500, 'Planner failed.', {
      rawBody: '{"error":"Planner failed."}',
      studioApiJson: true,
    });
    expect(server.kind).toBe('server');
    expect(server.message).toBe('Planner failed.');
  });

  it('classifies recorded Vite dev proxy outage as unreachable', () => {
    expect(
      isProxyOrGatewayUnreachable(
        VITE_DEV_PROXY_API_DOWN.status,
        VITE_DEV_PROXY_API_DOWN.body,
        false,
      ),
    ).toBe(true);
    const error = studioApiErrorFromResponse('/api/health', VITE_DEV_PROXY_API_DOWN.status, '', {
      rawBody: VITE_DEV_PROXY_API_DOWN.body,
      studioApiJson: false,
    });
    expect(error.kind).toBe('unreachable');
  });

  it('classifies only session-related 403 responses as session failures', () => {
    const session = studioApiErrorFromResponse(
      '/api/plan',
      403,
      'Missing or invalid session token.',
      { rawBody: '{"error":"Missing or invalid session token."}', studioApiJson: true },
    );
    expect(studioApiFailureKind(session)).toBe('session');

    const host = studioApiErrorFromResponse('/api/plan', 403, 'Unexpected Host header.', {
      rawBody: '{"error":"Unexpected Host header."}',
      studioApiJson: true,
    });
    expect(studioApiFailureKind(host)).toBe('client');
  });

  it('treats fetch aborts as aborted and does not wrap them', () => {
    const abort = new DOMException('The user aborted a request.', 'AbortError');
    expect(isFetchAbortError(abort)).toBe(true);
    expect(() => studioApiErrorFromNetwork('/api/health', abort)).toThrow(abort);
    expect(studioApiFailureKind(abort)).toBe('aborted');
  });

  it('classifies only network TypeErrors as unreachable', () => {
    const network = studioApiErrorFromNetwork('/api/health', new TypeError('Failed to fetch'));
    expect(network.kind).toBe('unreachable');

    const other = studioApiErrorFromNetwork('/api/health', new TypeError('foo is not a function'));
    expect(other.kind).toBe('unknown');
  });

  it('does not truncate Studio API JSON messages', () => {
    const long = 'x'.repeat(400);
    expect(sanitizeStudioApiJsonMessage(long).length).toBe(400);
    const formatted = formatStudioApiErrorMessage(long, undefined, { studioApiJson: true });
    expect(formatted.length).toBeGreaterThan(280);
  });

  it('still bounds untrusted non-JSON bodies at 280 characters', () => {
    expect(sanitizeApiErrorMessage('y'.repeat(400)).length).toBeLessThanOrEqual(280);
  });

  it('never falls back to unsanitized primary text', () => {
    const redactedOnly = sanitizeApiErrorMessage('/home/runner/secret-path');
    expect(formatStudioApiErrorMessage('/home/runner/secret-path')).toBe(redactedOnly);
    expect(studioApiUserMessage(new Error('/home/runner/secret-path'))).toBe(redactedOnly);
    expect(formatStudioApiErrorMessage('   ', 'field: bad', { studioApiJson: true })).toBe(
      'Request failed. field: bad',
    );
  });

  it('redacts UUID session tokens and leaves URLs and API routes intact', () => {
    const token = crypto.randomUUID();
    const sanitized = sanitizeApiErrorMessage(`token ${token} seen`);
    expect(sanitized).toBe('token [redacted] seen');
    expect(sanitized).not.toContain(token);
    expect(sanitizeApiErrorMessage('https://example.com/a/b')).toBe('https://example.com/a/b');
    expect(sanitizeApiErrorMessage('https://example.com/home/foo')).toBe(
      'https://example.com/home/foo',
    );
    expect(sanitizeApiErrorMessage('/api/projects/123')).toBe('/api/projects/123');
    expect(sanitizeApiErrorMessage('/home/runner/work/Journey/file')).toBe('[path]');
  });

  it('strips HTML only for documents and keeps angle-bracket placeholders', () => {
    expect(looksLikeHtmlDocument('<html><body>x</body></html>')).toBe(true);
    expect(sanitizeApiErrorMessage('Use <step> nodes')).toBe('Use <step> nodes');
  });

  it('keeps long validation issue text', () => {
    const issues = Array.from({ length: 20 }, (_, index) => `field${index}: invalid`).join('; ');
    const formatted = formatStudioApiErrorMessage('Validation failed', issues, {
      studioApiJson: true,
    });
    expect(formatted.length).toBeGreaterThan(280);
    expect(formatted).toContain('field19');
  });

  it('detects Studio API JSON envelopes', () => {
    expect(isStudioApiJsonBody({ error: 'nope' })).toBe(true);
    expect(isStudioApiJsonBody({ runs: [] })).toBe(true);
    expect(isStudioApiJsonBody('<html>')).toBe(false);
  });

  it('mentions installed CLI and pnpm in recovery hint', () => {
    const unreachable = studioApiErrorFromNetwork('/api/runs', new TypeError('Failed to fetch'));
    const hint = studioApiRecoveryHint(unreachable.kind);
    expect(hint).toMatch(/journey studio --no-open/);
    expect(hint).toMatch(/pnpm journey studio/);
    expect(studioApiUserMessage(unreachable)).not.toBe(hint);
  });
});
