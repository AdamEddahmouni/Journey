import { createServer } from 'node:net';
import { describe, expect, it } from 'vitest';
import {
  BrowserEngineError,
  ENGINE_CAPABILITIES,
  normalizeBloodCdpUrl,
  parseBrowserEngineSelection,
  probeBloodEngine,
  resolveBrowserEngine,
  selectBrowserEngine,
} from './browser-engine.js';

describe('normalizeBloodCdpUrl', () => {
  it('accepts loopback endpoints and normalizes the origin', () => {
    expect(normalizeBloodCdpUrl('http://127.0.0.1:9222/')).toBe('http://127.0.0.1:9222');
    expect(normalizeBloodCdpUrl('http://localhost:9333')).toBe('http://localhost:9333');
    expect(normalizeBloodCdpUrl('http://[::1]:9222')).toBe('http://[::1]:9222');
  });

  it('refuses remote hosts, credentials, other schemes and malformed values', () => {
    expect(() => normalizeBloodCdpUrl('http://192.168.1.20:9222')).toThrow(/loopback/);
    expect(() => normalizeBloodCdpUrl('https://browser.example.com:9222')).toThrow(/loopback/);
    expect(() => normalizeBloodCdpUrl('0.0.0.0:9222')).toThrow(/Invalid Blood CDP URL/);
    expect(() => normalizeBloodCdpUrl('http://user:pass@127.0.0.1:9222')).toThrow(/credentials/);
    expect(() => normalizeBloodCdpUrl('ws://127.0.0.1:9222')).toThrow(/http and https/);
    expect(() => normalizeBloodCdpUrl('not a url')).toThrow(/Invalid Blood CDP URL/);
  });
});

describe('parseBrowserEngineSelection', () => {
  it('defaults to chromium and accepts blood/auto', () => {
    expect(parseBrowserEngineSelection(undefined)).toBe('chromium');
    expect(parseBrowserEngineSelection('chromium')).toBe('chromium');
    expect(parseBrowserEngineSelection('blood')).toBe('blood');
    expect(parseBrowserEngineSelection('auto')).toBe('auto');
  });

  it('rejects unknown engines', () => {
    expect(() => parseBrowserEngineSelection('webkit')).toThrow(BrowserEngineError);
    expect(() => parseBrowserEngineSelection('webkit')).toThrow(/Unknown browser engine/);
  });
});

describe('selectBrowserEngine', () => {
  it('keeps Chromium as the default', () => {
    const resolved = selectBrowserEngine({ operation: 'discover' }, true);
    expect(resolved.engine).toBe('chromium');
  });

  it('allows explicit Blood for headless discovery', () => {
    const resolved = selectBrowserEngine({ engine: 'blood', operation: 'discover' }, null);
    expect(resolved.engine).toBe('blood');
    expect(resolved.cdpUrl).toContain('127.0.0.1');
  });

  it('refuses explicit Blood on a non-loopback endpoint', () => {
    expect(() =>
      selectBrowserEngine(
        { engine: 'blood', operation: 'discover', bloodCdpUrl: 'http://10.0.0.5:9222' },
        null,
      ),
    ).toThrow(/loopback/);
  });

  it('auto never attaches to a non-loopback endpoint', () => {
    const resolved = selectBrowserEngine(
      { engine: 'auto', operation: 'discover', bloodCdpUrl: 'http://10.0.0.5:9222' },
      true,
    );
    expect(resolved.engine).toBe('chromium');
    expect(resolved.reason).toMatch(/loopback/);
  });

  it('refuses explicit Blood for headed, session, presentation, stored state and mutation guards', () => {
    expect(() =>
      selectBrowserEngine({ engine: 'blood', operation: 'preview', headed: true }, null),
    ).toThrow(/headless CDP server/);
    expect(() => selectBrowserEngine({ engine: 'blood', operation: 'session' }, null)).toThrow(
      /cannot run session/,
    );
    expect(() => selectBrowserEngine({ engine: 'blood', operation: 'present' }, null)).toThrow(
      /cannot run present/,
    );
    expect(() =>
      selectBrowserEngine(
        { engine: 'blood', operation: 'discover', storageState: 'session.json' },
        null,
      ),
    ).toThrow(/must not receive stored session state/);
    expect(() =>
      selectBrowserEngine({ engine: 'blood', operation: 'record', noSideEffects: true }, null),
    ).toThrow(/refused with --no-side-effects/);
    expect(() =>
      selectBrowserEngine(
        { engine: 'blood', operation: 'preview', allowRequests: ['POST http://x/y'] },
        null,
      ),
    ).toThrow(/refused with --no-side-effects/);
  });

  it('auto promotes only reachable Blood for clean discovery/preview', () => {
    expect(selectBrowserEngine({ engine: 'auto', operation: 'discover' }, true).engine).toBe(
      'blood',
    );
    expect(selectBrowserEngine({ engine: 'auto', operation: 'preview' }, true).engine).toBe(
      'blood',
    );
    expect(selectBrowserEngine({ engine: 'auto', operation: 'discover' }, false).engine).toBe(
      'chromium',
    );
    expect(selectBrowserEngine({ engine: 'auto', operation: 'discover' }, null).engine).toBe(
      'chromium',
    );
  });

  it('auto never records with Blood and never takes guarded work', () => {
    expect(selectBrowserEngine({ engine: 'auto', operation: 'record' }, true).engine).toBe(
      'chromium',
    );
    expect(
      selectBrowserEngine(
        { engine: 'auto', operation: 'discover', storageState: 'session.json' },
        true,
      ).engine,
    ).toBe('chromium');
    expect(
      selectBrowserEngine({ engine: 'auto', operation: 'discover', noSideEffects: true }, true)
        .engine,
    ).toBe('chromium');
  });
});

describe('resolveBrowserEngine/probeBloodEngine', () => {
  it('auto falls back to Chromium when the endpoint is unreachable', async () => {
    const resolved = await resolveBrowserEngine({
      engine: 'auto',
      operation: 'discover',
      bloodCdpUrl: 'http://127.0.0.1:1',
    });
    expect(resolved.engine).toBe('chromium');
    expect(resolved.reason).toContain('not reachable');
  });

  it('probe reports unreachable instead of throwing', async () => {
    const probe = await probeBloodEngine('http://127.0.0.1:1', 500);
    expect(probe.reachable).toBe(false);
  });

  it('probe refuses a non-loopback endpoint without a network request', async () => {
    const probe = await probeBloodEngine('http://10.0.0.5:9222', 500);
    expect(probe.reachable).toBe(false);
    expect(probe.error).toMatch(/loopback/);
  });

  it('auto with an env-supplied remote endpoint stays on Chromium', async () => {
    const resolved = await resolveBrowserEngine({
      engine: 'auto',
      operation: 'discover',
      bloodCdpUrl: 'http://browser.example.com:9222',
    });
    expect(resolved.engine).toBe('chromium');
    expect(resolved.reason).toMatch(/loopback/);
  });

  it('auto never contacts the Blood endpoint for operations Blood cannot run', async () => {
    let connections = 0;
    const server = createServer((socket) => {
      connections += 1;
      socket.destroy();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (address === null || typeof address === 'string') throw new Error('no port');
    const cdpUrl = `http://127.0.0.1:${address.port}`;
    try {
      const cases = [
        () => resolveBrowserEngine({ engine: 'auto', operation: 'record', bloodCdpUrl: cdpUrl }),
        () => resolveBrowserEngine({ engine: 'auto', operation: 'present', bloodCdpUrl: cdpUrl }),
        () => resolveBrowserEngine({ engine: 'auto', operation: 'session', bloodCdpUrl: cdpUrl }),
        () =>
          resolveBrowserEngine({
            engine: 'auto',
            operation: 'discover',
            headed: true,
            bloodCdpUrl: cdpUrl,
          }),
        () =>
          resolveBrowserEngine({
            engine: 'auto',
            operation: 'discover',
            storageState: 'session.json',
            bloodCdpUrl: cdpUrl,
          }),
        () =>
          resolveBrowserEngine({
            engine: 'auto',
            operation: 'discover',
            noSideEffects: true,
            bloodCdpUrl: cdpUrl,
          }),
        () =>
          resolveBrowserEngine({
            engine: 'auto',
            operation: 'discover',
            allowRequests: ['POST http://x/y'],
            bloodCdpUrl: cdpUrl,
          }),
      ];
      for (const run of cases) {
        const resolved = await run();
        expect(resolved.engine).toBe('chromium');
      }
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    expect(connections).toBe(0);
  });

  it('marks Blood recording as not qualified in the capability policy', () => {
    const blood = ENGINE_CAPABILITIES.find((entry) => entry.engine === 'blood');
    const chromium = ENGINE_CAPABILITIES.find((entry) => entry.engine === 'chromium');
    expect(blood?.recording).toBe(false);
    expect(chromium?.recording).toBe(true);
  });
});
