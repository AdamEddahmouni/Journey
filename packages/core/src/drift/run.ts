/**
 * Run artifact I/O for demo drift.
 *
 * Run files are untrusted input: frame names must stay inside the run's
 * frames directory, numeric bounds are checked, and image decoding rejects
 * frames that are too large to compare safely.
 */

import { createHash } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { CapturedFrame } from '../capture/index.js';
import type {
  DriftProject,
  DriftProjectStep,
  DriftStepOutcome,
  DriftStepOutcomeStatus,
  DriftTimelineInput,
  RgbImage,
} from './types.js';
import { redactDiagnosticText } from '../replay/failure.js';
import { DriftError, MAX_FRAME_EDGE } from './types.js';
import { safeChild, safeRoot } from './paths.js';
import type { DriftCaptureMetadata, DriftRecordingConfig } from './types.js';
import { projectDigest } from './manifest.js';
import type { RunManifestInfo } from './manifest.js';

export const MAX_FRAME_FILE_BYTES = 64 * 1024 * 1024;
const FRAMES_DIR = 'frames';

const FRAME_FILE_PATTERN = /^(?!.*\.\.)[A-Za-z0-9][A-Za-z0-9._-]*$/;
const FRAME_EXTENSION = /\.(jpe?g|png|webp)$/i;
const OUTCOME_STATUSES: readonly DriftStepOutcomeStatus[] = [
  'passed',
  'failed',
  'missing',
  'skipped',
];

export interface LoadedRun {
  runDir: string;
  runId: string | null;
  manifest: RunManifestInfo;
  project: DriftProject;
  timeline: DriftTimelineInput;
  frames: CapturedFrame[];
  outcomes: DriftStepOutcome[];
  projectDigest: string;
}

export interface ImageLoaderContext {
  role: 'baseline' | 'candidate';
  stepId: string;
}

export type ImageLoader = (path: string, context: ImageLoaderContext) => Promise<RgbImage>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readJson(path: string, code: string, label: string): unknown {
  path = safeRoot(path);
  assertRegularFile(path, code, label);
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (error) {
    throw new DriftError(
      code,
      `Could not read ${label} at ${path}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  try {
    return JSON.parse(raw) as unknown;
  } catch (error) {
    throw new DriftError(
      code,
      `${label} at ${path} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

function parseSteps(value: unknown): DriftProjectStep[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new DriftError('run.no-steps', 'The run project has no steps to compare.');
  }
  const steps: DriftProjectStep[] = [];
  const seen = new Set<string>();
  value.forEach((entry, index) => {
    if (!isRecord(entry)) {
      throw new DriftError('run.invalid-project', `Project step ${index + 1} is not an object.`);
    }
    const id = entry['id'];
    const action = entry['action'];
    if (typeof id !== 'string' || id.trim() === '') {
      throw new DriftError('run.invalid-project', `Project step ${index + 1} has no id.`);
    }
    if (typeof action !== 'string' || action.trim() === '') {
      throw new DriftError('run.invalid-project', `Project step "${id}" has no action.`);
    }
    if (seen.has(id)) {
      throw new DriftError(
        'run.invalid-project',
        `Project step id "${id}" is used more than once.`,
      );
    }
    seen.add(id);
    steps.push({ ...entry, id, action } as DriftProjectStep);
  });
  return steps;
}

function parseProject(value: unknown): DriftProject {
  if (!isRecord(value)) {
    throw new DriftError('run.invalid-project', 'The run project must be a JSON object.');
  }
  const schemaVersion = value['schemaVersion'];
  const kind = value['kind'];
  if (schemaVersion !== 1 && !(schemaVersion === 2 && kind === 'desktop')) {
    throw new DriftError(
      'run.unsupported-project',
      `Unsupported project document (schemaVersion ${String(schemaVersion)}${kind === undefined ? '' : `, kind ${String(kind)}`}). Drift compares browser v1 and desktop v2 project runs only.`,
    );
  }
  const steps = parseSteps(value['steps']);
  const project: DriftProject = {
    schemaVersion,
    steps,
  };
  if (typeof value['name'] === 'string') project.name = value['name'];
  if (kind === 'desktop') project.kind = 'desktop';
  const target = value['target'];
  if (isRecord(target)) {
    const entry: NonNullable<DriftProject['target']> = {};
    for (const [key, entryValue] of Object.entries(target)) {
      if (typeof entryValue === 'string') entry[key] = entryValue;
    }
    project.target = entry;
  }
  const presentation = value['presentation'];
  if (isRecord(presentation)) {
    const entry: NonNullable<DriftProject['presentation']> = {};
    for (const [key, entryValue] of Object.entries(presentation)) {
      if (entryValue !== undefined) entry[key] = entryValue;
    }
    project.presentation = entry;
  }
  return project;
}

function parseTimeline(value: unknown): DriftTimelineInput {
  if (!isRecord(value)) {
    throw new DriftError('run.invalid-timeline', 'timeline.json must be a JSON object.');
  }
  const endedAtMs = value['endedAtMs'];
  if (typeof endedAtMs !== 'number' || !Number.isFinite(endedAtMs) || endedAtMs < 0) {
    throw new DriftError('run.invalid-timeline', 'timeline.json needs a non-negative endedAtMs.');
  }
  if (!Array.isArray(value['events'])) {
    throw new DriftError('run.invalid-timeline', 'timeline.json needs an events array.');
  }
  const events = value['events'].map((entry, index) => {
    if (
      !isRecord(entry) ||
      typeof entry['type'] !== 'string' ||
      typeof entry['tMs'] !== 'number' ||
      !Number.isFinite(entry['tMs'])
    ) {
      throw new DriftError(
        'run.invalid-timeline',
        `Timeline event ${index + 1} needs a type and a finite tMs.`,
      );
    }
    return entry as unknown as DriftTimelineInput['events'][number];
  });
  const viewportRaw = value['viewport'];
  const viewport =
    isRecord(viewportRaw) &&
    typeof viewportRaw['width'] === 'number' &&
    viewportRaw['width'] > 0 &&
    typeof viewportRaw['height'] === 'number' &&
    viewportRaw['height'] > 0
      ? { width: viewportRaw['width'], height: viewportRaw['height'] }
      : undefined;
  return {
    endedAtMs,
    events,
    ...(viewport === undefined ? {} : { viewport }),
  };
}

function parseFrames(value: unknown): CapturedFrame[] {
  if (!Array.isArray(value)) {
    throw new DriftError('run.invalid-frames', 'frames.json must be a JSON array.');
  }
  const frames: CapturedFrame[] = [];
  const seenFiles = new Set<string>();
  value.forEach((entry, index) => {
    if (!isRecord(entry)) {
      throw new DriftError('run.invalid-frames', `Frame ${index + 1} is not an object.`);
    }
    const file = entry['file'];
    if (typeof file !== 'string' || !FRAME_FILE_PATTERN.test(file)) {
      throw new DriftError(
        'run.invalid-frames',
        `Frame ${index + 1} needs a plain file name inside the frames directory.`,
      );
    }
    if (seenFiles.has(file)) {
      throw new DriftError('run.invalid-frames', `Frame file "${file}" is listed more than once.`);
    }
    seenFiles.add(file);
    const tMs = entry['tMs'];
    if (typeof tMs !== 'number' || !Number.isFinite(tMs) || tMs < 0) {
      throw new DriftError('run.invalid-frames', `Frame "${file}" needs a non-negative tMs.`);
    }
    const presentedAtMs = entry['presentedAtMs'];
    if (
      presentedAtMs !== undefined &&
      (typeof presentedAtMs !== 'number' || !Number.isFinite(presentedAtMs))
    ) {
      throw new DriftError('run.invalid-frames', `Frame "${file}" has an invalid presentedAtMs.`);
    }
    const width = entry['width'];
    const height = entry['height'];
    const validSize =
      typeof width === 'number' &&
      Number.isInteger(width) &&
      width > 0 &&
      typeof height === 'number' &&
      Number.isInteger(height) &&
      height > 0;
    if ((width !== undefined || height !== undefined) && !validSize) {
      throw new DriftError('run.invalid-frames', `Frame "${file}" has invalid dimensions.`);
    }
    const stepId = entry['stepId'];
    const phase = entry['phase'];
    if (phase !== undefined && phase !== 'before' && phase !== 'after') {
      throw new DriftError('run.invalid-frames', `Frame "${file}" has an invalid phase.`);
    }
    const frame: CapturedFrame = {
      file,
      tMs,
      width: validSize ? (width as number) : 0,
      height: validSize ? (height as number) : 0,
      ...(typeof presentedAtMs === 'number' ? { presentedAtMs } : {}),
      ...(typeof stepId === 'string' && stepId !== '' ? { stepId } : {}),
      ...(phase === 'before' || phase === 'after' ? { phase } : {}),
    };
    frames.push(frame);
  });
  return frames;
}

function optionalString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

function optionalPositiveNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

function optionalBoolean(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null;
}

function optionalStringArray(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string')) return null;
  return [
    ...new Set(value.map((entry) => (entry as string).trim()).filter((entry) => entry !== '')),
  ].sort((a, b) => a.localeCompare(b));
}

function parseRecordingConfig(value: unknown): DriftRecordingConfig | null {
  if (!isRecord(value)) return null;
  const config: DriftRecordingConfig = {
    theme: optionalString(value['theme']),
    pace: optionalString(value['pace']),
    headed: optionalBoolean(value['headed']),
    skipExport: optionalBoolean(value['skipExport']),
  };
  return Object.values(config).some((entry) => entry !== null) ? config : null;
}

function parseCaptureMetadata(
  value: unknown,
  fallbackViewport: { width: number; height: number } | null,
  fallbackFps: number | null,
): DriftCaptureMetadata | null {
  if (!isRecord(value) && fallbackViewport === null && fallbackFps === null) return null;
  const record = isRecord(value) ? value : {};
  const metadata: DriftCaptureMetadata = {
    width: optionalPositiveNumber(record['width']) ?? fallbackViewport?.width ?? null,
    height: optionalPositiveNumber(record['height']) ?? fallbackViewport?.height ?? null,
    deviceScaleFactor: optionalPositiveNumber(record['deviceScaleFactor']),
    fps: optionalPositiveNumber(record['fps']) ?? fallbackFps,
    format: optionalString(record['format']),
    quality: optionalString(record['quality']),
  };
  return Object.values(metadata).some((entry) => entry !== null) ? metadata : null;
}

function parseManifest(value: unknown): RunManifestInfo {
  const empty: RunManifestInfo = {
    id: null,
    status: null,
    failure: null,
    viewport: null,
    fps: null,
    frames: null,
    engine: null,
    browserVersion: null,
    deviceScaleFactor: null,
    fonts: null,
    appRevision: null,
    fixtureSeed: null,
    recordingConfig: null,
    captureMetadata: null,
  };
  if (!isRecord(value)) return empty;
  const viewportRaw = value['viewport'];
  const viewport =
    isRecord(viewportRaw) &&
    optionalPositiveNumber(viewportRaw['width']) !== null &&
    optionalPositiveNumber(viewportRaw['height']) !== null
      ? {
          width: viewportRaw['width'] as number,
          height: viewportRaw['height'] as number,
        }
      : null;
  const output = value['output'];
  const fps =
    isRecord(output) && optionalPositiveNumber(output['fps']) !== null
      ? (output['fps'] as number)
      : null;
  const frames =
    typeof value['frames'] === 'number' && Number.isInteger(value['frames']) && value['frames'] >= 0
      ? value['frames']
      : null;
  const environment = isRecord(value['environment']) ? value['environment'] : {};
  const legacyEngine = optionalString(value['engine']);
  const engine = optionalString(environment['engine']) ?? legacyEngine;
  const browserVersion = optionalString(environment['browserVersion']);
  const deviceScaleFactor = optionalPositiveNumber(environment['deviceScaleFactor']);
  const fonts = optionalStringArray(environment['fonts']);
  const appRevision = optionalString(environment['appRevision']);
  const fixtureSeed = optionalString(environment['fixtureSeed']);
  const recordingConfig = parseRecordingConfig(environment['recording']);
  const captureMetadata = parseCaptureMetadata(environment['capture'], viewport, fps);
  const statusRaw = value['status'];
  const status =
    statusRaw === 'completed' ||
    statusRaw === 'failed' ||
    statusRaw === 'cancelled' ||
    statusRaw === 'captured'
      ? statusRaw
      : null;
  let failure: RunManifestInfo['failure'] = null;
  const failureRaw = value['failure'];
  if (isRecord(failureRaw) && typeof failureRaw['code'] === 'string') {
    const stepRaw = failureRaw['step'];
    let step: NonNullable<RunManifestInfo['failure']>['step'];
    if (
      isRecord(stepRaw) &&
      typeof stepRaw['index'] === 'number' &&
      Number.isInteger(stepRaw['index']) &&
      stepRaw['index'] >= 0 &&
      typeof stepRaw['id'] === 'string' &&
      typeof stepRaw['action'] === 'string'
    ) {
      step = {
        index: stepRaw['index'],
        id: stepRaw['id'],
        action: stepRaw['action'],
        ...(typeof stepRaw['target'] === 'string' ? { target: stepRaw['target'] } : {}),
      };
    }
    failure = {
      code: failureRaw['code'],
      stage: typeof failureRaw['stage'] === 'string' ? failureRaw['stage'] : 'capture',
      message: typeof failureRaw['message'] === 'string' ? failureRaw['message'] : '',
      ...(step === undefined ? {} : { step }),
    };
  }
  return {
    id: typeof value['id'] === 'string' ? value['id'] : null,
    status,
    failure,
    viewport,
    fps,
    frames,
    engine,
    browserVersion,
    deviceScaleFactor,
    fonts,
    appRevision,
    fixtureSeed,
    recordingConfig,
    captureMetadata,
  };
}

const MAX_OUTCOME_TEXT = 600;

function sanitizeOutcomeText(value: string): string {
  const redacted = redactDiagnosticText(value).trim();
  const safe = redacted === '' ? '[redacted]' : redacted;
  return safe.length > MAX_OUTCOME_TEXT ? `${safe.slice(0, MAX_OUTCOME_TEXT - 1)}…` : safe;
}

function sanitizeOutcome(outcome: DriftStepOutcome): DriftStepOutcome {
  return {
    ...outcome,
    ...(outcome.reason === undefined ? {} : { reason: sanitizeOutcomeText(outcome.reason) }),
    ...(outcome.expected === undefined ? {} : { expected: sanitizeOutcomeText(outcome.expected) }),
    ...(outcome.actual === undefined ? {} : { actual: sanitizeOutcomeText(outcome.actual) }),
  };
}

/**
 * Derive observed goal outcomes from the run manifest. A completed run proves
 * its steps ran; a failed run marks earlier steps passed, the failed step as
 * failed with its classified reason and later steps skipped. This keeps goal
 * results attached to real runs instead of relying only on sidecars.
 */
function outcomesFromManifest(
  project: DriftProject,
  manifest: RunManifestInfo,
): DriftStepOutcome[] {
  if (manifest.status === null) return [];
  const failure = manifest.failure;
  const reason = failure ? sanitizeOutcomeText(failure.message) : undefined;
  const failureStatus =
    failure?.stage === 'export' || failure?.stage === 'setup' || manifest.status === 'cancelled';
  return project.steps.map((step, index) => {
    if (manifest.status === 'completed' || manifest.status === 'captured') {
      return { stepId: step.id, status: 'passed' };
    }
    if (manifest.status === 'cancelled') {
      return {
        stepId: step.id,
        status: 'skipped',
        ...(reason === undefined ? {} : { reason }),
      };
    }
    if (failure?.step !== undefined) {
      const failedIndex = failure.step.index;
      if (
        !Number.isInteger(failedIndex) ||
        failedIndex < 0 ||
        failedIndex >= project.steps.length
      ) {
        // An out-of-range failure step cannot prove any earlier step passed.
        // Report every step as uncertain instead of silently marking all passed.
        const uncertain =
          reason ??
          sanitizeOutcomeText(
            `Reported failed step index ${String(failedIndex)} is outside the project; step outcomes are unknown.`,
          );
        return { stepId: step.id, status: 'skipped', reason: uncertain };
      }
      if (index < failedIndex) return { stepId: step.id, status: 'passed' };
      if (index === failedIndex) {
        const targetLoss =
          failure.code === 'TARGET_NOT_FOUND' ||
          failure.code === 'AMBIGUOUS_TARGET' ||
          failure.code === 'HIDDEN_CONTROL' ||
          failure.code === 'SAFETY_BLOCKED' ||
          failure.code === 'NO_SIDE_EFFECTS_BLOCKED';
        return {
          stepId: step.id,
          status: 'failed',
          code: targetLoss ? 'target-loss' : 'wrong-outcome',
          ...(reason === undefined ? {} : { reason }),
        };
      }
      return {
        stepId: step.id,
        status: 'skipped',
        ...(reason === undefined ? {} : { reason }),
      };
    }
    // An export failure means every interaction already ran and frames were
    // captured; do not report the steps themselves as skipped.
    if (manifest.status === 'failed' && failure?.stage === 'export' && failure.step === undefined) {
      return { stepId: step.id, status: 'passed' };
    }
    if (failureStatus) {
      return {
        stepId: step.id,
        status: 'skipped',
        ...(reason === undefined ? {} : { reason }),
      };
    }
    return {
      stepId: step.id,
      status: 'failed',
      code: 'wrong-outcome',
      ...(reason === undefined ? {} : { reason }),
    };
  });
}

function parseOutcomes(value: unknown): DriftStepOutcome[] {
  const list = Array.isArray(value)
    ? value
    : isRecord(value) && Array.isArray(value['steps'])
      ? value['steps']
      : null;
  if (list === null) {
    throw new DriftError(
      'run.invalid-outcomes',
      'outcomes.json must be an array of step outcomes or an object with a steps array.',
    );
  }
  return list.map((entry, index) => {
    if (!isRecord(entry)) {
      throw new DriftError('run.invalid-outcomes', `Outcome ${index + 1} is not an object.`);
    }
    const stepId = entry['stepId'];
    const status = entry['status'];
    if (typeof stepId !== 'string' || stepId.trim() === '') {
      throw new DriftError('run.invalid-outcomes', `Outcome ${index + 1} needs a stepId.`);
    }
    if (!OUTCOME_STATUSES.includes(status as DriftStepOutcomeStatus)) {
      throw new DriftError(
        'run.invalid-outcomes',
        `Outcome for "${stepId}" has an unknown status "${String(status)}".`,
      );
    }
    const code = entry['code'];
    if (code !== undefined && code !== 'target-loss' && code !== 'wrong-outcome') {
      throw new DriftError(
        'run.invalid-outcomes',
        `Outcome for "${stepId}" has an unknown code "${String(code)}".`,
      );
    }
    const outcome: DriftStepOutcome = {
      stepId,
      status: status as DriftStepOutcomeStatus,
    };
    if (code === 'target-loss' || code === 'wrong-outcome') outcome.code = code;
    for (const key of ['reason', 'expected', 'actual'] as const) {
      const field = entry[key];
      if (field !== undefined) {
        if (typeof field !== 'string') {
          throw new DriftError(
            'run.invalid-outcomes',
            `Outcome for "${stepId}" has a non-string ${key}.`,
          );
        }
        outcome[key] = field;
      }
    }
    return outcome;
  });
}

/** Throw when an existing path is a symbolic link, junction or non-directory. */
export function assertRealDirectory(path: string, code: string, label: string): void {
  path = safeRoot(path);
  let stats;
  try {
    stats = lstatSync(path);
  } catch {
    throw new DriftError(code, `${label} not found: ${path}`);
  }
  if (stats.isSymbolicLink()) {
    throw new DriftError(code, `${label} must not be a symbolic link or junction: ${path}`);
  }
  if (!stats.isDirectory()) {
    throw new DriftError(code, `${label} must be a directory: ${path}`);
  }
}

/** Create a directory if needed and refuse an existing link or non-directory. */
export function ensureRealDirectory(path: string, code = 'fs.unsafe-path'): void {
  path = safeRoot(path);
  if (existsSync(path)) {
    assertRealDirectory(path, code, 'Directory');
    return;
  }
  mkdirSync(path, { recursive: true });
  assertRealDirectory(path, code, 'Directory');
}

/** Refuse symbolic links, junctions and non-files before reading untrusted input. */
export function assertRegularFile(path: string, code: string, label: string): void {
  path = safeRoot(path);
  let stats;
  try {
    stats = lstatSync(path);
  } catch {
    throw new DriftError(code, `${label} not found: ${path}`);
  }
  if (stats.isSymbolicLink()) {
    throw new DriftError(code, `${label} must not be a symbolic link or junction: ${path}`);
  }
  if (!stats.isFile()) {
    throw new DriftError(code, `${label} must be a regular file: ${path}`);
  }
}

/** Read and validate the artifacts of one recorded Journey run. */
export function readRun(runDirInput: string): LoadedRun {
  const runDir = safeRoot(runDirInput);
  if (!existsSync(runDir)) {
    throw new DriftError('run.not-found', `Run directory not found: ${runDir}`);
  }
  assertRealDirectory(runDir, 'run.unsafe-path', 'Run directory');
  const projectPath = join(runDir, 'demo.journey.json');
  const timelinePath = join(runDir, 'timeline.json');
  const framesPath = join(runDir, 'frames.json');
  for (const [path, label] of [
    [projectPath, 'demo.journey.json'],
    [timelinePath, 'timeline.json'],
    [framesPath, 'frames.json'],
  ] as const) {
    if (!existsSync(path)) {
      throw new DriftError(
        'run.missing-file',
        `"${runDir}" is not a Journey run: missing ${label}.`,
      );
    }
  }
  const projectRaw = readJson(projectPath, 'run.invalid-project', 'demo.journey.json');
  const project = parseProject(projectRaw);
  const timeline = parseTimeline(readJson(timelinePath, 'run.invalid-timeline', 'timeline.json'));
  const frames = parseFrames(readJson(framesPath, 'run.invalid-frames', 'frames.json'));
  const framesDir = join(runDir, FRAMES_DIR);
  if (existsSync(framesDir)) {
    assertRealDirectory(framesDir, 'run.unsafe-path', 'Run frames directory');
  }
  const manifestPath = join(runDir, 'run.json');
  const manifest = existsSync(manifestPath)
    ? parseManifest(readJson(manifestPath, 'run.invalid-manifest', 'run.json'))
    : parseManifest(undefined);
  const outcomesPath = join(runDir, 'outcomes.json');
  const sidecarOutcomes = existsSync(outcomesPath)
    ? parseOutcomes(readJson(outcomesPath, 'run.invalid-outcomes', 'outcomes.json'))
    : [];
  const manifestOutcomes = outcomesFromManifest(project, manifest);
  const merged = new Map<string, DriftStepOutcome>();
  for (const outcome of manifestOutcomes) merged.set(outcome.stepId, sanitizeOutcome(outcome));
  for (const outcome of sidecarOutcomes) merged.set(outcome.stepId, sanitizeOutcome(outcome));
  return {
    runDir,
    runId: manifest.id ?? basename(runDir),
    manifest,
    project,
    timeline,
    frames,
    outcomes: [...merged.values()],
    // Hash the complete project document, not only the fields drift reads,
    // so any presentation edit changes the recorded project digest.
    projectDigest: projectDigest(projectRaw),
  };
}

/** Resolve a plain frame file name inside a frames directory, safely. */
export function framePath(framesDir: string, file: string): string {
  if (!FRAME_FILE_PATTERN.test(file)) {
    throw new DriftError('run.invalid-frames', `Unsafe frame file name "${file}".`);
  }
  return safeChild(framesDir, file);
}

function assertFrameFile(path: string): void {
  path = safeRoot(path);
  if (!existsSync(path)) {
    throw new DriftError('frame.missing', `Frame file not found: ${path}`);
  }
  const stats = lstatSync(path);
  if (stats.isSymbolicLink()) {
    throw new DriftError('frame.unsafe-path', `Frame path must not be a symbolic link: ${path}`);
  }
  if (!stats.isFile()) {
    throw new DriftError('frame.missing', `Frame path is not a file: ${path}`);
  }
  if (stats.size > MAX_FRAME_FILE_BYTES) {
    throw new DriftError(
      'frame.too-large',
      `Frame file ${path} is ${stats.size} bytes, above the ${MAX_FRAME_FILE_BYTES} byte limit.`,
    );
  }
  if (stats.size === 0) {
    throw new DriftError('frame.invalid', `Frame file is empty: ${path}`);
  }
}

export function sha256File(path: string): string {
  path = safeRoot(path);
  assertFrameFile(path);
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

export function readFrameBytes(path: string): Buffer {
  path = safeRoot(path);
  assertFrameFile(path);
  return readFileSync(path);
}

function toRgb(
  imageData: { data: Uint8ClampedArray | Uint8Array },
  width: number,
  height: number,
): RgbImage {
  const total = width * height;
  const rgb = new Uint8Array(total * 3);
  for (let pixel = 0; pixel < total; pixel += 1) {
    const source = pixel * 4;
    const target = pixel * 3;
    rgb[target] = imageData.data[source]!;
    rgb[target + 1] = imageData.data[source + 1]!;
    rgb[target + 2] = imageData.data[source + 2]!;
  }
  return { width, height, data: rgb };
}

/** Decode a frame image (JPEG, PNG or WebP) to tightly packed RGB bytes. */
export async function loadRgbImage(path: string): Promise<RgbImage> {
  path = safeRoot(path);
  assertFrameFile(path);
  const canvasModule = await import('@napi-rs/canvas');
  let image: Awaited<ReturnType<typeof canvasModule.loadImage>>;
  try {
    image = await canvasModule.loadImage(path);
  } catch (error) {
    throw new DriftError(
      'image.decode-failed',
      `Could not decode frame image ${path}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const width = Math.round(image.width);
  const height = Math.round(image.height);
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width <= 0 ||
    height <= 0 ||
    width > MAX_FRAME_EDGE ||
    height > MAX_FRAME_EDGE
  ) {
    throw new DriftError(
      'image.invalid',
      `Frame ${path} has unsupported dimensions ${image.width}x${image.height}.`,
    );
  }
  const canvas = canvasModule.createCanvas(width, height);
  const context = canvas.getContext('2d');
  context.drawImage(image, 0, 0, width, height);
  return toRgb(context.getImageData(0, 0, width, height), width, height);
}

let tempCounter = 0;

/** Write a file in one rename so a crash cannot leave a half-written baseline. */
export function writeFileAtomic(path: string, data: string | Uint8Array): void {
  path = safeRoot(path);
  const directory = dirname(path);
  ensureRealDirectory(directory);
  if (existsSync(path)) {
    const existing = lstatSync(path);
    if (existing.isSymbolicLink()) {
      throw new DriftError('fs.unsafe-path', `Refusing to write through a symbolic link: ${path}`);
    }
    if (!existing.isFile()) {
      throw new DriftError('fs.unsafe-path', `Refusing to replace a non-file: ${path}`);
    }
  }
  tempCounter += 1;
  const temporary = `${path}.tmp-${process.pid}-${tempCounter}`;
  try {
    writeFileSync(temporary, data, { flag: 'wx' });
    renameSync(temporary, path);
  } catch (error) {
    try {
      if (existsSync(temporary)) unlinkSync(temporary);
    } catch {
      // Best effort cleanup; the original error is more useful.
    }
    throw error;
  }
}

/** Copy a frame file atomically and return its bytes. */
export function copyFrameAtomic(source: string, destination: string): Buffer {
  const bytes = readFrameBytes(source);
  writeFileAtomic(destination, bytes);
  return bytes;
}

/** A safe baseline frame file name for a step, preserving the image extension. */
export function baselineFrameFileName(index: number, stepId: string, originalFile: string): string {
  const match = FRAME_EXTENSION.exec(originalFile);
  if (!match) {
    throw new DriftError(
      'frame.unsupported-format',
      `Frame "${originalFile}" is not a JPEG, PNG or WebP image.`,
    );
  }
  const safeId = stepId
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^[^A-Za-z0-9]+/, '')
    .slice(0, 60);
  const prefix = String(index + 1).padStart(3, '0');
  return `${prefix}-${safeId || 'step'}${match[0].toLowerCase()}`;
}

/** Safe relative path inside a baseline or report asset directory. */
export function safeAssetName(stepId: string): string {
  const safe = stepId
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^[^A-Za-z0-9]+/, '')
    .slice(0, 60);
  return safe || 'step';
}

export { FRAME_EXTENSION };
