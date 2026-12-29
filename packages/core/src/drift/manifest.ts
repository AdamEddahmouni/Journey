/**
 * Baseline manifest helpers - pure environment capture, validation and digest.
 *
 * The baseline records what a run demonstrated and the environment it needs.
 * Paths are never stored: frame files are relative to the baseline directory,
 * so a baseline can move with a repository.
 */

import { createHash } from 'node:crypto';
import { canonicalJson } from '../replay/cache.js';
import type {
  DriftBaseline,
  DriftEnvironment,
  DriftMask,
  DriftMetadataInput,
  DriftProject,
  DriftTimelineInput,
  EnvironmentMismatch,
} from './types.js';
import {
  DRIFT_BASELINE_KIND,
  DRIFT_SCHEMA_VERSION,
  DriftError,
  MAX_FRAME_EDGE,
  MAX_MASKED_AREA_RATIO,
} from './types.js';

export function sha256Hex(value: string | Uint8Array): string {
  return createHash('sha256').update(value).digest('hex');
}

/** Digest of a project document, independent of key order and whitespace. */
export function projectDigest(project: unknown): string {
  return sha256Hex(canonicalJson(project));
}

export function normalizeOptionalString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

/** Normalize a font list: trimmed, non-empty, deduplicated and sorted. */
export function normalizeFonts(
  fonts: readonly string[] | string | null | undefined,
): string[] | null {
  if (fonts === null || fonts === undefined) return null;
  const parts = typeof fonts === 'string' ? fonts.split(',') : [...fonts];
  const cleaned = parts
    .filter((part): part is string => typeof part === 'string')
    .map((part) => part.trim())
    .filter((part) => part !== '');
  return [...new Set(cleaned)].sort((a, b) => a.localeCompare(b));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export interface RunManifestInfo {
  id: string | null;
  viewport: { width: number; height: number } | null;
  fps: number | null;
  frames: number | null;
  engine: string | null;
}

export interface EnvironmentInput {
  project: DriftProject;
  timeline: DriftTimelineInput;
  manifest: RunManifestInfo;
  frameCount: number;
  metadata?: DriftMetadataInput | undefined;
}

/** Build the environment block recorded in a baseline or candidate run. */
export function buildEnvironment(input: EnvironmentInput): DriftEnvironment {
  const { project, timeline, manifest, metadata } = input;
  const viewport = manifest.viewport ?? timeline.viewport ?? { width: 1_920, height: 1_080 };
  const presentationRaw = project.presentation;
  const presentation =
    presentationRaw &&
    Number.isFinite(presentationRaw.width) &&
    Number.isFinite(presentationRaw.height) &&
    Number.isFinite(presentationRaw.fps) &&
    typeof presentationRaw.theme === 'string'
      ? {
          width: presentationRaw.width as number,
          height: presentationRaw.height as number,
          fps: presentationRaw.fps as number,
          theme: presentationRaw.theme as string,
        }
      : null;
  const fps =
    manifest.fps ?? (presentation !== null && presentation.fps > 0 ? presentation.fps : null);
  const endedAtMs = Number.isFinite(timeline.endedAtMs) ? timeline.endedAtMs : null;
  return {
    viewport: { width: viewport.width, height: viewport.height },
    fonts: normalizeFonts(metadata?.fonts),
    engine: normalizeOptionalString(metadata?.engine) ?? manifest.engine,
    fps,
    timing: {
      fps,
      capturedFrames: manifest.frames ?? input.frameCount,
      endedAtMs,
    },
    appRevision: normalizeOptionalString(metadata?.appRevision),
    fixtureSeed: normalizeOptionalString(metadata?.fixtureSeed),
    projectDigest: projectDigest(project),
    presentation,
  };
}

function sameStringArray(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

/**
 * Compare the environment a baseline was recorded in with the candidate's.
 * Informational fields (app revision, duration) never fail a comparison; a
 * value the baseline did not record cannot disagree.
 */
export function compareEnvironments(
  baseline: DriftEnvironment,
  candidate: DriftEnvironment,
): EnvironmentMismatch[] {
  const mismatches: EnvironmentMismatch[] = [];
  if (
    baseline.viewport.width !== candidate.viewport.width ||
    baseline.viewport.height !== candidate.viewport.height
  ) {
    mismatches.push({
      field: 'viewport',
      baseline: baseline.viewport,
      candidate: candidate.viewport,
      message: `Viewport changed from ${baseline.viewport.width}x${baseline.viewport.height} to ${candidate.viewport.width}x${candidate.viewport.height}.`,
    });
  }
  if (
    baseline.fonts !== null &&
    (candidate.fonts === null || !sameStringArray(baseline.fonts, candidate.fonts))
  ) {
    mismatches.push({
      field: 'fonts',
      baseline: baseline.fonts,
      candidate: candidate.fonts,
      message:
        candidate.fonts === null
          ? 'The baseline recorded fonts, but the candidate run recorded none.'
          : `Fonts changed from [${baseline.fonts.join(', ')}] to [${candidate.fonts.join(', ')}].`,
    });
  }
  if (baseline.engine !== null && candidate.engine !== baseline.engine) {
    mismatches.push({
      field: 'engine',
      baseline: baseline.engine,
      candidate: candidate.engine,
      message: `Engine changed from "${baseline.engine}" to "${candidate.engine ?? 'unknown'}".`,
    });
  }
  if (baseline.fps !== null && candidate.fps !== baseline.fps) {
    mismatches.push({
      field: 'fps',
      baseline: baseline.fps,
      candidate: candidate.fps,
      message: `Output frame rate changed from ${baseline.fps} to ${candidate.fps ?? 'unknown'}.`,
    });
  }
  if (baseline.fixtureSeed !== null && candidate.fixtureSeed !== baseline.fixtureSeed) {
    mismatches.push({
      field: 'fixtureSeed',
      baseline: baseline.fixtureSeed,
      candidate: candidate.fixtureSeed,
      message: `Fixture seed changed from "${baseline.fixtureSeed}" to "${candidate.fixtureSeed ?? 'none'}".`,
    });
  }
  if (baseline.presentation !== null) {
    const before = baseline.presentation;
    const after = candidate.presentation;
    if (
      after === null ||
      before.width !== after.width ||
      before.height !== after.height ||
      before.fps !== after.fps
    ) {
      mismatches.push({
        field: 'presentation',
        baseline: {
          width: before.width,
          height: before.height,
          fps: before.fps,
        },
        candidate:
          after === null ? null : { width: after.width, height: after.height, fps: after.fps },
        message: `Presentation size or rate changed from ${before.width}x${before.height}@${before.fps} to ${after === null ? 'unknown' : `${after.width}x${after.height}@${after.fps}`}.`,
      });
    }
  }
  return mismatches;
}

/** Digest of a baseline body (the manifest without its own digest field). */
export function baselineDigest(body: Omit<DriftBaseline, 'digest'>): string {
  return sha256Hex(canonicalJson(body));
}

function invalid(message: string): never {
  throw new DriftError('baseline.invalid', message);
}

function isPositiveInt(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) > 0;
}

function validateMaskShape(value: unknown, index: number): void {
  if (!isRecord(value)) invalid(`masks[${index}] must be an object.`);
  if (typeof value['id'] !== 'string' || value['id'].trim() === '') {
    invalid(`masks[${index}].id must be a non-empty string.`);
  }
  if (typeof value['reason'] !== 'string' || value['reason'].trim() === '') {
    invalid(`masks[${index}].reason must be a non-empty string.`);
  }
  for (const key of ['x', 'y', 'width', 'height']) {
    const entry = value[key];
    if (typeof entry !== 'number' || !Number.isFinite(entry)) {
      invalid(`masks[${index}].${key} must be a finite number.`);
    }
  }
  if ((value['width'] as number) <= 0 || (value['height'] as number) <= 0) {
    invalid(`masks[${index}] must have a positive width and height.`);
  }
  if (value['unit'] !== undefined && value['unit'] !== 'px' && value['unit'] !== 'ratio') {
    invalid(`masks[${index}].unit must be "px" or "ratio".`);
  }
}

/**
 * Validate an untrusted baseline document and verify its digest. The digest
 * catches accidental edits and partial writes; it is not a signature.
 */
export function validateBaseline(value: unknown): DriftBaseline {
  if (!isRecord(value)) invalid('Baseline must be a JSON object.');
  if (value['schemaVersion'] !== DRIFT_SCHEMA_VERSION) {
    invalid(
      `Unsupported baseline schemaVersion ${String(value['schemaVersion'])} (expected ${DRIFT_SCHEMA_VERSION}).`,
    );
  }
  if (value['kind'] !== DRIFT_BASELINE_KIND) {
    invalid(`Baseline kind must be "${DRIFT_BASELINE_KIND}".`);
  }
  if (typeof value['digest'] !== 'string' || !/^[0-9a-f]{64}$/.test(value['digest'])) {
    invalid('Baseline digest must be a 64-character lowercase hex string.');
  }
  const { digest, ...body } = value;
  const expected = baselineDigest(body as unknown as Omit<DriftBaseline, 'digest'>);
  if (digest !== expected) {
    throw new DriftError(
      'baseline.digest-mismatch',
      `Baseline digest mismatch: manifest changed or was corrupted (recorded ${digest}, computed ${expected}).`,
    );
  }
  if (typeof body['createdAt'] !== 'string' || Number.isNaN(Date.parse(body['createdAt']))) {
    invalid('Baseline createdAt must be an ISO date string.');
  }
  if (body['sourceRunId'] !== null && typeof body['sourceRunId'] !== 'string') {
    invalid('Baseline sourceRunId must be a string or null.');
  }
  const metadata = body['metadata'];
  if (!isRecord(metadata)) invalid('Baseline metadata must be an object.');
  const viewport = metadata['viewport'];
  if (
    !isRecord(viewport) ||
    !isPositiveInt(viewport['width']) ||
    !isPositiveInt(viewport['height'])
  ) {
    invalid('Baseline metadata.viewport must have positive integer width and height.');
  }
  if (
    metadata['viewport'] &&
    ((viewport['width'] as number) > MAX_FRAME_EDGE ||
      (viewport['height'] as number) > MAX_FRAME_EDGE)
  ) {
    invalid('Baseline metadata.viewport is larger than the supported frame edge.');
  }
  const fonts = metadata['fonts'];
  if (fonts !== null && (!Array.isArray(fonts) || fonts.some((font) => typeof font !== 'string'))) {
    invalid('Baseline metadata.fonts must be a string array or null.');
  }
  for (const key of ['engine', 'appRevision', 'fixtureSeed']) {
    const entry = metadata[key];
    if (entry !== null && typeof entry !== 'string') {
      invalid(`Baseline metadata.${key} must be a string or null.`);
    }
  }
  const fps = metadata['fps'];
  if (fps !== null && (typeof fps !== 'number' || !Number.isFinite(fps) || fps <= 0)) {
    invalid('Baseline metadata.fps must be a positive number or null.');
  }
  const timing = metadata['timing'];
  if (!isRecord(timing)) invalid('Baseline metadata.timing must be an object.');
  if (
    (timing['fps'] !== null && typeof timing['fps'] !== 'number') ||
    !Number.isInteger(timing['capturedFrames']) ||
    (timing['capturedFrames'] as number) < 0 ||
    (timing['endedAtMs'] !== null && typeof timing['endedAtMs'] !== 'number')
  ) {
    invalid('Baseline metadata.timing has invalid fields.');
  }
  if (typeof metadata['projectDigest'] !== 'string' || metadata['projectDigest'] === '') {
    invalid('Baseline metadata.projectDigest must be a non-empty string.');
  }
  const presentation = metadata['presentation'];
  if (presentation !== null) {
    if (!isRecord(presentation))
      invalid('Baseline metadata.presentation must be an object or null.');
    if (
      !isPositiveInt(presentation['width']) ||
      !isPositiveInt(presentation['height']) ||
      typeof presentation['fps'] !== 'number' ||
      typeof presentation['theme'] !== 'string'
    ) {
      invalid('Baseline metadata.presentation has invalid fields.');
    }
  }

  const masks = body['masks'];
  if (!Array.isArray(masks)) invalid('Baseline masks must be an array.');
  const maskIds = new Set<string>();
  masks.forEach((mask, index) => {
    validateMaskShape(mask, index);
    const id = (mask as Record<string, unknown>)['id'] as string;
    if (maskIds.has(id)) invalid(`masks[${index}] duplicates mask id "${id}".`);
    maskIds.add(id);
  });
  const maskedAreaRatio = body['maskedAreaRatio'];
  if (
    typeof maskedAreaRatio !== 'number' ||
    !Number.isFinite(maskedAreaRatio) ||
    maskedAreaRatio < 0 ||
    maskedAreaRatio > MAX_MASKED_AREA_RATIO + 1e-9
  ) {
    invalid('Baseline maskedAreaRatio is invalid or above the configured cap.');
  }

  const steps = body['steps'];
  if (!Array.isArray(steps) || steps.length === 0) {
    invalid('Baseline steps must be a non-empty array.');
  }
  const stepIds = new Set<string>();
  steps.forEach((step, index) => {
    if (!isRecord(step)) invalid(`steps[${index}] must be an object.`);
    if (typeof step['stepId'] !== 'string' || step['stepId'] === '') {
      invalid(`steps[${index}].stepId must be a non-empty string.`);
    }
    if (stepIds.has(step['stepId'] as string)) {
      invalid(`steps[${index}] duplicates step id "${step['stepId'] as string}".`);
    }
    stepIds.add(step['stepId'] as string);
    if (step['index'] !== index) invalid(`steps[${index}].index must equal ${index}.`);
    if (typeof step['action'] !== 'string' || typeof step['label'] !== 'string') {
      invalid(`steps[${index}] needs action and label strings.`);
    }
    if (
      step['frameSource'] !== 'tagged' &&
      step['frameSource'] !== 'timeline' &&
      step['frameSource'] !== 'none'
    ) {
      invalid(`steps[${index}].frameSource is invalid.`);
    }
    if (
      step['startMs'] !== null &&
      (typeof step['startMs'] !== 'number' || !Number.isFinite(step['startMs']))
    ) {
      invalid(`steps[${index}].startMs must be a number or null.`);
    }
    if (
      step['settledAtMs'] !== null &&
      (typeof step['settledAtMs'] !== 'number' || !Number.isFinite(step['settledAtMs']))
    ) {
      invalid(`steps[${index}].settledAtMs must be a number or null.`);
    }
    const frameFile = step['frameFile'];
    if (
      frameFile !== null &&
      (typeof frameFile !== 'string' || !/^frames\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(frameFile))
    ) {
      invalid(`steps[${index}].frameFile must be null or a plain file under frames/.`);
    }
    if (frameFile === null) {
      if (step['sha256'] !== null) invalid(`steps[${index}].sha256 must be null without a frame.`);
    } else if (typeof step['sha256'] !== 'string' || !/^[0-9a-f]{64}$/.test(step['sha256'])) {
      invalid(`steps[${index}].sha256 must be a 64-character hex digest when a frame exists.`);
    }
    for (const key of ['width', 'height']) {
      const entry = step[key];
      if (entry !== null && (!Number.isInteger(entry) || (entry as number) <= 0)) {
        invalid(`steps[${index}].${key} must be a positive integer or null.`);
      }
    }
  });

  return value as unknown as DriftBaseline;
}

export function maskAreaCapped(ratio: number, cap: number = MAX_MASKED_AREA_RATIO): boolean {
  return ratio <= cap + 1e-9;
}

export function maskSummary(mask: DriftMask): string {
  return `${mask.id} (${mask.reason}): ${mask.width}x${mask.height} at ${mask.x},${mask.y}`;
}
