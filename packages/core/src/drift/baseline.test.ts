import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  acceptBaseline,
  compareRunToBaseline,
  createBaseline,
  hasBaselineBackup,
  listBaselineFrames,
  readBaseline,
  readReviewLog,
  rollbackBaseline,
} from './baseline.js';
import { validateBaseline } from './manifest.js';
import { sha256File } from './run.js';
import {
  BASE_COLORS,
  CLICK_STEP,
  NAV_STEP,
  WAIT_STEP,
  baseRunSpec,
  makeRun,
  type Paint,
  type RunSpec,
} from './test-helpers.js';
import { DRIFT_CODES, type DriftMetadataInput } from './types.js';

const dirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'journey-drift-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const metadata: DriftMetadataInput = {
  appRevision: 'rev-1',
  fonts: ['DejaVu Sans', 'Liberation Sans'],
  engine: 'chromium 161',
  fixtureSeed: 'seed-42',
};

const fixedNow = new Date('2026-12-28T12:00:00.000Z');

async function setup(
  candidateSpec?: RunSpec,
): Promise<{ root: string; baseRun: string; candidateRun: string; baselineDir: string }> {
  const root = tempDir();
  const baseRun = join(root, 'base-run');
  const candidateRun = join(root, 'candidate-run');
  makeRun(baseRun, baseRunSpec());
  makeRun(candidateRun, candidateSpec ?? baseRunSpec());
  const baselineDir = join(root, 'baseline');
  return { root, baseRun, candidateRun, baselineDir };
}

describe('baseline manifest and creation', () => {
  it('creates a portable, validated baseline with semantic settled frames', async () => {
    const { baseRun, baselineDir, root } = await setup();
    const baseline = await createBaseline(baseRun, {
      outDir: baselineDir,
      metadata,
      now: fixedNow,
      masks: [{ id: 'clock', reason: 'live clock', x: 0, y: 0, width: 4, height: 4 }],
    });

    expect(baseline.schemaVersion).toBe(1);
    expect(baseline.kind).toBe('journey.drift.baseline');
    expect(baseline.createdAt).toBe('2026-12-28T12:00:00.000Z');
    expect(baseline.sourceRunId).toBe('base-run');
    expect(baseline.digest).toMatch(/^[0-9a-f]{64}$/);
    expect(baseline.metadata).toMatchObject({
      viewport: { width: 64, height: 36 },
      fonts: ['DejaVu Sans', 'Liberation Sans'],
      engine: 'chromium 161',
      fps: 10,
      appRevision: 'rev-1',
      fixtureSeed: 'seed-42',
      presentation: { width: 640, height: 360, fps: 10, theme: 'dark' },
      timing: { fps: 10, capturedFrames: 3, endedAtMs: 1_600 },
    });
    expect(baseline.metadata.projectDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(baseline.masks).toEqual([
      { id: 'clock', reason: 'live clock', x: 0, y: 0, width: 4, height: 4 },
    ]);
    expect(baseline.maskedAreaRatio).toBeCloseTo(16 / (64 * 36));
    expect(baseline.steps.map((step) => step.stepId)).toEqual(['step-001', 'step-002']);
    expect(baseline.steps[0]).toMatchObject({
      index: 0,
      action: 'navigate',
      frameSource: 'timeline',
      startMs: 0,
      settledAtMs: 999,
      width: 64,
      height: 36,
    });
    expect(baseline.steps[1]).toMatchObject({
      index: 1,
      action: 'click',
      label: 'click button "Show result"',
      startMs: 1_000,
      settledAtMs: 1_600,
    });
    for (const step of baseline.steps) {
      expect(step.frameFile).toMatch(/^frames\/\d{3}-step-\d{3}\.png$/);
      expect(step.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(existsSync(join(baselineDir, step.frameFile!))).toBe(true);
    }
    // Frame bytes match the frames aligned in the source run.
    expect(baseline.steps[0]!.sha256).toBe(sha256File(join(baseRun, 'frames', '002.png')));
    expect(baseline.steps[1]!.sha256).toBe(sha256File(join(baseRun, 'frames', '003.png')));
    expect(listBaselineFrames(baselineDir)).toHaveLength(2);

    const raw = readFileSync(join(baselineDir, 'baseline.json'), 'utf8');
    expect(raw).not.toContain(root);
    expect(raw).not.toContain('base-run/frames');
    expect(readBaseline(baselineDir)).toEqual(baseline);
    expect(validateBaseline(JSON.parse(raw) as unknown)).toEqual(baseline);
  });

  it('refuses to overwrite an existing baseline', async () => {
    const { baseRun, baselineDir } = await setup();
    await createBaseline(baseRun, { outDir: baselineDir, metadata });
    await expect(createBaseline(baseRun, { outDir: baselineDir, metadata })).rejects.toMatchObject({
      code: 'baseline.exists',
    });
  });

  it('rejects masks over the area cap and leaves no partial baseline', async () => {
    const { baseRun, baselineDir } = await setup();
    await expect(
      createBaseline(baseRun, {
        outDir: baselineDir,
        metadata,
        masks: [{ id: 'huge', reason: 'too big', x: 0, y: 0, width: 20, height: 30 }],
      }),
    ).rejects.toMatchObject({ code: DRIFT_CODES.maskAreaExceeded });
    expect(existsSync(baselineDir)).toBe(false);
  });

  it('rejects invalid baseline documents and tampering', async () => {
    const { baseRun, baselineDir } = await setup();
    const baseline = await createBaseline(baseRun, { outDir: baselineDir, metadata });
    const tampered = {
      ...baseline,
      steps: baseline.steps.map((step, index) =>
        index === 0 ? { ...step, label: 'changed' } : step,
      ),
    };
    writeFileSync(join(baselineDir, 'baseline.json'), `${JSON.stringify(tampered, null, 2)}\n`);
    expect(() => readBaseline(baselineDir)).toThrowError(
      expect.objectContaining({ code: 'baseline.digest-mismatch' }),
    );

    const badDir = join(tempDir(), 'bad');
    rmSync(badDir, { recursive: true, force: true });
    expect(() => readBaseline(badDir)).toThrowError(
      expect.objectContaining({ code: 'baseline.not-found' }),
    );

    expect(() =>
      validateBaseline({ schemaVersion: 2, kind: 'journey.drift.baseline' }),
    ).toThrowError(expect.objectContaining({ code: 'baseline.invalid' }));
    expect(() =>
      validateBaseline({ schemaVersion: 1, kind: 'other', digest: 'a'.repeat(64) }),
    ).toThrowError(expect.objectContaining({ code: 'baseline.invalid' }));
  });
});

describe('comparing a run against a baseline', () => {
  it('passes an unchanged rebuild with identical frames', async () => {
    const { baseRun, candidateRun, baselineDir } = await setup();
    const baseline = await createBaseline(baseRun, {
      outDir: baselineDir,
      metadata,
      now: fixedNow,
    });
    const comparison = await compareRunToBaseline(candidateRun, baselineDir, {
      metadata,
      now: fixedNow,
    });
    expect(comparison.ok).toBe(true);
    expect(comparison.classification).toBe('pass');
    expect(comparison.code).toBe(DRIFT_CODES.pass);
    expect(comparison.projectChanged).toBe(false);
    expect(comparison.environment.mismatches).toEqual([]);
    expect(comparison.summary).toEqual({
      stepsCompared: 2,
      passed: 2,
      cosmetic: 0,
      targetLoss: 0,
      wrongOutcome: 0,
      environmental: 0,
      missingSteps: 0,
      addedSteps: 0,
    });
    expect(comparison.alignment).toMatchObject({
      matchedStepIds: ['step-001', 'step-002'],
      missingStepIds: [],
      addedStepIds: [],
      frameMissingStepIds: [],
      missingSteps: [],
      addedSteps: [],
    });
    expect(comparison.differences.map((difference) => difference.code)).toEqual([
      DRIFT_CODES.pass,
      DRIFT_CODES.pass,
    ]);
    expect(comparison.differences[1]!.pixel?.changedPixelCount).toBe(0);
    expect(comparison.differences[1]!.before.sha256).toBe(baseline.steps[1]!.sha256);
    expect(comparison.differences[1]!.after.sha256).toBe(baseline.steps[1]!.sha256);
    expect(comparison.rerunCommand).toContain('journey drift compare');
    expect(comparison.rerunCommand).toContain(baselineDir);
  });

  it('classifies a small visual change as cosmetic without failing the step outcome', async () => {
    const paintCosmetic: Paint = (x, y) =>
      y === 0 && x < 5 ? [250, 250, 250] : BASE_COLORS.clickSettled;
    const spec = baseRunSpec();
    spec.frames[2] = { ...spec.frames[2]!, paint: paintCosmetic };
    const { baseRun, candidateRun, baselineDir } = await setup(spec);
    await createBaseline(baseRun, { outDir: baselineDir, metadata });
    const comparison = await compareRunToBaseline(candidateRun, baselineDir, { metadata });
    expect(comparison.ok).toBe(false);
    expect(comparison.classification).toBe('cosmetic-difference');
    expect(comparison.code).toBe(DRIFT_CODES.cosmetic);
    expect(comparison.differences[0]!.classification).toBe('pass');
    expect(comparison.differences[1]).toMatchObject({
      stepId: 'step-002',
      classification: 'cosmetic-difference',
      code: DRIFT_CODES.cosmetic,
    });
    expect(comparison.differences[1]!.pixel?.changedPixelCount).toBe(5);
    expect(comparison.differences[1]!.reasons[0]?.code).toBe(DRIFT_CODES.cosmetic);
    expect(comparison.summary).toMatchObject({ passed: 1, cosmetic: 1 });
  });

  it('flags a large visual change as a wrong outcome', async () => {
    const spec = baseRunSpec();
    spec.frames[2] = { ...spec.frames[2]!, paint: [0, 200, 0] };
    const { baseRun, candidateRun, baselineDir } = await setup(spec);
    await createBaseline(baseRun, { outDir: baselineDir, metadata });
    const comparison = await compareRunToBaseline(candidateRun, baselineDir, { metadata });
    expect(comparison.classification).toBe('wrong-outcome');
    expect(comparison.differences[1]!.classification).toBe('wrong-outcome');
    expect(comparison.differences[1]!.pixel?.changedPixelRatio).toBe(1);
    expect(comparison.differences[1]!.reasons[0]?.code).toBe(DRIFT_CODES.wrongOutcome);
  });

  it('reports observed outcome failures even when pixels are unchanged', async () => {
    const { baseRun, candidateRun, baselineDir } = await setup();
    await createBaseline(baseRun, { outDir: baselineDir, metadata });
    const comparison = await compareRunToBaseline(candidateRun, baselineDir, {
      metadata,
      outcomes: [
        {
          stepId: 'step-002',
          status: 'failed',
          code: 'wrong-outcome',
          reason: 'result counter stayed at 0',
          expected: '42',
          actual: '0',
        },
      ],
    });
    expect(comparison.classification).toBe('wrong-outcome');
    expect(comparison.differences[1]).toMatchObject({
      classification: 'wrong-outcome',
      outcome: { stepId: 'step-002', status: 'failed', expected: '42', actual: '0' },
    });
    expect(comparison.differences[1]!.reasons[0]?.message).toBe('result counter stayed at 0');
    expect(comparison.summary).toMatchObject({ passed: 1, wrongOutcome: 1 });
  });

  it('reads outcomes written in the candidate run directory', async () => {
    const spec = baseRunSpec({
      outcomes: [
        {
          stepId: 'step-002',
          status: 'failed',
          code: 'target-loss',
          reason: 'two filters share the name',
        },
      ],
    });
    const { baseRun, candidateRun, baselineDir } = await setup(spec);
    await createBaseline(baseRun, { outDir: baselineDir, metadata });
    const comparison = await compareRunToBaseline(candidateRun, baselineDir, { metadata });
    expect(comparison.differences[1]!.classification).toBe('target-loss');
    expect(comparison.differences[1]!.outcome?.reason).toBe('two filters share the name');
  });

  it('reports a missing step separately from pixel differences', async () => {
    const spec = baseRunSpec({
      steps: [NAV_STEP],
      events: [{ type: 'navigate', tMs: 0, url: 'http://app.test/' }],
      endedAtMs: 1_600,
      frames: [
        { file: '001.png', tMs: 100, presentedAtMs: 100, paint: BASE_COLORS.page },
        { file: '002.png', tMs: 700, presentedAtMs: 700, paint: BASE_COLORS.navSettled },
      ],
    });
    const { baseRun, candidateRun, baselineDir } = await setup(spec);
    await createBaseline(baseRun, { outDir: baselineDir, metadata });
    const comparison = await compareRunToBaseline(candidateRun, baselineDir, { metadata });
    expect(comparison.alignment.missingStepIds).toEqual(['step-002']);
    expect(comparison.alignment.missingSteps).toEqual([
      { stepId: 'step-002', index: 1, action: 'click', label: 'click button "Show result"' },
    ]);
    expect(comparison.alignment.matchedStepIds).toEqual(['step-001']);
    expect(comparison.differences[0]!.classification).toBe('pass');
    expect(comparison.differences[1]).toMatchObject({
      stepId: 'step-002',
      classification: 'target-loss',
      code: DRIFT_CODES.targetLoss,
      pixel: null,
    });
    expect(comparison.differences[1]!.reasons[0]?.code).toBe(DRIFT_CODES.stepMissing);
    expect(comparison.classification).toBe('target-loss');
    expect(comparison.summary).toMatchObject({ targetLoss: 1, missingSteps: 1 });
  });

  it('reports added candidate steps separately and still compares matched steps', async () => {
    const spec = baseRunSpec({
      steps: [NAV_STEP, CLICK_STEP, WAIT_STEP],
      events: [
        { type: 'navigate', tMs: 0, url: 'http://app.test/' },
        { type: 'click', tMs: 1_000, x: 10, y: 10, box: null, label: 'Show result' },
        { type: 'wait', tMs: 1_600, durationMs: 500 },
      ],
      endedAtMs: 2_200,
      frames: [
        { file: '001.png', tMs: 100, presentedAtMs: 100, paint: BASE_COLORS.page },
        { file: '002.png', tMs: 700, presentedAtMs: 700, paint: BASE_COLORS.navSettled },
        { file: '003.png', tMs: 1_400, presentedAtMs: 1_400, paint: BASE_COLORS.clickSettled },
        { file: '004.png', tMs: 2_100, presentedAtMs: 2_100, paint: BASE_COLORS.clickSettled },
      ],
    });
    const { baseRun, candidateRun, baselineDir } = await setup(spec);
    await createBaseline(baseRun, { outDir: baselineDir, metadata });
    const comparison = await compareRunToBaseline(candidateRun, baselineDir, { metadata });
    expect(comparison.alignment.addedStepIds).toEqual(['step-003']);
    expect(comparison.alignment.addedSteps).toEqual([
      { stepId: 'step-003', index: 2, action: 'wait', label: 'wait 500 ms' },
    ]);
    expect(comparison.differences.map((difference) => difference.classification)).toEqual([
      'pass',
      'pass',
    ]);
    expect(comparison.projectChanged).toBe(true);
    expect(comparison.summary.addedSteps).toBe(1);
    expect(comparison.ok).toBe(false);
    expect(comparison.classification).toBe('wrong-outcome');
    expect(comparison.code).toBe(DRIFT_CODES.wrongOutcome);
    expect(comparison.reasons).toEqual([
      expect.objectContaining({
        code: DRIFT_CODES.stepAdded,
        message: expect.stringContaining('1 step'),
      }),
    ]);
  });

  it('flags environmental mismatches without hiding the pixel result', async () => {
    const { baseRun, candidateRun, baselineDir } = await setup();
    await createBaseline(baseRun, { outDir: baselineDir, metadata });
    const comparison = await compareRunToBaseline(candidateRun, baselineDir, {
      metadata: { fonts: ['Other Font'], engine: 'chromium 162', fixtureSeed: 'seed-43' },
    });
    expect(comparison.classification).toBe('environmental-mismatch');
    expect(comparison.code).toBe(DRIFT_CODES.environmentalMismatch);
    expect(comparison.ok).toBe(false);
    expect(comparison.environment.mismatches.map((mismatch) => mismatch.field)).toEqual([
      'fonts',
      'engine',
      'fixtureSeed',
    ]);
    expect(comparison.differences.every((difference) => difference.classification === 'pass')).toBe(
      true,
    );
    expect(comparison.summary).toMatchObject({ passed: 2, environmental: 0 });

    // Without candidate metadata, fields the baseline recorded cannot agree.
    const omitted = await compareRunToBaseline(candidateRun, baselineDir, {});
    expect(omitted.environment.mismatches.map((mismatch) => mismatch.field)).toEqual([
      'fonts',
      'engine',
      'fixtureSeed',
    ]);

    // The app revision is informational and never an environment mismatch.
    const revised = await compareRunToBaseline(candidateRun, baselineDir, {
      metadata: { ...metadata, appRevision: 'rev-2' },
    });
    expect(revised.environment.mismatches).toEqual([]);
    expect(revised.ok).toBe(true);
  });

  it('flags changed frame dimensions as environmental mismatch with no pixel metric', async () => {
    const spec = baseRunSpec({ width: 32, height: 24 });
    const { baseRun, candidateRun, baselineDir } = await setup(spec);
    await createBaseline(baseRun, { outDir: baselineDir, metadata });
    const comparison = await compareRunToBaseline(candidateRun, baselineDir, { metadata });
    expect(comparison.environment.mismatches.map((mismatch) => mismatch.field)).toEqual([
      'viewport',
    ]);
    expect(comparison.classification).toBe('environmental-mismatch');
    expect(
      comparison.differences.every(
        (difference) =>
          difference.classification === 'environmental-mismatch' && difference.pixel === null,
      ),
    ).toBe(true);
    expect(comparison.differences[0]!.reasons[0]?.message).toMatch(/Frame size changed/);
  });

  it('flags a missing baseline or candidate frame without borrowing another step', async () => {
    const { baseRun, candidateRun, baselineDir } = await setup();
    await createBaseline(baseRun, { outDir: baselineDir, metadata });
    // A candidate whose only frame arrives after the end of the run.
    const emptySpec = baseRunSpec({
      endedAtMs: 500,
      events: [{ type: 'navigate', tMs: 0, url: 'http://app.test/' }],
      steps: [NAV_STEP, CLICK_STEP],
      frames: [{ file: 'late.png', tMs: 1_500, presentedAtMs: 1_500, paint: BASE_COLORS.page }],
    });
    rmSync(candidateRun, { recursive: true, force: true });
    makeRun(candidateRun, emptySpec);
    const comparison = await compareRunToBaseline(candidateRun, baselineDir, { metadata });
    expect(comparison.alignment.frameMissingStepIds).toEqual(['step-001', 'step-002']);
    expect(comparison.differences.map((difference) => difference.classification)).toEqual([
      'target-loss',
      'target-loss',
    ]);
    expect(comparison.differences[0]!.reasons[0]?.code).toBe(DRIFT_CODES.frameMissing);
  });
});

describe('reviewed masks in comparison', () => {
  const volatileBaseline = (x: number, y: number): [number, number, number] =>
    x < 8 && y < 8 ? [10, 10, 10] : BASE_COLORS.clickSettled;
  const volatileCandidate = (x: number, y: number): [number, number, number] =>
    x < 8 && y < 8 ? [250, 250, 10] : BASE_COLORS.clickSettled;

  function specWithClickPaint(paint: Paint): RunSpec {
    const spec = baseRunSpec();
    spec.frames[2] = { ...spec.frames[2]!, paint };
    return spec;
  }

  it('applies persisted reviewed masks and reports the excluded regions', async () => {
    const { baseRun, candidateRun, baselineDir } = await setup(
      specWithClickPaint(volatileCandidate),
    );
    makeRun(baseRun, specWithClickPaint(volatileBaseline));
    const mask = { id: 'counter', reason: 'live result counter', x: 0, y: 0, width: 8, height: 8 };
    const baseline = await createBaseline(baseRun, {
      outDir: baselineDir,
      metadata,
      masks: [mask],
    });
    expect(baseline.masks).toEqual([mask]);

    const comparison = await compareRunToBaseline(candidateRun, baselineDir, { metadata });
    const click = comparison.differences[1]!;
    expect(click.pixel?.excludedPixels).toBe(64);
    expect(click.pixel?.changedPixelCount).toBe(0);
    expect(click.pixel?.excludedRegions).toEqual([
      { id: 'counter', reason: 'live result counter', x: 0, y: 0, width: 8, height: 8 },
    ]);
    expect(click.classification).toBe('pass');
    expect(comparison.classification).toBe('pass');
    expect(comparison.maskedAreaRatio).toBeCloseTo(64 / (64 * 36));
  });

  it('flags the same change when no mask hides it', async () => {
    const { baseRun, candidateRun, baselineDir } = await setup(
      specWithClickPaint(volatileCandidate),
    );
    makeRun(baseRun, specWithClickPaint(volatileBaseline));
    await createBaseline(baseRun, { outDir: baselineDir, metadata });
    const comparison = await compareRunToBaseline(candidateRun, baselineDir, { metadata });
    expect(comparison.differences[1]!.pixel?.changedPixelCount).toBe(64);
    expect(comparison.differences[1]!.classification).toBe('cosmetic-difference');
  });

  it('accepts an extra reviewed mask for a single comparison without persisting it', async () => {
    const spec = baseRunSpec();
    spec.frames[2] = { ...spec.frames[2]!, paint: volatileCandidate };
    const baseSpec = baseRunSpec();
    baseSpec.frames[2] = { ...baseSpec.frames[2]!, paint: volatileBaseline };
    const { baseRun, candidateRun, baselineDir } = await setup(spec);
    makeRun(baseRun, baseSpec);
    await createBaseline(baseRun, { outDir: baselineDir, metadata });
    const comparison = await compareRunToBaseline(candidateRun, baselineDir, {
      metadata,
      masks: [{ id: 'extra', reason: 'volatile badge', x: 0, y: 0, width: 8, height: 8 }],
    });
    expect(comparison.differences[1]!.classification).toBe('pass');
    expect(comparison.masks.map((mask) => mask.id)).toEqual(['extra']);
    // The persisted baseline is unchanged.
    expect(readBaseline(baselineDir).masks).toEqual([]);
  });
});

describe('baseline acceptance and rollback', () => {
  it('requires an explicit reviewer and leaves the baseline untouched on refusal', async () => {
    const { baseRun, candidateRun, baselineDir } = await setup();
    const baseline = await createBaseline(baseRun, { outDir: baselineDir, metadata });
    await expect(
      acceptBaseline(baselineDir, candidateRun, { reviewer: '   ', metadata }),
    ).rejects.toMatchObject({ code: 'baseline.reviewer-required' });
    expect(readBaseline(baselineDir).digest).toBe(baseline.digest);
    expect(hasBaselineBackup(baselineDir)).toBe(false);
    expect(readReviewLog(baselineDir).reviews).toEqual([]);

    await expect(
      acceptBaseline(baselineDir, join(tempDir(), 'missing-run'), {
        reviewer: 'Ada',
        metadata,
      }),
    ).rejects.toMatchObject({ code: 'run.not-found' });
    expect(readBaseline(baselineDir).digest).toBe(baseline.digest);
    expect(hasBaselineBackup(baselineDir)).toBe(false);
  });

  it('accepts with a review record, keeps a backup, and rolls back deterministically', async () => {
    const paintCosmetic: Paint = (x, y) =>
      y === 0 && x < 5 ? [250, 250, 250] : BASE_COLORS.clickSettled;
    const candidateSpec = baseRunSpec();
    candidateSpec.frames[2] = { ...candidateSpec.frames[2]!, paint: paintCosmetic };
    const { baseRun, candidateRun, baselineDir } = await setup(candidateSpec);
    const original = await createBaseline(baseRun, {
      outDir: baselineDir,
      metadata,
      now: fixedNow,
    });
    expect(hasBaselineBackup(baselineDir)).toBe(false);

    const acceptedAt = new Date('2026-12-29T08:00:00.000Z');
    const accepted = await acceptBaseline(baselineDir, candidateRun, {
      reviewer: 'Ada Lovelace',
      note: 'Chart color refresh reviewed in PR #1',
      metadata,
      now: acceptedAt,
    });
    expect(accepted.previousDigest).toBe(original.digest);
    expect(accepted.baseline.digest).not.toBe(original.digest);
    expect(accepted.comparison.classification).toBe('cosmetic-difference');
    expect(accepted.comparison.summary).toMatchObject({ passed: 1, cosmetic: 1 });
    expect(accepted.review).toMatchObject({
      action: 'accept',
      reviewedAt: acceptedAt.toISOString(),
      reviewer: 'Ada Lovelace',
      note: 'Chart color refresh reviewed in PR #1',
      previousDigest: original.digest,
      newDigest: accepted.baseline.digest,
      comparison: {
        classification: 'cosmetic-difference',
        code: DRIFT_CODES.cosmetic,
        changedStepIds: ['step-002'],
        missingStepIds: [],
        addedStepIds: [],
      },
    });
    expect(existsSync(join(accepted.backupDir, 'baseline.json'))).toBe(true);
    expect(readBaseline(baselineDir).digest).toBe(accepted.baseline.digest);
    expect(readBaseline(baselineDir).steps[1]!.sha256).toBe(
      sha256File(join(candidateRun, 'frames', '003.png')),
    );
    expect(hasBaselineBackup(baselineDir)).toBe(true);
    // The accepted baseline now passes against the candidate it came from.
    const recheck = await compareRunToBaseline(candidateRun, baselineDir, { metadata });
    expect(recheck.ok).toBe(true);
    expect(readReviewLog(baselineDir).reviews).toHaveLength(1);

    const rolledAt = new Date('2026-12-29T09:00:00.000Z');
    const rolled = await rollbackBaseline(baselineDir, {
      reviewer: 'Grace Hopper',
      note: 'Reverting chart color change',
      now: rolledAt,
    });
    expect(rolled.replacedDigest).toBe(accepted.baseline.digest);
    expect(rolled.baseline.digest).toBe(original.digest);
    expect(readBaseline(baselineDir)).toEqual(original);
    expect(readBaseline(baselineDir).steps[1]!.sha256).toBe(original.steps[1]!.sha256);
    expect(hasBaselineBackup(baselineDir)).toBe(false);
    const reviews = readReviewLog(baselineDir).reviews;
    expect(reviews).toHaveLength(2);
    expect(reviews[1]).toMatchObject({
      action: 'rollback',
      reviewedAt: rolledAt.toISOString(),
      reviewer: 'Grace Hopper',
      note: 'Reverting chart color change',
      previousDigest: accepted.baseline.digest,
      newDigest: original.digest,
      comparison: null,
    });
    await expect(rollbackBaseline(baselineDir, { reviewer: 'Grace' })).rejects.toMatchObject({
      code: 'baseline.no-backup',
    });
  });

  it('preserves baseline masks and records an app revision change on acceptance', async () => {
    const spec = baseRunSpec();
    spec.frames[2] = { ...spec.frames[2]!, paint: [200, 100, 50] };
    const { baseRun, candidateRun, baselineDir } = await setup(spec);
    const mask = { id: 'clock', reason: 'live clock', x: 0, y: 0, width: 4, height: 4 };
    await createBaseline(baseRun, { outDir: baselineDir, metadata, masks: [mask] });
    const accepted = await acceptBaseline(baselineDir, candidateRun, {
      reviewer: 'Ada Lovelace',
      metadata: { ...metadata, appRevision: 'rev-2' },
    });
    expect(accepted.baseline.masks).toEqual([mask]);
    expect(accepted.baseline.metadata.appRevision).toBe('rev-2');
    expect(accepted.comparison.environment.mismatches).toEqual([]);
    expect(accepted.comparison.ok).toBe(true);
    expect(accepted.review.note).toBeNull();
  });

  it('accepts a new mask appended to existing reviewed masks', async () => {
    const spec = baseRunSpec();
    spec.frames[2] = {
      ...spec.frames[2]!,
      paint: (x, y) => (x < 4 && y < 4 ? [250, 250, 250] : BASE_COLORS.clickSettled),
    };
    const { baseRun, candidateRun, baselineDir } = await setup(spec);
    await createBaseline(baseRun, {
      outDir: baselineDir,
      metadata,
      masks: [{ id: 'old', reason: 'volatile', x: 0, y: 0, width: 2, height: 2 }],
    });
    const accepted = await acceptBaseline(baselineDir, candidateRun, {
      reviewer: 'Ada Lovelace',
      metadata,
      masks: [{ id: 'new', reason: 'new volatile area', x: 0, y: 0, width: 4, height: 4 }],
    });
    expect(accepted.baseline.masks.map((mask) => mask.id)).toEqual(['old', 'new']);
    expect(accepted.comparison.classification).toBe('pass');
    await expect(
      acceptBaseline(baselineDir, candidateRun, {
        reviewer: 'Ada Lovelace',
        metadata,
        masks: [{ id: 'old', reason: 'duplicate', x: 0, y: 0, width: 1, height: 1 }],
      }),
    ).rejects.toMatchObject({ code: 'mask.duplicate-id' });
  });
});
