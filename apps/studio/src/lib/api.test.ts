import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, resetStudioSession, subscribeStudioApiConnectivity } from './api.js';

describe('studio API connectivity', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    resetStudioSession();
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

  it('treats JSON errors from the API as reachable and clears stale session tokens', async () => {
    resetStudioSession();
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
    expect(fetchMock.mock.calls.some((call) => String(call[0]).endsWith('/api/session'))).toBe(
      true,
    );
    unsubscribe();
  });
});
