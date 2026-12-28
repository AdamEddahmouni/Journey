import { describe, expect, it } from 'vitest';
import {
  isFetchAbortError,
  sanitizeApiErrorMessage,
  studioApiErrorFromNetwork,
  studioApiErrorFromResponse,
  studioApiFailureKind,
  studioApiRecoveryHint,
  studioApiUserMessage,
} from './api-errors.js';

describe('studio API errors', () => {
  it('preserves sanitized gateway and server messages', () => {
    const gateway = studioApiErrorFromResponse(
      '/api/projects',
      502,
      '<html><body>upstream refused</body></html>',
    );
    expect(gateway.kind).toBe('server');
    expect(gateway.message).toBe('upstream refused');
    expect(gateway.message).not.toMatch(/not reachable/i);

    const unavailable = studioApiErrorFromResponse('/api/health', 503, 'Service Unavailable');
    expect(unavailable.kind).toBe('server');
    expect(unavailable.message).toBe('Service Unavailable');
  });

  it('classifies only session-related 403 responses as session failures', () => {
    const session = studioApiErrorFromResponse(
      '/api/plan',
      403,
      'Missing or invalid session token.',
    );
    expect(studioApiFailureKind(session)).toBe('session');

    const host = studioApiErrorFromResponse('/api/plan', 403, 'Unexpected Host header.');
    expect(studioApiFailureKind(host)).toBe('client');

    const cors = studioApiErrorFromResponse('/api/plan', 403, 'Cross-origin request refused.');
    expect(studioApiFailureKind(cors)).toBe('client');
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
    expect(network.message).toBe('Cannot reach the Studio API.');

    const other = studioApiErrorFromNetwork('/api/health', new TypeError('foo is not a function'));
    expect(other.kind).toBe('unknown');
  });

  it('redacts tokens and long HTML bodies in user-facing copy', () => {
    const html =
      '<html><title>Error</title><body>Bad Gateway with x-journey-token: deadbeefdeadbeefdeadbeefdeadbeef</body></html>';
    expect(sanitizeApiErrorMessage(html)).toBe('Error Bad Gateway with session token [redacted]');

    const long = 'x'.repeat(400);
    expect(sanitizeApiErrorMessage(long).length).toBeLessThanOrEqual(280);
  });

  it('avoids duplicating recovery hints in panel copy', () => {
    const unreachable = studioApiErrorFromNetwork('/api/runs', new TypeError('Failed to fetch'));
    const hint = studioApiRecoveryHint(unreachable.kind);
    expect(hint).toMatch(/4317/);
    expect(hint).toMatch(/--no-open/);
    expect(hint).not.toContain('`');
    expect(studioApiUserMessage(unreachable)).not.toBe(hint);
    expect(studioApiRecoveryHint('session')).toMatch(/Reload/);
  });
});
