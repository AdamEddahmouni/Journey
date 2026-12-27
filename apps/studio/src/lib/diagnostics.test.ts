import { describe, expect, it } from 'vitest';
import { buildDiagnostics, formatDurationMs } from './diagnostics.js';

const probe = (overrides: Record<string, unknown> = {}) => ({
  engine: 'chromium' as const,
  version: '161.0.8219.4',
  source: 'live' as const,
  probeVersion: 2,
  probedAt: '2026-12-26T10:00:00.000Z',
  supported: true,
  outcome: 'supported' as const,
  checks: [
    { name: 'navigation', ok: true, status: 'passed' },
    { name: 'screencast', ok: true, status: 'passed' },
  ],
  ...overrides,
});

const runDetail = (overrides: Record<string, unknown> = {}) => ({
  id: 'run-1',
  status: 'completed',
  createdAt: '2026-12-26T10:00:00.000Z',
  video: 'demo.mp4',
  durationMs: 4_200,
  frames: 120,
  captureDurationMs: 3_000,
  framesBytes: 12 * 1024 * 1024,
  output: { width: 1_280, height: 720, fps: 30, frames: 126 },
  browserEngine: 'chromium',
  browserEngineProbe: probe(),
  ...overrides,
});

describe('buildDiagnostics', () => {
  it('returns an empty view when nothing is known', () => {
    expect(buildDiagnostics({})).toEqual({ badges: [], sections: [], warnings: [] });
  });

  it('shows engine, capture and probe facts from the run detail', () => {
    const view = buildDiagnostics({ runDetail: runDetail() });
    expect(view.badges).toEqual(['Chromium']);
    expect(view.sections.map((section) => section.title)).toEqual([
      'Run',
      'Export',
      'Engine capability',
    ]);
    const rows = Object.fromEntries(
      view.sections.flatMap((section) => section.rows.map((row) => [row.label, row.value])),
    );
    expect(rows['Engine']).toBe('Chromium');
    expect(rows['Capture time']).toBe('3.00 s');
    expect(rows['Frames']).toBe('120');
    expect(rows['Output']).toBe('1280×720 · 30 fps · 126 frames');
    expect(rows['Probe']).toBe('passed · live · probe v2');
    expect(rows['Checks']).toBe('2/2 passed');
    expect(rows['Browser version']).toBe('161.0.8219.4');
    expect(view.warnings).toEqual([]);
  });

  it('reports a cache hit, draft quality and composition reuse from a job result', () => {
    const view = buildDiagnostics({
      runDetail: runDetail(),
      jobResult: {
        quality: 'draft',
        format: 'mp4',
        cacheHit: false,
        durationMs: 4_200,
        compose: {
          outputFrames: 60,
          passes: 1,
          framesRendered: 30,
          framesReused: 30,
          decodeMs: 120.4,
          drawMs: 930.2,
          renderMs: 1_050.8,
          writeMs: 400,
          workers: 2,
        },
        warnings: [
          'Draft quality is for preview only. Export at balanced or high quality for the final video.',
        ],
      },
    });
    expect(view.badges).toContain('Draft preview');
    expect(view.badges).toContain('2 workers');
    expect(view.badges).toContain('50% frames reused');
    const rows = Object.fromEntries(
      view.sections.flatMap((section) => section.rows.map((row) => [row.label, row.value])),
    );
    expect(rows['Format']).toBe('MP4 · draft quality');
    expect(rows['Result']).toBe('Fresh encode from stored frames');
    expect(rows['Composition']).toBe('2 workers · rendered 30/60 · reused 30 (50%)');
    expect(rows['Timings']).toContain('decode 120 ms');
    expect(view.warnings).toHaveLength(1);
    expect(view.warnings[0]).toMatch(/Draft quality is for preview only/);
  });

  it('shows a cached export without composition stats and without draft warning', () => {
    const view = buildDiagnostics({
      runDetail: runDetail(),
      jobResult: { quality: 'balanced', format: 'mp4', cacheHit: true },
    });
    expect(view.badges).toContain('Balanced quality');
    expect(view.badges).toContain('Cached export');
    const rows = Object.fromEntries(
      view.sections.flatMap((section) => section.rows.map((row) => [row.label, row.value])),
    );
    expect(rows['Result']).toBe('Reused a cached export (no frames composed)');
    expect(rows['Composition']).toBeUndefined();
    expect(view.warnings).toEqual([]);
  });

  it('warns about inconclusive and failed probe checks and a failed run', () => {
    const view = buildDiagnostics({
      runDetail: runDetail({
        status: 'failed',
        failureStage: 'capture',
        error: 'The browser crashed',
        browserEngine: 'blood',
        browserEngineProbe: probe({
          engine: 'blood',
          supported: false,
          outcome: 'inconclusive',
          checks: [
            { name: 'navigation', ok: true, status: 'passed' },
            {
              name: 'screencast',
              ok: false,
              status: 'timeout',
              detail: 'no frame',
              attempts: 2,
            },
          ],
        }),
      }),
    });
    expect(view.badges).toContain('Blood (experimental)');
    const rows = Object.fromEntries(
      view.sections.flatMap((section) => section.rows.map((row) => [row.label, row.value])),
    );
    expect(rows['Probe']).toBe('inconclusive · live · probe v2');
    expect(rows['Checks']).toBe('1/2 passed (failed: screencast) · 1 retried');
    expect(view.warnings).toEqual(
      expect.arrayContaining([
        'The run failed at capture: The browser crashed',
        expect.stringMatching(/engine capability probe was inconclusive \(screencast\)/),
      ]),
    );
  });

  it('keeps a probe error visible and never duplicates shared warnings', () => {
    const view = buildDiagnostics({
      runDetail: runDetail({
        browserEngineProbe: undefined,
        browserEngineProbeError: 'Blood Browser at http://127.0.0.1:9222 is not reachable',
      }),
      jobResult: {
        quality: 'draft',
        warnings: [
          'Draft quality is for preview only. Export at balanced or high quality for the final video.',
        ],
      },
    });
    const rows = Object.fromEntries(
      view.sections.flatMap((section) => section.rows.map((row) => [row.label, row.value])),
    );
    expect(rows['Probe']).toBe('Failed to complete');
    expect(rows['Probe error']).toMatch(/not reachable/);
    expect(view.warnings.filter((warning) => warning.startsWith('Draft quality'))).toHaveLength(1);
    expect(view.warnings.some((warning) => warning.includes('probe did not finish'))).toBe(true);
  });
});

describe('formatDurationMs', () => {
  it('uses milliseconds below one second and seconds above', () => {
    expect(formatDurationMs(999)).toBe('999 ms');
    expect(formatDurationMs(1_234)).toBe('1.23 s');
    expect(formatDurationMs(-5)).toBe('0 ms');
  });
});
