/**
 * Safe loading and validation of run directories for visual drift checks.
 *
 * A run directory on disk is untrusted input. Frame names in `frames.json`
 * must be one plain path segment, every referenced file must be a regular file
 * whose real path stays inside `frames/`, and the project must be a browser
 * schemaVersion 1 project. All failures are `DriftInputError` so the CLI can
 * classify them as validation errors (exit code 2).
 */
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { projectSchema, type JourneyProject } from '@journey/protocol';
import {
  applicationFrames,
  isSafeFrameFileName,
  MAX_FRAME_TIME_MS,
  orderFramesForComposition,
} from '../capture/frames.js';
import type { CapturedFrame } from '../capture/index.js';
import type { Timeline, TimelineEvent } from '../timeline.js';

export class DriftInputError extends Error {
  override name = 'DriftInputError';
}

export const MAX_DRIFT_FRAMES = 10_000;
export const MAX_DRIFT_FRAME_BYTES = 50 * 1024 * 1024;
export const MAX_DRIFT_TIMELINE_EVENTS = 10_000;

export interface LoadedDriftRun {
  dir: string;
  framesDir: string;
  project: JourneyProject;
  timeline: Timeline;
  frames: CapturedFrame[];
  orderedFrames: CapturedFrame[];
  projectDigest: string;
  timelineDigest: string;
  framesDigest: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function readJson(path: string, label: string, maxBytes = 16 * 1024 * 1024): unknown {
  let stats;
  try {
    stats = lstatSync(path);
  } catch {
    throw new DriftInputError(`${label} not found: ${path}`);
  }
  if (stats.isSymbolicLink() || !stats.isFile()) {
    throw new DriftInputError(`${label} must be a regular file: ${path}`);
  }
  if (stats.size <= 0 || stats.size > maxBytes) {
    throw new DriftInputError(
      `${label} has an unsupported size (${stats.size} bytes; maximum ${maxBytes}).`,
    );
  }
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (error) {
    throw new DriftInputError(
      `Could not read ${label} at ${path}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new DriftInputError(`${label} at ${path} is not valid JSON.`);
  }
}

function isInsideDirectory(parentReal: string, candidateReal: string): boolean {
  const offset = relative(parentReal, candidateReal);
  return offset !== '' && !offset.startsWith('..') && !isAbsolute(offset);
}

function readRegularFile(path: string, label: string, maxBytes: number): Buffer {
  let stats;
  try {
    stats = lstatSync(path);
  } catch {
    throw new DriftInputError(`${label} not found: ${path}`);
  }
  if (stats.isSymbolicLink() || !stats.isFile()) {
    throw new DriftInputError(`${label} must be a regular file: ${path}`);
  }
  if (stats.size <= 0 || stats.size > maxBytes) {
    throw new DriftInputError(
      `${label} has an unsupported size (${stats.size} bytes; maximum ${maxBytes}).`,
    );
  }
  try {
    return readFileSync(path);
  } catch (error) {
    throw new DriftInputError(
      `Could not read ${label} at ${path}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

function parseViewport(value: unknown, label: string): { width: number; height: number } {
  if (!isRecord(value)) throw new DriftInputError(`${label} is missing a viewport.`);
  const { width, height } = value;
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    (width as number) < 1 ||
    (height as number) < 1 ||
    (width as number) > 20_000 ||
    (height as number) > 20_000
  ) {
    throw new DriftInputError(`${label} has an invalid viewport.`);
  }
  return { width: width as number, height: height as number };
}

function parseTimeline(raw: unknown, label: string): Timeline {
  if (!isRecord(raw)) throw new DriftInputError(`${label} is not a timeline object.`);
  const viewport = parseViewport(raw.viewport, label);
  const endedAtMs = raw.endedAtMs;
  if (!isFiniteNumber(endedAtMs) || endedAtMs < 0 || endedAtMs > MAX_FRAME_TIME_MS) {
    throw new DriftInputError(`${label} has an invalid endedAtMs.`);
  }
  if (!Array.isArray(raw.events) || raw.events.length > MAX_DRIFT_TIMELINE_EVENTS) {
    throw new DriftInputError(`${label} has an invalid events list.`);
  }
  const events: TimelineEvent[] = [];
  raw.events.forEach((item, index) => {
    if (
      !isRecord(item) ||
      typeof item.type !== 'string' ||
      item.type.length === 0 ||
      item.type.length > 64 ||
      !isFiniteNumber(item.tMs) ||
      item.tMs < 0 ||
      item.tMs > MAX_FRAME_TIME_MS
    ) {
      throw new DriftInputError(`${label} event ${index + 1} is invalid.`);
    }
    events.push(item as unknown as TimelineEvent);
  });
  return { viewport, endedAtMs, events };
}

function parseFrames(
  raw: unknown,
  viewport: { width: number; height: number },
  label: string,
): CapturedFrame[] {
  if (!Array.isArray(raw) || raw.length > MAX_DRIFT_FRAMES) {
    throw new DriftInputError(`${label} is not a valid frame list.`);
  }
  const seen = new Set<string>();
  const frames: CapturedFrame[] = [];
  raw.forEach((item, index) => {
    if (!isRecord(item)) throw new DriftInputError(`${label} frame ${index + 1} is invalid.`);
    const file = item.file;
    if (!isSafeFrameFileName(file)) {
      throw new DriftInputError(`${label} frame ${index + 1} has an unsafe file name.`);
    }
    if (seen.has(file)) {
      throw new DriftInputError(`${label} lists frame file "${file}" more than once.`);
    }
    seen.add(file);
    const tMs = item.tMs;
    const presentedAtMs = item.presentedAtMs;
    if (!isFiniteNumber(tMs) || tMs < -60_000 || tMs > MAX_FRAME_TIME_MS) {
      throw new DriftInputError(`${label} frame ${index + 1} has an invalid time.`);
    }
    if (
      presentedAtMs !== undefined &&
      (!isFiniteNumber(presentedAtMs) ||
        presentedAtMs < -60_000 ||
        presentedAtMs > MAX_FRAME_TIME_MS)
    ) {
      throw new DriftInputError(`${label} frame ${index + 1} has an invalid presentation time.`);
    }
    const width =
      typeof item.width === 'number' && Number.isInteger(item.width) && item.width > 0
        ? item.width
        : viewport.width;
    const height =
      typeof item.height === 'number' && Number.isInteger(item.height) && item.height > 0
        ? item.height
        : viewport.height;
    frames.push({
      file,
      tMs,
      ...(presentedAtMs === undefined ? {} : { presentedAtMs }),
      width,
      height,
    });
  });
  return frames;
}

function assertFrameFileInside(
  framesDir: string,
  realFramesDir: string,
  file: string,
  runDir: string,
): string {
  const path = join(framesDir, file);
  let stats;
  try {
    stats = lstatSync(path);
  } catch {
    throw new DriftInputError(`Frame "${file}" is missing from ${runDir}.`);
  }
  if (stats.isSymbolicLink() || !stats.isFile()) {
    throw new DriftInputError(`Frame "${file}" in ${runDir} must be a regular file.`);
  }
  if (stats.size <= 0 || stats.size > MAX_DRIFT_FRAME_BYTES) {
    throw new DriftInputError(
      `Frame "${file}" in ${runDir} has an unsupported size (${stats.size} bytes; maximum ${MAX_DRIFT_FRAME_BYTES}).`,
    );
  }
  let real: string;
  try {
    real = realpathSync(path);
  } catch {
    throw new DriftInputError(`Frame "${file}" in ${runDir} cannot be resolved.`);
  }
  const inside = relative(realFramesDir, real);
  if (inside === '' || inside.startsWith('..') || isAbsolute(inside)) {
    throw new DriftInputError(`Frame "${file}" in ${runDir} escapes the frames directory.`);
  }
  return path;
}

/**
 * Load and validate a recorded browser run. The returned digests cover the
 * exact bytes of the project, timeline and frame manifest files.
 */
export function loadDriftRun(runDirInput: string): LoadedDriftRun {
  const dir = resolve(runDirInput);
  if (!existsSync(dir)) throw new DriftInputError(`Run directory not found: ${dir}.`);
  let dirStats;
  try {
    dirStats = statSync(dir);
  } catch {
    throw new DriftInputError(`Run directory cannot be read: ${dir}.`);
  }
  if (!dirStats.isDirectory()) throw new DriftInputError(`Not a run directory: ${dir}.`);

  let dirReal: string;
  try {
    dirReal = realpathSync(dir);
  } catch {
    throw new DriftInputError(`Run directory cannot be resolved: ${dir}.`);
  }

  const manifestRaw = readJson(join(dir, 'run.json'), 'run manifest', 1024 * 1024);
  if (!isRecord(manifestRaw)) {
    throw new DriftInputError(`Run manifest in ${dir} is not a JSON object.`);
  }
  const status = manifestRaw.status;
  if (status !== undefined && status !== 'completed' && status !== 'captured') {
    throw new DriftInputError(
      `Run ${dir} has status "${String(status)}"; drift comparison needs a completed or captured run.`,
    );
  }
  const manifestViewport =
    manifestRaw.viewport === undefined
      ? undefined
      : parseViewport(manifestRaw.viewport, `Run manifest in ${dir}`);

  const timelinePath = join(dir, 'timeline.json');
  const framesPath = join(dir, 'frames.json');
  const projectPath = join(dir, 'demo.journey.json');
  const timelineRaw = readJson(timelinePath, 'timeline');
  const framesRaw = readJson(framesPath, 'frame manifest');
  const projectRaw = readJson(projectPath, 'project');

  const timeline = parseTimeline(timelineRaw, `timeline.json in ${dir}`);
  if (
    manifestViewport !== undefined &&
    (manifestViewport.width !== timeline.viewport.width ||
      manifestViewport.height !== timeline.viewport.height)
  ) {
    throw new DriftInputError(
      `Run ${dir} has a viewport mismatch between run.json and timeline.json.`,
    );
  }
  const frames = parseFrames(framesRaw, timeline.viewport, `frames.json in ${dir}`);

  if (!isRecord(projectRaw)) {
    throw new DriftInputError(`Project in ${dir} is not a JSON object.`);
  }
  if (projectRaw.schemaVersion === 2) {
    throw new DriftInputError(
      `Run ${dir} is a desktop project; drift comparison supports browser schemaVersion 1 runs only.`,
    );
  }
  const parsedProject = projectSchema.safeParse(projectRaw);
  if (!parsedProject.success) {
    const first = parsedProject.error.issues[0];
    const detail = first
      ? `${first.path.join('.') || '(root)'}: ${first.message}`
      : 'invalid project';
    throw new DriftInputError(`Project in ${dir} is invalid: ${detail}`);
  }

  const framesDir = join(dir, 'frames');
  let framesStats;
  try {
    framesStats = lstatSync(framesDir);
  } catch {
    throw new DriftInputError(`Run ${dir} has no frames directory.`);
  }
  if (framesStats.isSymbolicLink() || !framesStats.isDirectory()) {
    throw new DriftInputError(`Run ${dir} frames path must be a regular directory inside the run.`);
  }
  let realFramesDir: string;
  try {
    realFramesDir = realpathSync(framesDir);
  } catch {
    throw new DriftInputError(`Run ${dir} frames directory cannot be resolved.`);
  }
  if (!isInsideDirectory(dirReal, realFramesDir)) {
    throw new DriftInputError(`Run ${dir} frames directory escapes the run directory.`);
  }
  for (const frame of frames) {
    assertFrameFileInside(framesDir, realFramesDir, frame.file, dir);
  }

  const orderedFrames = applicationFrames(orderFramesForComposition(frames), timeline);
  if (orderedFrames.length === 0) {
    throw new DriftInputError(`Run ${dir} has no usable frames for comparison.`);
  }

  const projectBuffer = readRegularFile(projectPath, 'project', 1024 * 1024);
  const timelineBuffer = readRegularFile(timelinePath, 'timeline', 16 * 1024 * 1024);
  const framesBuffer = readRegularFile(framesPath, 'frame manifest', 16 * 1024 * 1024);
  return {
    dir,
    framesDir,
    project: parsedProject.data,
    timeline,
    frames,
    orderedFrames,
    projectDigest: sha256(projectBuffer),
    timelineDigest: sha256(timelineBuffer),
    framesDigest: sha256(framesBuffer),
  };
}
