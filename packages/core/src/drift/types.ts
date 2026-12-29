/**
 * Demo drift - shared types, stable codes and limits.
 *
 * Drift compares a new Journey run against a reviewed baseline by semantic
 * step and settled state. Every failure has a stable JSON code so CI, reports
 * and tooling can classify a regression without parsing prose.
 */

import type { CapturedFrame } from '../capture/index.js';
import type { Timeline, TimelineEvent } from '../timeline.js';

export const DRIFT_SCHEMA_VERSION = 1 as const;
export const DRIFT_BASELINE_KIND = 'journey.drift.baseline' as const;
export const DRIFT_COMPARISON_KIND = 'journey.drift.comparison' as const;
export const DRIFT_REVIEWS_KIND = 'journey.drift.reviews' as const;

/** Largest share of a frame a set of reviewed masks may hide. */
export const MAX_MASKED_AREA_RATIO = 0.2;

/** Largest frame edge accepted for pixel comparison (memory bound). */
export const MAX_FRAME_EDGE = 16_384;

/** Stable classification names. These strings are part of the JSON contract. */
export const DRIFT_CLASSIFICATIONS = [
  'pass',
  'cosmetic-difference',
  'target-loss',
  'wrong-outcome',
  'environmental-mismatch',
] as const;
export type DriftClassification = (typeof DRIFT_CLASSIFICATIONS)[number];

/** Stable machine-readable codes for every outcome and alignment event. */
export const DRIFT_CODES = {
  pass: 'drift.pass',
  cosmetic: 'drift.cosmetic-difference',
  targetLoss: 'drift.target-loss',
  wrongOutcome: 'drift.wrong-outcome',
  environmentalMismatch: 'drift.environmental-mismatch',
  stepMissing: 'alignment.step-missing',
  stepAdded: 'alignment.step-added',
  frameMissing: 'alignment.frame-missing',
  baselineFrameMissing: 'alignment.baseline-frame-missing',
  maskAreaExceeded: 'mask.area-exceeded',
} as const;
export type DriftCode = (typeof DRIFT_CODES)[keyof typeof DRIFT_CODES];

/** Severity order used when a step or run has several findings. */
const CLASSIFICATION_RANK: Record<DriftClassification, number> = {
  pass: 0,
  'cosmetic-difference': 1,
  'target-loss': 2,
  'wrong-outcome': 3,
  'environmental-mismatch': 4,
};

export function classificationRank(classification: DriftClassification): number {
  return CLASSIFICATION_RANK[classification];
}

export function classificationCode(classification: DriftClassification): DriftCode {
  switch (classification) {
    case 'pass':
      return DRIFT_CODES.pass;
    case 'cosmetic-difference':
      return DRIFT_CODES.cosmetic;
    case 'target-loss':
      return DRIFT_CODES.targetLoss;
    case 'wrong-outcome':
      return DRIFT_CODES.wrongOutcome;
    case 'environmental-mismatch':
      return DRIFT_CODES.environmentalMismatch;
  }
}

/** Pick the more severe of two classifications with deterministic ties. */
export function worstClassification(
  a: DriftClassification,
  b: DriftClassification,
): DriftClassification {
  return CLASSIFICATION_RANK[a] >= CLASSIFICATION_RANK[b] ? a : b;
}

/**
 * Pixel thresholds, expressed as the share of compared (unmasked) pixels that
 * differ by more than the channel threshold. Above `cosmeticChangedPixels`
 * the frame changed visibly; above `wrongOutcomeChangedPixels` the result is
 * treated as the wrong outcome, not a cosmetic shift.
 */
export interface DriftThresholds {
  cosmeticChangedPixels: number;
  wrongOutcomeChangedPixels: number;
  /** Per-channel difference above which a pixel counts as changed. */
  changedPixelThreshold: number;
}

export const DEFAULT_DRIFT_THRESHOLDS: DriftThresholds = {
  cosmeticChangedPixels: 0.001,
  wrongOutcomeChangedPixels: 0.2,
  changedPixelThreshold: 16,
};

export function resolveThresholds(partial?: Partial<DriftThresholds>): DriftThresholds {
  const resolved: DriftThresholds = { ...DEFAULT_DRIFT_THRESHOLDS, ...partial };
  for (const [name, value] of Object.entries(resolved)) {
    if (!Number.isFinite(value) || value < 0) {
      throw new DriftError(
        'drift.invalid-threshold',
        `Threshold ${name} must be a non-negative finite number.`,
      );
    }
  }
  if (resolved.cosmeticChangedPixels > resolved.wrongOutcomeChangedPixels) {
    throw new DriftError(
      'drift.invalid-threshold',
      'cosmeticChangedPixels must not exceed wrongOutcomeChangedPixels.',
    );
  }
  if (resolved.changedPixelThreshold > 255) {
    throw new DriftError('drift.invalid-threshold', 'changedPixelThreshold must be at most 255.');
  }
  return resolved;
}

/** A structured error with a stable code. */
export class DriftError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'DriftError';
    this.code = code;
  }
}

/** Input metadata recorded with a baseline and checked before comparison. */
export interface DriftMetadataInput {
  /** Application revision or commit the run demonstrated (informational). */
  appRevision?: string | null | undefined;
  /** Fonts installed/used for the run; null means not recorded. */
  fonts?: readonly string[] | string | null | undefined;
  /** Browser/engine identity, e.g. "chromium 161". Null means not recorded. */
  engine?: string | null | undefined;
  /** Seed for synthetic fixture data; a difference is an environment mismatch. */
  fixtureSeed?: string | null | undefined;
}

/** The environment a baseline was recorded in. */
export interface DriftEnvironment {
  viewport: { width: number; height: number };
  fonts: string[] | null;
  engine: string | null;
  fps: number | null;
  timing: { fps: number | null; capturedFrames: number; endedAtMs: number | null };
  appRevision: string | null;
  fixtureSeed: string | null;
  projectDigest: string;
  presentation: { width: number; height: number; fps: number; theme: string } | null;
}

export interface EnvironmentMismatch {
  field: string;
  baseline: unknown;
  candidate: unknown;
  message: string;
}

/**
 * A reviewed mask hides a volatile region (a clock, a live counter, an avatar)
 * from pixel comparison. Coordinates are pixels unless `unit` is `ratio`
 * (0..1 fractions of the frame width and height).
 */
export interface DriftMask {
  id: string;
  reason: string;
  x: number;
  y: number;
  width: number;
  height: number;
  unit?: 'px' | 'ratio' | undefined;
}

export interface MaskRect {
  id: string;
  reason: string;
  /** Resolved pixel rectangle, clamped to the frame. */
  x: number;
  y: number;
  width: number;
  height: number;
}

/** What a stabilized, aligned step means for comparison. */
export type DriftStepOutcomeStatus = 'passed' | 'failed' | 'missing' | 'skipped';

export interface DriftStepOutcome {
  stepId: string;
  status: DriftStepOutcomeStatus;
  /** Optional explicit classification hint for a failed step. */
  code?: 'target-loss' | 'wrong-outcome' | undefined;
  reason?: string | undefined;
  expected?: string | undefined;
  actual?: string | undefined;
}

export interface DriftReason {
  code: string;
  message: string;
  details?: Record<string, unknown> | undefined;
}

export interface DriftProjectStep {
  id: string;
  action: string;
  [key: string]: unknown;
}

export interface DriftProject {
  schemaVersion?: number | undefined;
  kind?: string | undefined;
  name?: string | undefined;
  target?: { url?: string | undefined } | undefined;
  presentation?:
    | {
        width?: number | undefined;
        height?: number | undefined;
        fps?: number | undefined;
        theme?: string | undefined;
        [key: string]: unknown;
      }
    | undefined;
  steps: DriftProjectStep[];
}

export interface DriftTimelineInput {
  viewport?: { width: number; height: number } | undefined;
  endedAtMs: number;
  events: readonly TimelineEvent[];
}

export type DriftTimeline = Timeline & DriftTimelineInput;

export interface AlignedStep {
  stepId: string;
  index: number;
  action: string;
  label: string;
  /** When the step's own timeline event started, or null when it has none. */
  startMs: number | null;
  /** Run-clock time of the settled state selected for this step. */
  settledAtMs: number | null;
  frame: CapturedFrame | null;
  frameSource: 'tagged' | 'timeline' | 'none';
  outcome: DriftStepOutcome | null;
}

export interface AlignmentResult {
  steps: AlignedStep[];
  /** Project steps that have no settled frame in the run. */
  frameMissingStepIds: string[];
  /** Outcomes that name a step the project does not contain. */
  orphanOutcomeStepIds: string[];
}

/** A baseline step snapshot. Frame files are relative to the baseline dir. */
export interface BaselineStep {
  stepId: string;
  index: number;
  action: string;
  label: string;
  startMs: number | null;
  settledAtMs: number | null;
  frameFile: string | null;
  frameSource: 'tagged' | 'timeline' | 'none';
  sha256: string | null;
  width: number | null;
  height: number | null;
}

export interface DriftBaseline {
  schemaVersion: typeof DRIFT_SCHEMA_VERSION;
  kind: typeof DRIFT_BASELINE_KIND;
  createdAt: string;
  sourceRunId: string | null;
  metadata: DriftEnvironment;
  masks: DriftMask[];
  /** Share of the frame hidden by the baseline's masks, 0 when there are none. */
  maskedAreaRatio: number;
  steps: BaselineStep[];
  digest: string;
}

export interface BaselineReviewRecord {
  action: 'accept' | 'rollback';
  reviewedAt: string;
  reviewer: string;
  note: string | null;
  previousDigest: string | null;
  newDigest: string | null;
  comparison: {
    classification: DriftClassification;
    code: DriftCode;
    changedStepIds: string[];
    missingStepIds: string[];
    addedStepIds: string[];
    summary: DriftSummary;
  } | null;
}

export interface BaselineReviewLog {
  schemaVersion: 1;
  kind: typeof DRIFT_REVIEWS_KIND;
  reviews: BaselineReviewRecord[];
}

export interface RgbImage {
  width: number;
  height: number;
  /** Tightly packed RGB, three bytes per pixel, row-major. */
  data: Uint8Array;
}

export interface ValidatedMasks {
  masks: MaskRect[];
  maskedAreaRatio: number;
}

export interface PixelDifference {
  width: number;
  height: number;
  totalPixels: number;
  comparedPixels: number;
  excludedPixels: number;
  changedPixelCount: number;
  /** changedPixelCount / comparedPixels; 0 when nothing was compared. */
  changedPixelRatio: number;
  /** Mean absolute channel difference over compared pixels, normalized to 0..1. */
  meanAbsDiff: number;
  excludedRegions: MaskRect[];
  maskedAreaRatio: number;
}

export interface StepFrameReference {
  frameFile: string | null;
  sha256: string | null;
  width: number | null;
  height: number | null;
}

export interface StepDifference {
  stepId: string;
  index: number;
  action: string;
  label: string;
  classification: DriftClassification;
  code: DriftCode;
  reasons: DriftReason[];
  outcome: DriftStepOutcome | null;
  pixel: PixelDifference | null;
  before: StepFrameReference;
  after: StepFrameReference;
}

export interface DriftSummary {
  stepsCompared: number;
  passed: number;
  cosmetic: number;
  targetLoss: number;
  wrongOutcome: number;
  environmental: number;
  missingSteps: number;
  addedSteps: number;
}

export interface DriftComparison {
  schemaVersion: typeof DRIFT_SCHEMA_VERSION;
  kind: typeof DRIFT_COMPARISON_KIND;
  generatedAt: string;
  ok: boolean;
  classification: DriftClassification;
  code: DriftCode;
  baselineDigest: string;
  projectChanged: boolean;
  environment: {
    baseline: DriftEnvironment;
    candidate: DriftEnvironment;
    mismatches: EnvironmentMismatch[];
  };
  alignment: {
    matchedStepIds: string[];
    missingStepIds: string[];
    addedStepIds: string[];
    frameMissingStepIds: string[];
    missingSteps: Array<{ stepId: string; index: number; action: string; label: string }>;
    addedSteps: Array<{ stepId: string; index: number; action: string; label: string }>;
  };
  differences: StepDifference[];
  masks: DriftMask[];
  maskedAreaRatio: number;
  thresholds: DriftThresholds;
  rerunCommand: string;
  summary: DriftSummary;
}

export interface DriftComparisonOptions {
  metadata?: DriftMetadataInput | undefined;
  /** Additional reviewed masks for this comparison. */
  masks?: readonly DriftMask[] | undefined;
  outcomes?: readonly DriftStepOutcome[] | undefined;
  thresholds?: Partial<DriftThresholds> | undefined;
  maxMaskedAreaRatio?: number | undefined;
  rerunCommand?: string | undefined;
  now?: Date | undefined;
}

export interface CreateBaselineOptions {
  outDir: string;
  metadata?: DriftMetadataInput | undefined;
  masks?: readonly DriftMask[] | undefined;
  maxMaskedAreaRatio?: number | undefined;
  now?: Date | undefined;
}

export interface AcceptBaselineOptions extends DriftComparisonOptions {
  reviewer: string;
  note?: string | undefined;
}

export interface RollbackBaselineOptions {
  reviewer?: string | undefined;
  note?: string | undefined;
  now?: Date | undefined;
}
