/**
 * Demo drift - shared types, stable codes and limits.
 *
 * Drift compares a new Journey run against a reviewed baseline by semantic
 * step and settled state. Every failure has a stable JSON code so CI, reports
 * and tooling can classify a regression without parsing prose.
 */

import type { ElementTarget } from '@journey/protocol';
import type { CapturedFrame } from '../capture/index.js';
import type { Timeline, TimelineEvent } from '../timeline.js';

export const DRIFT_SCHEMA_VERSION = 1 as const;
export const DRIFT_BASELINE_KIND = 'journey.drift.baseline' as const;
export const DRIFT_COMPARISON_KIND = 'journey.drift.comparison' as const;
export const DRIFT_REVIEWS_KIND = 'journey.drift.reviews' as const;
export const DRIFT_REPAIR_PROPOSAL_KIND = 'journey.drift.repair-proposal' as const;
export const DRIFT_REPAIR_HISTORY_KIND = 'journey.drift.repairs' as const;
export const DRIFT_REPAIR_SNAPSHOT_KIND = 'journey.drift.repair-snapshot' as const;
export const DRIFT_REPAIR_CANDIDATES_KIND = 'journey.drift.repair-candidates' as const;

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
  stepRenamed: 'alignment.step-renamed',
  targetChanged: 'alignment.target-changed',
  goalOutcomeChanged: 'outcome.changed',
  repairProposed: 'repair.proposed',
  repairApplied: 'repair.applied',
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

/** Recording options persisted with a run and compared as environment. */
export interface DriftRecordingConfig {
  theme: string | null;
  pace: string | null;
  headed: boolean | null;
  skipExport: boolean | null;
}

/** Capture metadata persisted with a run and compared as environment. */
export interface DriftCaptureMetadata {
  width: number | null;
  height: number | null;
  deviceScaleFactor: number | null;
  fps: number | null;
  format: string | null;
  quality: string | null;
}

/** Input metadata recorded with a baseline and checked before comparison. */
export interface DriftMetadataInput {
  /** Application revision or commit the run demonstrated (informational). */
  appRevision?: string | null | undefined;
  /** Fonts installed/used for the run; null means not recorded. */
  fonts?: readonly string[] | string | null | undefined;
  /** Browser/engine identity, e.g. "chromium 161". Null means not recorded. */
  engine?: string | null | undefined;
  /** Exact browser version reported by the engine, when available. */
  browserVersion?: string | null | undefined;
  /** Device scale factor used for browser capture. */
  deviceScaleFactor?: number | null | undefined;
  /** Application viewport used for capture. */
  viewport?: { width: number; height: number } | null | undefined;
  /** Seed for synthetic fixture data; a difference is an environment mismatch. */
  fixtureSeed?: string | null | undefined;
  /** Safe recording options (theme, pace, headed, export preference). */
  recording?: Partial<DriftRecordingConfig> | null | undefined;
  /** Capture output metadata. */
  capture?: Partial<DriftCaptureMetadata> | null | undefined;
}

/** The environment a baseline was recorded in. */
export interface DriftEnvironment {
  viewport: { width: number; height: number };
  fonts: string[] | null;
  engine: string | null;
  browserVersion: string | null;
  deviceScaleFactor: number | null;
  fps: number | null;
  timing: { fps: number | null; capturedFrames: number; endedAtMs: number | null };
  appRevision: string | null;
  fixtureSeed: string | null;
  projectDigest: string;
  /** Normalized parsed-project identity (stable across formatting and key order). */
  projectIdentity: string;
  presentation: {
    width: number;
    height: number;
    fps: number;
    theme: string;
    motion: string | null;
  } | null;
  recordingConfig: DriftRecordingConfig | null;
  captureMetadata: DriftCaptureMetadata | null;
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
  target?: { url?: string | undefined; [key: string]: unknown } | undefined;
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
  /** Canonical action + semantic fields, excluding the step id. */
  semanticKey: string;
  /** Stable hash of semanticKey. */
  semanticIdentity: string;
  /** Stable hash of the target identity, or null for targetless steps. */
  targetIdentity: string | null;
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
  semanticKey: string;
  semanticIdentity: string;
  targetIdentity: string | null;
  outcome: DriftStepOutcome | null;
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
  /** Present when acceptance explicitly overrode an environment mismatch. */
  environmentOverride?: { overridden: boolean; mismatches: EnvironmentMismatch[] } | null;
  /** True when acceptance refused or an override was requested. */
  environmentOverrideUsed?: boolean | undefined;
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
  /** Candidate step id when baseline and candidate ids differ, else null. */
  candidateStepId: string | null;
  baselineSemanticIdentity: string;
  candidateSemanticIdentity: string | null;
  baselineTargetIdentity: string | null;
  candidateTargetIdentity: string | null;
  baselineOutcome: DriftStepOutcome | null;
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
  /** Human-readable overall findings (for example added steps). */
  reasons: DriftReason[];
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
    renamedStepIds: Array<{ baselineStepId: string; candidateStepId: string }>;
    targetChangedStepIds: string[];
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
  /** Explicitly accept a changed environment; recorded visibly in review.json. */
  allowEnvironmentMismatch?: boolean | undefined;
}

export interface RollbackBaselineOptions {
  reviewer?: string | undefined;
  note?: string | undefined;
  now?: Date | undefined;
}

/** One reviewed change to a project step. */
export interface DriftRepairChange {
  field: 'target' | 'url';
  before: unknown;
  after: unknown;
}

/** How a candidate was chosen for a repair proposal. */
export interface DriftRepairCandidateProvenance {
  candidateId: string;
  classification: DriftRepairClassification;
  /** `high-confidence` is automatic; `reviewer-explicit` needed confirmation. */
  selection: 'high-confidence' | 'reviewer-explicit';
  score: number;
  reasonCodes: string[];
}

/** A reviewable project repair proposal; never applied implicitly. */
export interface DriftRepairProposal {
  schemaVersion: typeof DRIFT_SCHEMA_VERSION;
  kind: typeof DRIFT_REPAIR_PROPOSAL_KIND;
  generatedAt: string;
  stepId: string;
  action: string;
  reason: string;
  observedFailure: DriftStepOutcome | null;
  changes: DriftRepairChange[];
  sourceProjectDigest: string;
  sourceProjectIdentity: string;
  proposedProjectDigest: string;
  proposedProjectIdentity: string;
  unifiedDiff: string;
  /** Present when the replacement target came from candidate discovery. */
  candidate?: DriftRepairCandidateProvenance | undefined;
}

export interface DriftRepairHistoryRecord {
  action: 'apply' | 'undo';
  appliedAt: string;
  reviewer: string | null;
  stepId: string;
  reason: string;
  /** Digest before the recorded action (post-repair for an undo). */
  sourceDigest: string;
  /** Digest after the recorded action (pre-repair for an undo). */
  resultDigest: string;
  backupFile: string | null;
  proposal: DriftRepairProposal;
}

export interface DriftRepairHistoryLog {
  schemaVersion: 1;
  kind: typeof DRIFT_REPAIR_HISTORY_KIND;
  repairs: DriftRepairHistoryRecord[];
}

export interface RepairProposalOptions {
  stepId: string;
  target?: unknown;
  url?: string;
  reason?: string | undefined;
  observedFailure?: DriftStepOutcome | null | undefined;
  candidate?: DriftRepairCandidateProvenance | undefined;
  now?: Date | undefined;
}

export interface ApplyRepairOptions {
  outPath: string;
  reviewer?: string | undefined;
  now?: Date | undefined;
}

export interface UndoRepairOptions {
  reviewer?: string | undefined;
  reason?: string | undefined;
  now?: Date | undefined;
}

export interface UndoRepairResult {
  projectPath: string;
  restoredDigest: string;
  reversedDigest: string;
  historyPath: string;
  historyRecord: DriftRepairHistoryRecord;
  undoneRecord: DriftRepairHistoryRecord;
}

/** A bounded, sanitized observation of one interactive DOM element. */
export interface DriftRepairBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DriftRepairLandmark {
  role: string;
  name: string | null;
}

/** Only stable, allowlisted attributes are stored; never arbitrary values. */
export interface DriftRepairAttributes {
  id: string | null;
  testId: string | null;
  name: string | null;
  placeholder: string | null;
  hrefPath: string | null;
  autocomplete: string | null;
  controls: string | null;
}

export interface DriftRepairElement {
  candidateId: string;
  role: string;
  name: string;
  labelText: string | null;
  visibleText: string;
  tag: string;
  inputType: string | null;
  attributes: DriftRepairAttributes;
  landmark: DriftRepairLandmark | null;
  heading: string | null;
  sectionPath: string[];
  structuralPath: string;
  domIndex: number;
  bounds: DriftRepairBounds | null;
  visible: boolean;
  enabled: boolean;
  occluded: boolean;
  contextText: string | null;
}

/** A deterministic snapshot of candidate controls on the current page. */
export interface DriftRepairSnapshot {
  schemaVersion: typeof DRIFT_SCHEMA_VERSION;
  kind: typeof DRIFT_REPAIR_SNAPSHOT_KIND;
  url: string | null;
  viewport: { width: number; height: number } | null;
  elements: DriftRepairElement[];
}

/** Optional context about the element the original target resolved to. */
export interface DriftRepairReference {
  role?: string | null | undefined;
  name?: string | null | undefined;
  labelText?: string | null | undefined;
  visibleText?: string | null | undefined;
  tag?: string | null | undefined;
  inputType?: string | null | undefined;
  attributes?: Partial<DriftRepairAttributes> | null | undefined;
  landmark?: DriftRepairLandmark | null | undefined;
  heading?: string | null | undefined;
  sectionPath?: readonly string[] | null | undefined;
  structuralPath?: string | null | undefined;
  bounds?: DriftRepairBounds | null | undefined;
  domIndex?: number | null | undefined;
}

export type DriftRepairClassification = 'high-confidence' | 'ambiguous' | 'unsupported';
export type DriftRepairCandidateConfidence = 'high' | 'medium' | 'low';

export interface DriftRepairCandidateReason {
  code: string;
  message: string;
  weight: number;
}

export interface DriftRepairCandidateEvidence {
  role: string;
  name: string;
  tag: string;
  visible: boolean;
  enabled: boolean;
  occluded: boolean;
  attributes: DriftRepairAttributes;
  landmark: DriftRepairLandmark | null;
  heading: string | null;
  sectionPath: string[];
  bounds: DriftRepairBounds | null;
  contextText: string | null;
}

export interface DriftRepairCandidate {
  candidateId: string;
  rank: number;
  /** Null when no unique, protocol-valid locator can be derived. */
  target: ElementTarget | null;
  confidence: DriftRepairCandidateConfidence;
  score: number;
  reasons: DriftRepairCandidateReason[];
  evidence: DriftRepairCandidateEvidence;
}

export interface DriftRepairExcludedElement {
  candidateId: string;
  role: string;
  name: string;
  reason: string;
}

export interface DriftRepairSummary {
  elementsInspected: number;
  eligible: number;
  plausible: number;
  high: number;
  ambiguous: number;
  topScore: number | null;
  runnerUpScore: number | null;
  margin: number | null;
}

export interface DriftRepairCandidates {
  schemaVersion: typeof DRIFT_SCHEMA_VERSION;
  kind: typeof DRIFT_REPAIR_CANDIDATES_KIND;
  generatedAt: string;
  stepId: string;
  action: string;
  originalTarget: ElementTarget | null;
  classification: DriftRepairClassification;
  recommendedCandidateId: string | null;
  candidates: DriftRepairCandidate[];
  excluded: DriftRepairExcludedElement[];
  /** Hard blockers that forbid automatic and explicit candidate recovery. */
  blockers: string[];
  reasons: DriftReason[];
  originalTargetStatus: 'present' | 'hidden' | 'ambiguous' | 'missing';
  summary: DriftRepairSummary;
}

export interface RepairCandidateDiscoveryOptions {
  stepId: string;
  snapshot: DriftRepairSnapshot;
  observedFailure?: DriftStepOutcome | null | undefined;
  originalElement?: DriftRepairReference | null | undefined;
  now?: Date | undefined;
  maxCandidates?: number | undefined;
}

export interface RepairCandidateSelectionOptions {
  /** Required to deliberately choose a non-high-confidence candidate. */
  confirmAmbiguous?: boolean | undefined;
}

export interface DriftRepairRevalidation {
  ok: boolean;
  target: ElementTarget;
  action: string | null;
  matchCount: number;
  matches: Array<{
    candidateId: string;
    visible: boolean;
    enabled: boolean;
    occluded: boolean;
  }>;
  reasons: DriftReason[];
}
