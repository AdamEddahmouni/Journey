import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createRunDirectory, exportRun, listRuns } from './index.js';

/**
 * Run artifacts are untrusted input: frames.json must not be able to point the
 * compositor at a file outside the run directory, and timeline bounds must not
 * be able to turn an export into an unbounded render.
 */
describe('export containment', () => {
  const directory = mkdtempSync(join(tmpdir(), 'journey-replay-'));
  const validTimeline = { viewport: { width: 1_920, height: 1_080 }, endedAtMs: 1_000, events: [] };

  afterAll(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  const makeRun = (name: string, timeline: unknown, frames: unknown): string => {
    const runDir = join(directory, name);
    mkdirSync(runDir, { recursive: true });
    writeFileSync(join(runDir, 'timeline.json'), JSON.stringify(timeline));
    writeFileSync(join(runDir, 'frames.json'), JSON.stringify(frames));
    return runDir;
  };

  it('refuses a frame entry that leaves the run directory', async () => {
    writeFileSync(join(directory, 'secret.jpg'), 'outside');
    const runDir = makeRun('traversal', validTimeline, [{ file: '../secret.jpg', tMs: 0 }]);
    await expect(exportRun(runDir)).rejects.toThrow(/plain file name/);
  });

  it('refuses an unbounded timeline duration', async () => {
    const runDir = makeRun('unbounded', { ...validTimeline, endedAtMs: 1e15 }, [
      { file: '00001.jpg', tMs: 0 },
    ]);
    await expect(exportRun(runDir)).rejects.toThrow(/endedAtMs/);
  });

  it('refuses a stored presentation the compositor cannot produce', async () => {
    const runDir = makeRun('odd-stage', validTimeline, [{ file: '00001.jpg', tMs: 0 }]);
    writeFileSync(
      join(runDir, 'demo.journey.json'),
      JSON.stringify({
        schemaVersion: 1,
        name: 'Odd stage',
        target: { url: 'http://localhost:3000' },
        presentation: { width: 1_921, height: 1_080, fps: 30, theme: 'dark', motion: 'smooth' },
        steps: [{ id: 'step-001', action: 'navigate', url: 'http://localhost:3000' }],
      }),
    );
    // Rejected before FFmpeg runs: the requested output cannot be encoded.
    await expect(exportRun(runDir)).rejects.toThrow(/even/);
  });

  it('refuses a frame timestamp beyond the run bound', async () => {
    // frames.json is untrusted: a huge timestamp would otherwise make the
    // render loop effectively unbounded.
    const runDir = makeRun('future-frame', validTimeline, [
      { file: '00001.jpg', tMs: 0, presentedAtMs: 1e15 },
    ]);
    await expect(exportRun(runDir)).rejects.toThrow(/frames\.json is invalid/);
  });

  it('refuses hostile frames.json shapes, paths and timestamps', async () => {
    const cases: Array<[string, unknown]> = [
      ['absolute-posix-path', [{ file: '/etc/passwd', tMs: 0 }]],
      ['absolute-windows-path', [{ file: 'C:\\secret.jpg', tMs: 0 }]],
      ['backslash-traversal', [{ file: '..\\secret.jpg', tMs: 0 }]],
      ['not-a-list', { frames: [] }],
      ['negative-presentation-time', [{ file: '00001.jpg', tMs: 0, presentedAtMs: -60_001 }]],
      ['huge-capture-time', [{ file: '00001.jpg', tMs: 1e15 }]],
      ['missing-file-name', [{ tMs: 0 }]],
    ];
    for (const [name, frames] of cases) {
      const runDir = makeRun(`hostile-${name}`, validTimeline, frames);
      await expect(exportRun(runDir), name).rejects.toThrow(/frames\.json is invalid/);
    }
  });
});

describe('run directories', () => {
  const directory = mkdtempSync(join(tmpdir(), 'journey-runs-'));

  afterAll(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  it('never reuses a run directory', () => {
    const base = '2026-01-01T00-00-00-000-demo';
    const first = createRunDirectory(directory, base);
    const second = createRunDirectory(directory, base);
    expect(basename(first)).toBe(base);
    expect(basename(second)).toBe(`${base}-2`);
    expect(second).not.toBe(first);
  });

  it('lists legacy and current manifests and ignores corrupt ones', () => {
    const runsDir = join(directory, 'runs');
    const base = {
      schemaVersion: 1,
      project: 'demo.journey.json',
      video: null,
      durationMs: null,
      frames: 0,
      viewport: { width: 1_920, height: 1_080 },
    };
    const write = (id: string, manifest: unknown): void => {
      mkdirSync(join(runsDir, id), { recursive: true });
      writeFileSync(
        join(runsDir, id, 'run.json'),
        typeof manifest === 'string' ? manifest : JSON.stringify(manifest),
      );
    };
    // A pre-J017 manifest: no captureDurationMs/output, only the old statuses.
    write('legacy', {
      ...base,
      id: 'legacy',
      createdAt: '2026-01-01T00:00:00.000Z',
      status: 'completed',
      video: 'demo.mp4',
    });
    write('captured', {
      ...base,
      id: 'captured',
      createdAt: '2026-01-02T00:00:00.000Z',
      status: 'captured',
      captureDurationMs: 1_234,
    });
    write('exported', {
      ...base,
      id: 'exported',
      createdAt: '2026-01-03T00:00:00.000Z',
      status: 'completed',
      video: 'demo.mp4',
      durationMs: 5_000,
      framesBytes: 1_234_567,
      output: { width: 1_280, height: 720, fps: 30, frames: 150 },
    });
    write('unknown-status', {
      ...base,
      id: 'unknown-status',
      createdAt: '2026-01-04T00:00:00.000Z',
      status: 'pending',
    });
    write('corrupt', '{not json');

    expect(listRuns(runsDir).map((run) => run.id)).toEqual(['exported', 'captured', 'legacy']);
    expect(listRuns(runsDir).find((run) => run.id === 'exported')?.framesBytes).toBe(1_234_567);
  });

  it('keeps the recorded device scale factor on the run manifest', () => {
    const runsDir = join(directory, 'runs-geometry');
    mkdirSync(join(runsDir, 'portrait'), { recursive: true });
    writeFileSync(
      join(runsDir, 'portrait', 'run.json'),
      JSON.stringify({
        schemaVersion: 1,
        id: 'portrait',
        createdAt: '2026-01-07T00:00:00.000Z',
        status: 'captured',
        project: 'demo.journey.json',
        video: null,
        durationMs: null,
        frames: 4,
        viewport: { width: 450, height: 800 },
        deviceScaleFactor: 2,
      }),
    );
    expect(listRuns(runsDir)[0]?.viewport).toEqual({ width: 450, height: 800 });
    expect(listRuns(runsDir)[0]?.deviceScaleFactor).toBe(2);
  });

  it('keeps reported recoveries in the run manifest', () => {
    const runsDir = join(directory, 'runs-recovery');
    mkdirSync(join(runsDir, 'recovered'), { recursive: true });
    writeFileSync(
      join(runsDir, 'recovered', 'run.json'),
      JSON.stringify({
        schemaVersion: 1,
        id: 'recovered',
        createdAt: '2026-01-05T00:00:00.000Z',
        status: 'completed',
        project: 'demo.journey.json',
        video: 'demo.mp4',
        durationMs: 1_000,
        frames: 10,
        viewport: { width: 1_920, height: 1_080 },
        recoveries: [
          {
            action: 'click',
            reason: 'delayed',
            requested: 'button "Continue"',
            recovered: 'button "Continue"',
          },
        ],
      }),
    );
    // The durable evidence the release notes point at must survive a read.
    expect(listRuns(runsDir)[0]?.recoveries).toHaveLength(1);
  });

  it('returns an empty list for a missing output directory', () => {
    expect(listRuns(join(directory, 'missing'))).toEqual([]);
  });

  it('keeps engine provenance and probe results and tolerates a malformed probe', () => {
    const runsDir = join(directory, 'runs-probe');
    const base = {
      schemaVersion: 1,
      createdAt: '2026-01-06T00:00:00.000Z',
      status: 'captured',
      project: 'demo.journey.json',
      video: null,
      durationMs: null,
      frames: 3,
      viewport: { width: 1_920, height: 1_080 },
    };
    const probe = {
      engine: 'chromium',
      version: '161.0.8219.4',
      userAgent: null,
      cdpUrl: null,
      probeVersion: 1,
      probedAt: '2026-01-06T00:00:00.000Z',
      source: 'cache',
      checks: [{ name: 'navigation', ok: true, detail: 'title "Journey capability probe"' }],
      supported: true,
    };
    const write = (id: string, manifest: unknown): void => {
      mkdirSync(join(runsDir, id), { recursive: true });
      writeFileSync(
        join(runsDir, id, 'run.json'),
        JSON.stringify({ ...base, id, ...(manifest as object) }),
      );
    };
    write('probed', {
      browserEngine: 'chromium',
      browserEngineRequested: 'auto',
      browserEngineReason: 'auto keeps record on Chromium',
      browserEngineProbe: probe,
    });
    write('probe-failed', {
      browserEngine: 'blood',
      browserEngineProbeError: 'Blood Browser is not reachable',
    });
    // Diagnostic metadata must not hide a run whose probe entry is corrupt.
    write('bad-probe', {
      browserEngine: 'chromium',
      browserEngineProbe: { engine: 'webkit', supported: 'yes' },
    });

    const runs = listRuns(runsDir);
    expect(runs.map((run) => run.id).sort()).toEqual(['bad-probe', 'probe-failed', 'probed']);
    const probed = runs.find((run) => run.id === 'probed');
    expect(probed?.browserEngine).toBe('chromium');
    expect(probed?.browserEngineRequested).toBe('auto');
    expect(probed?.browserEngineProbe?.supported).toBe(true);
    expect(probed?.browserEngineProbe?.checks[0]?.name).toBe('navigation');
    const failed = runs.find((run) => run.id === 'probe-failed');
    expect(failed?.browserEngineProbeError).toMatch(/not reachable/);
    const bad = runs.find((run) => run.id === 'bad-probe');
    expect(bad?.browserEngine).toBe('chromium');
    expect(bad?.browserEngineProbe).toBeUndefined();
  });
});
