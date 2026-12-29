/**
 * `journey drift` - baseline, compare, accept and roll back demo drift.
 *
 * Thin command shells over the drift engine in `@journey/core`: creating a
 * baseline from a run, comparing a candidate run by semantic step, writing a
 * local HTML report and recording a reviewed acceptance or rollback.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  acceptBaseline,
  compareRunToBaseline,
  createBaseline,
  DriftError,
  rollbackBaseline,
  writeDriftReport,
  type DriftMask,
  type DriftMetadataInput,
  type DriftStepOutcome,
} from '@journey/core';
import type { Command } from 'commander';
import { CliUsageError, type CliRuntime } from './ci.js';

const DEFAULT_BASELINE_DIR = 'drift-baseline';

interface MetadataOptions {
  appRevision?: string | undefined;
  fonts?: string | undefined;
  engine?: string | undefined;
  seed?: string | undefined;
}

interface MaskOptions {
  mask?: string[] | undefined;
}

interface JsonOption {
  json?: boolean | undefined;
}

/**
 * Parse one reviewed mask: `id:reason:x,y,width,height[:ratio]`.
 * Coordinates are pixels unless the optional unit is `ratio` (0..1).
 */
export function parseMaskSpec(spec: string): DriftMask {
  const parts = spec.split(':');
  if (parts.length < 3 || parts.length > 4) {
    throw new CliUsageError(`--mask expects "id:reason:x,y,width,height[:ratio]", got "${spec}".`);
  }
  const [rawId, rawReason, rawGeometry, rawUnit] = parts;
  const id = rawId?.trim() ?? '';
  const reason = rawReason?.trim() ?? '';
  if (id === '' || reason === '') {
    throw new CliUsageError(`--mask needs a non-empty id and reason, got "${spec}".`);
  }
  const coordinates = (rawGeometry ?? '').split(',').map((part) => part.trim());
  if (coordinates.length !== 4 || coordinates.some((part) => part === '')) {
    throw new CliUsageError(
      `--mask "${id}" needs four numbers x,y,width,height, got "${rawGeometry ?? ''}".`,
    );
  }
  const numbers = coordinates.map((part) => Number(part));
  if (numbers.some((value) => !Number.isFinite(value))) {
    throw new CliUsageError(`--mask "${id}" has a non-finite coordinate.`);
  }
  const [x = 0, y = 0, width = 0, height = 0] = numbers;
  if (x < 0 || y < 0 || width <= 0 || height <= 0) {
    throw new CliUsageError(`--mask "${id}" needs x >= 0, y >= 0, width > 0 and height > 0.`);
  }
  const unit = rawUnit?.trim();
  if (unit !== undefined && unit !== 'px' && unit !== 'ratio') {
    throw new CliUsageError(`--mask "${id}" unit must be "px" or "ratio", got "${unit}".`);
  }
  if (unit === 'ratio' && (x > 1 || y > 1 || width > 1 || height > 1)) {
    throw new CliUsageError(`--mask "${id}" ratio coordinates must be between 0 and 1.`);
  }
  return {
    id,
    reason,
    x,
    y,
    width,
    height,
    ...(unit === 'ratio' ? { unit: 'ratio' as const } : {}),
  };
}

function parseMasks(specs: readonly string[] | undefined): DriftMask[] {
  const masks = (specs ?? []).map(parseMaskSpec);
  const seen = new Set<string>();
  for (const mask of masks) {
    if (seen.has(mask.id)) throw new CliUsageError(`--mask id "${mask.id}" is repeated.`);
    seen.add(mask.id);
  }
  return masks;
}

function parseRatio(value: string | undefined, option: string): number | undefined {
  if (value === undefined) return undefined;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1) {
    throw new CliUsageError(`--${option} must be a number between 0 and 1, got "${value}".`);
  }
  return parsed;
}

function parseMetadata(options: MetadataOptions): DriftMetadataInput | undefined {
  const metadata: DriftMetadataInput = {};
  if (options.appRevision !== undefined) metadata.appRevision = options.appRevision;
  if (options.engine !== undefined) metadata.engine = options.engine;
  if (options.seed !== undefined) metadata.fixtureSeed = options.seed;
  if (options.fonts !== undefined) {
    metadata.fonts = options.fonts
      .split(',')
      .map((font) => font.trim())
      .filter((font) => font !== '');
  }
  return Object.keys(metadata).length > 0 ? metadata : undefined;
}

const OUTCOME_STATUSES = new Set(['passed', 'failed', 'missing', 'skipped']);

/** Read an optional outcomes sidecar: an array or `{ steps: [...] }`. */
export function loadOutcomesFile(path: string): DriftStepOutcome[] {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(resolve(path), 'utf8')) as unknown;
  } catch (error) {
    throw new CliUsageError(
      `Could not read outcomes file "${path}": ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const list = Array.isArray(raw)
    ? raw
    : typeof raw === 'object' && raw !== null && Array.isArray((raw as { steps?: unknown }).steps)
      ? (raw as { steps: unknown[] }).steps
      : null;
  if (list === null) {
    throw new CliUsageError(
      'Outcomes file must be a JSON array or an object with a "steps" array.',
    );
  }
  return list.map((entry, index) => {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      throw new CliUsageError(`Outcome ${index + 1} must be an object.`);
    }
    const record = entry as Record<string, unknown>;
    const stepId = record['stepId'];
    const status = record['status'];
    if (typeof stepId !== 'string' || stepId.trim() === '') {
      throw new CliUsageError(`Outcome ${index + 1} needs a non-empty stepId.`);
    }
    if (typeof status !== 'string' || !OUTCOME_STATUSES.has(status)) {
      throw new CliUsageError(
        `Outcome ${index + 1} status must be passed, failed, missing or skipped.`,
      );
    }
    const code = record['code'];
    if (code !== undefined && code !== 'target-loss' && code !== 'wrong-outcome') {
      throw new CliUsageError(
        `Outcome ${index + 1} code must be "target-loss" or "wrong-outcome".`,
      );
    }
    const outcome: DriftStepOutcome = {
      stepId,
      status: status as DriftStepOutcome['status'],
    };
    if (code === 'target-loss' || code === 'wrong-outcome') outcome.code = code;
    for (const field of ['reason', 'expected', 'actual'] as const) {
      const value = record[field];
      if (value !== undefined && typeof value !== 'string') {
        throw new CliUsageError(`Outcome ${index + 1} "${field}" must be a string.`);
      }
      if (typeof value === 'string') outcome[field] = value;
    }
    return outcome;
  });
}

function printJson(runtime: CliRuntime, enabled: boolean | undefined, value: unknown): void {
  if (enabled && !runtime.ci) console.log(JSON.stringify(value, null, 2));
}

function fail(message: string): never {
  throw new CliUsageError(message);
}

function assertRunDir(run: string): string {
  const runDir = resolve(run);
  if (run.trim() === '') return fail('Run directory must not be empty.');
  return runDir;
}

export function registerDriftCommands(program: Command, runtime: CliRuntime): void {
  const drift = program
    .command('drift')
    .description('Detect and review demo drift against a baseline');

  drift
    .command('baseline <run>')
    .description('Create a drift baseline from a completed run')
    .option('--out <dir>', 'baseline directory to create', DEFAULT_BASELINE_DIR)
    .option('--app-revision <value>', 'application revision the run demonstrated')
    .option('--fonts <list>', 'comma-separated fonts used for the run')
    .option('--engine <name>', 'browser or engine identity, e.g. "chromium 161"')
    .option('--seed <value>', 'synthetic fixture seed the run used')
    .option(
      '--mask <spec>',
      'reviewed mask "id:reason:x,y,width,height[:ratio]" (repeatable)',
      (value: string, previous: string[] = []) => [...previous, value],
      [],
    )
    .option('--json', 'print the baseline result as JSON')
    .action(
      async (
        run: string,
        options: MetadataOptions & MaskOptions & JsonOption & { out: string },
      ) => {
        const runDir = assertRunDir(run);
        const outDir = resolve(options.out);
        const metadata = parseMetadata(options);
        const masks = parseMasks(options.mask);
        const baseline = await createBaseline(runDir, {
          outDir,
          ...(metadata === undefined ? {} : { metadata }),
          ...(masks.length > 0 ? { masks } : {}),
        });
        const result = {
          baselineDir: outDir,
          digest: baseline.digest,
          steps: baseline.steps.length,
          frames: baseline.steps.filter((step) => step.frameFile !== null).length,
          masks: baseline.masks.length,
        };
        runtime.info(`Created drift baseline at ${outDir}`);
        runtime.info(
          `  digest ${baseline.digest.slice(0, 16)} · ${result.frames}/${result.steps} step(s) have settled frames`,
        );
        printJson(runtime, options.json, result);
        runtime.report('drift baseline', { ok: true, result });
      },
    );

  drift
    .command('compare <run>')
    .description('Compare a candidate run with a reviewed baseline')
    .option('--baseline <dir>', 'baseline directory', DEFAULT_BASELINE_DIR)
    .option('--report <dir>', 'write a local HTML report into this directory')
    .option('--outcomes <file>', 'optional per-step outcome sidecar (JSON)')
    .option(
      '--mask <spec>',
      'extra reviewed mask "id:reason:x,y,width,height[:ratio]" (repeatable)',
      (value: string, previous: string[] = []) => [...previous, value],
      [],
    )
    .option('--cosmetic <ratio>', 'changed-pixel ratio above which a step is a cosmetic difference')
    .option('--wrong-outcome <ratio>', 'changed-pixel ratio above which a step is a wrong outcome')
    .option('--json', 'print the comparison as JSON')
    .action(
      async (
        run: string,
        options: MaskOptions &
          JsonOption & {
            baseline: string;
            report?: string | undefined;
            outcomes?: string | undefined;
            cosmetic?: string | undefined;
            wrongOutcome?: string | undefined;
          },
      ) => {
        const runDir = assertRunDir(run);
        const baselineDir = resolve(options.baseline);
        const masks = parseMasks(options.mask);
        const outcomes =
          options.outcomes === undefined ? undefined : loadOutcomesFile(options.outcomes);
        const cosmeticChangedPixels = parseRatio(options.cosmetic, 'cosmetic');
        const wrongOutcomeChangedPixels = parseRatio(options.wrongOutcome, 'wrong-outcome');
        const thresholds = {
          ...(cosmeticChangedPixels === undefined ? {} : { cosmeticChangedPixels }),
          ...(wrongOutcomeChangedPixels === undefined ? {} : { wrongOutcomeChangedPixels }),
        };
        const comparison = await compareRunToBaseline(runDir, baselineDir, {
          ...(masks.length > 0 ? { masks } : {}),
          ...(outcomes === undefined ? {} : { outcomes }),
          ...(Object.keys(thresholds).length > 0 ? { thresholds } : {}),
        });
        let reportPath: string | null = null;
        if (options.report !== undefined) {
          const report = await writeDriftReport(comparison, {
            outDir: resolve(options.report),
            baselineDir,
            runDir,
          });
          reportPath = report.reportPath;
        }
        const result = { comparison, reportPath };
        printJson(runtime, options.json, result);
        runtime.info(
          `Drift comparison: ${comparison.classification} (${comparison.code}) · ${comparison.summary.stepsCompared} step(s) compared`,
        );
        if (reportPath !== null) runtime.info(`Report: ${reportPath}`);
        if (!comparison.ok) {
          runtime.report('drift compare', {
            ok: false,
            error: new Error(
              `Drift detected: ${comparison.classification} (${comparison.code}). Run "journey drift compare ${run} --baseline ${options.baseline}" for details.`,
            ),
            result,
          });
        } else {
          runtime.report('drift compare', { ok: true, result });
        }
      },
    );

  drift
    .command('accept <run>')
    .description('Accept a candidate run as the reviewed baseline (keeps the old one for rollback)')
    .option('--baseline <dir>', 'baseline directory', DEFAULT_BASELINE_DIR)
    .requiredOption('--reviewer <name>', 'name of the reviewer accepting the baseline')
    .option('--note <text>', 'review note recorded with the acceptance')
    .option('--report <dir>', 'write the pre-acceptance diff report into this directory')
    .option('--app-revision <value>', 'application revision the run demonstrated')
    .option('--fonts <list>', 'comma-separated fonts used for the run')
    .option('--engine <name>', 'browser or engine identity')
    .option('--seed <value>', 'synthetic fixture seed the run used')
    .option(
      '--mask <spec>',
      'extra reviewed mask "id:reason:x,y,width,height[:ratio]" (repeatable)',
      (value: string, previous: string[] = []) => [...previous, value],
      [],
    )
    .option('--json', 'print the acceptance result as JSON')
    .action(
      async (
        run: string,
        options: MetadataOptions &
          MaskOptions &
          JsonOption & {
            baseline: string;
            reviewer: string;
            note?: string | undefined;
            report?: string | undefined;
          },
      ) => {
        const runDir = assertRunDir(run);
        const baselineDir = resolve(options.baseline);
        const metadata = parseMetadata(options);
        const masks = parseMasks(options.mask);
        if (options.reviewer.trim() === '') fail('--reviewer must not be empty.');
        let reportPath: string | null = null;
        if (options.report !== undefined) {
          const before = await compareRunToBaseline(runDir, baselineDir, {
            ...(metadata === undefined ? {} : { metadata }),
            ...(masks.length > 0 ? { masks } : {}),
          });
          const report = await writeDriftReport(before, {
            outDir: resolve(options.report),
            baselineDir,
            runDir,
          });
          reportPath = report.reportPath;
        }
        const accepted = await acceptBaseline(baselineDir, runDir, {
          reviewer: options.reviewer,
          ...(options.note === undefined ? {} : { note: options.note }),
          ...(metadata === undefined ? {} : { metadata }),
          ...(masks.length > 0 ? { masks } : {}),
        });
        const result = {
          baselineDir,
          digest: accepted.baseline.digest,
          previousDigest: accepted.previousDigest,
          classification: accepted.comparison.classification,
          code: accepted.comparison.code,
          reviewer: accepted.review.reviewer,
          backupDir: accepted.backupDir,
          reportPath,
        };
        runtime.info(`Accepted new baseline at ${baselineDir}`);
        runtime.info(
          `  ${accepted.comparison.classification} · reviewer ${accepted.review.reviewer} · previous baseline kept for rollback`,
        );
        if (reportPath !== null) runtime.info(`Report: ${reportPath}`);
        printJson(runtime, options.json, result);
        runtime.report('drift accept', { ok: true, result });
      },
    );

  drift
    .command('rollback')
    .description('Restore the previous baseline kept by the last acceptance')
    .option('--baseline <dir>', 'baseline directory', DEFAULT_BASELINE_DIR)
    .option('--reviewer <name>', 'name of the reviewer recording the rollback')
    .option('--note <text>', 'review note recorded with the rollback')
    .option('--json', 'print the rollback result as JSON')
    .action(
      async (options: {
        baseline: string;
        reviewer?: string | undefined;
        note?: string | undefined;
        json?: boolean | undefined;
      }) => {
        const baselineDir = resolve(options.baseline);
        const rolled = await rollbackBaseline(baselineDir, {
          ...(options.reviewer === undefined ? {} : { reviewer: options.reviewer }),
          ...(options.note === undefined ? {} : { note: options.note }),
        });
        const result = {
          baselineDir,
          digest: rolled.baseline.digest,
          replacedDigest: rolled.replacedDigest,
        };
        runtime.info(`Restored previous baseline at ${baselineDir}`);
        printJson(runtime, options.json, result);
        runtime.report('drift rollback', { ok: true, result });
      },
    );
}

export { DriftError };
