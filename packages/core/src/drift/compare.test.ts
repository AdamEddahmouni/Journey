import { describe, expect, it } from 'vitest';
import {
  capturedFrameSize,
  classifyPixelDifference,
  classifyStep,
  frameDifference,
  overallClassification,
  validateMasks,
} from './compare.js';
import {
  classificationCode,
  DRIFT_CODES,
  DriftError,
  MAX_MASKED_AREA_RATIO,
  resolveThresholds,
  worstClassification,
  type AlignedStep,
  type DriftMask,
  type DriftThresholds,
  type RgbImage,
} from './types.js';
import { paintRgb } from './test-helpers.js';

function rgb(width: number, height: number, color: [number, number, number]): RgbImage {
  return paintRgb(width, height, color);
}

function aligned(stepId = 'step-001'): AlignedStep {
  return {
    stepId,
    index: 0,
    action: 'click',
    label: 'click button "Show"',
    startMs: 100,
    settledAtMs: 900,
    frame: { file: '002.png', tMs: 700, width: 64, height: 36 },
    frameSource: 'timeline',
    outcome: null,
  };
}

describe('mask validation', () => {
  const frame = { width: 100, height: 50 };

  it('resolves pixel and ratio masks and computes the exact union area', () => {
    const result = validateMasks(
      [
        { id: 'clock', reason: 'live clock', x: 0, y: 0, width: 8, height: 50 },
        { id: 'badge', reason: 'counter', x: 0.1, y: 0, width: 0.2, height: 0.2, unit: 'ratio' },
      ],
      frame,
    );
    expect(result.masks).toEqual([
      { id: 'clock', reason: 'live clock', x: 0, y: 0, width: 8, height: 50 },
      { id: 'badge', reason: 'counter', x: 10, y: 0, width: 20, height: 10 },
    ]);
    // Disjoint union: clock 8*50 = 400 plus badge 20*10 = 200 = 600 of 5000 pixels.
    expect(result.maskedAreaRatio).toBeCloseTo(600 / 5_000);
  });

  it('counts overlapping masks once', () => {
    const square = { width: 100, height: 100 };
    const result = validateMasks(
      [
        { id: 'a', reason: 'a', x: 0, y: 0, width: 10, height: 100 },
        { id: 'b', reason: 'b', x: 5, y: 0, width: 10, height: 100 },
      ],
      square,
    );
    // Union is 15 columns, not the 20 columns a plain sum would report.
    expect(result.maskedAreaRatio).toBeCloseTo((15 * 100) / 10_000);
  });

  it('accepts a mask exactly at the cap and rejects one pixel over', () => {
    expect(
      validateMasks([{ id: 'ok', reason: 'cap', x: 0, y: 0, width: 20, height: 50 }], frame)
        .maskedAreaRatio,
    ).toBeCloseTo(MAX_MASKED_AREA_RATIO);
    expect(() =>
      validateMasks([{ id: 'big', reason: 'cap', x: 0, y: 0, width: 21, height: 50 }], frame),
    ).toThrowError(expect.objectContaining({ code: DRIFT_CODES.maskAreaExceeded }));
  });

  it('refuses invalid masks with stable codes', () => {
    const cases: Array<[DriftMask, string]> = [
      [{ id: ' ', reason: 'x', x: 0, y: 0, width: 1, height: 1 }, 'mask.empty-id'],
      [{ id: 'a', reason: '', x: 0, y: 0, width: 1, height: 1 }, 'mask.missing-reason'],
      [{ id: 'a', reason: 'x', x: 0, y: 0, width: 0, height: 1 }, 'mask.invalid-rect'],
      [{ id: 'a', reason: 'x', x: Number.NaN, y: 0, width: 1, height: 1 }, 'mask.invalid-rect'],
      [{ id: 'a', reason: 'x', x: 99, y: 0, width: 2, height: 1 }, 'mask.out-of-bounds'],
      [{ id: 'a', reason: 'x', x: -1, y: 0, width: 2, height: 1 }, 'mask.out-of-bounds'],
      [
        { id: 'a', reason: 'x', x: 0.9, y: 0, width: 0.2, height: 0.1, unit: 'ratio' },
        'mask.out-of-bounds',
      ],
    ];
    for (const [mask, code] of cases) {
      expect(() => validateMasks([mask], frame)).toThrowError(expect.objectContaining({ code }));
    }
    expect(() =>
      validateMasks(
        [
          { id: 'a', reason: 'x', x: 0, y: 0, width: 1, height: 1 },
          { id: 'a', reason: 'y', x: 2, y: 0, width: 1, height: 1 },
        ],
        frame,
      ),
    ).toThrowError(expect.objectContaining({ code: 'mask.duplicate-id' }));
    expect(() => validateMasks([], { width: 0, height: 10 })).toThrowError(
      expect.objectContaining({ code: 'mask.frame-too-large' }),
    );
    expect(() =>
      validateMasks([], frame, { maxMaskedAreaRatio: MAX_MASKED_AREA_RATIO + 0.01 }),
    ).toThrowError(expect.objectContaining({ code: 'mask.invalid-cap' }));
  });
});

describe('frame difference', () => {
  it('reports zero difference for identical frames', () => {
    const before = rgb(4, 2, [10, 20, 30]);
    const diff = frameDifference(before, rgb(4, 2, [10, 20, 30]));
    expect(diff).toMatchObject({
      width: 4,
      height: 2,
      totalPixels: 8,
      comparedPixels: 8,
      excludedPixels: 0,
      changedPixelCount: 0,
      changedPixelRatio: 0,
      meanAbsDiff: 0,
      excludedRegions: [],
      maskedAreaRatio: 0,
    });
  });

  it('counts changed pixels above the channel threshold and averages channel drift', () => {
    const before = rgb(4, 2, [0, 0, 0]);
    const after = rgb(4, 2, [0, 0, 0]);
    // Change one pixel's red channel by 255.
    after.data[0] = 255;
    const diff = frameDifference(before, after);
    expect(diff.changedPixelCount).toBe(1);
    expect(diff.changedPixelRatio).toBeCloseTo(1 / 8);
    expect(diff.meanAbsDiff).toBeCloseTo(255 / (8 * 3 * 255));
  });

  it('excludes masked pixels from every metric', () => {
    const before = rgb(10, 10, [0, 0, 0]);
    const after = rgb(10, 10, [255, 255, 255]);
    // 20 of 100 pixels (20%, the maximum cap) are masked.
    const masks = [{ id: 'band', reason: 'volatile', x: 0, y: 0, width: 10, height: 2 }];
    const diff = frameDifference(before, after, masks);
    expect(diff.excludedPixels).toBe(20);
    expect(diff.comparedPixels).toBe(80);
    expect(diff.changedPixelCount).toBe(80);
    expect(diff.changedPixelRatio).toBe(1);
    expect(diff.meanAbsDiff).toBeCloseTo(1);
    expect(diff.excludedRegions).toEqual([
      { id: 'band', reason: 'volatile', x: 0, y: 0, width: 10, height: 2 },
    ]);
    expect(diff.maskedAreaRatio).toBeCloseTo(0.2);
  });

  it('makes a change invisible when a mask covers it', () => {
    const before = rgb(10, 10, [20, 20, 20]);
    const after = rgb(10, 10, [20, 20, 20]);
    after.data[0] = 250;
    after.data[1] = 10;
    const mask = { id: 'corner', reason: 'clock', x: 0, y: 0, width: 2, height: 2 };
    expect(frameDifference(before, after, [mask]).changedPixelCount).toBe(0);
  });

  it('rejects dimension and buffer mismatches with clear errors', () => {
    expect(() => frameDifference(rgb(2, 2, [0, 0, 0]), rgb(3, 2, [0, 0, 0]))).toThrowError(
      expect.objectContaining({ code: 'pixel.dimension-mismatch' }),
    );
    const broken: RgbImage = { width: 2, height: 2, data: new Uint8Array(3) };
    expect(() => frameDifference(broken, rgb(2, 2, [0, 0, 0]))).toThrowError(
      expect.objectContaining({ code: 'pixel.invalid-buffer' }),
    );
    expect(() =>
      frameDifference(rgb(2, 2, [0, 0, 0]), rgb(2, 2, [0, 0, 0]), [], {
        changedPixelThreshold: 300,
      }),
    ).toThrowError(expect.objectContaining({ code: 'drift.invalid-threshold' }));
  });

  it('respects the channel threshold boundary', () => {
    const before = rgb(2, 1, [0, 0, 0]);
    const at = rgb(2, 1, [0, 0, 0]);
    at.data[0] = 16;
    const above = rgb(2, 1, [0, 0, 0]);
    above.data[0] = 17;
    expect(frameDifference(before, at).changedPixelCount).toBe(0);
    expect(frameDifference(before, above).changedPixelCount).toBe(1);
  });
});

describe('threshold resolution and pixel classification', () => {
  const thresholds: DriftThresholds = resolveThresholds();
  const diff = (changedPixelRatio: number) => ({
    width: 4,
    height: 2,
    totalPixels: 8,
    comparedPixels: 8,
    excludedPixels: 0,
    changedPixelCount: Math.round(changedPixelRatio * 8),
    changedPixelRatio,
    meanAbsDiff: changedPixelRatio,
    excludedRegions: [],
    maskedAreaRatio: 0,
  });

  it('resolves defaults and refuses inconsistent thresholds', () => {
    expect(thresholds).toEqual({
      cosmeticChangedPixels: 0.001,
      wrongOutcomeChangedPixels: 0.2,
      changedPixelThreshold: 16,
    });
    expect(resolveThresholds({ cosmeticChangedPixels: 0.01 }).cosmeticChangedPixels).toBe(0.01);
    expect(() => resolveThresholds({ cosmeticChangedPixels: -1 })).toThrowError(DriftError);
    expect(() =>
      resolveThresholds({ cosmeticChangedPixels: 0.3, wrongOutcomeChangedPixels: 0.2 }),
    ).toThrowError(/must not exceed/);
    expect(() => resolveThresholds({ changedPixelThreshold: 256 })).toThrowError(/at most 255/);
  });

  it('classifies pass, cosmetic and wrong outcome at the boundaries', () => {
    expect(classifyPixelDifference(diff(0)).classification).toBe('pass');
    expect(classifyPixelDifference(diff(0.001)).classification).toBe('pass');
    expect(classifyPixelDifference(diff(0.0011))).toMatchObject({
      classification: 'cosmetic-difference',
      code: DRIFT_CODES.cosmetic,
    });
    expect(classifyPixelDifference(diff(0.2)).classification).toBe('cosmetic-difference');
    expect(classifyPixelDifference(diff(0.21))).toMatchObject({
      classification: 'wrong-outcome',
      code: DRIFT_CODES.wrongOutcome,
    });
    expect(
      classifyPixelDifference(diff(0.01), { cosmeticChangedPixels: 0.02 }).classification,
    ).toBe('pass');
  });

  it('orders severity deterministically', () => {
    expect(worstClassification('pass', 'cosmetic-difference')).toBe('cosmetic-difference');
    expect(worstClassification('cosmetic-difference', 'target-loss')).toBe('target-loss');
    expect(worstClassification('target-loss', 'wrong-outcome')).toBe('wrong-outcome');
    expect(worstClassification('wrong-outcome', 'environmental-mismatch')).toBe(
      'environmental-mismatch',
    );
    expect(worstClassification('target-loss', 'target-loss')).toBe('target-loss');
    expect(classificationCode('wrong-outcome')).toBe(DRIFT_CODES.wrongOutcome);
  });
});

describe('step classification', () => {
  const frame = { width: 64, height: 36 };
  const pixel = (ratio: number) => ({
    width: 64,
    height: 36,
    totalPixels: 2_304,
    comparedPixels: 2_304,
    excludedPixels: 0,
    changedPixelCount: Math.round(ratio * 2_304),
    changedPixelRatio: ratio,
    meanAbsDiff: ratio,
    excludedRegions: [],
    maskedAreaRatio: 0,
  });

  it('classifies an unchanged step as pass with no reasons', () => {
    const result = classifyStep({
      stepId: 'step-001',
      baselineFrame: frame,
      candidateStep: aligned(),
      candidateFrame: frame,
      pixel: pixel(0),
    });
    expect(result).toEqual({ classification: 'pass', code: 'drift.pass', reasons: [] });
  });

  it('classifies a missing candidate step as target loss with alignment code', () => {
    const result = classifyStep({
      stepId: 'step-001',
      baselineFrame: frame,
      candidateStep: null,
      candidateFrame: null,
      pixel: null,
    });
    expect(result.classification).toBe('target-loss');
    expect(result.reasons.map((reason) => reason.code)).toContain(DRIFT_CODES.stepMissing);
  });

  it('classifies a candidate step without a settled frame as target loss', () => {
    const noFrame = { ...aligned(), frame: null, frameSource: 'none' as const };
    const result = classifyStep({
      stepId: 'step-001',
      baselineFrame: frame,
      candidateStep: noFrame,
      candidateFrame: null,
      pixel: null,
    });
    expect(result.classification).toBe('target-loss');
    expect(result.reasons.map((reason) => reason.code)).toContain(DRIFT_CODES.frameMissing);
  });

  it('uses observed outcomes: target loss, wrong outcome, expected/actual mismatch', () => {
    const target = classifyStep({
      stepId: 'step-001',
      baselineFrame: frame,
      candidateStep: aligned(),
      candidateFrame: frame,
      pixel: pixel(0),
      outcome: {
        stepId: 'step-001',
        status: 'failed',
        code: 'target-loss',
        reason: 'button not found',
      },
    });
    expect(target.classification).toBe('target-loss');
    expect(target.reasons[0]?.message).toBe('button not found');

    const missing = classifyStep({
      stepId: 'step-001',
      baselineFrame: frame,
      candidateStep: aligned(),
      candidateFrame: frame,
      pixel: pixel(0),
      outcome: { stepId: 'step-001', status: 'missing' },
    });
    expect(missing.classification).toBe('target-loss');

    const skipped = classifyStep({
      stepId: 'step-001',
      baselineFrame: frame,
      candidateStep: aligned(),
      candidateFrame: frame,
      pixel: pixel(0),
      outcome: { stepId: 'step-001', status: 'skipped' },
    });
    expect(skipped.classification).toBe('target-loss');

    const failed = classifyStep({
      stepId: 'step-001',
      baselineFrame: frame,
      candidateStep: aligned(),
      candidateFrame: frame,
      pixel: pixel(0),
      outcome: {
        stepId: 'step-001',
        status: 'failed',
        expected: '42',
        actual: '0',
        reason: 'result counter did not update',
      },
    });
    expect(failed.classification).toBe('wrong-outcome');

    const mismatch = classifyStep({
      stepId: 'step-001',
      baselineFrame: frame,
      candidateStep: aligned(),
      candidateFrame: frame,
      pixel: pixel(0),
      outcome: { stepId: 'step-001', status: 'passed', expected: '42', actual: '0' },
    });
    expect(mismatch.classification).toBe('wrong-outcome');
    expect(mismatch.reasons[0]?.message).toMatch(/instead of/);

    const agreed = classifyStep({
      stepId: 'step-001',
      baselineFrame: frame,
      candidateStep: aligned(),
      candidateFrame: frame,
      pixel: pixel(0),
      outcome: { stepId: 'step-001', status: 'passed', expected: '42', actual: '42' },
    });
    expect(agreed.classification).toBe('pass');
  });

  it('keeps the more severe finding when outcome and pixels disagree', () => {
    const result = classifyStep({
      stepId: 'step-001',
      baselineFrame: frame,
      candidateStep: aligned(),
      candidateFrame: frame,
      pixel: pixel(0.01),
      outcome: { stepId: 'step-001', status: 'failed', code: 'target-loss' },
    });
    expect(result.classification).toBe('target-loss');
    expect(result.reasons.map((reason) => reason.code)).toEqual(
      expect.arrayContaining([DRIFT_CODES.targetLoss, DRIFT_CODES.cosmetic]),
    );
  });

  it('classifies baseline frame absence and frame size changes as environmental mismatch', () => {
    const noBaseline = classifyStep({
      stepId: 'step-001',
      baselineFrame: null,
      candidateStep: aligned(),
      candidateFrame: frame,
      pixel: null,
    });
    expect(noBaseline.classification).toBe('environmental-mismatch');
    expect(noBaseline.reasons[0]?.code).toBe(DRIFT_CODES.baselineFrameMissing);

    const resized = classifyStep({
      stepId: 'step-001',
      baselineFrame: frame,
      candidateStep: aligned(),
      candidateFrame: { width: 32, height: 18 },
      pixel: null,
    });
    expect(resized.classification).toBe('environmental-mismatch');
    expect(resized.reasons[0]?.message).toMatch(/Frame size changed/);
  });

  it('classifies cosmetic and wrong-outcome pixel changes with thresholds', () => {
    const cosmetic = classifyStep({
      stepId: 'step-001',
      baselineFrame: frame,
      candidateStep: aligned(),
      candidateFrame: frame,
      pixel: pixel(0.01),
    });
    expect(cosmetic.classification).toBe('cosmetic-difference');
    const wrong = classifyStep({
      stepId: 'step-001',
      baselineFrame: frame,
      candidateStep: aligned(),
      candidateFrame: frame,
      pixel: pixel(0.5),
    });
    expect(wrong.classification).toBe('wrong-outcome');
    const tuned = classifyStep({
      stepId: 'step-001',
      baselineFrame: frame,
      candidateStep: aligned(),
      candidateFrame: frame,
      pixel: pixel(0.01),
      thresholds: { cosmeticChangedPixels: 0.05 },
    });
    expect(tuned.classification).toBe('pass');
  });

  it('aggregates overall classification', () => {
    expect(
      overallClassification({
        environmentMismatch: false,
        steps: [{ classification: 'pass' }, { classification: 'cosmetic-difference' }],
      }),
    ).toEqual({ classification: 'cosmetic-difference', code: 'drift.cosmetic-difference' });
    expect(
      overallClassification({
        environmentMismatch: false,
        steps: [{ classification: 'target-loss' }, { classification: 'wrong-outcome' }],
      }).classification,
    ).toBe('wrong-outcome');
    expect(
      overallClassification({
        environmentMismatch: true,
        steps: [{ classification: 'wrong-outcome' }],
      }).classification,
    ).toBe('environmental-mismatch');
    expect(overallClassification({ environmentMismatch: false, steps: [] })).toEqual({
      classification: 'pass',
      code: 'drift.pass',
    });
  });

  it('reads frame sizes only when valid', () => {
    expect(capturedFrameSize(null)).toBeNull();
    expect(capturedFrameSize({ file: 'a.png', tMs: 0, width: 0, height: 10 })).toBeNull();
    expect(capturedFrameSize({ file: 'a.png', tMs: 0, width: 64, height: 36 })).toEqual({
      width: 64,
      height: 36,
    });
  });
});
