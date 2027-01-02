/**
 * `journey drift` - save a visual baseline or detect demo drift for CI.
 *
 * Baseline mode records the project (capture only) and stores a validated
 * baseline directory. Check mode records a fresh run from the project, or
 * uses `--run`, compares it with the baseline, writes a deterministic JSON
 * report plus diff PNG images, and exits 1 when drift is detected.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  compareRunsForDrift,
  DEFAULT_DRIFT_SAMPLES,
  DEFAULT_DRIFT_THRESHOLD,
  DEFAULT_MAX_CHANGED_FRAMES,
  DEFAULT_MAX_DRIFT_IMAGES,
  DriftInputError,
  MAX_DRIFT_IMAGES,
  MAX_DRIFT_SAMPLES,
  recordDriftBaseline,
  recordProject,
  saveDriftBaselineFromRun,
  writeDriftReport,
  type DriftBaselineManifest,
  type DriftReport,
} from '@journey/core';
import { parseProject, type JourneyProject } from '@journey/protocol';
import type { Command } from 'commander';
import { CliUsageError, type CliRuntime } from './ci.js';
import { withInterruptCancellation } from './cli-helpers.js';

export interface DriftCliOptions {
  saveBaseline?: string | undefined;
  baseline?: string | undefined;
  run?: string | undefined;
  out?: string | undefined;
  threshold?: string | undefined;
  maxChangedFrames?: string | undefined;
  samples?: string | undefined;
  maxImages?: string | undefined;
  replace?: boolean | undefined;
  json?: boolean | undefined;
}

export interface DriftConfig {
  threshold: number;
  maxChangedFrames: number;
  samples: number;
  maxImages: number;
}

function parseBoundedNumber(
  value: string | undefined,
  fallback: number,
  option: string,
  options: { min: number; max: number; integer: boolean },
): number {
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (
    !Number.isFinite(parsed) ||
    parsed < options.min ||
    parsed > options.max ||
    (options.integer && !Number.isInteger(parsed))
  ) {
    const kind = options.integer ? 'an integer' : 'a number';
    throw new CliUsageError(
      `${option} must be ${kind} between ${options.min} and ${options.max}, got "${value}".`,
    );
  }
  return parsed;
}

/** Parse and validate drift comparison options before any browser starts. */
export function parseDriftConfig(options: DriftCliOptions): DriftConfig {
  return {
    threshold: parseBoundedNumber(options.threshold, DEFAULT_DRIFT_THRESHOLD, '--threshold', {
      min: 0,
      max: 1,
      integer: false,
    }),
    maxChangedFrames: parseBoundedNumber(
      options.maxChangedFrames,
      DEFAULT_MAX_CHANGED_FRAMES,
      '--max-changed-frames',
      { min: 0, max: 10_000, integer: true },
    ),
    samples: parseBoundedNumber(options.samples, DEFAULT_DRIFT_SAMPLES, '--samples', {
      min: 2,
      max: MAX_DRIFT_SAMPLES,
      integer: true,
    }),
    maxImages: parseBoundedNumber(options.maxImages, DEFAULT_MAX_DRIFT_IMAGES, '--max-images', {
      min: 0,
      max: MAX_DRIFT_IMAGES,
      integer: true,
    }),
  };
}

function readProjectFile(file: string): JourneyProject {
  const path = resolve(file);
  if (!existsSync(path)) throw new CliUsageError(`Project file not found: ${path}.`);
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8')) as unknown;
  } catch {
    throw new CliUsageError(`Project file ${path} is not valid JSON.`);
  }
  try {
    return parseProject(raw);
  } catch (error) {
    throw new CliUsageError(
      `Invalid project ${path}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

function requireExistingDirectory(path: string, label: string): void {
  if (!existsSync(path)) {
    throw new CliUsageError(`${label} not found: ${path}.`);
  }
}

function rethrowInput(error: unknown): never {
  if (error instanceof DriftInputError) throw new CliUsageError(error.message);
  throw error;
}

function resultWithPaths(
  report: DriftReport,
  reportPath: string,
  images: string[],
): DriftReport & { report: string; images: string[] } {
  return { ...report, report: reportPath, images };
}

async function runBaselineMode(
  runtime: CliRuntime,
  projectArg: string | undefined,
  options: DriftCliOptions,
  baselineDir: string,
): Promise<void> {
  let manifest: DriftBaselineManifest;
  if (options.run !== undefined) {
    const runDir = resolve(options.run);
    requireExistingDirectory(runDir, 'Run directory');
    try {
      manifest = saveDriftBaselineFromRun(runDir, baselineDir, {
        ...(options.replace === undefined ? {} : { replace: options.replace }),
      });
    } catch (error) {
      rethrowInput(error);
    }
  } else {
    if (projectArg === undefined) {
      throw new CliUsageError('journey drift --save-baseline needs a project file or --run <dir>.');
    }
    const project = readProjectFile(projectArg);
    runtime.info(`Recording baseline for ${project.name}...`);
    try {
      manifest = await withInterruptCancellation((signal) =>
        recordDriftBaseline(project, baselineDir, {
          ...(options.replace === undefined ? {} : { replace: options.replace }),
          signal,
          onProgress: (message) => runtime.info(`  ${message}`),
        }),
      );
    } catch (error) {
      rethrowInput(error);
    }
  }
  runtime.info(
    `\nSaved drift baseline to ${baselineDir} (${manifest.frameCount} frame(s), ${manifest.viewport.width}x${manifest.viewport.height}).`,
  );
  runtime.report('drift', {
    ok: true,
    result: { mode: 'baseline', baseline: baselineDir, manifest },
  });
}

/**
 * Run the drift command. Exported so tests can call it directly with a
 * controlled runtime; the registered command is a thin wrapper around it.
 */
export async function runDriftCommand(
  runtime: CliRuntime,
  projectArg: string | undefined,
  options: DriftCliOptions,
): Promise<void> {
  const config = parseDriftConfig(options);
  if (options.saveBaseline !== undefined && options.baseline !== undefined) {
    throw new CliUsageError('Use either --save-baseline or --baseline, not both.');
  }
  if (options.saveBaseline !== undefined) {
    return runBaselineMode(runtime, projectArg, options, resolve(options.saveBaseline));
  }
  if (options.baseline === undefined) {
    throw new CliUsageError(
      'journey drift needs --baseline <dir> to compare, or --save-baseline <dir> to save a baseline.',
    );
  }
  const baselineDir = resolve(options.baseline);
  requireExistingDirectory(baselineDir, 'Baseline directory');
  if (options.run !== undefined && options.run.length === 0) {
    throw new CliUsageError('--run needs a run directory.');
  }

  let currentRunDir: string | undefined;
  let scratchDir: string | undefined;
  try {
    if (options.run !== undefined) {
      currentRunDir = resolve(options.run);
      requireExistingDirectory(currentRunDir, 'Run directory');
    } else {
      if (projectArg === undefined) {
        throw new CliUsageError(
          'journey drift needs a project file or --run <dir> to compare with the baseline.',
        );
      }
      const project = readProjectFile(projectArg);
      scratchDir = mkdtempSync(join(tmpdir(), 'journey-drift-'));
      runtime.info(`Recording current run for ${project.name}...`);
      const run = await withInterruptCancellation((signal) =>
        recordProject(project, {
          outputDir: scratchDir!,
          skipExport: true,
          signal,
          onProgress: (message) => runtime.info(`  ${message}`),
        }),
      );
      currentRunDir = run.runDir;
    }

    const reportDir = resolve(options.out ?? 'artifacts/drift');
    let comparison;
    try {
      comparison = compareRunsForDrift(baselineDir, currentRunDir, config);
    } catch (error) {
      rethrowInput(error);
    }
    const written = writeDriftReport(comparison, reportDir);
    const result = resultWithPaths(comparison.report, written.reportPath, written.images);

    if (options.json === true && !runtime.ci) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      runtime.info(
        `\nDrift check: ${comparison.report.framesCompared} frame(s) compared, ${comparison.report.changedFrames} changed, mean ${comparison.report.meanDifference}, max ${comparison.report.maxDifference} (threshold ${comparison.report.threshold}).`,
      );
      runtime.info(`Report: ${written.reportPath}`);
      if (written.images.length > 0) runtime.info(`Diff images: ${written.images.join(', ')}`);
      for (const issue of comparison.report.issues) runtime.info(`  - ${issue}`);
      runtime.info(comparison.report.drifted ? 'Drift detected.' : 'No drift detected.');
    }

    if (comparison.report.drifted) {
      runtime.report('drift', {
        ok: false,
        error: new Error(
          `Visual drift detected against baseline (${comparison.report.changedFrames} changed frame(s), ${comparison.report.issues.length} issue(s)).`,
        ),
        result,
      });
      return;
    }
    runtime.report('drift', { ok: true, result });
  } finally {
    if (scratchDir !== undefined) rmSync(scratchDir, { recursive: true, force: true });
  }
}

/** Register `journey drift` on the program. */
export function registerDriftCommand(program: Command, runtime: CliRuntime): void {
  program
    .command('drift [project]')
    .description(
      'Save a visual baseline or detect demo drift against one; exits 1 when drift is detected',
    )
    .option(
      '--save-baseline <dir>',
      'record the project and store a drift baseline in this directory',
    )
    .option('--baseline <dir>', 'baseline directory created by --save-baseline')
    .option('--run <dir>', 'use an existing recorded run instead of recording the project')
    .option('--out <dir>', 'report directory', 'artifacts/drift')
    .option(
      '--threshold <mean>',
      `maximum mean normalized pixel difference per sampled frame (default ${DEFAULT_DRIFT_THRESHOLD})`,
    )
    .option(
      '--max-changed-frames <n>',
      `changed sampled frames allowed before drift (default ${DEFAULT_MAX_CHANGED_FRAMES})`,
    )
    .option(
      '--samples <n>',
      `timed frame samples to compare, 2-${MAX_DRIFT_SAMPLES} (default ${DEFAULT_DRIFT_SAMPLES})`,
    )
    .option(
      '--max-images <n>',
      `maximum diff PNGs to write, 0-${MAX_DRIFT_IMAGES} (default ${DEFAULT_MAX_DRIFT_IMAGES})`,
    )
    .option('--replace', 'replace an existing baseline when --save-baseline is used')
    .option('--json', 'print the drift report as JSON')
    .action(async (project: string | undefined, options: DriftCliOptions) => {
      await runDriftCommand(runtime, project, options);
    });
}
