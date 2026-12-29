import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CliUsageError } from './ci.js';
import { loadOutcomesFile, parseMaskSpec } from './drift.js';
import { createProgram } from './index.js';
import {
  baseRunSpec,
  makeRun,
  type RunSpec,
} from '../../../packages/core/src/drift/test-helpers.js';

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'journey-drift-cli-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  process.exitCode = 0;
  vi.restoreAllMocks();
});

async function run(args: string[]): Promise<void> {
  await createProgram({ exitOverride: true }).parseAsync(['node', 'journey', ...args]);
}

function loggedJson<T>(spy: ReturnType<typeof vi.spyOn>): T {
  for (const call of spy.mock.calls) {
    const first = call[0];
    if (typeof first === 'string' && first.trimStart().startsWith('{')) {
      return JSON.parse(first) as T;
    }
  }
  throw new Error('No JSON document was printed.');
}

describe('drift mask and outcomes parsing', () => {
  it('parses pixel and ratio masks', () => {
    expect(parseMaskSpec('clock:live clock:10,20,30,40')).toEqual({
      id: 'clock',
      reason: 'live clock',
      x: 10,
      y: 20,
      width: 30,
      height: 40,
    });
    expect(parseMaskSpec('avatar:user avatar:0,0,0.1,0.2:ratio')).toMatchObject({
      id: 'avatar',
      unit: 'ratio',
      width: 0.1,
      height: 0.2,
    });
  });

  it('rejects malformed masks with a usage error', () => {
    expect(() => parseMaskSpec('missing-parts')).toThrow(CliUsageError);
    expect(() => parseMaskSpec('id::1,2,3,4')).toThrow(/non-empty id and reason/);
    expect(() => parseMaskSpec('id:reason:1,2,3')).toThrow(/four numbers/);
    expect(() => parseMaskSpec('id:reason:NaN,2,3,4')).toThrow(/non-finite/);
    expect(() => parseMaskSpec('id:reason:-1,2,3,4')).toThrow(/x >= 0/);
    expect(() => parseMaskSpec('id:reason:1,2,0,4')).toThrow(/width > 0/);
    expect(() => parseMaskSpec('id:reason:1,2,3,4:percent')).toThrow(/unit must be/);
    expect(() => parseMaskSpec('id:reason:2,0,0.5,0.5:ratio')).toThrow(/between 0 and 1/);
  });

  it('loads outcome arrays and wrapped objects and rejects bad entries', () => {
    const dir = tempDir();
    const arrayFile = join(dir, 'outcomes.json');
    const wrappedFile = join(dir, 'wrapped.json');
    writeFileSync(
      arrayFile,
      JSON.stringify([{ stepId: 's1', status: 'failed', code: 'target-loss' }]),
    );
    writeFileSync(wrappedFile, JSON.stringify({ steps: [{ stepId: 's1', status: 'passed' }] }));
    expect(loadOutcomesFile(arrayFile)).toEqual([
      { stepId: 's1', status: 'failed', code: 'target-loss' },
    ]);
    expect(loadOutcomesFile(wrappedFile)).toEqual([{ stepId: 's1', status: 'passed' }]);

    const badFile = join(dir, 'bad.json');
    writeFileSync(badFile, JSON.stringify([{ stepId: 's1', status: 'maybe' }]));
    expect(() => loadOutcomesFile(badFile)).toThrow(CliUsageError);
    expect(() => loadOutcomesFile(join(dir, 'missing.json'))).toThrow(/Could not read outcomes/);
  });
});

describe('journey drift CLI', () => {
  it('creates a baseline, compares a clean run, writes a report, accepts and rolls back', async () => {
    const dir = tempDir();
    const baselineRun = join(dir, 'run-a');
    const cleanRun = join(dir, 'run-b');
    const baselineDir = join(dir, 'baseline');
    const reportDir = join(dir, 'report');
    makeRun(baselineRun, baseRunSpec());
    makeRun(cleanRun, baseRunSpec({ runId: 'run-b' }));

    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});

    await run(['drift', 'baseline', baselineRun, '--out', baselineDir, '--json']);
    const baselineResult = loggedJson<{ digest: string; frames: number; steps: number }>(log);
    expect(baselineResult.steps).toBe(2);
    expect(baselineResult.frames).toBe(2);
    expect(existsSync(join(baselineDir, 'baseline.json'))).toBe(true);
    expect(process.exitCode).toBe(0);

    log.mockClear();
    await run([
      'drift',
      'compare',
      cleanRun,
      '--baseline',
      baselineDir,
      '--report',
      reportDir,
      '--json',
    ]);
    const compareResult = loggedJson<{
      comparison: { ok: boolean; classification: string };
      reportPath: string;
    }>(log);
    expect(compareResult.comparison.ok).toBe(true);
    expect(compareResult.comparison.classification).toBe('pass');
    expect(existsSync(compareResult.reportPath)).toBe(true);
    expect(readdirSync(reportDir).length).toBeGreaterThan(0);
    expect(process.exitCode).toBe(0);

    log.mockClear();
    await run([
      'drift',
      'accept',
      cleanRun,
      '--baseline',
      baselineDir,
      '--reviewer',
      'Reviewer One',
      '--note',
      'same pixels and steps',
    ]);
    expect(process.exitCode).toBe(0);
    const reviews = JSON.parse(readFileSync(join(baselineDir, 'review.json'), 'utf8')) as {
      reviews: Array<{ action: string; reviewer: string; previousDigest: string }>;
    };
    expect(reviews.reviews).toHaveLength(1);
    expect(reviews.reviews[0]).toMatchObject({ action: 'accept', reviewer: 'Reviewer One' });
    expect(existsSync(join(baselineDir, 'backup', 'previous', 'baseline.json'))).toBe(true);

    await run(['drift', 'rollback', '--baseline', baselineDir, '--reviewer', 'Reviewer One']);
    const afterRollback = JSON.parse(readFileSync(join(baselineDir, 'baseline.json'), 'utf8')) as {
      digest: string;
    };
    expect(afterRollback.digest).toBe(baselineResult.digest);
    const reviewLog = JSON.parse(readFileSync(join(baselineDir, 'review.json'), 'utf8')) as {
      reviews: Array<{ action: string }>;
    };
    expect(reviewLog.reviews.map((entry) => entry.action)).toEqual(['accept', 'rollback']);
    expect(error).not.toHaveBeenCalled();
  });

  it('fails with exit code 1 when a step changes beyond the cosmetic threshold', async () => {
    const dir = tempDir();
    const baselineRun = join(dir, 'run-a');
    const changedRun = join(dir, 'run-b');
    const baselineDir = join(dir, 'baseline');
    const spec: RunSpec = baseRunSpec();
    makeRun(baselineRun, spec);
    makeRun(changedRun, {
      ...spec,
      frames: spec.frames.map((frame, index) =>
        index === spec.frames.length - 1
          ? { ...frame, paint: [20, 220, 20] as [number, number, number] }
          : frame,
      ),
    });

    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await run(['drift', 'baseline', baselineRun, '--out', baselineDir]);
    log.mockClear();

    await run([
      'drift',
      'compare',
      changedRun,
      '--baseline',
      baselineDir,
      '--wrong-outcome',
      '0.98',
      '--json',
    ]);
    const result = loggedJson<{
      comparison: { ok: boolean; classification: string; code: string };
    }>(log);
    expect(result.comparison.ok).toBe(false);
    expect(result.comparison.classification).not.toBe('pass');
    expect(result.comparison.code).toMatch(/^drift\./);
    expect(process.exitCode).toBe(1);
  });

  it('uses an outcomes sidecar to classify a failed step as target loss', async () => {
    const dir = tempDir();
    const baselineRun = join(dir, 'run-a');
    const baselineDir = join(dir, 'baseline');
    const outcomesFile = join(dir, 'outcomes.json');
    makeRun(baselineRun, baseRunSpec());
    writeFileSync(
      outcomesFile,
      JSON.stringify([
        { stepId: 'step-002', status: 'failed', code: 'target-loss', reason: 'button moved' },
      ]),
    );
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});

    await run(['drift', 'baseline', baselineRun, '--out', baselineDir]);
    log.mockClear();
    await run([
      'drift',
      'compare',
      baselineRun,
      '--baseline',
      baselineDir,
      '--outcomes',
      outcomesFile,
      '--json',
    ]);
    const result = loggedJson<{ comparison: { ok: boolean; code: string } }>(log);
    expect(result.comparison.ok).toBe(false);
    expect(result.comparison.code).toBe('drift.target-loss');
    expect(process.exitCode).toBe(1);
  });

  it('rejects duplicate mask ids and a missing reviewer', async () => {
    await expect(
      run([
        'drift',
        'baseline',
        'some-run',
        '--mask',
        'clock:time:0,0,10,10',
        '--mask',
        'clock:time:0,0,20,20',
      ]),
    ).rejects.toThrow(/is repeated/);
    await expect(run(['drift', 'accept', 'some-run'])).rejects.toThrow(/required option/i);
  });

  it('reports a missing baseline clearly', async () => {
    const dir = tempDir();
    const runDir = join(dir, 'run');
    makeRun(runDir, baseRunSpec());
    await expect(
      run(['drift', 'compare', runDir, '--baseline', join(dir, 'missing')]),
    ).rejects.toThrow(/No drift baseline/);
  });
});
