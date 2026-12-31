/**
 * Presentation-only regeneration - apply edited presentation settings to
 * existing recorded evidence without starting a browser.
 *
 * Recorded evidence (timeline, frames, raw frame bytes) is immutable input:
 * this module proves the target project's steps match the stored project's
 * steps, copies the evidence byte-for-byte into a new run directory, writes
 * the edited project and a provenance record, and re-renders only the
 * presentation (theme, stage, overlays, branding, motion appearance) with the
 * existing replay compositor. A step change is refused; use selective
 * regeneration or a new recording for that.
 */

import { createHash } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { projectSchema, type JourneyProject } from '@journey/protocol';
import { z } from 'zod';
import { MAX_FRAME_TIME_MS, isSafeFrameFileName } from '../capture/frames.js';
import type { ExportQuality, VideoFormat } from '../capture/compositor.js';
import { canonicalJson } from '../replay/cache.js';
import { exportRun } from '../replay/index.js';

/** Name of the provenance record written into a regenerated run directory. */
export const PRESENTATION_REGENERATION_PROVENANCE_FILE = 'presentation-regeneration.json';

/** A typed failure for presentation-only regeneration input and output rules. */
export class PresentationRegenerationError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'PresentationRegenerationError';
    this.code = code;
  }
}

export interface PresentationRegenerationOptions {
  /** Edited project object; mutually exclusive with `projectPath`. */
  project?: JourneyProject | undefined;
  /** Edited project file; mutually exclusive with `project`. */
  projectPath?: string | undefined;
  /** Exact new run directory to create or replace atomically. */
  outDir: string;
  /** Atomically replace an existing output directory. */
  replace?: boolean | undefined;
  /** Container to encode. Defaults to mp4. */
  format?: VideoFormat | undefined;
  /** Encoding effort. Defaults to the replay default (balanced). */
  quality?: ExportQuality | undefined;
  signal?: AbortSignal | undefined;
  onProgress?: ((message: string, fraction?: number) => void) | undefined;
}

export interface PresentationRegenerationProvenance {
  schemaVersion: 1;
  kind: 'journey.presentation-regeneration';
  createdAt: string;
  browserCapture: false;
  reusedFrames: number;
  source: {
    runId: string;
    timelineDigest: string;
    framesDigest: string;
    projectDigest: string;
  };
  target: {
    projectDigest: string;
    presentationDigest: string;
    video: string;
  };
}

export interface PresentationRegenerationResult {
  mode: 'presentation-only';
  runDir: string;
  videoPath: string;
  sourceRunId: string;
  reusedFrames: number;
  timelineDigest: string;
  framesDigest: string;
  sourceProjectDigest: string;
  targetProjectDigest: string;
  presentationDigest: string;
  provenancePath: string;
}

const VIDEO_FORMATS: readonly VideoFormat[] = ['mp4', 'webm', 'gif'];
const EXPORT_QUALITIES: readonly ExportQuality[] = ['draft', 'balanced', 'high'];
let backupCounter = 0;

const timelineRecordSchema = z.object({
  viewport: z.object({
    width: z.number().int().min(1).max(20_000),
    height: z.number().int().min(1).max(20_000),
  }),
  endedAtMs: z
    .number()
    .nonnegative()
    .max(60 * 60 * 1_000),
  events: z.array(z.record(z.string(), z.unknown())).max(200_000),
});

const frameRecordSchema = z
  .object({
    file: z.string().refine(isSafeFrameFileName, 'expected a plain frame file name'),
    tMs: z.number().finite().nonnegative().max(MAX_FRAME_TIME_MS),
    presentedAtMs: z.number().finite().min(-60_000).max(MAX_FRAME_TIME_MS).optional(),
  })
  .loose();

const framesRecordSchema = z.array(frameRecordSchema).min(1).max(100_000);

const sourceManifestSchema = z
  .object({
    schemaVersion: z.literal(1),
    id: z.string().min(1).max(300),
    createdAt: z.string().min(1).max(100),
    status: z.enum(['completed', 'captured', 'failed', 'cancelled']),
    project: z.string().min(1),
    video: z.string().nullable(),
    durationMs: z.number().nullable(),
    frames: z.number().int().nonnegative(),
    viewport: z.object({ width: z.number().positive(), height: z.number().positive() }),
  })
  .loose();

type SourceFrame = z.infer<typeof frameRecordSchema>;
type SourceManifest = z.infer<typeof sourceManifestSchema>;

interface LoadedSourceRun {
  sourceRunDir: string;
  sourceRunId: string;
  timelineBytes: Buffer;
  framesBytes: Buffer;
  frames: SourceFrame[];
  timelineDigest: string;
  sourceProject: JourneyProject;
  sourceProjectDigest: string;
  manifestRaw: Record<string, unknown>;
  manifest: SourceManifest;
}

function fail(code: string, message: string): never {
  throw new PresentationRegenerationError(code, message);
}

function sha256Hex(value: string | Uint8Array): string {
  return createHash('sha256').update(value).digest('hex');
}

function digestJson(value: unknown): string {
  return sha256Hex(canonicalJson(value));
}

function describeZodError(error: z.ZodError): string {
  const issue = error.issues[0];
  return issue ? `${issue.path.join('.') || 'root'}: ${issue.message}` : 'invalid value';
}

function requireDirectory(path: string, code: string, label: string): void {
  let stats;
  try {
    stats = lstatSync(path);
  } catch {
    fail(code, `${label} was not found: ${path}.`);
  }
  if (!stats.isDirectory()) {
    fail(code, `${label} must be a regular directory: ${path}.`);
  }
}

function requirePlainFile(path: string, code: string, label: string): void {
  let stats;
  try {
    stats = lstatSync(path);
  } catch {
    fail(code, `${label} was not found: ${path}.`);
  }
  if (!stats.isFile()) {
    fail(code, `${label} must be a regular file: ${path}.`);
  }
}

function readJsonFile(path: string, code: string, label: string): unknown {
  const text = readFileSync(path, 'utf8');
  try {
    return JSON.parse(text) as unknown;
  } catch (error) {
    fail(
      code,
      `${label} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

function isSameOrInside(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function canonicalTargetPath(path: string): string {
  const absolute = resolve(path);
  const tail: string[] = [];
  let current = absolute;
  while (!existsSync(current)) {
    const parent = dirname(current);
    if (parent === current) return absolute;
    tail.unshift(basename(current));
    current = parent;
  }
  try {
    return join(realpathSync(current), ...tail);
  } catch {
    return absolute;
  }
}

function throwIfCancelled(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw new PresentationRegenerationError(
      'presentation.cancelled',
      'Presentation regeneration cancelled.',
    );
  }
}

function loadTargetProject(options: PresentationRegenerationOptions): JourneyProject {
  const hasProject = options.project !== undefined;
  const hasPath = options.projectPath !== undefined;
  if (hasProject === hasPath) {
    fail('presentation.invalid-project', 'Provide either project or projectPath, not both.');
  }
  let raw: unknown;
  if (hasProject) {
    raw = options.project;
  } else {
    if (typeof options.projectPath !== 'string' || options.projectPath.trim() === '') {
      fail('presentation.invalid-project', 'The project path must not be empty.');
    }
    const projectPath = resolve(options.projectPath);
    requirePlainFile(projectPath, 'presentation.invalid-project', 'Project file');
    raw = readJsonFile(
      projectPath,
      'presentation.invalid-project',
      `Project file "${projectPath}"`,
    );
  }
  const parsed = projectSchema.safeParse(raw);
  if (!parsed.success) {
    fail(
      'presentation.invalid-project',
      `The edited project is invalid (${describeZodError(parsed.error)}).`,
    );
  }
  return parsed.data;
}

function loadSourceRun(sourceInput: string): LoadedSourceRun {
  if (typeof sourceInput !== 'string' || sourceInput.trim() === '') {
    fail('presentation.invalid-source', 'A source run directory is required.');
  }
  const sourceRunDir = resolve(sourceInput);
  requireDirectory(sourceRunDir, 'presentation.invalid-source', 'Source run directory');
  const framesDir = join(sourceRunDir, 'frames');
  requireDirectory(framesDir, 'presentation.invalid-source', 'Source run frames directory');

  const timelinePath = join(sourceRunDir, 'timeline.json');
  const framesPath = join(sourceRunDir, 'frames.json');
  const manifestPath = join(sourceRunDir, 'run.json');
  const projectPath = join(sourceRunDir, 'demo.journey.json');
  requirePlainFile(timelinePath, 'presentation.invalid-source', 'Source timeline.json');
  requirePlainFile(framesPath, 'presentation.invalid-source', 'Source frames.json');
  requirePlainFile(manifestPath, 'presentation.invalid-source', 'Source run.json');
  requirePlainFile(projectPath, 'presentation.invalid-source', 'Source demo.journey.json');

  const timelineBytes = readFileSync(timelinePath);
  const framesBytes = readFileSync(framesPath);
  let timelineRaw: unknown;
  let framesRaw: unknown;
  try {
    timelineRaw = JSON.parse(timelineBytes.toString('utf8')) as unknown;
  } catch (error) {
    fail(
      'presentation.invalid-source',
      `Source timeline.json is not valid JSON: ${error instanceof Error ? error.message : String(error)}.`,
    );
  }
  try {
    framesRaw = JSON.parse(framesBytes.toString('utf8')) as unknown;
  } catch (error) {
    fail(
      'presentation.invalid-source',
      `Source frames.json is not valid JSON: ${error instanceof Error ? error.message : String(error)}.`,
    );
  }
  const timelineParsed = timelineRecordSchema.safeParse(timelineRaw);
  if (!timelineParsed.success) {
    fail(
      'presentation.invalid-source',
      `Source timeline.json is invalid (${describeZodError(timelineParsed.error)}).`,
    );
  }
  const framesParsed = framesRecordSchema.safeParse(framesRaw);
  if (!framesParsed.success) {
    fail(
      'presentation.invalid-source',
      `Source frames.json is invalid (${describeZodError(framesParsed.error)}).`,
    );
  }

  const manifestRaw = readJsonFile(manifestPath, 'presentation.invalid-source', 'Source run.json');
  const manifestParsed = sourceManifestSchema.safeParse(manifestRaw);
  if (!manifestParsed.success) {
    fail(
      'presentation.invalid-source',
      `Source run.json is invalid (${describeZodError(manifestParsed.error)}).`,
    );
  }
  const manifest = manifestParsed.data;
  if (manifest.status !== 'completed' && manifest.status !== 'captured') {
    fail(
      'presentation.invalid-source',
      `Source run status is "${manifest.status}"; only completed or captured runs have complete evidence.`,
    );
  }
  if (manifest.project !== 'demo.journey.json') {
    fail('presentation.invalid-source', 'Source run.json must reference demo.journey.json.');
  }
  const frames = framesParsed.data;
  if (manifest.frames !== frames.length) {
    fail(
      'presentation.invalid-source',
      `Source run.json records ${manifest.frames} frame(s) but frames.json lists ${frames.length}.`,
    );
  }
  for (const frame of frames) {
    requirePlainFile(
      join(framesDir, frame.file),
      'presentation.invalid-source',
      `Source frame "${frame.file}"`,
    );
  }

  const projectRaw = readJsonFile(
    projectPath,
    'presentation.invalid-source',
    'Source demo.journey.json',
  );
  const projectParsed = projectSchema.safeParse(projectRaw);
  if (!projectParsed.success) {
    fail(
      'presentation.invalid-source',
      `Source demo.journey.json is not a valid browser project (${describeZodError(projectParsed.error)}).`,
    );
  }
  const sourceProject = projectParsed.data;
  return {
    sourceRunDir,
    sourceRunId: basename(sourceRunDir),
    timelineBytes,
    framesBytes,
    frames,
    timelineDigest: sha256Hex(timelineBytes),
    sourceProject,
    sourceProjectDigest: digestJson(sourceProject),
    manifestRaw: manifestParsed.data as Record<string, unknown>,
    manifest,
  };
}

function ensureOutputTarget(sourceReal: string, outDir: string, replace: boolean): void {
  if (
    sourceReal === outDir ||
    isSameOrInside(sourceReal, outDir) ||
    isSameOrInside(outDir, sourceReal)
  ) {
    fail(
      'presentation.invalid-output',
      'The output directory must not be the source run, inside it, or contain it.',
    );
  }
  if (!existsSync(outDir)) return;
  let stats;
  try {
    stats = lstatSync(outDir);
  } catch {
    fail('presentation.invalid-output', `Could not inspect the output path: ${outDir}.`);
  }
  if (!stats.isDirectory()) {
    fail('presentation.invalid-output', `The existing output path is not a directory: ${outDir}.`);
  }
  if (!replace) {
    fail(
      'presentation.exists',
      `Regeneration output already exists at ${outDir}; use replace to swap it atomically.`,
    );
  }
}

function commitStagedDirectory(stagedDir: string, outDir: string, replace: boolean): void {
  if (!existsSync(outDir)) {
    renameSync(stagedDir, outDir);
    return;
  }
  let stats;
  try {
    stats = lstatSync(outDir);
  } catch {
    fail('presentation.invalid-output', `Could not inspect the output path: ${outDir}.`);
  }
  if (!stats.isDirectory()) {
    fail('presentation.invalid-output', `The existing output path is not a directory: ${outDir}.`);
  }
  if (!replace) {
    fail(
      'presentation.exists',
      `Regeneration output already exists at ${outDir}; use replace to swap it atomically.`,
    );
  }
  backupCounter += 1;
  const backup = `${outDir}.backup-${process.pid}-${backupCounter}`;
  let movedOld = false;
  try {
    renameSync(outDir, backup);
    movedOld = true;
    renameSync(stagedDir, outDir);
    rmSync(backup, { recursive: true, force: true });
  } catch (error) {
    if (movedOld && !existsSync(outDir) && existsSync(backup)) {
      try {
        renameSync(backup, outDir);
      } catch {
        // Keep the original error; the backup stays for manual recovery.
      }
    }
    throw error;
  }
}

/**
 * Re-render a recorded run with an edited presentation, without recapturing.
 * The source run is read-only; recorded frames and timeline are copied
 * byte-for-byte, and only the project presentation and exported video change.
 */
export async function regeneratePresentationOnly(
  sourceRunInput: string,
  options: PresentationRegenerationOptions,
): Promise<PresentationRegenerationResult> {
  throwIfCancelled(options.signal);
  if (typeof options.outDir !== 'string' || options.outDir.trim() === '') {
    fail('presentation.invalid-output', 'An output directory is required (outDir).');
  }
  const outDir = resolve(options.outDir);
  if (basename(outDir) === '' || basename(outDir) === '.' || basename(outDir) === '..') {
    fail('presentation.invalid-output', 'The output directory must name a directory.');
  }
  const format = options.format ?? 'mp4';
  if (!VIDEO_FORMATS.includes(format)) {
    fail(
      'presentation.invalid-output',
      `Unsupported video format "${String(format)}"; use mp4, webm or gif.`,
    );
  }
  if (options.quality !== undefined && !EXPORT_QUALITIES.includes(options.quality)) {
    fail(
      'presentation.invalid-output',
      `Unsupported export quality "${String(options.quality)}"; use draft, balanced or high.`,
    );
  }

  const targetProject = loadTargetProject(options);
  const source = loadSourceRun(sourceRunInput);
  throwIfCancelled(options.signal);

  if (canonicalJson(source.sourceProject.steps) !== canonicalJson(targetProject.steps)) {
    fail(
      'presentation.steps-changed',
      'Presentation-only regeneration cannot change recorded steps; use selective regeneration or record a new run instead.',
    );
  }

  let sourceReal: string;
  try {
    sourceReal = realpathSync(source.sourceRunDir);
  } catch {
    fail(
      'presentation.invalid-source',
      `Could not resolve the source run: ${source.sourceRunDir}.`,
    );
  }
  const comparisonOutDir = canonicalTargetPath(outDir);
  ensureOutputTarget(sourceReal, comparisonOutDir, options.replace === true);
  ensureOutputTarget(sourceReal, outDir, options.replace === true);

  const parent = dirname(outDir);
  mkdirSync(parent, { recursive: true });
  let parentStats;
  try {
    parentStats = statSync(parent);
  } catch {
    fail('presentation.invalid-output', `Could not create the output parent directory: ${parent}.`);
  }
  if (!parentStats.isDirectory()) {
    fail('presentation.invalid-output', `The output parent is not a directory: ${parent}.`);
  }

  options.onProgress?.('Validated source evidence and presentation-only plan');
  const createdAt = new Date().toISOString();
  const stagingDir = mkdtempSync(join(parent, `.${basename(outDir)}.partial-`));
  let stagingCommitted = false;
  try {
    const stagingFramesDir = join(stagingDir, 'frames');
    mkdirSync(stagingFramesDir);
    writeFileSync(join(stagingDir, 'timeline.json'), source.timelineBytes);
    writeFileSync(join(stagingDir, 'frames.json'), source.framesBytes);

    const frameDigests: string[] = [];
    let frameBytesTotal = 0;
    for (const frame of source.frames) {
      const bytes = readFileSync(join(source.sourceRunDir, 'frames', frame.file));
      writeFileSync(join(stagingFramesDir, frame.file), bytes);
      frameDigests.push(`${frame.file}\u0000${frame.tMs}\u0000${sha256Hex(bytes)}`);
      frameBytesTotal += bytes.length;
    }
    const framesDigest = sha256Hex(`${sha256Hex(source.framesBytes)}\n${frameDigests.join('\n')}`);
    const targetProjectDigest = digestJson(targetProject);
    const presentationDigest = digestJson(targetProject.presentation);
    writeFileSync(
      join(stagingDir, 'demo.journey.json'),
      `${JSON.stringify(targetProject, null, 2)}\n`,
    );

    const manifestRecord: Record<string, unknown> = { ...source.manifestRaw };
    delete manifestRecord['output'];
    delete manifestRecord['timings'];
    delete manifestRecord['failureStage'];
    delete manifestRecord['error'];
    delete manifestRecord['failure'];
    manifestRecord['id'] = basename(outDir);
    manifestRecord['createdAt'] = createdAt;
    manifestRecord['status'] = 'completed';
    manifestRecord['project'] = 'demo.journey.json';
    manifestRecord['video'] = null;
    manifestRecord['durationMs'] = null;
    manifestRecord['frames'] = source.frames.length;
    manifestRecord['framesBytes'] = frameBytesTotal;
    const updatedManifest = sourceManifestSchema.safeParse(manifestRecord);
    if (!updatedManifest.success) {
      fail(
        'presentation.invalid-source',
        `Source run.json cannot be carried to a new run (${describeZodError(updatedManifest.error)}).`,
      );
    }
    writeFileSync(join(stagingDir, 'run.json'), `${JSON.stringify(manifestRecord, null, 2)}\n`);

    const videoFileName = `demo.${format}`;
    const provenance: PresentationRegenerationProvenance = {
      schemaVersion: 1,
      kind: 'journey.presentation-regeneration',
      createdAt,
      browserCapture: false,
      reusedFrames: source.frames.length,
      source: {
        runId: source.sourceRunId,
        timelineDigest: source.timelineDigest,
        framesDigest,
        projectDigest: source.sourceProjectDigest,
      },
      target: {
        projectDigest: targetProjectDigest,
        presentationDigest,
        video: videoFileName,
      },
    };
    const stagingProvenancePath = join(stagingDir, PRESENTATION_REGENERATION_PROVENANCE_FILE);
    writeFileSync(stagingProvenancePath, `${JSON.stringify(provenance, null, 2)}\n`);

    throwIfCancelled(options.signal);
    await exportRun(stagingDir, {
      outputPath: join(stagingDir, videoFileName),
      format,
      ...(options.quality ? { quality: options.quality } : {}),
      presentation: targetProject.presentation,
      cache: false,
      signal: options.signal,
      onProgress: (fraction) => options.onProgress?.('Composing video', fraction),
    });
    if (options.signal?.aborted) {
      throw new PresentationRegenerationError(
        'presentation.cancelled',
        'Presentation regeneration cancelled.',
      );
    }
    const stagedVideoPath = join(stagingDir, videoFileName);
    if (!existsSync(stagedVideoPath) || statSync(stagedVideoPath).size === 0) {
      fail('presentation.export-failed', 'The presentation export did not produce a video file.');
    }
    commitStagedDirectory(stagingDir, outDir, options.replace === true);
    stagingCommitted = true;
    return {
      mode: 'presentation-only',
      runDir: outDir,
      videoPath: join(outDir, videoFileName),
      sourceRunId: source.sourceRunId,
      reusedFrames: source.frames.length,
      timelineDigest: source.timelineDigest,
      framesDigest,
      sourceProjectDigest: source.sourceProjectDigest,
      targetProjectDigest,
      presentationDigest,
      provenancePath: join(outDir, PRESENTATION_REGENERATION_PROVENANCE_FILE),
    };
  } catch (error) {
    if (options.signal?.aborted) {
      throw new PresentationRegenerationError(
        'presentation.cancelled',
        'Presentation regeneration cancelled.',
      );
    }
    throw error;
  } finally {
    if (!stagingCommitted) rmSync(stagingDir, { recursive: true, force: true });
  }
}
