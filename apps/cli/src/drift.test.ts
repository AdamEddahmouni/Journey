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
import { projectSchema } from '@journey/protocol';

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

describe('journey drift metadata and repair CLI', () => {
  it('uses run metadata automatically, accepts metadata overrides and writes JSON result files', async () => {
    const dir = tempDir();
    const baseRun = join(dir, 'run-a');
    const cleanRun = join(dir, 'run-b');
    const wrongRun = join(dir, 'run-wrong');
    const baselineDir = join(dir, 'baseline');
    const resultFile = join(dir, 'result.json');
    const env = {
      engine: 'chromium 141.0.0.0',
      browserVersion: '141.0.0.0',
      deviceScaleFactor: 2,
      fonts: ['DejaVu Sans'],
      recording: { theme: 'dark', pace: 'normal', headed: false, skipExport: false },
      capture: {
        width: 64,
        height: 36,
        deviceScaleFactor: 2,
        fps: 10,
        format: 'mp4',
        quality: 'balanced',
      },
    };
    const withEnv = (spec: RunSpec, overrides: Record<string, unknown> = {}): RunSpec => ({
      ...spec,
      manifestExtra: { ...(spec.manifestExtra ?? {}), environment: { ...env, ...overrides } },
    });
    makeRun(baseRun, withEnv(baseRunSpec()));
    makeRun(cleanRun, withEnv(baseRunSpec({ runId: 'run-b' })));
    makeRun(
      wrongRun,
      withEnv(baseRunSpec(), { browserVersion: '142.0.0.0', engine: 'chromium 142.0.0.0' }),
    );
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});

    await run(['drift', 'baseline', baseRun, '--out', baselineDir, '--result', resultFile]);
    expect(process.exitCode).toBe(0);
    expect(existsSync(resultFile)).toBe(true);
    expect(JSON.parse(readFileSync(resultFile, 'utf8')) as { digest: string }).toMatchObject({
      digest: expect.stringMatching(/^[0-9a-f]{64}$/),
    });

    log.mockClear();
    await run(['drift', 'compare', cleanRun, '--baseline', baselineDir, '--json']);
    const cleanResult = loggedJson<{ comparison: { ok: boolean; classification: string } }>(log);
    expect(cleanResult.comparison.ok).toBe(true);

    log.mockClear();
    await run([
      'drift',
      'compare',
      wrongRun,
      '--baseline',
      baselineDir,
      '--browser-version',
      '141.0.0.0',
      '--engine',
      'chromium 141.0.0.0',
      '--json',
    ]);
    // Explicit overrides restore parity with the baseline metadata and pass.
    const overridden = loggedJson<{ comparison: { ok: boolean } }>(log);
    expect(overridden.comparison.ok).toBe(true);

    log.mockClear();
    await expect(
      run(['drift', 'accept', wrongRun, '--baseline', baselineDir, '--reviewer', 'Reviewer One']),
    ).rejects.toThrow(/environment mismatch|environmental mismatch/i);
  });

  it('requires an explicit override flag to accept an environmental mismatch and records it', async () => {
    const dir = tempDir();
    const baselineRun = join(dir, 'run-a');
    const candidateRun = join(dir, 'run-b');
    const baselineDir = join(dir, 'baseline');
    const baseEnv = {
      engine: 'chromium 141.0.0.0',
      browserVersion: '141.0.0.0',
      deviceScaleFactor: 2,
    };
    makeRun(baselineRun, {
      ...baseRunSpec(),
      manifestExtra: { environment: baseEnv },
    });
    makeRun(candidateRun, {
      ...baseRunSpec({ runId: 'run-b' }),
      manifestExtra: { environment: { ...baseEnv, browserVersion: '142.0.0.0' } },
    });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await run(['drift', 'baseline', baselineRun, '--out', baselineDir]);
    logClear();
    await run([
      'drift',
      'accept',
      candidateRun,
      '--baseline',
      baselineDir,
      '--reviewer',
      'Reviewer One',
      '--note',
      'browser update',
      '--allow-environment-mismatch',
      '--json',
    ]);
    expect(process.exitCode).toBe(0);
    const log = console.log as unknown as ReturnType<typeof vi.spyOn>;
    const result = loggedJson<{ environmentOverride: { overridden: boolean } | null }>(log);
    expect(result.environmentOverride).toMatchObject({ overridden: true });
    const reviews = JSON.parse(readFileSync(join(baselineDir, 'review.json'), 'utf8')) as {
      reviews: Array<{
        environmentOverrideUsed?: boolean;
        environmentOverride?: { overridden: boolean };
      }>;
    };
    expect(reviews.reviews[0]?.environmentOverrideUsed).toBe(true);
    expect(reviews.reviews[0]?.environmentOverride?.overridden).toBe(true);
  });

  it('previews and applies a step repair with history and a JSON result', async () => {
    const dir = tempDir();
    const projectPath = join(dir, 'demo.journey.json');
    const repairedPath = join(dir, 'repaired.journey.json');
    const resultFile = join(dir, 'repair-result.json');
    const failedRun = join(dir, 'failed-run');
    writeFileSync(
      projectPath,
      `${JSON.stringify(
        projectSchema.parse({
          schemaVersion: 1,
          name: 'Repair demo',
          target: { url: 'http://app.test/' },
          presentation: { width: 1920, height: 1080, fps: 30, theme: 'dark', motion: 'smooth' },
          steps: [
            { id: 'step-001', action: 'navigate', url: 'http://app.test/' },
            {
              id: 'step-002',
              action: 'click',
              target: { strategy: 'role', role: 'button', name: 'Show result' },
            },
          ],
        }),
        null,
        2,
      )}\n`,
    );
    makeRun(failedRun, {
      ...baseRunSpec(),
      manifestExtra: {
        status: 'failed',
        failure: {
          code: 'TARGET_NOT_FOUND',
          stage: 'capture',
          message: 'Target not found for button "Show result"',
          step: { index: 1, id: 'step-002', action: 'click', target: 'button "Show result"' },
        },
      },
    });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await run([
      'drift',
      'repair',
      projectPath,
      '--step',
      'step-002',
      '--run',
      failedRun,
      '--role',
      'button',
      '--name',
      'View result',
      '--reason',
      'label changed in v2',
      '--json',
    ]);
    expect(process.exitCode).toBe(0);
    expect(existsSync(repairedPath)).toBe(false);
    const preview = loggedJson<{
      applied: boolean;
      proposal: { changes: Array<{ field: string; after: unknown }>; observedFailure: unknown };
    }>(console.log as unknown as ReturnType<typeof vi.spyOn>);
    expect(preview.applied).toBe(false);
    expect(preview.proposal.changes).toEqual([
      {
        field: 'target',
        before: { strategy: 'role', role: 'button', name: 'Show result' },
        after: { strategy: 'role', role: 'button', name: 'View result' },
      },
    ]);
    expect(preview.proposal.observedFailure).toMatchObject({ code: 'target-loss' });

    await run([
      'drift',
      'repair',
      projectPath,
      '--step',
      'step-002',
      '--target',
      JSON.stringify({ strategy: 'role', role: 'button', name: 'View result' }),
      '--reason',
      'label changed in v2',
      '--apply',
      '--out',
      repairedPath,
      '--reviewer',
      'Reviewer One',
      '--result',
      resultFile,
    ]);
    expect(process.exitCode).toBe(0);
    expect(existsSync(repairedPath)).toBe(true);
    expect(existsSync(`${repairedPath}.repairs.json`)).toBe(true);
    const result = JSON.parse(readFileSync(resultFile, 'utf8')) as {
      applied: boolean;
      projectPath: string;
      historyPath: string;
    };
    expect(result.applied).toBe(true);
    expect(result.projectPath).toBe(repairedPath);
    expect(result.historyPath).toBe(`${repairedPath}.repairs.json`);
    const updated = JSON.parse(readFileSync(repairedPath, 'utf8')) as {
      steps: Array<{ target?: unknown }>;
    };
    expect(updated.steps[1]?.target).toEqual({
      strategy: 'role',
      role: 'button',
      name: 'View result',
    });
  });
});

function logClear(): void {
  const spy = console.log as unknown as ReturnType<typeof vi.spyOn>;
  spy.mockClear?.();
}

describe('journey drift regenerate planning CLI', () => {
  it('prints a selective plan without recording or creating the output directory', async () => {
    const dir = tempDir();
    const runDir = join(dir, 'source-run');
    const projectFile = join(dir, 'repaired.journey.json');
    const outDir = join(dir, 'regenerated-run');
    const steps = [
      { id: 'summary-nav', action: 'navigate', url: 'http://app.test/summary', scene: 'summary' },
      { id: 'summary-wait', action: 'wait', durationMs: 100, scene: 'summary' },
      { id: 'detail-nav', action: 'navigate', url: 'http://app.test/detail', scene: 'detail' },
      {
        id: 'detail-click',
        action: 'click',
        target: { strategy: 'role', role: 'button', name: 'Show result' },
        scene: 'detail',
      },
    ];
    makeRun(runDir, {
      steps,
      presentation: { width: 640, height: 360, fps: 10, theme: 'dark', motion: 'smooth' },
      events: [
        { type: 'navigate', tMs: 100, url: 'http://app.test/summary' },
        { type: 'wait', tMs: 200, durationMs: 100 },
        { type: 'navigate', tMs: 1_000, url: 'http://app.test/detail' },
        {
          type: 'click',
          tMs: 1_100,
          x: 10,
          y: 10,
          box: null,
          label: 'Show result',
        },
      ],
      endedAtMs: 1_500,
      frames: [
        { file: '001.png', tMs: 120, presentedAtMs: 120, paint: [10, 20, 30] },
        { file: '002.png', tMs: 1_020, presentedAtMs: 1_020, paint: [30, 40, 50] },
      ],
    });
    const repaired = projectSchema.parse({
      schemaVersion: 1,
      name: 'Regeneration CLI fixture',
      target: { url: 'http://app.test/' },
      presentation: { width: 640, height: 360, fps: 10, theme: 'dark', motion: 'smooth' },
      steps: steps.map((step) =>
        step.id === 'detail-click'
          ? { ...step, target: { strategy: 'role', role: 'button', name: 'View result' } }
          : step,
      ),
    });
    writeFileSync(projectFile, `${JSON.stringify(repaired, null, 2)}\n`);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});

    await run([
      'drift',
      'regenerate',
      runDir,
      '--project',
      projectFile,
      '--out',
      outDir,
      '--app-revision',
      'fixture-v2',
      '--plan-only',
      '--json',
    ]);
    const result = loggedJson<{
      mode: string;
      plan: { scenes: Array<{ sceneId: string; action: string }>; affectedStepIds: string[] };
      runDir: string | null;
    }>(log);
    expect(process.exitCode).toBe(0);
    expect(result.mode).toBe('selective');
    expect(result.runDir).toBeNull();
    expect(result.plan.affectedStepIds).toEqual(['detail-click']);
    expect(result.plan.scenes.map((scene) => [scene.sceneId, scene.action])).toEqual([
      ['summary', 'reuse'],
      ['detail', 'recapture'],
    ]);
    expect(existsSync(outDir)).toBe(false);

    log.mockClear();
    await run([
      'drift',
      'regenerate',
      runDir,
      '--project',
      projectFile,
      '--out',
      outDir,
      '--session-state',
      '--plan-only',
      '--json',
    ]);
    const fallback = loggedJson<{ mode: string; plan: { reasons: string[] } }>(log);
    expect(fallback.mode).toBe('full-replay');
    expect(fallback.plan.reasons).toContain('session-state');
    expect(existsSync(outDir)).toBe(false);
  });
});

describe('journey drift intelligent repair CLI', () => {
  const snapshotAttributes = (overrides: Record<string, string | null> = {}) => ({
    id: null,
    testId: null,
    name: null,
    placeholder: null,
    hrefPath: null,
    autocomplete: null,
    controls: null,
    ...overrides,
  });

  function snapshotButton(
    candidateId: string,
    name: string,
    overrides: Record<string, unknown> = {},
  ): Record<string, unknown> {
    return {
      candidateId,
      role: 'button',
      name,
      visibleText: name,
      tag: 'button',
      attributes: snapshotAttributes(),
      landmark: { role: 'main', name: null },
      sectionPath: ['main'],
      structuralPath: 'body > main > section > button',
      domIndex: 0,
      bounds: { x: 100, y: 100, width: 180, height: 40 },
      visible: true,
      enabled: true,
      occluded: false,
      ...overrides,
    };
  }

  function writeSnapshot(path: string, elements: Array<Record<string, unknown>>): void {
    writeFileSync(
      path,
      `${JSON.stringify(
        {
          schemaVersion: 1,
          kind: 'journey.drift.repair-snapshot',
          url: 'http://app.test/',
          viewport: { width: 1440, height: 900 },
          elements,
        },
        null,
        2,
      )}\n`,
    );
  }

  function repairProject(dir: string): string {
    const projectPath = join(dir, 'demo.journey.json');
    writeFileSync(
      projectPath,
      `${JSON.stringify(
        projectSchema.parse({
          schemaVersion: 1,
          name: 'Intelligent repair demo',
          target: { url: 'http://app.test/' },
          presentation: { width: 1920, height: 1080, fps: 30, theme: 'dark', motion: 'smooth' },
          steps: [
            { id: 'step-001', action: 'navigate', url: 'http://app.test/' },
            {
              id: 'step-002',
              action: 'click',
              target: { strategy: 'role', role: 'button', name: 'Show result' },
            },
          ],
        }),
        null,
        2,
      )}\n`,
    );
    return projectPath;
  }

  it('discovers, previews and applies a high-confidence snapshot candidate', async () => {
    const dir = tempDir();
    const projectPath = repairProject(dir);
    const snapshotPath = join(dir, 'snapshot.json');
    const snapshotOut = join(dir, 'snapshot-copy.json');
    const repairedPath = join(dir, 'repaired.journey.json');
    const resultFile = join(dir, 'repair-result.json');
    writeSnapshot(snapshotPath, [
      snapshotButton('cand-001', 'View result', {
        attributes: snapshotAttributes({ id: 'refresh' }),
      }),
    ]);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});

    await run([
      'drift',
      'repair',
      projectPath,
      '--step',
      'step-002',
      '--snapshot',
      snapshotPath,
      '--snapshot-out',
      snapshotOut,
      '--json',
    ]);
    expect(process.exitCode).toBe(0);
    const preview = loggedJson<{
      applied: boolean;
      candidateId: string | null;
      selection: string | null;
      discovery: { classification: string; recommendedCandidateId: string | null };
      revalidation: { ok: boolean; matchCount: number } | null;
      proposal: {
        changes: Array<{ field: string; before: unknown; after: unknown }>;
        candidate?: { candidateId: string; classification: string; selection: string };
      } | null;
    }>(log);
    expect(preview.applied).toBe(false);
    expect(preview.discovery.classification).toBe('high-confidence');
    expect(preview.discovery.recommendedCandidateId).toBe('cand-001');
    expect(preview.candidateId).toBe('cand-001');
    expect(preview.selection).toBe('high-confidence');
    expect(preview.revalidation).toMatchObject({ ok: true, matchCount: 1 });
    expect(preview.proposal?.changes).toEqual([
      {
        field: 'target',
        before: { strategy: 'role', role: 'button', name: 'Show result' },
        after: { strategy: 'role', role: 'button', name: 'View result' },
      },
    ]);
    expect(preview.proposal?.candidate).toMatchObject({
      candidateId: 'cand-001',
      classification: 'high-confidence',
      selection: 'high-confidence',
    });
    expect(existsSync(snapshotOut)).toBe(true);
    const saved = JSON.parse(readFileSync(snapshotOut, 'utf8')) as { kind: string };
    expect(saved.kind).toBe('journey.drift.repair-snapshot');

    log.mockClear();
    await run([
      'drift',
      'repair',
      projectPath,
      '--step',
      'step-002',
      '--snapshot',
      snapshotPath,
      '--apply',
      '--out',
      repairedPath,
      '--reviewer',
      'Reviewer One',
      '--result',
      resultFile,
      '--json',
    ]);
    expect(process.exitCode).toBe(0);
    const applied = loggedJson<{
      applied: boolean;
      projectPath: string;
      selection: string | null;
      proposal: { candidate?: { selection: string } };
    }>(log);
    expect(applied.applied).toBe(true);
    expect(applied.projectPath).toBe(repairedPath);
    expect(applied.selection).toBe('high-confidence');
    expect(applied.proposal.candidate?.selection).toBe('high-confidence');
    expect(existsSync(resultFile)).toBe(true);
    const updated = JSON.parse(readFileSync(repairedPath, 'utf8')) as {
      steps: Array<{ target?: unknown }>;
    };
    expect(updated.steps[1]?.target).toEqual({
      strategy: 'role',
      role: 'button',
      name: 'View result',
    });
    expect(existsSync(`${repairedPath}.repairs.json`)).toBe(true);
  });

  it('refuses auto-apply on ambiguous candidates and supports explicit confirmed selection', async () => {
    const dir = tempDir();
    const projectPath = repairProject(dir);
    const snapshotPath = join(dir, 'ambiguous.json');
    const repairedPath = join(dir, 'repaired.journey.json');
    writeSnapshot(snapshotPath, [
      snapshotButton('cand-001', 'View result', {
        attributes: snapshotAttributes({ testId: 'view-a' }),
        domIndex: 0,
      }),
      snapshotButton('cand-002', 'View result', {
        attributes: snapshotAttributes({ testId: 'view-b' }),
        domIndex: 1,
        bounds: { x: 100, y: 300, width: 180, height: 40 },
      }),
    ]);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});

    await run([
      'drift',
      'repair',
      projectPath,
      '--step',
      'step-002',
      '--snapshot',
      snapshotPath,
      '--json',
    ]);
    expect(process.exitCode).toBe(0);
    const preview = loggedJson<{
      applied: boolean;
      proposal: unknown;
      revalidation: unknown;
      discovery: {
        classification: string;
        recommendedCandidateId: string | null;
        candidates: unknown[];
      };
    }>(log);
    expect(preview.applied).toBe(false);
    expect(preview.proposal).toBeNull();
    expect(preview.revalidation).toBeNull();
    expect(preview.discovery.classification).toBe('ambiguous');
    expect(preview.discovery.recommendedCandidateId).toBeNull();
    expect(preview.discovery.candidates).toHaveLength(2);

    log.mockClear();
    await run([
      'drift',
      'repair',
      projectPath,
      '--step',
      'step-002',
      '--snapshot',
      snapshotPath,
      '--apply',
      '--out',
      repairedPath,
      '--json',
    ]);
    expect(process.exitCode).toBe(1);
    expect(existsSync(repairedPath)).toBe(false);
    const refused = loggedJson<{ applied: boolean; proposal: unknown }>(log);
    expect(refused.applied).toBe(false);
    expect(refused.proposal).toBeNull();

    await expect(
      run([
        'drift',
        'repair',
        projectPath,
        '--step',
        'step-002',
        '--snapshot',
        snapshotPath,
        '--candidate',
        'cand-001',
      ]),
    ).rejects.toThrow(/confirmAmbiguous|ambiguous/i);

    log.mockClear();
    await run([
      'drift',
      'repair',
      projectPath,
      '--step',
      'step-002',
      '--snapshot',
      snapshotPath,
      '--candidate',
      'cand-001',
      '--confirm-ambiguous',
      '--apply',
      '--out',
      repairedPath,
      '--json',
    ]);
    expect(process.exitCode).toBe(0);
    const confirmed = loggedJson<{
      applied: boolean;
      selection: string | null;
      proposal: {
        changes: Array<{ after: unknown }>;
        candidate?: { classification: string; selection: string };
      };
    }>(log);
    expect(confirmed.applied).toBe(true);
    expect(confirmed.selection).toBe('reviewer-explicit');
    expect(confirmed.proposal.changes[0]?.after).toEqual({
      strategy: 'testId',
      value: 'view-a',
    });
    expect(confirmed.proposal.candidate).toMatchObject({
      classification: 'ambiguous',
      selection: 'reviewer-explicit',
    });
  });

  it('rejects conflicting discovery options', async () => {
    const dir = tempDir();
    const projectPath = repairProject(dir);
    const snapshotPath = join(dir, 'snapshot.json');
    writeSnapshot(snapshotPath, [snapshotButton('cand-001', 'View result')]);
    await expect(
      run(['drift', 'repair', projectPath, '--step', 'step-002', '--candidate', 'cand-001']),
    ).rejects.toThrow(CliUsageError);
    await expect(
      run([
        'drift',
        'repair',
        projectPath,
        '--step',
        'step-002',
        '--discover',
        '--snapshot',
        snapshotPath,
      ]),
    ).rejects.toThrow(CliUsageError);
    await expect(
      run([
        'drift',
        'repair',
        projectPath,
        '--step',
        'step-002',
        '--snapshot',
        snapshotPath,
        '--target',
        JSON.stringify({ strategy: 'role', role: 'button', name: 'View result' }),
      ]),
    ).rejects.toThrow(CliUsageError);
    await expect(run(['drift', 'repair', projectPath, '--step', 'step-002'])).rejects.toThrow(
      /Provide a replacement target or URL/,
    );
  });

  it('lists repair history, undoes the last repair and refuses a second undo', async () => {
    const dir = tempDir();
    const projectPath = repairProject(dir);
    const repairedPath = join(dir, 'repaired.journey.json');
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});

    await run([
      'drift',
      'repair',
      projectPath,
      '--step',
      'step-002',
      '--role',
      'button',
      '--name',
      'View result',
      '--apply',
      '--out',
      repairedPath,
      '--reviewer',
      'Reviewer One',
    ]);
    expect(process.exitCode).toBe(0);

    log.mockClear();
    await run(['drift', 'repair-history', repairedPath, '--json']);
    const historyBefore = loggedJson<{
      repairs: Array<{ action: string; stepId: string }>;
    }>(log);
    expect(historyBefore.repairs.map((entry) => entry.action)).toEqual(['apply']);
    expect(historyBefore.repairs[0]?.stepId).toBe('step-002');

    log.mockClear();
    await run([
      'drift',
      'repair-undo',
      repairedPath,
      '--reviewer',
      'Reviewer Two',
      '--reason',
      'Reverted after review',
      '--json',
    ]);
    expect(process.exitCode).toBe(0);
    const undone = loggedJson<{
      projectPath: string;
      restoredDigest: string;
      reversedDigest: string;
      stepId: string;
    }>(log);
    expect(undone.projectPath).toBe(repairedPath);
    expect(undone.stepId).toBe('step-002');
    expect(undone.restoredDigest).not.toBe(undone.reversedDigest);
    const reverted = JSON.parse(readFileSync(repairedPath, 'utf8')) as {
      steps: Array<{ target?: unknown }>;
    };
    expect(reverted.steps[1]?.target).toEqual({
      strategy: 'role',
      role: 'button',
      name: 'Show result',
    });

    log.mockClear();
    await run(['drift', 'repair-history', repairedPath, '--json']);
    const historyAfter = loggedJson<{ repairs: Array<{ action: string }> }>(log);
    expect(historyAfter.repairs.map((entry) => entry.action)).toEqual(['apply', 'undo']);
    await expect(run(['drift', 'repair-undo', repairedPath])).rejects.toThrow(
      /already undone|nothing/i,
    );
  });
});
