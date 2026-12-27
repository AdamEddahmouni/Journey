import { describe, expect, it } from 'vitest';
import {
  studioApiErrorFromNetwork,
  studioApiErrorFromResponse,
  studioApiFailureKind,
  studioApiRecoveryHint,
} from './api-errors.js';

describe('studio API errors', () => {
  it('classifies gateway failures as unreachable with recovery copy', () => {
    const error = studioApiErrorFromResponse('/api/projects', 502, 'Bad Gateway');
    expect(error.kind).toBe('unreachable');
    expect(error.message).toMatch(/Studio API is not reachable/);
    expect(studioApiRecoveryHint(error.kind)).toMatch(/journey studio/);
  });

  it('classifies session failures separately', () => {
    const error = studioApiErrorFromResponse('/api/plan', 403, 'Missing token');
    expect(studioApiFailureKind(error)).toBe('session');
    expect(studioApiRecoveryHint('session')).toMatch(/Reload/);
  });

  it('wraps network errors as unreachable', () => {
    const error = studioApiErrorFromNetwork('/api/health', new TypeError('Failed to fetch'));
    expect(error.kind).toBe('unreachable');
    expect(error.message).toMatch(/Could not reach the Studio API/);
  });
});
