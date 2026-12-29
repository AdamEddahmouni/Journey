/**
 * Pixel comparison with reviewed masks, and deterministic classification.
 *
 * Both layers are pure: pixels and metadata go in, a summary and stable codes
 * come out. Nothing here reads or writes files.
 */

import type { CapturedFrame } from '../capture/index.js';
import type {
  AlignedStep,
  DriftClassification,
  DriftCode,
  DriftMask,
  DriftReason,
  DriftStepOutcome,
  DriftThresholds,
  MaskRect,
  PixelDifference,
  RgbImage,
  ValidatedMasks,
} from './types.js';
import {
  classificationCode,
  classificationRank,
  DEFAULT_DRIFT_THRESHOLDS,
  DRIFT_CODES,
  DriftError,
  MAX_FRAME_EDGE,
  MAX_MASKED_AREA_RATIO,
  resolveThresholds,
  worstClassification,
} from './types.js';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Validate reviewed masks against a frame size and compute the exact union
 * area they hide. Invalid or over-cap masks are refused instead of silently
 * ignored: a mask that does not apply must never make a comparison pass.
 */
export function validateMasks(
  masks: readonly DriftMask[],
  frame: { width: number; height: number },
  options: { maxMaskedAreaRatio?: number | undefined } = {},
): ValidatedMasks {
  const { width, height } = frame;
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width <= 0 ||
    height <= 0 ||
    width > MAX_FRAME_EDGE ||
    height > MAX_FRAME_EDGE
  ) {
    throw new DriftError(
      'mask.frame-too-large',
      `Frame size ${width}x${height} is not valid for comparison (1..${MAX_FRAME_EDGE}).`,
    );
  }
  const maxRatio = options.maxMaskedAreaRatio ?? MAX_MASKED_AREA_RATIO;
  if (!Number.isFinite(maxRatio) || maxRatio <= 0 || maxRatio > MAX_MASKED_AREA_RATIO) {
    throw new DriftError(
      'mask.invalid-cap',
      `maxMaskedAreaRatio must be between 0 and ${MAX_MASKED_AREA_RATIO}.`,
    );
  }

  const seen = new Set<string>();
  const resolved: MaskRect[] = [];
  const covered = new Uint8Array(width * height);

  for (const mask of masks) {
    if (!isRecord(mask)) throw new DriftError('mask.invalid', 'Every mask must be an object.');
    const id = typeof mask.id === 'string' ? mask.id.trim() : '';
    if (id === '') throw new DriftError('mask.empty-id', 'Every mask needs a non-empty id.');
    if (seen.has(id)) {
      throw new DriftError('mask.duplicate-id', `Mask id "${id}" is used more than once.`);
    }
    seen.add(id);
    const reason = typeof mask.reason === 'string' ? mask.reason.trim() : '';
    if (reason === '') {
      throw new DriftError('mask.missing-reason', `Mask "${id}" needs a reason.`);
    }
    const unit = mask.unit ?? 'px';
    if (unit !== 'px' && unit !== 'ratio') {
      throw new DriftError('mask.invalid-rect', `Mask "${id}" has unknown unit "${String(unit)}".`);
    }
    const values = [mask.x, mask.y, mask.width, mask.height];
    if (values.some((value) => typeof value !== 'number' || !Number.isFinite(value))) {
      throw new DriftError('mask.invalid-rect', `Mask "${id}" needs finite numeric coordinates.`);
    }
    if (mask.width <= 0 || mask.height <= 0) {
      throw new DriftError('mask.invalid-rect', `Mask "${id}" must have a positive size.`);
    }
    let x: number;
    let y: number;
    let w: number;
    let h: number;
    if (unit === 'ratio') {
      if (
        mask.x < 0 ||
        mask.y < 0 ||
        mask.x + mask.width > 1 + 1e-9 ||
        mask.y + mask.height > 1 + 1e-9
      ) {
        throw new DriftError(
          'mask.out-of-bounds',
          `Mask "${id}" is outside the unit frame (0..1).`,
        );
      }
      // Epsilon-aware rounding: 0.1 + 0.2 is 0.30000000000000004 in binary
      // floating point, and must still resolve to the pixel a reviewer meant.
      const floorEdge = (value: number): number => Math.floor(value + 1e-9);
      const ceilEdge = (value: number): number => Math.ceil(value - 1e-9);
      x = floorEdge(mask.x * width);
      y = floorEdge(mask.y * height);
      w = ceilEdge((mask.x + mask.width) * width) - x;
      h = ceilEdge((mask.y + mask.height) * height) - y;
    } else {
      if (
        mask.x < 0 ||
        mask.y < 0 ||
        mask.x + mask.width > width ||
        mask.y + mask.height > height
      ) {
        throw new DriftError(
          'mask.out-of-bounds',
          `Mask "${id}" is outside the ${width}x${height} frame.`,
        );
      }
      x = Math.floor(mask.x);
      y = Math.floor(mask.y);
      w = Math.ceil(mask.x + mask.width) - x;
      h = Math.ceil(mask.y + mask.height) - y;
    }
    x = Math.max(0, Math.min(width - 1, x));
    y = Math.max(0, Math.min(height - 1, y));
    w = Math.max(1, Math.min(width - x, w));
    h = Math.max(1, Math.min(height - y, h));
    for (let row = y; row < y + h; row += 1) {
      covered.fill(1, row * width + x, row * width + x + w);
    }
    resolved.push({ id, reason, x, y, width: w, height: h });
  }

  let masked = 0;
  for (let index = 0; index < covered.length; index += 1) {
    if (covered[index] === 1) masked += 1;
  }
  const maskedAreaRatio = masked / (width * height);
  if (maskedAreaRatio > maxRatio + 1e-9) {
    throw new DriftError(
      DRIFT_CODES.maskAreaExceeded,
      `Reviewed masks hide ${(maskedAreaRatio * 100).toFixed(2)}% of the frame, above the ${(maxRatio * 100).toFixed(2)}% cap.`,
    );
  }
  return { masks: resolved, maskedAreaRatio };
}

/**
 * Compare two RGB frames pixel by pixel. Masked pixels are excluded from
 * every metric and listed in `excludedRegions`.
 */
export function frameDifference(
  before: RgbImage,
  after: RgbImage,
  masks: readonly DriftMask[] = [],
  options: {
    changedPixelThreshold?: number | undefined;
    maxMaskedAreaRatio?: number | undefined;
  } = {},
): PixelDifference {
  if (before.width !== after.width || before.height !== after.height) {
    throw new DriftError(
      'pixel.dimension-mismatch',
      `Frame dimensions differ: baseline ${before.width}x${before.height}, candidate ${after.width}x${after.height}.`,
    );
  }
  const { width, height } = before;
  const expected = width * height * 3;
  if (before.data.length !== expected || after.data.length !== expected) {
    throw new DriftError(
      'pixel.invalid-buffer',
      `Expected ${expected} RGB bytes for a ${width}x${height} frame, got ${before.data.length} and ${after.data.length}.`,
    );
  }
  const validated = validateMasks(
    masks,
    { width, height },
    options.maxMaskedAreaRatio === undefined
      ? {}
      : { maxMaskedAreaRatio: options.maxMaskedAreaRatio },
  );
  const threshold = options.changedPixelThreshold ?? DEFAULT_DRIFT_THRESHOLDS.changedPixelThreshold;
  if (!Number.isFinite(threshold) || threshold < 0 || threshold > 255) {
    throw new DriftError('drift.invalid-threshold', 'changedPixelThreshold must be 0..255.');
  }

  const covered = new Uint8Array(width * height);
  for (const mask of validated.masks) {
    for (let row = mask.y; row < mask.y + mask.height; row += 1) {
      covered.fill(1, row * width + mask.x, row * width + mask.x + mask.width);
    }
  }

  const totalPixels = width * height;
  let comparedPixels = 0;
  let excludedPixels = 0;
  let changedPixelCount = 0;
  let totalDifference = 0;
  const beforeData = before.data;
  const afterData = after.data;
  for (let pixel = 0; pixel < totalPixels; pixel += 1) {
    if (covered[pixel] === 1) {
      excludedPixels += 1;
      continue;
    }
    comparedPixels += 1;
    const offset = pixel * 3;
    const red = Math.abs(beforeData[offset]! - afterData[offset]!);
    const green = Math.abs(beforeData[offset + 1]! - afterData[offset + 1]!);
    const blue = Math.abs(beforeData[offset + 2]! - afterData[offset + 2]!);
    totalDifference += red + green + blue;
    if (red > threshold || green > threshold || blue > threshold) changedPixelCount += 1;
  }

  return {
    width,
    height,
    totalPixels,
    comparedPixels,
    excludedPixels,
    changedPixelCount,
    changedPixelRatio: comparedPixels === 0 ? 0 : changedPixelCount / comparedPixels,
    meanAbsDiff: comparedPixels === 0 ? 0 : totalDifference / (comparedPixels * 3 * 255),
    excludedRegions: validated.masks,
    maskedAreaRatio: validated.maskedAreaRatio,
  };
}

/** Classify a pixel difference from the configured thresholds. */
export function classifyPixelDifference(
  diff: PixelDifference,
  thresholds?: Partial<DriftThresholds>,
): { classification: DriftClassification; code: DriftCode; reason: DriftReason | null } {
  const resolved = resolveThresholds(thresholds);
  const percent = (value: number): string => `${(value * 100).toFixed(3)}%`;
  if (diff.changedPixelRatio > resolved.wrongOutcomeChangedPixels) {
    return {
      classification: 'wrong-outcome',
      code: DRIFT_CODES.wrongOutcome,
      reason: {
        code: DRIFT_CODES.wrongOutcome,
        message: `${percent(diff.changedPixelRatio)} of compared pixels changed (above the ${percent(resolved.wrongOutcomeChangedPixels)} wrong-outcome threshold).`,
        details: {
          changedPixelRatio: diff.changedPixelRatio,
          threshold: resolved.wrongOutcomeChangedPixels,
        },
      },
    };
  }
  if (diff.changedPixelRatio > resolved.cosmeticChangedPixels) {
    return {
      classification: 'cosmetic-difference',
      code: DRIFT_CODES.cosmetic,
      reason: {
        code: DRIFT_CODES.cosmetic,
        message: `${percent(diff.changedPixelRatio)} of compared pixels changed (above the ${percent(resolved.cosmeticChangedPixels)} cosmetic threshold).`,
        details: {
          changedPixelRatio: diff.changedPixelRatio,
          threshold: resolved.cosmeticChangedPixels,
        },
      },
    };
  }
  return { classification: 'pass', code: DRIFT_CODES.pass, reason: null };
}

export interface ClassifyStepInput {
  stepId: string;
  baselineFrame: { width: number; height: number } | null;
  candidateStep: AlignedStep | null;
  candidateFrame: { width: number; height: number } | null;
  pixel: PixelDifference | null;
  outcome?: DriftStepOutcome | null | undefined;
  thresholds?: Partial<DriftThresholds> | undefined;
}

/**
 * Classify one aligned step. Findings combine; the most severe wins with a
 * fixed order (environmental > wrong outcome > target loss > cosmetic > pass).
 */
export function classifyStep(input: ClassifyStepInput): {
  classification: DriftClassification;
  code: DriftCode;
  reasons: DriftReason[];
} {
  const reasons: DriftReason[] = [];
  let classification: DriftClassification = 'pass';

  // Candidate step absent: the project or run no longer reaches it.
  if (input.candidateStep === null) {
    reasons.push({
      code: DRIFT_CODES.stepMissing,
      message: `Step "${input.stepId}" is missing from the candidate run.`,
    });
    classification = worstClassification(classification, 'target-loss');
  } else if (input.candidateFrame === null) {
    reasons.push({
      code: DRIFT_CODES.frameMissing,
      message: `Step "${input.stepId}" has no settled frame in the candidate run.`,
    });
    classification = worstClassification(classification, 'target-loss');
  }

  // Explicit observed outcome from the run (assertion result, failed step).
  const outcome = input.outcome ?? input.candidateStep?.outcome ?? null;
  if (outcome) {
    if (
      outcome.status === 'failed' ||
      outcome.status === 'missing' ||
      outcome.status === 'skipped'
    ) {
      const targetLoss =
        outcome.code === 'target-loss' ||
        outcome.status === 'missing' ||
        outcome.status === 'skipped';
      const expectedActual =
        outcome.expected !== undefined && outcome.actual !== undefined
          ? ` Expected "${outcome.expected}", got "${outcome.actual}".`
          : '';
      reasons.push({
        code: targetLoss ? DRIFT_CODES.targetLoss : DRIFT_CODES.wrongOutcome,
        message:
          outcome.reason ??
          `Step "${input.stepId}" ${outcome.status === 'failed' ? 'failed' : outcome.status}.${expectedActual}`,
        details: {
          status: outcome.status,
          ...(outcome.expected === undefined ? {} : { expected: outcome.expected }),
          ...(outcome.actual === undefined ? {} : { actual: outcome.actual }),
        },
      });
      classification = worstClassification(
        classification,
        targetLoss ? 'target-loss' : 'wrong-outcome',
      );
    } else if (
      outcome.status === 'passed' &&
      outcome.expected !== undefined &&
      outcome.actual !== undefined &&
      outcome.expected !== outcome.actual
    ) {
      reasons.push({
        code: DRIFT_CODES.wrongOutcome,
        message: `Step "${input.stepId}" observed "${outcome.actual}" instead of "${outcome.expected}".`,
        details: { expected: outcome.expected, actual: outcome.actual },
      });
      classification = worstClassification(classification, 'wrong-outcome');
    }
  }

  // Baseline integrity: a baseline without its own frame cannot be compared.
  if (input.baselineFrame === null) {
    reasons.push({
      code: DRIFT_CODES.baselineFrameMissing,
      message: `The baseline has no frame for step "${input.stepId}".`,
    });
    classification = worstClassification(classification, 'environmental-mismatch');
  } else if (input.candidateFrame !== null) {
    if (
      input.baselineFrame.width !== input.candidateFrame.width ||
      input.baselineFrame.height !== input.candidateFrame.height
    ) {
      reasons.push({
        code: DRIFT_CODES.environmentalMismatch,
        message: `Frame size changed from ${input.baselineFrame.width}x${input.baselineFrame.height} to ${input.candidateFrame.width}x${input.candidateFrame.height} for step "${input.stepId}".`,
        details: {
          baseline: input.baselineFrame,
          candidate: input.candidateFrame,
        },
      });
      classification = worstClassification(classification, 'environmental-mismatch');
    } else if (input.pixel !== null) {
      const pixelResult = classifyPixelDifference(input.pixel, input.thresholds);
      if (pixelResult.classification !== 'pass') {
        if (pixelResult.reason) reasons.push(pixelResult.reason);
        classification = worstClassification(classification, pixelResult.classification);
      }
    }
  }

  // Guarantee that a non-pass classification always carries a reason.
  if (classification !== 'pass' && reasons.length === 0) {
    reasons.push({
      code: classificationCode(classification),
      message: `Step "${input.stepId}" was classified as ${classification}.`,
    });
  }
  return { classification, code: classificationCode(classification), reasons };
}

/** Combine per-step classifications into the run's overall classification. */
export function overallClassification(input: {
  environmentMismatch: boolean;
  steps: readonly { classification: DriftClassification }[];
}): { classification: DriftClassification; code: DriftCode } {
  let classification: DriftClassification = input.environmentMismatch
    ? 'environmental-mismatch'
    : 'pass';
  for (const step of input.steps) {
    classification = worstClassification(classification, step.classification);
  }
  return { classification, code: classificationCode(classification) };
}

export function isRgbImage(value: unknown): value is RgbImage {
  return (
    isRecord(value) &&
    Number.isInteger(value['width']) &&
    Number.isInteger(value['height']) &&
    value['data'] instanceof Uint8Array
  );
}

export function sameClassification(a: DriftClassification, b: DriftClassification): boolean {
  return classificationRank(a) === classificationRank(b);
}

/** Frame dimensions from a captured frame record, or null when unknown. */
export function capturedFrameSize(
  frame: CapturedFrame | null,
): { width: number; height: number } | null {
  if (!frame) return null;
  if (
    !Number.isInteger(frame.width) ||
    !Number.isInteger(frame.height) ||
    frame.width <= 0 ||
    frame.height <= 0
  ) {
    return null;
  }
  return { width: frame.width, height: frame.height };
}
