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
  DriftCaptureMetadata,
  DriftEnvironment,
  DriftMask,
  DriftMetadataInput,
  DriftProject,
  DriftRecordingConfig,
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

export interface RunManifestFailureInfo {
  code: string;
  stage: string;
  message: string;
  step?: { index: number; id: string; action: string; target?: string } | undefined;
}

export interface RunManifestInfo {
  id: string | null;
  status: 'completed' | 'failed' | 'cancelled' | 'captured' | null;
  failure: RunManifestFailureInfo | null;
  viewport: { width: number; height: number } | null;
  fps: number | null;
  frames: number | null;
  engine: string | null;
  browserVersion: string | null;
  deviceScaleFactor: number | null;
  fonts: string[] | null;
  appRevision: string | null;
  fixtureSeed: string | null;
  recordingConfig: DriftRecordingConfig | null;
  captureMetadata: DriftCaptureMetadata | null;
}

export interface EnvironmentInput {
  project: DriftProject;
  timeline: DriftTimelineInput;
  manifest: RunManifestInfo;
  frameCount: number;
  metadata?: DriftMetadataInput | undefined;
}

/** Normalize a parsed project into its stable content identity. */
export function projectIdentity(project: DriftProject): string {
  const presentation = project.presentation;
  const normalized: Record<string, unknown> = {
    schemaVersion: project.schemaVersion ?? 1,
    ...(project.kind === undefined ? {} : { kind: project.kind }),
    name: project.name ?? '',
    target: project.target?.url === undefined ? {} : { url: project.target.url },
    steps: project.steps,
  };
  if (presentation !== undefined) {
    normalized['presentation'] = Object.fromEntries(
      Object.entries(presentation)
        .filter(([, value]) => value !== undefined)
        .sort(([a], [b]) => a.localeCompare(b)),
    );
  }
  return sha256Hex(canonicalJson(normalized));
}

function normalizePositiveNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

function mergeRecordingConfig(
  base: DriftRecordingConfig | null,
  override: Partial<DriftRecordingConfig> | null | undefined,
): DriftRecordingConfig | null {
  if (base === null && override === null) return null;
  if (base === null && override === undefined) return null;
  if (
    base === null &&
    override !== null &&
    override !== undefined &&
    Object.keys(override).length === 0
  ) {
    return null;
  }
  return {
    theme: normalizeOptionalString(override?.theme !== undefined ? override.theme : base?.theme),
    pace: normalizeOptionalString(override?.pace !== undefined ? override.pace : base?.pace),
    headed:
      override?.headed !== undefined
        ? override.headed
        : base?.headed === undefined
          ? null
          : base.headed,
    skipExport:
      override?.skipExport !== undefined
        ? override.skipExport
        : base?.skipExport === undefined
          ? null
          : base.skipExport,
  };
}

function mergeCaptureMetadata(
  base: DriftCaptureMetadata | null,
  override: Partial<DriftCaptureMetadata> | null | undefined,
): DriftCaptureMetadata | null {
  if (
    base === null &&
    (override === null || override === undefined || Object.keys(override).length === 0)
  ) {
    return null;
  }
  const pickNumber = (key: 'width' | 'height' | 'deviceScaleFactor' | 'fps'): number | null => {
    const value = override?.[key] !== undefined ? override[key] : base?.[key];
    return normalizePositiveNumber(value);
  };
  return {
    width: pickNumber('width'),
    height: pickNumber('height'),
    deviceScaleFactor: pickNumber('deviceScaleFactor'),
    fps: pickNumber('fps'),
    format: normalizeOptionalString(
      override?.format !== undefined ? override.format : base?.format,
    ),
    quality: normalizeOptionalString(
      override?.quality !== undefined ? override.quality : base?.quality,
    ),
  };
}

/** Build the environment block recorded in a baseline or candidate run. */
export function buildEnvironment(input: EnvironmentInput): DriftEnvironment {
  const { project, timeline, manifest, metadata } = input;
  const metadataViewport =
    metadata?.viewport &&
    Number.isFinite(metadata.viewport.width) &&
    Number.isFinite(metadata.viewport.height) &&
    metadata.viewport.width > 0 &&
    metadata.viewport.height > 0
      ? { width: metadata.viewport.width, height: metadata.viewport.height }
      : null;
  const viewport = metadataViewport ??
    manifest.viewport ??
    timeline.viewport ?? { width: 1_920, height: 1_080 };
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
          motion: typeof presentationRaw.motion === 'string' ? presentationRaw.motion : null,
        }
      : null;
  const fps =
    manifest.fps ?? (presentation !== null && presentation.fps > 0 ? presentation.fps : null);
  const endedAtMs = Number.isFinite(timeline.endedAtMs) ? timeline.endedAtMs : null;
  const fonts =
    metadata?.fonts !== undefined ? normalizeFonts(metadata.fonts) : normalizeFonts(manifest.fonts);
  const engine = normalizeOptionalString(metadata?.engine) ?? manifest.engine;
  const browserVersion =
    normalizeOptionalString(metadata?.browserVersion) ?? manifest.browserVersion;
  const deviceScaleFactor =
    metadata?.deviceScaleFactor !== undefined
      ? normalizePositiveNumber(metadata.deviceScaleFactor)
      : (manifest.deviceScaleFactor ?? manifest.captureMetadata?.deviceScaleFactor ?? null);
  const recordingConfig = mergeRecordingConfig(manifest.recordingConfig, metadata?.recording);
  const captureMetadata = mergeCaptureMetadata(manifest.captureMetadata, metadata?.capture);
  return {
    viewport: { width: viewport.width, height: viewport.height },
    fonts,
    engine,
    browserVersion,
    deviceScaleFactor,
    fps,
    timing: {
      fps,
      capturedFrames: manifest.frames ?? input.frameCount,
      endedAtMs,
    },
    appRevision:
      normalizeOptionalString(metadata?.appRevision ?? undefined) ?? manifest.appRevision,
    fixtureSeed:
      normalizeOptionalString(metadata?.fixtureSeed ?? undefined) ?? manifest.fixtureSeed,
    projectDigest: projectDigest(project),
    projectIdentity: projectIdentity(project),
    presentation,
    recordingConfig,
    captureMetadata,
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
  if (baseline.browserVersion !== null && baseline.browserVersion !== candidate.browserVersion) {
    mismatches.push({
      field: 'browserVersion',
      baseline: baseline.browserVersion,
      candidate: candidate.browserVersion,
      message: `Browser version changed from "${baseline.browserVersion}" to "${candidate.browserVersion ?? 'unknown'}".`,
    });
  }
  if (
    baseline.deviceScaleFactor !== null &&
    candidate.deviceScaleFactor !== baseline.deviceScaleFactor
  ) {
    mismatches.push({
      field: 'deviceScaleFactor',
      baseline: baseline.deviceScaleFactor,
      candidate: candidate.deviceScaleFactor,
      message: `Device scale factor changed from ${baseline.deviceScaleFactor} to ${candidate.deviceScaleFactor ?? 'unknown'}.`,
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
      before.fps !== after.fps ||
      before.theme !== after.theme ||
      (before.motion ?? null) !== (after.motion ?? null)
    ) {
      mismatches.push({
        field: 'presentation',
        baseline: {
          width: before.width,
          height: before.height,
          fps: before.fps,
          theme: before.theme,
          motion: before.motion ?? null,
        },
        candidate:
          after === null
            ? null
            : {
                width: after.width,
                height: after.height,
                fps: after.fps,
                theme: after.theme,
                motion: after.motion ?? null,
              },
        message: `Presentation changed from ${before.width}x${before.height}@${before.fps} (${before.theme}, ${before.motion ?? 'motion unrecorded'}) to ${after === null ? 'unknown' : `${after.width}x${after.height}@${after.fps} (${after.theme}, ${after.motion ?? 'motion unrecorded'})`}.`,
      });
    }
  }
  const recordingFields: Array<keyof DriftRecordingConfig> = [
    'theme',
    'pace',
    'headed',
    'skipExport',
  ];
  if (baseline.recordingConfig !== null) {
    const before = baseline.recordingConfig;
    const after = candidate.recordingConfig;
    for (const field of recordingFields) {
      const left = before[field];
      if (left === null) continue;
      const right = after === null ? null : after[field];
      if (left !== right) {
        mismatches.push({
          field: `recording.${field}`,
          baseline: left,
          candidate: right,
          message: `Recording option ${field} changed from "${String(left)}" to "${String(right ?? 'unknown')}".`,
        });
      }
    }
  }
  if (baseline.captureMetadata !== null) {
    const before = baseline.captureMetadata;
    const after = candidate.captureMetadata;
    for (const field of ['format', 'quality'] as const) {
      const left = before[field];
      if (left === null) continue;
      const right = after === null ? null : after[field];
      if (left !== right) {
        mismatches.push({
          field: `capture.${field}`,
          baseline: left,
          candidate: right,
          message: `Capture ${field} changed from "${left}" to "${right ?? 'unknown'}".`,
        });
      }
    }
  }
  return mismatches;
}

/**
 * Content-stable digest of a baseline: createdAt and sourceRunId are
 * provenance and stay outside the identity. Recreating the same baseline at
 * another time or from another run directory produces the same digest.
 */
export function baselineDigest(body: Omit<DriftBaseline, 'digest'>): string {
  const content: Record<string, unknown> = { ...body };
  delete content['createdAt'];
  delete content['sourceRunId'];
  return sha256Hex(canonicalJson(content));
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
  for (const key of ['engine', 'appRevision', 'fixtureSeed', 'browserVersion']) {
    const entry = metadata[key];
    if (entry !== undefined && entry !== null && typeof entry !== 'string') {
      invalid(`Baseline metadata.${key} must be a string or null.`);
    }
  }
  if (
    metadata['deviceScaleFactor'] !== undefined &&
    metadata['deviceScaleFactor'] !== null &&
    (typeof metadata['deviceScaleFactor'] !== 'number' ||
      !Number.isFinite(metadata['deviceScaleFactor']) ||
      (metadata['deviceScaleFactor'] as number) <= 0)
  ) {
    invalid('Baseline metadata.deviceScaleFactor must be a positive number or null.');
  }
  if (
    metadata['projectIdentity'] !== undefined &&
    (typeof metadata['projectIdentity'] !== 'string' || metadata['projectIdentity'] === '')
  ) {
    invalid('Baseline metadata.projectIdentity must be a non-empty string.');
  }
  const recordingConfig = metadata['recordingConfig'];
  if (recordingConfig !== undefined && recordingConfig !== null) {
    if (!isRecord(recordingConfig)) invalid('Baseline metadata.recordingConfig must be an object.');
    for (const key of ['theme', 'pace']) {
      const value = recordingConfig[key];
      if (value !== null && value !== undefined && typeof value !== 'string') {
        invalid(`Baseline metadata.recordingConfig.${key} must be a string or null.`);
      }
    }
    for (const key of ['headed', 'skipExport']) {
      const value = recordingConfig[key];
      if (value !== null && value !== undefined && typeof value !== 'boolean') {
        invalid(`Baseline metadata.recordingConfig.${key} must be a boolean or null.`);
      }
    }
  }
  const captureMetadata = metadata['captureMetadata'];
  if (captureMetadata !== undefined && captureMetadata !== null) {
    if (!isRecord(captureMetadata)) invalid('Baseline metadata.captureMetadata must be an object.');
    for (const key of ['format', 'quality']) {
      const value = captureMetadata[key];
      if (value !== null && value !== undefined && typeof value !== 'string') {
        invalid(`Baseline metadata.captureMetadata.${key} must be a string or null.`);
      }
    }
    for (const key of ['width', 'height', 'deviceScaleFactor', 'fps']) {
      const value = captureMetadata[key];
      if (
        value !== null &&
        value !== undefined &&
        (typeof value !== 'number' || !Number.isFinite(value) || value <= 0)
      ) {
        invalid(`Baseline metadata.captureMetadata.${key} must be a positive number or null.`);
      }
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
      typeof presentation['theme'] !== 'string' ||
      (presentation['motion'] !== undefined &&
        presentation['motion'] !== null &&
        typeof presentation['motion'] !== 'string')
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
    if (step['semanticKey'] !== undefined && typeof step['semanticKey'] !== 'string') {
      invalid(`steps[${index}].semanticKey must be a string.`);
    }
    if (
      step['semanticIdentity'] !== undefined &&
      (typeof step['semanticIdentity'] !== 'string' ||
        !/^[0-9a-f]{64}$/.test(step['semanticIdentity']))
    ) {
      invalid(`steps[${index}].semanticIdentity must be a 64-character hex digest.`);
    }
    if (
      step['targetIdentity'] !== undefined &&
      step['targetIdentity'] !== null &&
      (typeof step['targetIdentity'] !== 'string' || !/^[0-9a-f]{64}$/.test(step['targetIdentity']))
    ) {
      invalid(`steps[${index}].targetIdentity must be a hex digest or null.`);
    }
    const stepOutcome = step['outcome'];
    if (stepOutcome !== undefined && stepOutcome !== null) {
      if (
        !isRecord(stepOutcome) ||
        typeof stepOutcome['stepId'] !== 'string' ||
        !['passed', 'failed', 'missing', 'skipped'].includes(String(stepOutcome['status']))
      ) {
        invalid(`steps[${index}].outcome has an invalid shape.`);
      }
      for (const key of ['reason', 'expected', 'actual']) {
        const value = stepOutcome[key];
        if (value !== undefined && typeof value !== 'string') {
          invalid(`steps[${index}].outcome.${key} must be a string.`);
        }
      }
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
