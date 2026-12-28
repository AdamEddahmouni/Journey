import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  CAPABILITY_PROBE_VERSION,
  UNSUPPORTED_CAPABILITY_CACHE_TTL_MS,
  capabilityCacheKey,
  classifyProbeError,
  isRetryableProbeStatus,
  probeEngineForRun,
  readCapabilityCache,
  runCapabilityCheckWithRetry,
  summarizeProbeOutcome,
  writeCapabilityCache,
  type EngineCapabilityReport,
  type EngineProbeCheck,
} from './engine-capabilities.js';

function report(overrides: Partial<EngineCapabilityReport> = {}): EngineCapabilityReport {
  return {
    engine: 'blood',
    version: 'Chrome/151.0.0.0',
    userAgent: 'blood-browser/0.1',
    cdpUrl: 'http://127.0.0.1:9222',
    probeVersion: CAPABILITY_PROBE_VERSION,
    probedAt: new Date().toISOString(),
    source: 'live',
    checks: [
      { name: 'navigation', ok: true, status: 'passed', detail: 'title "probe"' },
      { name: 'screencast', ok: true, status: 'passed' },
    ],
    supported: true,
    outcome: 'supported',
    cacheable: true,
    ...overrides,
  };
}

describe('capabilityCacheKey', () => {
  it('is deterministic and covers engine, version, user agent and endpoint', () => {
    const base = {
      engine: 'blood' as const,
      version: 'Chrome/151.0.0.0',
      userAgent: 'blood-browser/0.1',
      cdpUrl: 'http://127.0.0.1:9222',
    };
    const key = capabilityCacheKey(base);
    expect(key).toMatch(/^[a-f0-9]{32}$/);
    expect(capabilityCacheKey({ ...base })).toBe(key);
    expect(capabilityCacheKey({ ...base, version: 'Chrome/152.0.0.0' })).not.toBe(key);
    expect(capabilityCacheKey({ ...base, engine: 'chromium' })).not.toBe(key);
    expect(capabilityCacheKey({ ...base, userAgent: 'other' })).not.toBe(key);
    expect(capabilityCacheKey({ ...base, cdpUrl: 'http://127.0.0.1:9223' })).not.toBe(key);
  });
});

describe('capability cache', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'journey-capabilities-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('round-trips a fresh report and marks cached reads', () => {
    const key = capabilityCacheKey({
      engine: 'blood',
      version: 'Chrome/151.0.0.0',
      userAgent: 'blood-browser/0.1',
      cdpUrl: 'http://127.0.0.1:9222',
    });
    writeCapabilityCache(dir, key, report());
    const cached = readCapabilityCache(dir, key);
    expect(cached).not.toBeNull();
    expect(cached?.source).toBe('cache');
    expect(cached?.checks).toHaveLength(2);
    expect(cached?.version).toBe('Chrome/151.0.0.0');
  });

  it('treats stale, corrupt and mismatched entries as misses and removes them', () => {
    const key = capabilityCacheKey({
      engine: 'chromium',
      version: '161.0.0.0',
      userAgent: null,
      cdpUrl: null,
    });
    const stale = report({
      engine: 'chromium',
      userAgent: null,
      cdpUrl: null,
      probedAt: new Date(Date.now() - 8 * 24 * 60 * 60 * 1_000).toISOString(),
    });
    writeCapabilityCache(dir, key, stale);
    expect(readCapabilityCache(dir, key)).toBeNull();
    expect(readdirSync(dir)).toHaveLength(0);

    writeCapabilityCache(dir, key, report({ engine: 'chromium', userAgent: null, cdpUrl: null }));
    expect(readCapabilityCache(dir, key)).not.toBeNull();
    // Another key never reads this entry.
    expect(readCapabilityCache(dir, 'f'.repeat(32))).toBeNull();

    writeFileSync(join(dir, `${key}.json`), '{not json');
    expect(readCapabilityCache(dir, key)).toBeNull();
    expect(readdirSync(dir)).toHaveLength(0);
  });

  it('refuses entries from another probe version or the far future', () => {
    const key = capabilityCacheKey({
      engine: 'blood',
      version: 'Chrome/151.0.0.0',
      userAgent: 'blood-browser/0.1',
      cdpUrl: 'http://127.0.0.1:9222',
    });
    writeCapabilityCache(dir, key, report({ probeVersion: CAPABILITY_PROBE_VERSION + 1 }));
    expect(readCapabilityCache(dir, key)).toBeNull();
    // A version 1 entry (the old probe that cached transient failures) is rejected.
    writeCapabilityCache(dir, key, report({ probeVersion: 1 }));
    expect(readCapabilityCache(dir, key)).toBeNull();
    writeCapabilityCache(
      dir,
      key,
      report({ probedAt: new Date(Date.now() + 60 * 60 * 1_000).toISOString() }),
    );
    expect(readCapabilityCache(dir, key)).toBeNull();
  });

  it('never persists an inconclusive probe and uses a shorter TTL for unsupported results', () => {
    const key = capabilityCacheKey({
      engine: 'chromium',
      version: '161.0.0.0',
      userAgent: null,
      cdpUrl: null,
    });
    writeCapabilityCache(
      dir,
      key,
      report({
        engine: 'chromium',
        userAgent: null,
        cdpUrl: null,
        supported: false,
        outcome: 'inconclusive',
        cacheable: false,
        checks: [
          { name: 'navigation', ok: true, status: 'passed' },
          { name: 'screencast', ok: false, status: 'timeout', detail: 'no frame' },
        ],
      }),
    );
    expect(readdirSync(dir)).toHaveLength(0);
    expect(readCapabilityCache(dir, key)).toBeNull();

    // A confirmed unsupported capability is cached, but rechecked after 24 hours.
    writeCapabilityCache(
      dir,
      key,
      report({
        engine: 'chromium',
        userAgent: null,
        cdpUrl: null,
        supported: false,
        outcome: 'unsupported',
        checks: [
          { name: 'navigation', ok: true, status: 'passed' },
          { name: 'screencast', ok: false, status: 'unsupported' },
        ],
      }),
    );
    const fresh = readCapabilityCache(dir, key);
    expect(fresh?.outcome).toBe('unsupported');
    expect(fresh?.source).toBe('cache');
    expect(
      readCapabilityCache(dir, key, Date.now() + UNSUPPORTED_CAPABILITY_CACHE_TTL_MS + 1_000),
    ).toBeNull();
  });
});

describe('probe failure classification and retry', () => {
  it('classifies transient transport errors differently from unsupported capabilities', () => {
    // The exact error cached as unsupported in the previous session.
    expect(
      classifyProbeError(
        new Error(
          'cdpSession.send: Protocol error (Page.startScreencast): Not attached to an active page',
        ),
      ),
    ).toBe('disconnected');
    expect(classifyProbeError(new Error('Timeout 10000ms exceeded'))).toBe('timeout');
    expect(classifyProbeError(new Error('page.screencast: command not supported'))).toBe(
      'unsupported',
    );
    expect(classifyProbeError(new Error('Failed to launch browser process'))).toBe(
      'initialization',
    );
    expect(classifyProbeError(new Error('something odd happened'))).toBe('unknown');
    for (const status of ['timeout', 'disconnected', 'transient', 'unknown'] as const) {
      expect(isRetryableProbeStatus(status)).toBe(true);
    }
    expect(isRetryableProbeStatus('unsupported')).toBe(false);
    expect(isRetryableProbeStatus('passed')).toBe(false);
    expect(isRetryableProbeStatus('skipped')).toBe(false);
  });

  it('recovers from one transient screencast failure with a bounded retry', async () => {
    let calls = 0;
    const check = await runCapabilityCheckWithRetry(
      'screencast',
      async () => {
        calls += 1;
        if (calls === 1) {
          throw new Error(
            'cdpSession.send: Protocol error (Page.startScreencast): Not attached to an active page',
          );
        }
        return { ok: true, detail: 'frame 1024 bytes' };
      },
      { maxAttempts: 2, retryDelayMs: 0 },
    );
    expect(calls).toBe(2);
    expect(check.ok).toBe(true);
    expect(check.status).toBe('passed');
    expect(check.attempts).toBe(2);
    expect(summarizeProbeOutcome([check, { name: 'navigation', ok: true, status: 'passed' }])).toBe(
      'supported',
    );
  });

  it('stops after the attempt bound and reports an inconclusive outcome', async () => {
    let calls = 0;
    const check = await runCapabilityCheckWithRetry(
      'screencast',
      async () => {
        calls += 1;
        throw new Error(
          'cdpSession.send: Protocol error (Page.startScreencast): Not attached to an active page',
        );
      },
      { maxAttempts: 2, retryDelayMs: 0 },
    );
    expect(calls).toBe(2);
    expect(check.ok).toBe(false);
    expect(check.status).toBe('disconnected');
    expect(check.attempts).toBe(2);
    expect(summarizeProbeOutcome([check])).toBe('inconclusive');
  });

  it('does not retry a confirmed unsupported check and keeps security checks failing closed', async () => {
    let calls = 0;
    const check = await runCapabilityCheckWithRetry(
      'route-containment',
      async () => {
        calls += 1;
        return { ok: false, detail: 'rejected false' };
      },
      { maxAttempts: 2, retryDelayMs: 0 },
    );
    expect(calls).toBe(1);
    expect(check.status).toBe('unsupported');
    const failing: EngineProbeCheck[] = [{ name: 'navigation', ok: true, status: 'passed' }, check];
    expect(summarizeProbeOutcome(failing)).toBe('unsupported');
    expect(summarizeProbeOutcome(failing) === 'supported').toBe(false);
  });

  it('treats skipped checks and timeouts as inconclusive, not as unsupported', () => {
    expect(
      summarizeProbeOutcome([
        { name: 'navigation', ok: false, status: 'timeout' },
        { name: 'screencast', ok: false, status: 'skipped', detail: 'skipped: navigation failed' },
      ]),
    ).toBe('inconclusive');
    expect(
      summarizeProbeOutcome([
        { name: 'navigation', ok: true, status: 'passed' },
        { name: 'screencast', ok: false, status: 'timeout' },
      ]),
    ).toBe('inconclusive');
  });
});

describe('probeEngineForRun', () => {
  it('returns a probe error instead of throwing for a non-loopback Blood URL', async () => {
    const result = await probeEngineForRun({ engine: 'blood', cdpUrl: 'http://192.0.2.10:9222' });
    expect(result.report).toBeUndefined();
    expect(result.error).toMatch(/loopback/);
  });

  it('returns a probe error instead of throwing for an unreachable Blood endpoint', async () => {
    const result = await probeEngineForRun({ engine: 'blood', cdpUrl: 'http://127.0.0.1:1' });
    expect(result.report).toBeUndefined();
    expect(result.error).toMatch(/not reachable/);
  });
});
