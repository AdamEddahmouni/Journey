/**
 * Baseline lifecycle - create, compare, accept with a review record, roll back.
 *
 * A baseline directory holds:
 *   baseline.json   the validated manifest (environment, steps, masks, digest)
 *   frames/         one settled frame per step, copied from the source run
 *   review.json     append-only accept/rollback records (when reviewed)
 *   backup/previous the previous baseline, kept until the next acceptance
 *
 * The baseline never stores absolute paths, and acceptance never silently
 * overwrites it: the caller must name a reviewer, and the old baseline is
 * preserved for rollback until it is replaced by a later accepted baseline.
 */

import {
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { safeChild, safeRoot } from './paths.js';
import type { AlignedStep, BaselineReviewLog, BaselineReviewRecord } from './types.js';
import type {
  AcceptBaselineOptions,
  BaselineStep,
  CreateBaselineOptions,
  DriftBaseline,
  DriftComparison,
  DriftMask,
  DriftMetadataInput,
  DriftStepOutcome,
  DriftThresholds,
  RollbackBaselineOptions,
  RgbImage,
  StepDifference,
  StepFrameReference,
} from './types.js';
import {
  DRIFT_BASELINE_KIND,
  DRIFT_CODES,
  DRIFT_REVIEWS_KIND,
  DRIFT_SCHEMA_VERSION,
  DriftError,
  resolveThresholds,
} from './types.js';
import { alignBaselineSteps, alignRun } from './align.js';
import { classifyStep, frameDifference, overallClassification, validateMasks } from './compare.js';
import {
  baselineDigest,
  buildEnvironment,
  compareEnvironments,
  normalizeOptionalString,
  sha256Hex,
  validateBaseline,
} from './manifest.js';
import { redactDiagnosticText } from '../replay/failure.js';
import {
  assertRealDirectory,
  assertRegularFile,
  baselineFrameFileName,
  copyFrameAtomic,
  ensureRealDirectory,
  framePath,
  loadRgbImage,
  readRun,
  sha256File,
  writeFileAtomic,
  type ImageLoader,
} from './run.js';

export interface AcceptBaselineResult {
  baseline: DriftBaseline;
  previousDigest: string;
  comparison: DriftComparison;
  backupDir: string;
  review: BaselineReviewRecord;
}

export interface RollbackBaselineResult {
  baseline: DriftBaseline;
  replacedDigest: string;
  review: BaselineReviewRecord;
}

export interface CompareBaselineFilesResult {
  comparison: DriftComparison;
  baseline: DriftBaseline;
}

const BASELINE_FILE = 'baseline.json';
const FRAMES_DIR = 'frames';
const REVIEW_FILE = 'review.json';
const BACKUP_DIR = join('backup', 'previous');

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function rejectLink(path: string, label: string): void {
  path = safeRoot(path);
  if (!existsSync(path)) return;
  if (lstatSync(path).isSymbolicLink()) {
    throw new DriftError('fs.unsafe-path', `${label} must not be a symbolic link: ${path}`);
  }
}

function sanitizeOutcomeForResult(outcome: DriftStepOutcome): DriftStepOutcome {
  const clean = (value: string): string => {
    const redacted = redactDiagnosticText(value).trim();
    const safe = redacted === '' ? '[redacted]' : redacted;
    return safe.length > 600 ? `${safe.slice(0, 599)}…` : safe;
  };
  return {
    ...outcome,
    ...(outcome.reason === undefined ? {} : { reason: clean(outcome.reason) }),
    ...(outcome.expected === undefined ? {} : { expected: clean(outcome.expected) }),
    ...(outcome.actual === undefined ? {} : { actual: clean(outcome.actual) }),
  };
}

function cloneMask(mask: DriftMask): DriftMask {
  return {
    id: mask.id,
    reason: mask.reason,
    x: mask.x,
    y: mask.y,
    width: mask.width,
    height: mask.height,
    ...(mask.unit === 'ratio' ? { unit: 'ratio' as const } : {}),
  };
}

function shellQuote(value: string): string {
  if (/^[A-Za-z0-9_./:@%+=-]+$/.test(value)) return value;
  return `"${value.replace(/(["\\$`])/g, '\\$1')}"`;
}

function defaultRerunCommand(baselineDir: string, runDir: string): string {
  return `journey drift compare ${shellQuote(runDir)} --baseline ${shellQuote(baselineDir)}`;
}

/** Read and validate a baseline directory's manifest. */
export function readBaseline(baselineDir: string): DriftBaseline {
  baselineDir = safeRoot(baselineDir);
  const path = safeChild(baselineDir, BASELINE_FILE);
  if (!existsSync(path)) {
    throw new DriftError(
      'baseline.not-found',
      `No drift baseline at ${baselineDir} (missing ${BASELINE_FILE}). Create one with "journey drift baseline".`,
    );
  }
  assertRealDirectory(baselineDir, 'baseline.unsafe-path', 'Baseline directory');
  assertRegularFile(path, 'baseline.invalid', BASELINE_FILE);
  const framesDir = safeChild(baselineDir, FRAMES_DIR);
  if (existsSync(framesDir)) {
    assertRealDirectory(framesDir, 'baseline.unsafe-path', 'Baseline frames directory');
  }
  rejectLink(path, BASELINE_FILE);
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8')) as unknown;
  } catch (error) {
    throw new DriftError(
      'baseline.invalid',
      `Baseline at ${path} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return validateBaseline(raw);
}

/** Read the review log; a missing log is an empty one. */
export function readReviewLog(baselineDir: string): BaselineReviewLog {
  baselineDir = safeRoot(baselineDir);
  const path = safeChild(baselineDir, REVIEW_FILE);
  const empty: BaselineReviewLog = {
    schemaVersion: 1,
    kind: DRIFT_REVIEWS_KIND,
    reviews: [],
  };
  if (!existsSync(path)) return empty;
  assertRegularFile(path, 'baseline.invalid-reviews', REVIEW_FILE);
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8')) as unknown;
  } catch (error) {
    throw new DriftError(
      'baseline.invalid-reviews',
      `review.json at ${path} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (
    !isRecord(raw) ||
    raw['schemaVersion'] !== 1 ||
    raw['kind'] !== DRIFT_REVIEWS_KIND ||
    !Array.isArray(raw['reviews'])
  ) {
    throw new DriftError('baseline.invalid-reviews', 'review.json has an unexpected shape.');
  }
  return raw as unknown as BaselineReviewLog;
}

function appendReview(baselineDir: string, record: BaselineReviewRecord): void {
  baselineDir = safeRoot(baselineDir);
  const log = readReviewLog(baselineDir);
  const next: BaselineReviewLog = {
    schemaVersion: 1,
    kind: DRIFT_REVIEWS_KIND,
    reviews: [...log.reviews, record],
  };
  writeFileAtomic(safeChild(baselineDir, REVIEW_FILE), `${JSON.stringify(next, null, 2)}\n`);
}

/**
 * Create a baseline from a run directory. Refuses to overwrite an existing
 * baseline: replacements go through `acceptBaseline` so a review exists.
 */
export async function createBaseline(
  runDir: string,
  options: CreateBaselineOptions,
): Promise<DriftBaseline> {
  runDir = safeRoot(runDir);
  const outDir = safeRoot(options.outDir);
  let existed = false;
  if (existsSync(outDir)) {
    existed = true;
    assertRealDirectory(outDir, 'fs.unsafe-path', 'Baseline output directory');
    if (!readdirSync(outDir).length) {
      // An empty directory is safe to populate.
    } else {
      throw new DriftError(
        'baseline.exists',
        `A baseline already exists at ${outDir}. Use "journey drift accept" to replace it with a review record.`,
      );
    }
  }

  const createdPaths: string[] = [];
  const createdOutDir = !existed;
  try {
    const run = readRun(runDir);
    const alignment = alignRun({
      steps: run.project.steps,
      timeline: run.timeline,
      frames: run.frames,
      outcomes: run.outcomes,
    });
    const masks = (options.masks ?? []).map(cloneMask);
    ensureRealDirectory(outDir);
    const framesDir = safeChild(outDir, FRAMES_DIR);
    ensureRealDirectory(framesDir);
    createdPaths.push(framesDir);

    const steps: BaselineStep[] = [];
    let maskedAreaRatio = 0;
    let validatedAnyFrame = false;
    for (const aligned of alignment.steps) {
      if (aligned.frame === null) {
        steps.push({
          stepId: aligned.stepId,
          index: aligned.index,
          action: aligned.action,
          label: aligned.label,
          semanticKey: aligned.semanticKey,
          semanticIdentity: aligned.semanticIdentity,
          targetIdentity: aligned.targetIdentity,
          outcome: aligned.outcome === null ? null : sanitizeOutcomeForResult(aligned.outcome),
          startMs: aligned.startMs,
          settledAtMs: aligned.settledAtMs,
          frameFile: null,
          frameSource: aligned.frameSource,
          sha256: null,
          width: null,
          height: null,
        });
        continue;
      }
      const source = framePath(safeChild(runDir, FRAMES_DIR), aligned.frame.file);
      const destinationName = baselineFrameFileName(
        aligned.index,
        aligned.stepId,
        aligned.frame.file,
      );
      const destination = safeChild(framesDir, destinationName);
      const bytes = copyFrameAtomic(source, destination);
      createdPaths.push(destination);
      const image = await loadRgbImage(source);
      if (masks.length > 0) {
        const validated = validateMasks(
          masks,
          { width: image.width, height: image.height },
          options.maxMaskedAreaRatio === undefined
            ? {}
            : { maxMaskedAreaRatio: options.maxMaskedAreaRatio },
        );
        maskedAreaRatio = Math.max(maskedAreaRatio, validated.maskedAreaRatio);
        validatedAnyFrame = true;
      }
      steps.push({
        stepId: aligned.stepId,
        index: aligned.index,
        action: aligned.action,
        label: aligned.label,
        semanticKey: aligned.semanticKey,
        semanticIdentity: aligned.semanticIdentity,
        targetIdentity: aligned.targetIdentity,
        outcome: aligned.outcome === null ? null : sanitizeOutcomeForResult(aligned.outcome),
        startMs: aligned.startMs,
        settledAtMs: aligned.settledAtMs,
        frameFile: `${FRAMES_DIR}/${destinationName}`,
        frameSource: aligned.frameSource,
        sha256: sha256Hex(bytes),
        width: image.width,
        height: image.height,
      });
    }

    if (masks.length > 0 && !validatedAnyFrame) {
      throw new DriftError(
        'mask.no-frames',
        'Reviewed masks were given, but the run has no frames to apply them to.',
      );
    }
    if (masks.length === 0) maskedAreaRatio = 0;

    const metadata = buildEnvironment({
      project: run.project,
      timeline: run.timeline,
      manifest: run.manifest,
      frameCount: run.frames.length,
      metadata: options.metadata,
    });
    const createdAt = (options.now ?? new Date()).toISOString();
    const body: Omit<DriftBaseline, 'digest'> = {
      schemaVersion: DRIFT_SCHEMA_VERSION,
      kind: DRIFT_BASELINE_KIND,
      createdAt,
      sourceRunId: run.runId,
      metadata,
      masks,
      maskedAreaRatio,
      steps,
    };
    const manifest: DriftBaseline = { ...body, digest: baselineDigest(body) };
    validateBaseline(manifest);
    const manifestPath = safeChild(outDir, BASELINE_FILE);
    writeFileAtomic(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    createdPaths.push(manifestPath);
    return manifest;
  } catch (error) {
    // Leave no half-written baseline behind.
    try {
      if (createdOutDir) rmSync(outDir, { recursive: true, force: true });
      else {
        for (const path of createdPaths.reverse()) rmSync(path, { recursive: true, force: true });
      }
    } catch {
      // Cleanup failure must not hide the original error.
    }
    throw error;
  }
}

async function loadImageCached(
  cache: Map<string, RgbImage>,
  loader: ImageLoader,
  path: string,
  context: { role: 'baseline' | 'candidate'; stepId: string },
): Promise<RgbImage> {
  const key = `${context.role}:${path}`;
  const cached = cache.get(key);
  if (cached) return cached;
  const image = await loader(path, context);
  cache.set(key, image);
  return image;
}

function outcomeForStep(
  options: readonly DriftStepOutcome[] | undefined,
  baselineStepId: string,
  aligned: AlignedStep | null,
): DriftStepOutcome | null {
  if (options) {
    const found =
      options.find((outcome) => outcome.stepId === baselineStepId) ??
      options.find((outcome) => outcome.stepId === aligned?.stepId);
    if (found) return sanitizeOutcomeForResult(found);
  }
  return aligned?.outcome === null || aligned?.outcome === undefined
    ? null
    : sanitizeOutcomeForResult(aligned.outcome);
}

function mergeMasks(
  baselineMasks: readonly DriftMask[],
  extraMasks: readonly DriftMask[] | undefined,
): DriftMask[] {
  return [...baselineMasks.map(cloneMask), ...(extraMasks ?? []).map(cloneMask)];
}

/**
 * Compare a candidate run against a baseline. Pure with respect to the
 * baseline: it never writes files. Returns the full structured comparison.
 */
export async function compareRunToBaseline(
  runDir: string,
  baselineDir: string,
  options: {
    metadata?: DriftMetadataInput | undefined;
    masks?: readonly DriftMask[] | undefined;
    outcomes?: readonly DriftStepOutcome[] | undefined;
    thresholds?: Partial<DriftThresholds> | undefined;
    maxMaskedAreaRatio?: number | undefined;
    rerunCommand?: string | undefined;
    now?: Date | undefined;
    /** Injectable decoder, mainly for tests. */
    imageLoader?: ImageLoader | undefined;
  } = {},
): Promise<DriftComparison> {
  const baseline = readBaseline(baselineDir);
  const run = readRun(runDir);
  const thresholds = resolveThresholds(options.thresholds);
  const loader = options.imageLoader ?? loadRgbImage;
  const alignment = alignRun({
    steps: run.project.steps,
    timeline: run.timeline,
    frames: run.frames,
    outcomes: run.outcomes,
  });
  const stepAlignment = alignBaselineSteps(baseline.steps, alignment.steps);

  const candidateEnvironment = buildEnvironment({
    project: run.project,
    timeline: run.timeline,
    manifest: run.manifest,
    frameCount: run.frames.length,
    metadata: options.metadata,
  });
  const mismatches = compareEnvironments(baseline.metadata, candidateEnvironment);
  const masks = mergeMasks(baseline.masks, options.masks);

  // Validate masks once up-front against a representative baseline frame, so
  // an invalid or over-cap mask fails even when all frames are missing.
  if (masks.length > 0) {
    const sizedStep = baseline.steps.find((step) => step.width !== null && step.height !== null);
    if (sizedStep !== undefined && sizedStep.width !== null && sizedStep.height !== null) {
      validateMasks(
        masks,
        { width: sizedStep.width, height: sizedStep.height },
        options.maxMaskedAreaRatio === undefined
          ? {}
          : { maxMaskedAreaRatio: options.maxMaskedAreaRatio },
      );
    } else {
      const framedStep = baseline.steps.find((step) => step.frameFile !== null);
      if (framedStep?.frameFile) {
        const image = await loadImageCached(
          new Map(),
          loader,
          join(baselineDir, framedStep.frameFile),
          { role: 'baseline', stepId: framedStep.stepId },
        );
        validateMasks(
          masks,
          { width: image.width, height: image.height },
          options.maxMaskedAreaRatio === undefined
            ? {}
            : { maxMaskedAreaRatio: options.maxMaskedAreaRatio },
        );
      } else {
        validateMasks(
          masks,
          baseline.metadata.viewport,
          options.maxMaskedAreaRatio === undefined
            ? {}
            : { maxMaskedAreaRatio: options.maxMaskedAreaRatio },
        );
      }
    }
  }

  const imageCache = new Map<string, RgbImage>();
  const differences: StepDifference[] = [];
  const missingSteps: Array<{ stepId: string; index: number; action: string; label: string }> = [];
  const matchedStepIds: string[] = [];
  const renamedStepIds: Array<{ baselineStepId: string; candidateStepId: string }> = [];
  const targetChangedStepIds: string[] = [];
  let observedMaskRatio = 0;

  for (const match of stepAlignment.matches) {
    const baselineStep = match.baselineStep;
    const candidate = match.candidateStep;
    if (candidate === null) {
      missingSteps.push({
        stepId: baselineStep.stepId,
        index: baselineStep.index,
        action: baselineStep.action,
        label: baselineStep.label,
      });
    } else {
      matchedStepIds.push(baselineStep.stepId);
      if (match.renamed) {
        renamedStepIds.push({
          baselineStepId: baselineStep.stepId,
          candidateStepId: candidate.stepId,
        });
      }
      if (match.targetChanged) targetChangedStepIds.push(baselineStep.stepId);
    }

    const beforePath = baselineStep.frameFile ? join(baselineDir, baselineStep.frameFile) : null;
    const afterPath =
      candidate?.frame != null ? framePath(join(runDir, FRAMES_DIR), candidate.frame.file) : null;
    const beforeImage =
      beforePath === null
        ? null
        : await loadImageCached(imageCache, loader, beforePath, {
            role: 'baseline',
            stepId: baselineStep.stepId,
          });
    const afterImage =
      afterPath === null
        ? null
        : await loadImageCached(imageCache, loader, afterPath, {
            role: 'candidate',
            stepId: baselineStep.stepId,
          });

    let pixel = null;
    if (beforeImage !== null && afterImage !== null) {
      if (beforeImage.width === afterImage.width && beforeImage.height === afterImage.height) {
        pixel = frameDifference(beforeImage, afterImage, masks, {
          changedPixelThreshold: thresholds.changedPixelThreshold,
          ...(options.maxMaskedAreaRatio === undefined
            ? {}
            : { maxMaskedAreaRatio: options.maxMaskedAreaRatio }),
        });
        observedMaskRatio = Math.max(observedMaskRatio, pixel.maskedAreaRatio);
      } else if (masks.length > 0) {
        const validated = validateMasks(
          masks,
          { width: beforeImage.width, height: beforeImage.height },
          options.maxMaskedAreaRatio === undefined
            ? {}
            : { maxMaskedAreaRatio: options.maxMaskedAreaRatio },
        );
        observedMaskRatio = Math.max(observedMaskRatio, validated.maskedAreaRatio);
      }
    }

    const outcome = outcomeForStep(options.outcomes, baselineStep.stepId, candidate);
    const baselineOutcome =
      baselineStep.outcome === null || baselineStep.outcome === undefined
        ? null
        : sanitizeOutcomeForResult(baselineStep.outcome);
    const classified = classifyStep({
      stepId: baselineStep.stepId,
      baselineFrame:
        beforeImage === null ? null : { width: beforeImage.width, height: beforeImage.height },
      candidateStep: candidate,
      candidateFrame:
        afterImage === null ? null : { width: afterImage.width, height: afterImage.height },
      pixel,
      outcome,
      baselineOutcome,
      renamedStep:
        match.renamed && candidate !== null
          ? { baselineStepId: baselineStep.stepId, candidateStepId: candidate.stepId }
          : null,
      targetChanged: match.targetChanged,
      baselineLabel: baselineStep.label,
      ...(candidate === null ? {} : { candidateLabel: candidate.label }),
      baselineSemanticIdentity: baselineStep.semanticIdentity,
      ...(candidate === null ? {} : { candidateSemanticIdentity: candidate.semanticIdentity }),
      baselineTargetIdentity: baselineStep.targetIdentity,
      ...(candidate === null ? {} : { candidateTargetIdentity: candidate.targetIdentity }),
      thresholds,
    });

    const before: StepFrameReference = {
      frameFile: baselineStep.frameFile,
      sha256: baselineStep.sha256,
      width: beforeImage?.width ?? baselineStep.width,
      height: beforeImage?.height ?? baselineStep.height,
    };
    let after: StepFrameReference = { frameFile: null, sha256: null, width: null, height: null };
    if (candidate?.frame != null && afterPath !== null) {
      const frameWidth =
        afterImage?.width ?? (candidate.frame.width > 0 ? candidate.frame.width : null);
      const frameHeight =
        afterImage?.height ?? (candidate.frame.height > 0 ? candidate.frame.height : null);
      after = {
        frameFile: candidate.frame.file,
        sha256: sha256File(afterPath),
        width: frameWidth,
        height: frameHeight,
      };
    }

    differences.push({
      stepId: baselineStep.stepId,
      index: baselineStep.index,
      action: baselineStep.action,
      label: baselineStep.label,
      candidateStepId: candidate?.stepId ?? null,
      baselineSemanticIdentity: baselineStep.semanticIdentity ?? '',
      candidateSemanticIdentity: candidate?.semanticIdentity ?? null,
      baselineTargetIdentity: baselineStep.targetIdentity ?? null,
      candidateTargetIdentity: candidate?.targetIdentity ?? null,
      baselineOutcome,
      classification: classified.classification,
      code: classified.code,
      reasons: classified.reasons,
      outcome,
      pixel,
      before,
      after,
    });
  }

  const addedSteps = stepAlignment.addedSteps.map((step) => ({
    stepId: step.stepId,
    index: step.index,
    action: step.action,
    label: step.label,
  }));
  const overallReasons = [];
  if (addedSteps.length > 0) {
    overallReasons.push({
      code: DRIFT_CODES.stepAdded,
      message: `The candidate run adds ${addedSteps.length} step(s) not present in the baseline.`,
      details: { addedStepIds: addedSteps.map((step) => step.stepId) },
    });
  }

  const overall = overallClassification({
    environmentMismatch: mismatches.length > 0,
    steps: differences,
    addedSteps: addedSteps.length,
  });

  const summary = {
    stepsCompared: differences.length,
    passed: differences.filter((difference) => difference.classification === 'pass').length,
    cosmetic: differences.filter(
      (difference) => difference.classification === 'cosmetic-difference',
    ).length,
    targetLoss: differences.filter((difference) => difference.classification === 'target-loss')
      .length,
    wrongOutcome: differences.filter((difference) => difference.classification === 'wrong-outcome')
      .length,
    environmental: differences.filter(
      (difference) => difference.classification === 'environmental-mismatch',
    ).length,
    missingSteps: missingSteps.length,
    addedSteps: addedSteps.length,
  };

  const generatedAt = (options.now ?? new Date()).toISOString();
  const projectChanged =
    baseline.metadata.projectIdentity !== undefined
      ? baseline.metadata.projectIdentity !== candidateEnvironment.projectIdentity
      : baseline.metadata.projectDigest !== candidateEnvironment.projectDigest;
  return {
    schemaVersion: DRIFT_SCHEMA_VERSION,
    kind: 'journey.drift.comparison',
    generatedAt,
    ok: overall.classification === 'pass',
    classification: overall.classification,
    code: overall.code,
    reasons: overallReasons,
    baselineDigest: baseline.digest,
    projectChanged,
    environment: {
      baseline: baseline.metadata,
      candidate: candidateEnvironment,
      mismatches,
    },
    alignment: {
      matchedStepIds,
      missingStepIds: missingSteps.map((step) => step.stepId),
      addedStepIds: addedSteps.map((step) => step.stepId),
      renamedStepIds,
      targetChangedStepIds,
      frameMissingStepIds: alignment.frameMissingStepIds,
      missingSteps,
      addedSteps,
    },
    differences,
    masks,
    maskedAreaRatio: observedMaskRatio,
    thresholds,
    rerunCommand: options.rerunCommand ?? defaultRerunCommand(baselineDir, runDir),
    summary,
  };
}

function sameFile(a: string, b: string): boolean {
  return resolve(a) === resolve(b);
}

function snapshotBaseline(baselineDir: string, destination: string): void {
  baselineDir = safeRoot(baselineDir);
  destination = safeRoot(destination);
  rejectLink(destination, 'Baseline backup path');
  rejectLink(dirname(destination), 'Baseline backup parent');
  ensureRealDirectory(dirname(destination));
  rmSync(destination, { recursive: true, force: true });
  mkdirSync(destination);
  copyFileSync(safeChild(baselineDir, BASELINE_FILE), safeChild(destination, BASELINE_FILE));
  const framesDir = safeChild(baselineDir, FRAMES_DIR);
  if (existsSync(framesDir)) {
    assertRealDirectory(framesDir, 'baseline.unsafe-path', 'Baseline frames directory');
    cpSync(framesDir, safeChild(destination, FRAMES_DIR), { recursive: true });
  }
}

function restoreSnapshot(snapshotDir: string, baselineDir: string): void {
  snapshotDir = safeRoot(snapshotDir);
  baselineDir = safeRoot(baselineDir);
  const framesDir = safeChild(baselineDir, FRAMES_DIR);
  rejectLink(framesDir, 'Baseline frames directory');
  rmSync(framesDir, { recursive: true, force: true });
  const snapshotFrames = safeChild(snapshotDir, FRAMES_DIR);
  if (existsSync(snapshotFrames)) {
    assertRealDirectory(snapshotFrames, 'baseline.unsafe-path', 'Baseline backup frames');
    cpSync(snapshotFrames, framesDir, { recursive: true });
  }
  copyFileSync(safeChild(snapshotDir, BASELINE_FILE), safeChild(baselineDir, BASELINE_FILE));
}

function mergeMetadataForAccept(
  baseline: DriftBaseline,
  candidate: DriftBaseline['metadata'],
  metadata: DriftMetadataInput | undefined,
): DriftMetadataInput {
  const value = <T>(
    override: T | undefined,
    fromCandidate: T | null | undefined,
    fromBaseline: T | null,
  ): T => (override !== undefined ? override : ((fromCandidate ?? fromBaseline) as T));
  return {
    appRevision: value(metadata?.appRevision, candidate.appRevision, baseline.metadata.appRevision),
    fonts: value(metadata?.fonts, candidate.fonts, baseline.metadata.fonts),
    engine: value(metadata?.engine, candidate.engine, baseline.metadata.engine),
    browserVersion: value(
      metadata?.browserVersion,
      candidate.browserVersion,
      baseline.metadata.browserVersion,
    ),
    deviceScaleFactor: value(
      metadata?.deviceScaleFactor,
      candidate.deviceScaleFactor,
      baseline.metadata.deviceScaleFactor,
    ),
    fixtureSeed: value(metadata?.fixtureSeed, candidate.fixtureSeed, baseline.metadata.fixtureSeed),
    viewport: value(metadata?.viewport, candidate.viewport, baseline.metadata.viewport),
    recording:
      metadata?.recording !== undefined
        ? metadata.recording
        : (candidate.recordingConfig ?? baseline.metadata.recordingConfig),
    capture:
      metadata?.capture !== undefined
        ? metadata.capture
        : (candidate.captureMetadata ?? baseline.metadata.captureMetadata),
  };
}

/**
 * Accept a candidate run as the new baseline. Requires a named reviewer; the
 * comparison against the current baseline is recorded with the review, and
 * the previous baseline is preserved under backup/previous for rollback.
 */
export async function acceptBaseline(
  baselineDirInput: string,
  candidateRunDir: string,
  options: AcceptBaselineOptions,
): Promise<AcceptBaselineResult> {
  const reviewer = options.reviewer?.trim() ?? '';
  if (reviewer === '') {
    throw new DriftError(
      'baseline.reviewer-required',
      'Accepting a baseline needs an explicit reviewer name (--reviewer).',
    );
  }
  const baselineDir = safeRoot(baselineDirInput);
  candidateRunDir = safeRoot(candidateRunDir);
  const baseline = readBaseline(baselineDir);
  readReviewLog(baselineDir); // Fail before changing anything if the log is corrupt.
  if (sameFile(baselineDir, candidateRunDir)) {
    throw new DriftError(
      'baseline.invalid-candidate',
      'The candidate run cannot be the baseline directory itself.',
    );
  }

  // Build the candidate environment once so acceptance records what the
  // candidate actually ran in, with explicit options taking precedence.
  const candidateRun = readRun(candidateRunDir);
  const candidateEnvironment = buildEnvironment({
    project: candidateRun.project,
    timeline: candidateRun.timeline,
    manifest: candidateRun.manifest,
    frameCount: candidateRun.frames.length,
    metadata: options.metadata,
  });
  const metadata = mergeMetadataForAccept(baseline, candidateEnvironment, options.metadata);
  const masks = mergeMasks(baseline.masks, options.masks);
  // Duplicate mask ids across baseline and new masks must fail before review.
  const maskIds = new Set<string>();
  for (const mask of masks) {
    if (maskIds.has(mask.id)) {
      throw new DriftError('mask.duplicate-id', `Mask id "${mask.id}" is used more than once.`);
    }
    maskIds.add(mask.id);
  }
  const comparison = await compareRunToBaseline(candidateRunDir, baselineDir, {
    ...(options.metadata === undefined ? {} : { metadata: options.metadata }),
    ...(options.masks === undefined ? {} : { masks: options.masks }),
    ...(options.outcomes === undefined ? {} : { outcomes: options.outcomes }),
    ...(options.thresholds === undefined ? {} : { thresholds: options.thresholds }),
    ...(options.maxMaskedAreaRatio === undefined
      ? {}
      : { maxMaskedAreaRatio: options.maxMaskedAreaRatio }),
    ...(options.rerunCommand === undefined ? {} : { rerunCommand: options.rerunCommand }),
    ...(options.now === undefined ? {} : { now: options.now }),
  });
  if (comparison.environment.mismatches.length > 0 && options.allowEnvironmentMismatch !== true) {
    throw new DriftError(
      'baseline.environment-mismatch',
      `Refusing to accept a run with ${comparison.environment.mismatches.length} environment mismatch(es): ${comparison.environment.mismatches
        .map((mismatch) => mismatch.field)
        .join(
          ', ',
        )}. Re-run in the baseline environment or pass --allow-environment-mismatch to record an explicit override.`,
    );
  }

  const parent = dirname(baselineDir);
  mkdirSync(parent, { recursive: true });
  const staging = mkdtempSync(join(parent, '.journey-drift-stage-'));
  const backupRoot = join(baselineDir, BACKUP_DIR);
  const now = options.now ?? new Date();
  try {
    // Build the replacement in staging with the merged mask set, so existing
    // reviewed masks are preserved across acceptance.
    const mergedNext = await createBaseline(candidateRunDir, {
      outDir: join(staging, 'merged'),
      metadata,
      ...(masks.length > 0 ? { masks } : {}),
      ...(options.maxMaskedAreaRatio === undefined
        ? {}
        : { maxMaskedAreaRatio: options.maxMaskedAreaRatio }),
      now,
    });

    // Preserve the current baseline for rollback.
    snapshotBaseline(baselineDir, backupRoot);

    try {
      const baselineFramesDir = safeChild(baselineDir, FRAMES_DIR);
      rmSync(baselineFramesDir, { recursive: true, force: true });
      const nextFrames = safeChild(staging, 'merged', FRAMES_DIR);
      if (existsSync(nextFrames)) {
        cpSync(nextFrames, baselineFramesDir, { recursive: true });
      }
      const nextManifest = `${JSON.stringify(mergedNext, null, 2)}\n`;
      writeFileAtomic(safeChild(baselineDir, BASELINE_FILE), nextManifest);
    } catch (error) {
      restoreSnapshot(backupRoot, baselineDir);
      throw error;
    }

    const record: BaselineReviewRecord = {
      action: 'accept',
      reviewedAt: now.toISOString(),
      reviewer,
      note: normalizeOptionalString(options.note),
      previousDigest: baseline.digest,
      newDigest: mergedNext.digest,
      comparison: {
        classification: comparison.classification,
        code: comparison.code,
        changedStepIds: comparison.differences
          .filter((difference) => difference.classification !== 'pass')
          .map((difference) => difference.stepId),
        missingStepIds: comparison.alignment.missingStepIds,
        addedStepIds: comparison.alignment.addedStepIds,
        summary: comparison.summary,
      },
      ...(comparison.environment.mismatches.length > 0
        ? {
            environmentOverride: {
              overridden: true,
              mismatches: comparison.environment.mismatches,
            },
            environmentOverrideUsed: true,
          }
        : {}),
    };
    try {
      appendReview(baselineDir, record);
    } catch (error) {
      // A review record is part of acceptance: without it the old baseline
      // stays authoritative.
      restoreSnapshot(backupRoot, baselineDir);
      throw error;
    }
    return {
      baseline: mergedNext,
      previousDigest: baseline.digest,
      comparison,
      backupDir: backupRoot,
      review: record,
    };
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

function hasBackup(baselineDir: string): boolean {
  baselineDir = safeRoot(baselineDir);
  return existsSync(safeChild(baselineDir, BACKUP_DIR, BASELINE_FILE));
}

export function hasBaselineBackup(baselineDir: string): boolean {
  return hasBackup(safeRoot(baselineDir));
}

/**
 * Roll back to the previous baseline preserved by the last acceptance. The
 * current baseline is replaced and the rollback is recorded in review.json.
 */
export async function rollbackBaseline(
  baselineDirInput: string,
  options: RollbackBaselineOptions = {},
): Promise<RollbackBaselineResult> {
  const baselineDir = safeRoot(baselineDirInput);
  const current = readBaseline(baselineDir);
  readReviewLog(baselineDir); // Fail before changing anything if the log is corrupt.
  const backupRoot = safeChild(baselineDir, BACKUP_DIR);
  if (!hasBackup(baselineDir)) {
    throw new DriftError(
      'baseline.no-backup',
      `No previous baseline backup exists at ${backupRoot}.`,
    );
  }
  rejectLink(safeChild(baselineDir, 'backup'), 'Baseline backup directory');
  assertRealDirectory(backupRoot, 'baseline.unsafe-path', 'Baseline backup directory');
  const backupManifest = safeChild(backupRoot, BASELINE_FILE);
  assertRegularFile(backupManifest, 'baseline.backup-invalid', 'Baseline backup manifest');
  const backupFrames = safeChild(backupRoot, FRAMES_DIR);
  if (existsSync(backupFrames)) {
    assertRealDirectory(backupFrames, 'baseline.unsafe-path', 'Baseline backup frames');
  }
  let restored: DriftBaseline;
  try {
    restored = validateBaseline(JSON.parse(readFileSync(backupManifest, 'utf8')) as unknown);
  } catch (error) {
    throw new DriftError(
      'baseline.backup-invalid',
      `The previous baseline backup is invalid: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  // Stage the rollback so a copy failure leaves the current baseline intact.
  const parent = dirname(baselineDir);
  const staging = mkdtempSync(join(parent, '.journey-drift-rollback-'));
  try {
    snapshotBaseline(backupRoot, staging);
    try {
      restoreSnapshot(staging, baselineDir);
    } catch (error) {
      restoreSnapshot(join(baselineDir, BACKUP_DIR), baselineDir);
      throw error;
    }
    const backupRootForCleanup = safeChild(baselineDir, BACKUP_DIR);
    rmSync(backupRootForCleanup, { recursive: true, force: true });
    const backupParent = dirname(backupRootForCleanup);
    if (existsSync(backupParent) && readdirSync(backupParent).length === 0) {
      rmSync(backupParent, { recursive: true, force: true });
    }
    const now = options.now ?? new Date();
    const record: BaselineReviewRecord = {
      action: 'rollback',
      reviewedAt: now.toISOString(),
      reviewer: normalizeOptionalString(options.reviewer) ?? 'unspecified',
      note: normalizeOptionalString(options.note),
      previousDigest: current.digest,
      newDigest: restored.digest,
      comparison: null,
    };
    appendReview(baselineDir, record);
    return { baseline: restored, replacedDigest: current.digest, review: record };
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

/** List the frame files currently stored in a baseline directory. */
export function listBaselineFrames(baselineDir: string): string[] {
  baselineDir = safeRoot(baselineDir);
  const framesDir = safeChild(baselineDir, FRAMES_DIR);
  if (!existsSync(framesDir)) return [];
  assertRealDirectory(framesDir, 'baseline.unsafe-path', 'Baseline frames directory');
  return readdirSync(framesDir)
    .filter((name) => !lstatSync(safeChild(framesDir, name)).isSymbolicLink())
    .sort();
}
