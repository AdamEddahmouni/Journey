/**
 * Drift baselines: a validated snapshot of a recorded run plus a manifest.
 *
 * Layout of a baseline directory:
 *
 *   <baseline>/baseline.json   validated manifest with content digests
 *   <baseline>/run/            project, timeline, frames.json and frames/
 *
 * Saving stages the copy next to the destination and renames it into place,
 * so an interrupted save never leaves a half-written baseline. Replacing an
 * existing baseline requires `replace: true` and refuses directories that are
 * not Journey drift baselines.
 */
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { z } from 'zod';
import type { JourneyProject } from '@journey/protocol';
import { recordProject, type RecordOptions } from '../replay/index.js';
import { DriftInputError, loadDriftRun, type LoadedDriftRun } from './run.js';

const sha256Hex = z.string().regex(/^[a-f0-9]{64}$/, 'Expected a lowercase SHA-256 hex digest');

export const driftBaselineManifestSchema = z.object({
  schemaVersion: z.literal(1),
  kind: z.literal('journey-drift-baseline'),
  createdAt: z.string().min(1).max(64),
  projectName: z.string().min(1).max(120),
  run: z.literal('run'),
  projectDigest: sha256Hex,
  timelineDigest: sha256Hex,
  framesDigest: sha256Hex,
  frameCount: z.number().int().nonnegative(),
  viewport: z.object({
    width: z.number().int().positive(),
    height: z.number().int().positive(),
  }),
});

export type DriftBaselineManifest = z.infer<typeof driftBaselineManifestSchema>;

export interface SaveBaselineOptions {
  /** Replace an existing baseline directory (must already hold a baseline). */
  replace?: boolean;
}

export interface LoadedDriftBaseline {
  baselineDir: string;
  manifest: DriftBaselineManifest;
  run: LoadedDriftRun;
}

function sha256File(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function isBaselineDirectory(path: string): boolean {
  const manifestPath = join(path, 'baseline.json');
  if (!existsSync(manifestPath)) return false;
  try {
    const raw = JSON.parse(readFileSync(manifestPath, 'utf8')) as unknown;
    return driftBaselineManifestSchema.safeParse(raw).success;
  } catch {
    return false;
  }
}

/**
 * Save an already recorded run as a drift baseline. The run is validated
 * before anything is written, and the saved copy contains only the project,
 * timeline, frame manifest and referenced frame files.
 */
export function saveDriftBaselineFromRun(
  runDirInput: string,
  baselineDirInput: string,
  options: SaveBaselineOptions = {},
): DriftBaselineManifest {
  const loaded = loadDriftRun(runDirInput);
  const baselineDir = resolve(baselineDirInput);
  const parent = dirname(baselineDir);
  mkdirSync(parent, { recursive: true });

  if (existsSync(baselineDir)) {
    let stats;
    try {
      stats = lstatSync(baselineDir);
    } catch {
      throw new DriftInputError(`Baseline path cannot be inspected: ${baselineDir}.`);
    }
    if (stats.isSymbolicLink() || !stats.isDirectory()) {
      throw new DriftInputError(`Baseline path exists and is not a directory: ${baselineDir}.`);
    }
    if (options.replace !== true) {
      throw new DriftInputError(
        `Baseline directory already exists: ${baselineDir}. Pass --replace to replace it.`,
      );
    }
    if (!isBaselineDirectory(baselineDir)) {
      throw new DriftInputError(
        `Refusing to replace ${baselineDir}: it is not a Journey drift baseline directory.`,
      );
    }
  }

  const staging = join(
    parent,
    `.${basename(baselineDir)}.staging-${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
  );
  try {
    const runOut = join(staging, 'run');
    const framesOut = join(runOut, 'frames');
    mkdirSync(framesOut, { recursive: true });
    for (const name of ['run.json', 'demo.journey.json', 'timeline.json', 'frames.json']) {
      copyFileSync(join(loaded.dir, name), join(runOut, name));
    }
    for (const frame of loaded.frames) {
      copyFileSync(join(loaded.framesDir, frame.file), join(framesOut, frame.file));
    }
    const manifest = driftBaselineManifestSchema.parse({
      schemaVersion: 1,
      kind: 'journey-drift-baseline',
      createdAt: new Date().toISOString(),
      projectName: loaded.project.name,
      run: 'run',
      projectDigest: loaded.projectDigest,
      timelineDigest: loaded.timelineDigest,
      framesDigest: loaded.framesDigest,
      frameCount: loaded.frames.length,
      viewport: {
        width: loaded.timeline.viewport.width,
        height: loaded.timeline.viewport.height,
      },
    });
    writeFileSync(join(staging, 'baseline.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    if (existsSync(baselineDir)) rmSync(baselineDir, { recursive: true, force: true });
    renameSync(staging, baselineDir);
    return manifest;
  } catch (error) {
    rmSync(staging, { recursive: true, force: true });
    if (error instanceof DriftInputError) throw error;
    throw new DriftInputError(
      `Could not save drift baseline to ${baselineDir}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/**
 * Read and verify a baseline directory. The manifest is validated and its
 * digests, frame count and viewport must match the stored run.
 */
export function readDriftBaseline(baselineDirInput: string): LoadedDriftBaseline {
  const baselineDir = resolve(baselineDirInput);
  if (!existsSync(baselineDir)) {
    throw new DriftInputError(`Baseline directory not found: ${baselineDir}.`);
  }
  let stats;
  try {
    stats = lstatSync(baselineDir);
  } catch {
    throw new DriftInputError(`Baseline directory cannot be read: ${baselineDir}.`);
  }
  if (stats.isSymbolicLink() || !stats.isDirectory()) {
    throw new DriftInputError(`Baseline path is not a directory: ${baselineDir}.`);
  }
  const manifestPath = join(baselineDir, 'baseline.json');
  if (!existsSync(manifestPath)) {
    throw new DriftInputError(
      `Not a Journey drift baseline (missing baseline.json): ${baselineDir}. Create one with journey drift <project> --save-baseline <dir>.`,
    );
  }
  let manifestStats;
  try {
    manifestStats = lstatSync(manifestPath);
  } catch {
    throw new DriftInputError(`Baseline manifest in ${baselineDir} cannot be read.`);
  }
  if (manifestStats.isSymbolicLink() || !manifestStats.isFile()) {
    throw new DriftInputError(
      `Baseline manifest in ${baselineDir} must be a regular file, not a symbolic link.`,
    );
  }
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(manifestPath, 'utf8')) as unknown;
  } catch {
    throw new DriftInputError(`Baseline manifest in ${baselineDir} is not valid JSON.`);
  }
  const parsed = driftBaselineManifestSchema.safeParse(raw);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    const detail = first
      ? `${first.path.join('.') || '(root)'}: ${first.message}`
      : 'invalid manifest';
    throw new DriftInputError(`Baseline manifest in ${baselineDir} is invalid: ${detail}`);
  }
  const manifest = parsed.data;
  const runDir = join(baselineDir, manifest.run);
  let runStats;
  try {
    runStats = lstatSync(runDir);
  } catch {
    throw new DriftInputError(`Baseline run directory is missing in ${baselineDir}.`);
  }
  if (runStats.isSymbolicLink() || !runStats.isDirectory()) {
    throw new DriftInputError(`Baseline run path must be a regular directory in ${baselineDir}.`);
  }
  const run = loadDriftRun(runDir);
  if (
    run.projectDigest !== manifest.projectDigest ||
    run.timelineDigest !== manifest.timelineDigest ||
    run.framesDigest !== manifest.framesDigest ||
    run.frames.length !== manifest.frameCount ||
    run.timeline.viewport.width !== manifest.viewport.width ||
    run.timeline.viewport.height !== manifest.viewport.height ||
    run.project.name !== manifest.projectName
  ) {
    throw new DriftInputError(
      `Baseline "${baselineDir}" does not match its baseline.json manifest. Re-save the baseline.`,
    );
  }
  return { baselineDir, manifest, run };
}

export type RecordDriftBaselineOptions = Omit<RecordOptions, 'outputDir' | 'skipExport'> &
  SaveBaselineOptions;

/**
 * Record a project into a temporary run (capture only, no video export) and
 * save that run as a baseline. The temporary run is removed afterwards.
 */
export async function recordDriftBaseline(
  projectInput: JourneyProject,
  baselineDirInput: string,
  options: RecordDriftBaselineOptions = {},
): Promise<DriftBaselineManifest> {
  const { replace, ...recordOptions } = options;
  const scratch = mkdtempSync(join(tmpdir(), 'journey-drift-baseline-'));
  try {
    const run = await recordProject(projectInput, {
      ...recordOptions,
      outputDir: scratch,
      skipExport: true,
    });
    return saveDriftBaselineFromRun(run.runDir, baselineDirInput, {
      ...(replace === undefined ? {} : { replace }),
    });
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** Digest of a baseline file, exposed for tests that tamper with a baseline. */
export function baselineFileDigest(path: string): string {
  return sha256File(path);
}
