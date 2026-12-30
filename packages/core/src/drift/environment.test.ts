import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  acceptBaseline,
  compareRunToBaseline,
  createBaseline,
  readBaseline,
  readReviewLog,
} from './baseline.js';
import { writeDriftReport } from './report.js';
import { readRun } from './run.js';
import { baseRunSpec, makeRun, type RunSpec } from './test-helpers.js';
import { DRIFT_CODES } from './types.js';

const dirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'journey-drift-env-'));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function environment(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    engine: 'chromium 141.0.7390.37',
    browserVersion: '141.0.7390.37',
    deviceScaleFactor: 2,
    fonts: ['DejaVu Sans', 'Liberation Sans'],
    appRevision: 'rev-1',
    fixtureSeed: 'seed-42',
    recording: { theme: 'dark', pace: 'normal', headed: false, skipExport: false },
    capture: {
      width: 64,
      height: 36,
      deviceScaleFactor: 2,
      fps: 10,
      format: 'mp4',
      quality: 'balanced',
    },
    ...overrides,
  };
}

function specWithEnvironment(
  overrides: Record<string, unknown> = {},
  spec: RunSpec = baseRunSpec(),
): RunSpec {
  return {
    ...spec,
    manifestExtra: {
      ...(spec.manifestExtra ?? {}),
      environment: environment(overrides),
    },
  };
}

describe('automatic environment metadata and baseline identity', () => {
  it('captures recording, capture, browser and font metadata from the run manifest', async () => {
    const root = tempDir();
    const run = join(root, 'run');
    const baselineDir = join(root, 'baseline');
    makeRun(run, specWithEnvironment());
    const loaded = readRun(run);
    expect(loaded.manifest).toMatchObject({
      engine: 'chromium 141.0.7390.37',
      browserVersion: '141.0.7390.37',
      deviceScaleFactor: 2,
      fonts: ['DejaVu Sans', 'Liberation Sans'],
      appRevision: 'rev-1',
      fixtureSeed: 'seed-42',
      recordingConfig: { theme: 'dark', pace: 'normal', headed: false, skipExport: false },
      captureMetadata: { width: 64, height: 36, fps: 10, format: 'mp4', quality: 'balanced' },
    });
    const baseline = await createBaseline(run, { outDir: baselineDir });
    expect(baseline.metadata).toMatchObject({
      viewport: { width: 64, height: 36 },
      engine: 'chromium 141.0.7390.37',
      browserVersion: '141.0.7390.37',
      deviceScaleFactor: 2,
      fonts: ['DejaVu Sans', 'Liberation Sans'],
      appRevision: 'rev-1',
      fixtureSeed: 'seed-42',
      recordingConfig: { theme: 'dark', pace: 'normal', headed: false, skipExport: false },
      captureMetadata: {
        width: 64,
        height: 36,
        deviceScaleFactor: 2,
        fps: 10,
        format: 'mp4',
        quality: 'balanced',
      },
      presentation: { width: 640, height: 360, fps: 10, theme: 'dark', motion: 'smooth' },
    });
    expect(baseline.metadata.projectIdentity).toMatch(/^[0-9a-f]{64}$/);
  });

  it('keeps the same digest when only createdAt and sourceRunId change', async () => {
    const root = tempDir();
    const firstRun = join(root, 'first');
    const secondRun = join(root, 'second');
    makeRun(firstRun, specWithEnvironment({}, baseRunSpec({ runId: 'first' })));
    makeRun(secondRun, specWithEnvironment({}, baseRunSpec({ runId: 'second' })));
    const first = await createBaseline(firstRun, {
      outDir: join(root, 'baseline-a'),
      now: new Date('2026-12-28T10:00:00.000Z'),
    });
    const second = await createBaseline(secondRun, {
      outDir: join(root, 'baseline-b'),
      now: new Date('2026-12-29T11:30:00.000Z'),
    });
    expect(first.sourceRunId).toBe('first');
    expect(second.sourceRunId).toBe('second');
    expect(first.createdAt).not.toBe(second.createdAt);
    expect(first.digest).toBe(second.digest);
    expect(readBaseline(join(root, 'baseline-b')).digest).toBe(first.digest);
  });

  it('detects browser, font, scale, recording and presentation environment mismatches', async () => {
    const root = tempDir();
    const baseRun = join(root, 'base');
    const candidateRun = join(root, 'candidate');
    const baselineDir = join(root, 'baseline');
    makeRun(baseRun, specWithEnvironment());
    const candidateSpec = specWithEnvironment(
      {
        engine: 'chromium 142.0.0.0',
        browserVersion: '142.0.0.0',
        fonts: ['Other Font'],
        deviceScaleFactor: 3,
        recording: { theme: 'light', pace: 'slow', headed: true, skipExport: true },
        capture: {
          width: 64,
          height: 36,
          deviceScaleFactor: 3,
          fps: 10,
          format: 'webm',
          quality: 'high',
        },
      },
      baseRunSpec({
        presentation: { width: 1280, height: 720, fps: 10, theme: 'light' },
      }),
    );
    makeRun(candidateRun, candidateSpec);
    await createBaseline(baseRun, { outDir: baselineDir });
    const comparison = await compareRunToBaseline(candidateRun, baselineDir);
    const fields = comparison.environment.mismatches.map((mismatch) => mismatch.field);
    expect(fields).toEqual(
      expect.arrayContaining([
        'engine',
        'browserVersion',
        'fonts',
        'deviceScaleFactor',
        'presentation',
        'recording.theme',
        'recording.pace',
        'recording.headed',
        'recording.skipExport',
        'capture.format',
        'capture.quality',
      ]),
    );
    expect(comparison.classification).toBe('environmental-mismatch');
    expect(comparison.ok).toBe(false);
  });

  it('refuses to accept environment mismatches unless explicitly overridden and records the override', async () => {
    const root = tempDir();
    const baseRun = join(root, 'base');
    const candidateRun = join(root, 'candidate');
    const baselineDir = join(root, 'baseline');
    makeRun(baseRun, specWithEnvironment());
    makeRun(
      candidateRun,
      specWithEnvironment({ browserVersion: '142.0.0.0', engine: 'chromium 142.0.0.0' }),
    );
    const before = await createBaseline(baseRun, { outDir: baselineDir });
    await expect(
      acceptBaseline(baselineDir, candidateRun, {
        reviewer: 'Reviewer One',
        note: 'browser update',
      }),
    ).rejects.toMatchObject({ code: 'baseline.environment-mismatch' });
    expect(readBaseline(baselineDir).digest).toBe(before.digest);
    expect(readReviewLog(baselineDir).reviews).toEqual([]);

    const accepted = await acceptBaseline(baselineDir, candidateRun, {
      reviewer: 'Reviewer One',
      note: 'browser update reviewed',
      allowEnvironmentMismatch: true,
    });
    expect(accepted.comparison.environment.mismatches.map((mismatch) => mismatch.field)).toContain(
      'browserVersion',
    );
    expect(accepted.review.environmentOverride).toMatchObject({ overridden: true });
    expect(accepted.review.environmentOverrideUsed).toBe(true);
    expect(accepted.review.environmentOverride?.mismatches.length).toBeGreaterThan(0);
    expect(accepted.baseline.metadata.browserVersion).toBe('142.0.0.0');
    expect(readReviewLog(baselineDir).reviews[0]?.environmentOverrideUsed).toBe(true);
    // The next clean candidate in the new environment must pass.
    const clean = await compareRunToBaseline(candidateRun, baselineDir);
    expect(clean.ok).toBe(true);
    expect(clean.environment.mismatches).toEqual([]);
  });

  it('tracks normalized project identity across formatting-only project changes', async () => {
    const root = tempDir();
    const baseRun = join(root, 'base');
    const candidateRun = join(root, 'candidate');
    const baselineDir = join(root, 'baseline');
    makeRun(baseRun, baseRunSpec());
    makeRun(candidateRun, baseRunSpec());
    await createBaseline(baseRun, { outDir: baselineDir });
    const projectPath = join(candidateRun, 'demo.journey.json');
    const project = JSON.parse(readFileSync(projectPath, 'utf8')) as Record<string, unknown>;
    // Reorder keys and add whitespace: raw digest changes, normalized identity does not.
    const reordered = {
      steps: project['steps'],
      presentation: project['presentation'],
      target: project['target'],
      name: project['name'],
      schemaVersion: project['schemaVersion'],
    };
    writeFileSync(projectPath, JSON.stringify(reordered));
    const comparison = await compareRunToBaseline(candidateRun, baselineDir);
    expect(comparison.projectChanged).toBe(false);
    expect(comparison.ok).toBe(true);
  });

  it.skipIf(process.platform === 'win32')(
    'rejects a symlinked run file and a symlinked frame',
    async () => {
      const root = tempDir();
      const run = join(root, 'run');
      makeRun(run, baseRunSpec());
      const outside = join(root, 'outside.json');
      writeFileSync(outside, readFileSync(join(run, 'timeline.json')));
      const { unlinkSync } = await import('node:fs');
      unlinkSync(join(run, 'timeline.json'));
      symlinkSync(outside, join(run, 'timeline.json'));
      expect(() => readRun(run)).toThrowError(
        expect.objectContaining({ code: 'run.invalid-timeline' }),
      );

      const frameRun = join(root, 'frame-run');
      makeRun(frameRun, baseRunSpec());
      const outsideFrame = join(root, 'outside.png');
      writeFileSync(outsideFrame, readFileSync(join(frameRun, 'frames', '002.png')));
      unlinkSync(join(frameRun, 'frames', '002.png'));
      symlinkSync(outsideFrame, join(frameRun, 'frames', '002.png'));
      const baselineDir = join(root, 'baseline');
      await expect(createBaseline(frameRun, { outDir: baselineDir })).rejects.toMatchObject({
        code: 'frame.unsafe-path',
      });
    },
  );
});

describe('automatic outcomes and semantic alignment', () => {
  it('derives a failed step outcome from a failed run manifest and redacts canaries', async () => {
    const root = tempDir();
    const baseRun = join(root, 'base');
    const candidateRun = join(root, 'candidate');
    const baselineDir = join(root, 'baseline');
    makeRun(baseRun, baseRunSpec());
    makeRun(
      candidateRun,
      baseRunSpec({
        manifestExtra: {
          status: 'failed',
          failure: {
            code: 'TARGET_NOT_FOUND',
            stage: 'capture',
            message:
              'Run stopped at http://user:CANARY_PASS@app.test/canary?token=CANARY_SECRET with Bearer CANARY_TOKEN and email canary@example.test',
            step: {
              index: 1,
              id: 'step-002',
              action: 'click',
              target: 'button "Show result"',
            },
          },
        },
      }),
    );
    await createBaseline(baseRun, { outDir: baselineDir });
    const comparison = await compareRunToBaseline(candidateRun, baselineDir);
    const click = comparison.differences[1]!;
    expect(click.outcome).toMatchObject({
      stepId: 'step-002',
      status: 'failed',
      code: 'target-loss',
    });
    expect(click.classification).toBe('target-loss');
    expect(comparison.classification).toBe('target-loss');
    const serialized = JSON.stringify(comparison);
    for (const canary of ['CANARY_PASS', 'CANARY_SECRET', 'CANARY_TOKEN', 'canary@example.test']) {
      expect(serialized).not.toContain(canary);
    }
    expect(click.outcome?.reason).toContain('redacted');
  });

  it('aligns renamed step ids by semantic identity and records the rename', async () => {
    const root = tempDir();
    const baseRun = join(root, 'base');
    const candidateRun = join(root, 'candidate');
    const baselineDir = join(root, 'baseline');
    makeRun(baseRun, baseRunSpec());
    const renamed = baseRunSpec();
    renamed.steps = [renamed.steps[0]!, { ...renamed.steps[1]!, id: 'renamed-click' }];
    makeRun(candidateRun, renamed);
    await createBaseline(baseRun, { outDir: baselineDir });
    const comparison = await compareRunToBaseline(candidateRun, baselineDir);
    expect(comparison.alignment.renamedStepIds).toEqual([
      { baselineStepId: 'step-002', candidateStepId: 'renamed-click' },
    ]);
    expect(comparison.alignment.addedStepIds).toEqual([]);
    expect(comparison.alignment.missingStepIds).toEqual([]);
    expect(comparison.differences[1]!.candidateStepId).toBe('renamed-click');
    expect(comparison.differences[1]!.reasons.map((reason) => reason.code)).toContain(
      DRIFT_CODES.stepRenamed,
    );
    expect(comparison.ok).toBe(true);
  });

  it('classifies a changed target identity while keeping the step aligned', async () => {
    const root = tempDir();
    const baseRun = join(root, 'base');
    const candidateRun = join(root, 'candidate');
    const baselineDir = join(root, 'baseline');
    makeRun(baseRun, baseRunSpec());
    const changed = baseRunSpec();
    changed.steps = [
      changed.steps[0]!,
      {
        ...changed.steps[1]!,
        target: { strategy: 'role', role: 'button', name: 'View result' },
      },
    ];
    makeRun(candidateRun, changed);
    await createBaseline(baseRun, { outDir: baselineDir });
    const comparison = await compareRunToBaseline(candidateRun, baselineDir);
    expect(comparison.alignment.targetChangedStepIds).toEqual(['step-002']);
    expect(comparison.alignment.missingStepIds).toEqual([]);
    expect(comparison.alignment.addedStepIds).toEqual([]);
    expect(comparison.differences[1]!.classification).toBe('target-loss');
    expect(comparison.differences[1]!.reasons.map((reason) => reason.code)).toContain(
      DRIFT_CODES.targetChanged,
    );
    expect(comparison.classification).toBe('target-loss');
  });

  it.skipIf(process.platform === 'win32')(
    'rejects symlinked baseline and report output directories',
    async () => {
      const root = tempDir();
      const run = join(root, 'run');
      makeRun(run, baseRunSpec());
      const real = join(root, 'real');
      const link = join(root, 'link');
      const { mkdirSync } = await import('node:fs');
      mkdirSync(real);
      symlinkSync(real, link, 'dir');
      await expect(createBaseline(run, { outDir: link })).rejects.toMatchObject({
        code: 'fs.unsafe-path',
      });
      const baselineDir = join(root, 'baseline');
      await createBaseline(run, { outDir: baselineDir });
      const comparison = await compareRunToBaseline(run, baselineDir);
      await expect(
        writeDriftReport(comparison, { outDir: link, baselineDir, runDir: run }),
      ).rejects.toMatchObject({ code: 'report.unsafe-path' });
    },
  );
});
