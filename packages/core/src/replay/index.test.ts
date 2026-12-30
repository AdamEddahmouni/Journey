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
      timings: {
        launchMs: 120,
        captureMs: 800,
        rebuildMs: 10,
        renderMs: 90,
        encodeMs: 50,
        cacheMs: 5,
        cacheHit: false,
        exportMs: 155,
      },
    });
    write('unknown-status', {
      ...base,
      id: 'unknown-status',
      createdAt: '2026-01-04T00:00:00.000Z',
      status: 'pending',
    });
    write('bad-timings', {
      ...base,
      id: 'bad-timings',
      createdAt: '2026-01-04T00:00:01.000Z',
      status: 'completed',
      video: 'demo.mp4',
      timings: { renderMs: -5 },
    });
    write('corrupt', '{not json');

    expect(listRuns(runsDir).map((run) => run.id)).toEqual(['exported', 'captured', 'legacy']);
    expect(listRuns(runsDir).find((run) => run.id === 'exported')?.framesBytes).toBe(1_234_567);
    expect(listRuns(runsDir).find((run) => run.id === 'exported')?.timings).toMatchObject({
      launchMs: 120,
      captureMs: 800,
      cacheHit: false,
      exportMs: 155,
    });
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
          {
            action: 'click',
            reason: 'region-context',
            requested: 'button "Save"',
            recovered: 'button "Save" in form: Billing / Billing',
          },
        ],
      }),
    );
    // The durable evidence the release notes point at must survive a read.
    expect(listRuns(runsDir)[0]?.recoveries).toHaveLength(2);
    expect(listRuns(runsDir)[0]?.recoveries?.[1]?.reason).toBe('region-context');
  });

  it('reads a structured failure and ignores a malformed one', () => {
    const runsDir = join(directory, 'runs-failure');
    const base = {
      schemaVersion: 1,
      project: 'demo.journey.json',
      video: null,
      durationMs: null,
      frames: 0,
      viewport: { width: 1_920, height: 1_080 },
    };
    mkdirSync(join(runsDir, 'structured'), { recursive: true });
    writeFileSync(
      join(runsDir, 'structured', 'run.json'),
      JSON.stringify({
        ...base,
        id: 'structured',
        createdAt: '2026-01-06T00:00:00.000Z',
        status: 'failed',
        failureStage: 'capture',
        error: 'Run stopped: ambiguous target button "Save".',
        failure: {
          code: 'AMBIGUOUS_TARGET',
          stage: 'capture',
          message: 'Run stopped: ambiguous target button "Save".',
          retryable: false,
          dispatchUncertain: false,
          ambiguous: true,
          step: { index: 1, id: 'step-002', action: 'click', target: 'button "Save"' },
          candidates: ['Save in Billing', 'Save in Profile'],
        },
      }),
    );
    mkdirSync(join(runsDir, 'bad-failure'), { recursive: true });
    writeFileSync(
      join(runsDir, 'bad-failure', 'run.json'),
      JSON.stringify({
        ...base,
        id: 'bad-failure',
        createdAt: '2026-01-07T00:00:00.000Z',
        status: 'failed',
        failure: {
          code: 'NOT_A_CODE',
          stage: 'capture',
          message: 'x',
          retryable: true,
          dispatchUncertain: false,
          ambiguous: false,
        },
      }),
    );
    const runs = listRuns(runsDir);
    expect(runs.map((run) => run.id)).toEqual(['structured']);
    expect(runs[0]?.failure?.code).toBe('AMBIGUOUS_TARGET');
    expect(runs[0]?.failure?.candidates).toHaveLength(2);
    expect(runs[0]?.failureStage).toBe('capture');
    expect(runs[0]?.error).toContain('Run stopped');
  });

  it('reads a recording option snapshot and ignores a malformed one', () => {
    const runsDir = join(directory, 'runs-recording');
    const base = {
      schemaVersion: 1,
      project: 'demo.journey.json',
      video: null,
      durationMs: null,
      frames: 0,
      viewport: { width: 1_920, height: 1_080 },
    };
    const recording = {
      schemaVersion: 1,
      theme: 'light',
      pace: 'fast',
      headed: false,
      viewport: { width: 1_280, height: 720 },
      deviceScaleFactor: 1.5,
      guard: { noSideEffects: true },
      output: { skipExport: true, format: 'mp4' },
      sensitivePermissions: {
        allowConsequentialActions: false,
        allowRequests: false,
        storageState: false,
      },
    };
    mkdirSync(join(runsDir, 'with-snapshot'), { recursive: true });
    writeFileSync(
      join(runsDir, 'with-snapshot', 'run.json'),
      JSON.stringify({
        ...base,
        id: 'with-snapshot',
        createdAt: '2026-01-08T00:00:00.000Z',
        status: 'completed',
        recording,
      }),
    );
    mkdirSync(join(runsDir, 'bad-snapshot'), { recursive: true });
    writeFileSync(
      join(runsDir, 'bad-snapshot', 'run.json'),
      JSON.stringify({
        ...base,
        id: 'bad-snapshot',
        createdAt: '2026-01-09T00:00:00.000Z',
        status: 'completed',
        recording: { ...recording, output: { ...recording.output, path: '../escape.mp4' } },
      }),
    );
    const runs = listRuns(runsDir);
    expect(runs.map((run) => run.id)).toEqual(['bad-snapshot', 'with-snapshot']);
    expect(runs.find((run) => run.id === 'with-snapshot')?.recording).toEqual(recording);
    expect(runs.find((run) => run.id === 'bad-snapshot')?.recording).toBeUndefined();
  });

  it('returns an empty list for a missing output directory', () => {
    expect(listRuns(join(directory, 'missing'))).toEqual([]);
  });
});
