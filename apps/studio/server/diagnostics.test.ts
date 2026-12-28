import { describe, expect, it } from 'vitest';
import { buildWarnings, toProbeDiagnostics, toRunDetail, toRunSummary } from './diagnostics.js';

const probeReport = {
  engine: 'chromium' as const,
  version: '161.0.8219.4',
  userAgent: 'Mozilla/5.0 secret-ish agent',
  cdpUrl: 'http://127.0.0.1:9222',
  probeVersion: 2,
  probedAt: '2026-12-26T10:00:00.000Z',
  source: 'cache' as const,
  checks: [
    {
      name: 'navigation',
      ok: true,
      status: 'passed' as const,
      detail: 'title "probe"',
      attempts: 1,
    },
    {
      name: 'screencast',
      ok: false,
      status: 'timeout' as const,
      detail: 'no frame',
      attempts: 2,
    },
  ],
  supported: false,
  outcome: 'inconclusive' as const,
  cacheable: false,
};

const manifest = {
  schemaVersion: 1 as const,
  id: 'run-1',
  createdAt: '2026-12-26T10:00:00.000Z',
  status: 'failed' as const,
  project: 'demo.journey.json',
  video: null,
  durationMs: null,
  frames: 12,
  viewport: { width: 1_920, height: 1_080 },
  captureDurationMs: 900,
  framesBytes: 1_048_576,
  browserEngine: 'blood',
  browserEngineRequested: 'auto',
  browserEngineReason: 'Blood endpoint answered on loopback',
  browserEngineProbe: probeReport,
  browserEngineProbeError: undefined,
  failureStage: 'capture' as const,
  error: 'Navigation timed out',
};

describe('Studio diagnostics mapping', () => {
  it('copies probe facts without leaking the user agent or CDP URL', () => {
    const probe = toProbeDiagnostics(probeReport);
    expect(probe).toEqual({
      engine: 'chromium',
      version: '161.0.8219.4',
      source: 'cache',
      probeVersion: 2,
      probedAt: '2026-12-26T10:00:00.000Z',
      supported: false,
      outcome: 'inconclusive',
      checks: probeReport.checks,
    });
    expect(JSON.stringify(probe)).not.toContain('secret-ish');
    expect(JSON.stringify(probe)).not.toContain('9222');
    expect(toProbeDiagnostics(undefined)).toBeUndefined();
  });

  it('summarizes engine and probe indicators for the runs list', () => {
    const summary = toRunSummary(manifest);
    expect(summary).toMatchObject({
      id: 'run-1',
      status: 'failed',
      frames: 12,
      browserEngine: 'blood',
      browserEngineProbeSupported: false,
      browserEngineProbeOutcome: 'inconclusive',
    });
    const legacy = toRunSummary({
      ...manifest,
      browserEngine: undefined,
      browserEngineProbe: undefined,
      error: undefined,
      failureStage: undefined,
      status: 'captured',
    });
    expect(legacy.browserEngine).toBeUndefined();
    expect(legacy.browserEngineProbeSupported).toBeUndefined();
    expect(legacy.browserEngineProbeOutcome).toBeUndefined();
  });

  it('maps run detail fields used by diagnostics', () => {
    const detail = toRunDetail(manifest);
    expect(detail).toMatchObject({
      id: 'run-1',
      status: 'failed',
      captureDurationMs: 900,
      framesBytes: 1_048_576,
      browserEngine: 'blood',
      browserEngineRequested: 'auto',
      browserEngineReason: 'Blood endpoint answered on loopback',
      failureStage: 'capture',
      error: 'Navigation timed out',
    });
    expect(detail.browserEngineProbe?.checks[1]?.status).toBe('timeout');
  });

  it('builds honest warnings for failed, inconclusive and draft outcomes', () => {
    const warnings = buildWarnings({
      status: 'failed',
      failureStage: 'capture',
      error: 'Navigation timed out',
      probe: toProbeDiagnostics(probeReport),
      quality: 'draft',
    });
    expect(warnings).toEqual([
      'The run failed at capture: Navigation timed out',
      'The last engine capability probe was inconclusive (screencast); the next run probes again.',
      'Draft quality is for preview only. Export at balanced or high quality for the final video.',
    ]);
    expect(
      buildWarnings({
        status: 'completed',
        probe: {
          supported: false,
          outcome: 'unsupported',
          checks: [{ name: 'screencast', ok: false }],
        },
      }),
    ).toEqual(['Engine capability checks failed: screencast.']);
    expect(buildWarnings({ probeError: 'not reachable' })).toEqual([
      'The engine capability probe did not finish: not reachable',
    ]);
  });
});
