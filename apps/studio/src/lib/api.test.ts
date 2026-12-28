import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  api,
  resetStudioApiConnectivityForTests,
  subscribeStudioApiConnectivity,
} from './api.js';

describe('studio API connectivity', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    resetStudioApiConnectivityForTests();
  });

  it('marks unreachable on proxy 502 without treating it as a server response', async () => {
    const events: boolean[] = [];
    const unsubscribe = subscribeStudioApiConnectivity((reachable) => {
      events.push(reachable);
    });

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response('', { status: 502, statusText: 'Bad Gateway' })),
    );

    await expect(api('/api/projects')).rejects.toMatchObject({ kind: 'unreachable' });
    expect(events.at(-1)).toBe(false);
    unsubscribe();
  });

  it('does not mark unreachable for unknown network error classes', async () => {
    const events: boolean[] = [];
    const unsubscribe = subscribeStudioApiConnectivity((reachable) => {
      events.push(reachable);
    });

    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('foo is not a function')));

    await expect(api('/api/projects')).rejects.toMatchObject({ kind: 'unknown' });
    expect(events.filter((reachable) => reachable === false)).toHaveLength(0);
    unsubscribe();
  });

  it('treats JSON errors from the API as reachable and clears stale session tokens', async () => {
    const events: boolean[] = [];
    const unsubscribe = subscribeStudioApiConnectivity((reachable) => {
      events.push(reachable);
    });

    const sessionToken = crypto.randomUUID();
    const fetchMock = vi.fn(async (input: RequestInfo) => {
      const url = String(input);
      if (url.endsWith('/api/session')) {
        return new Response(JSON.stringify({ token: sessionToken }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ error: 'Missing or invalid session token.' }), {
        status: 403,
        headers: { 'content-type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    await expect(api('/api/plan', { method: 'POST', body: '{}' })).rejects.toMatchObject({
      kind: 'session',
    });
    expect(events.at(-1)).toBe(true);

    await expect(api('/api/plan', { method: 'POST', body: '{}' })).rejects.toMatchObject({
      kind: 'session',
    });
    const sessionCalls = fetchMock.mock.calls.filter((call) =>
      String(call[0]).endsWith('/api/session'),
    );
    expect(sessionCalls).toHaveLength(2);
    unsubscribe();
  });
});
