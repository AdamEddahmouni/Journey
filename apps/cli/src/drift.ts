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
  applyRepairProposal,
  buildRepairProposal,
  buildRepairProposalFromCandidate,
  regenerateSelectively,
  compareRunToBaseline,
  createBaseline,
  discoverRepairCandidates,
  discoverRepairCandidatesLive,
  DriftError,
  observedFailureForStep,
  originalElementForTarget,
  parseRepairSnapshot,
  readRepairHistory,
  readRepairProject,
  repairHistoryPath,
  revalidateRepairTarget,
  rollbackBaseline,
  selectRepairCandidate,
  undoLastRepair,
  writeDriftReport,
  writeFileAtomic,
  type DriftMask,
  type DriftMetadataInput,
  type DriftRepairCandidate,
  type DriftRepairCandidates,
  type DriftRepairRevalidation,
  type DriftRepairSnapshot,
  type DriftStepOutcome,
} from '@journey/core';
import type { Command } from 'commander';
import { CliUsageError, type CliRuntime } from './ci.js';

const DEFAULT_BASELINE_DIR = 'drift-baseline';

interface MetadataOptions {
  appRevision?: string | undefined;
  fonts?: string | undefined;
  engine?: string | undefined;
  browserVersion?: string | undefined;
  deviceScaleFactor?: string | undefined;
  viewport?: string | undefined;
  seed?: string | undefined;
  theme?: string | undefined;
  pace?: string | undefined;
}

interface ResultFileOption {
  result?: string | undefined;
}

interface RepairOptions extends JsonOption, ResultFileOption {
  step: string;
  target?: string | undefined;
  role?: string | undefined;
  name?: string | undefined;
  selector?: string | undefined;
  text?: string | undefined;
  testId?: string | undefined;
  label?: string | undefined;
  heading?: string | undefined;
  url?: string | undefined;
  reason?: string | undefined;
  run?: string | undefined;
  apply?: boolean | undefined;
  out?: string | undefined;
  reviewer?: string | undefined;
  discover?: boolean | undefined;
  snapshot?: string | undefined;
  originalSnapshot?: string | undefined;
  snapshotOut?: string | undefined;
  candidate?: string | undefined;
  confirmAmbiguous?: boolean | undefined;
  allowConsequentialActions?: boolean | undefined;
}

interface MaskOptions {
  mask?: string[] | undefined;
}

interface RegenerateOptions extends JsonOption, ResultFileOption {
  project: string;
  out: string;
  step?: string[] | undefined;
  sessionState?: boolean | undefined;
  appRevision?: string | undefined;
  replace?: boolean | undefined;
  planOnly?: boolean | undefined;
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
  if (options.browserVersion !== undefined) metadata.browserVersion = options.browserVersion;
  if (options.seed !== undefined) metadata.fixtureSeed = options.seed;
  if (options.fonts !== undefined) {
    metadata.fonts = options.fonts
      .split(',')
      .map((font) => font.trim())
      .filter((font) => font !== '');
  }
  if (options.deviceScaleFactor !== undefined) {
    const value = Number(options.deviceScaleFactor);
    if (!Number.isFinite(value) || value <= 0 || value > 8) {
      throw new CliUsageError(
        `--device-scale-factor must be a number greater than 0 and at most 8, got "${options.deviceScaleFactor}".`,
      );
    }
    metadata.deviceScaleFactor = value;
  }
  if (options.viewport !== undefined) {
    const match = /^(\d+)x(\d+)$/i.exec(options.viewport.trim());
    if (!match) {
      throw new CliUsageError(`--viewport must look like 1920x1080, got "${options.viewport}".`);
    }
    const width = Number(match[1]);
    const height = Number(match[2]);
    if (width <= 0 || height <= 0 || width > 16_384 || height > 16_384) {
      throw new CliUsageError(`--viewport dimensions are out of range: "${options.viewport}".`);
    }
    metadata.viewport = { width, height };
  }
  if (options.theme !== undefined || options.pace !== undefined) {
    if (options.theme !== undefined && options.theme !== 'light' && options.theme !== 'dark') {
      throw new CliUsageError(`--theme must be "light" or "dark", got "${options.theme}".`);
    }
    if (
      options.pace !== undefined &&
      options.pace !== 'fast' &&
      options.pace !== 'normal' &&
      options.pace !== 'slow'
    ) {
      throw new CliUsageError(`--pace must be "fast", "normal" or "slow", got "${options.pace}".`);
    }
    metadata.recording = {
      ...(options.theme === undefined ? {} : { theme: options.theme }),
      ...(options.pace === undefined ? {} : { pace: options.pace }),
    };
  }
  return Object.keys(metadata).length > 0 ? metadata : undefined;
}

function writeResultFile(path: string, value: unknown): void {
  const resolved = resolve(path);
  writeFileAtomic(resolved, `${JSON.stringify(value, null, 2)}\n`);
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
    .option('--browser-version <version>', 'exact browser version reported by the engine')
    .option('--device-scale-factor <number>', 'device scale factor used for capture')
    .option('--viewport <WxH>', 'application viewport used for capture, e.g. 1920x1080')
    .option('--seed <value>', 'synthetic fixture seed the run used')
    .option('--theme <light|dark>', 'recording theme override')
    .option('--pace <fast|normal|slow>', 'recording pace override')
    .option(
      '--mask <spec>',
      'reviewed mask "id:reason:x,y,width,height[:ratio]" (repeatable)',
      (value: string, previous: string[] = []) => [...previous, value],
      [],
    )
    .option('--result <file>', 'write the structured result JSON to this file')
    .option('--json', 'print the baseline result as JSON')
    .action(
      async (
        run: string,
        options: MetadataOptions & MaskOptions & JsonOption & ResultFileOption & { out: string },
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
        if (options.result !== undefined) writeResultFile(options.result, result);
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
    .option('--app-revision <value>', 'application revision the run demonstrated')
    .option('--fonts <list>', 'comma-separated fonts used for the run')
    .option('--engine <name>', 'browser or engine identity')
    .option('--browser-version <version>', 'exact browser version reported by the engine')
    .option('--device-scale-factor <number>', 'device scale factor used for capture')
    .option('--viewport <WxH>', 'application viewport used for capture, e.g. 1920x1080')
    .option('--seed <value>', 'synthetic fixture seed the run used')
    .option('--theme <light|dark>', 'recording theme override')
    .option('--pace <fast|normal|slow>', 'recording pace override')
    .option(
      '--mask <spec>',
      'extra reviewed mask "id:reason:x,y,width,height[:ratio]" (repeatable)',
      (value: string, previous: string[] = []) => [...previous, value],
      [],
    )
    .option('--cosmetic <ratio>', 'changed-pixel ratio above which a step is a cosmetic difference')
    .option('--wrong-outcome <ratio>', 'changed-pixel ratio above which a step is a wrong outcome')
    .option('--result <file>', 'write the structured comparison JSON to this file')
    .option('--json', 'print the comparison as JSON')
    .action(
      async (
        run: string,
        options: MetadataOptions &
          MaskOptions &
          JsonOption &
          ResultFileOption & {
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
        const metadata = parseMetadata(options);
        const outcomes =
          options.outcomes === undefined ? undefined : loadOutcomesFile(options.outcomes);
        const cosmeticChangedPixels = parseRatio(options.cosmetic, 'cosmetic');
        const wrongOutcomeChangedPixels = parseRatio(options.wrongOutcome, 'wrong-outcome');
        const thresholds = {
          ...(cosmeticChangedPixels === undefined ? {} : { cosmeticChangedPixels }),
          ...(wrongOutcomeChangedPixels === undefined ? {} : { wrongOutcomeChangedPixels }),
        };
        const comparison = await compareRunToBaseline(runDir, baselineDir, {
          ...(metadata === undefined ? {} : { metadata }),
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
        if (options.result !== undefined) writeResultFile(options.result, result);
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
    .option('--browser-version <version>', 'exact browser version reported by the engine')
    .option('--device-scale-factor <number>', 'device scale factor used for capture')
    .option('--viewport <WxH>', 'application viewport used for capture, e.g. 1920x1080')
    .option('--seed <value>', 'synthetic fixture seed the run used')
    .option('--theme <light|dark>', 'recording theme override')
    .option('--pace <fast|normal|slow>', 'recording pace override')
    .option(
      '--allow-environment-mismatch',
      'explicitly accept a run with environment mismatches (recorded in review.json)',
    )
    .option(
      '--mask <spec>',
      'extra reviewed mask "id:reason:x,y,width,height[:ratio]" (repeatable)',
      (value: string, previous: string[] = []) => [...previous, value],
      [],
    )
    .option('--result <file>', 'write the structured acceptance JSON to this file')
    .option('--json', 'print the acceptance result as JSON')
    .action(
      async (
        run: string,
        options: MetadataOptions &
          MaskOptions &
          JsonOption &
          ResultFileOption & {
            baseline: string;
            reviewer: string;
            note?: string | undefined;
            report?: string | undefined;
            allowEnvironmentMismatch?: boolean | undefined;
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
          ...(options.allowEnvironmentMismatch === true ? { allowEnvironmentMismatch: true } : {}),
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
          environmentOverride: accepted.review.environmentOverride ?? null,
        };
        if (options.result !== undefined) writeResultFile(options.result, result);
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
    .option('--result <file>', 'write the structured rollback JSON to this file')
    .option('--json', 'print the rollback result as JSON')
    .action(
      async (options: {
        baseline: string;
        reviewer?: string | undefined;
        note?: string | undefined;
        result?: string | undefined;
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
        if (options.result !== undefined) writeResultFile(options.result, result);
        runtime.info(`Restored previous baseline at ${baselineDir}`);
        printJson(runtime, options.json, result);
        runtime.report('drift rollback', { ok: true, result });
      },
    );

  drift
    .command('repair <project>')
    .description('Propose or apply a reviewed replacement target for an affected project step')
    .requiredOption('--step <id>', 'affected project step id')
    .option('--target <json>', 'replacement target as a JSON object')
    .option('--role <role>', 'shorthand target role, with --name')
    .option('--name <name>', 'accessible name for --role, --label or --heading')
    .option('--label <name>', 'shorthand label target')
    .option('--heading <name>', 'shorthand heading target')
    .option('--selector <css>', 'shorthand CSS selector target')
    .option('--text <text>', 'shorthand text target')
    .option('--test-id <value>', 'shorthand test id target')
    .option('--url <url>', 'replacement URL for a navigate step')
    .option('--reason <text>', 'reason for the repair')
    .option(
      '--run <candidateRun>',
      'failed candidate run whose observed outcome explains the repair',
    )
    .option('--discover', 'inspect the current application state in Chromium for ranked candidates')
    .option(
      '--snapshot <file>',
      'discover ranked candidates from a saved repair snapshot JSON instead of a browser',
    )
    .option(
      '--original-snapshot <file>',
      'previous application snapshot used for landmark, heading and position context',
    )
    .option(
      '--snapshot-out <file>',
      'write the bounded sanitized repair snapshot used for discovery',
    )
    .option('--candidate <id>', 'select a discovered candidate explicitly')
    .option(
      '--confirm-ambiguous',
      'confirm explicit selection of an ambiguous or lower-confidence candidate',
    )
    .option(
      '--allow-consequential-actions',
      'allow prior discovery steps to perform consequential actions',
    )
    .option('--apply', 'write the repaired project and repair history')
    .option(
      '--out <file>',
      'output project path for --apply (defaults to updating the input project)',
    )
    .option('--reviewer <name>', 'reviewer name recorded in repair history')
    .option('--result <file>', 'write the structured repair result JSON to this file')
    .option('--json', 'print the repair result as JSON')
    .action(async (projectPath: string, options: RepairOptions) => {
      const parsedTarget = parseRepairTarget(options);
      const explicitTarget = parsedTarget !== undefined || options.url !== undefined;
      const discoverMode = options.discover === true;
      const snapshotMode = options.snapshot !== undefined;
      const discoveryMode = discoverMode || snapshotMode;
      if (discoverMode && snapshotMode) {
        throw new CliUsageError('Use either --discover or --snapshot, not both.');
      }
      if (discoveryMode && explicitTarget) {
        throw new CliUsageError('Use explicit target options or --discover/--snapshot, not both.');
      }
      if (
        (options.candidate !== undefined ||
          options.confirmAmbiguous === true ||
          options.originalSnapshot !== undefined ||
          options.snapshotOut !== undefined) &&
        !discoveryMode
      ) {
        throw new CliUsageError(
          '--candidate, --confirm-ambiguous, --original-snapshot and --snapshot-out require --discover or --snapshot.',
        );
      }
      if (options.allowConsequentialActions === true && !discoverMode) {
        throw new CliUsageError('--allow-consequential-actions requires --discover.');
      }
      const project = readRepairProject(projectPath);
      const observedFailure =
        options.run === undefined
          ? null
          : observedFailureForStep(assertRunDir(options.run), options.step);
      if (discoveryMode) {
        const stepRecord = readProjectStep(project, options.step);
        const originalSnapshot =
          options.originalSnapshot === undefined
            ? null
            : readDiscoverySnapshot(options.originalSnapshot, 'original repair snapshot');
        const originalElement =
          originalSnapshot !== null && stepRecord.target !== undefined
            ? originalElementForTarget(originalSnapshot, stepRecord.target)
            : null;
        let discovery: DriftRepairCandidates;
        let snapshot: DriftRepairSnapshot;
        if (discoverMode) {
          const live = await discoverRepairCandidatesLive(project, {
            stepId: options.step,
            ...(observedFailure === null ? {} : { observedFailure }),
            ...(originalElement === null ? {} : { originalElement }),
            allowConsequentialActions: options.allowConsequentialActions === true,
          });
          discovery = live.discovery;
          snapshot = live.snapshot;
        } else {
          snapshot = readDiscoverySnapshot(options.snapshot!, 'repair snapshot');
          discovery = discoverRepairCandidates(project, {
            stepId: options.step,
            snapshot,
            ...(observedFailure === null ? {} : { observedFailure }),
            ...(originalElement === null ? {} : { originalElement }),
          });
        }
        if (options.snapshotOut !== undefined) writeResultFile(options.snapshotOut, snapshot);
        let chosen: DriftRepairCandidate | null = null;
        if (options.candidate !== undefined) {
          chosen = selectRepairCandidate(discovery, options.candidate, {
            ...(options.confirmAmbiguous === true ? { confirmAmbiguous: true } : {}),
          });
        } else if (
          discovery.classification === 'high-confidence' &&
          discovery.recommendedCandidateId !== null
        ) {
          chosen = selectRepairCandidate(discovery, discovery.recommendedCandidateId);
        }
        let revalidation: DriftRepairRevalidation | null = null;
        let proposal: ReturnType<typeof buildRepairProposalFromCandidate> | null = null;
        if (chosen !== null && chosen.target !== null) {
          revalidation = revalidateRepairTarget(chosen.target, snapshot, {
            action: stepRecord.action,
            candidateId: chosen.candidateId,
          });
          if (!revalidation.ok) {
            throw new DriftError(
              'repair.revalidation-failed',
              `Candidate "${chosen.candidateId}" failed revalidation: ${revalidation.reasons.map((reason) => reason.message).join(' ')}`,
            );
          }
          proposal = buildRepairProposalFromCandidate(project, discovery, chosen.candidateId, {
            ...(options.confirmAmbiguous === true ? { confirmAmbiguous: true } : {}),
            ...(options.reason === undefined ? {} : { reason: options.reason }),
            observedFailure,
          });
        }
        const selection =
          chosen === null
            ? null
            : discovery.classification === 'high-confidence' &&
                discovery.recommendedCandidateId === chosen.candidateId
              ? 'high-confidence'
              : 'reviewer-explicit';
        const baseResult = {
          projectPath: resolve(projectPath),
          discovery,
          proposal,
          revalidation,
          candidateId: chosen?.candidateId ?? null,
          selection,
        };
        if (options.apply === true) {
          if (proposal === null) {
            const message =
              discovery.classification === 'ambiguous'
                ? `Step "${options.step}" has ambiguous repair candidates; select one with --candidate <id> --confirm-ambiguous before applying.`
                : `No automatic repair candidate is available for step "${options.step}": ${discovery.reasons.map((reason) => reason.message).join(' ')}`;
            const refused = { applied: false, ...baseResult };
            runtime.info(message);
            if (options.result !== undefined) writeResultFile(options.result, refused);
            printJson(runtime, options.json, refused);
            runtime.report('drift repair', {
              ok: false,
              error: new Error(message),
              result: refused,
            });
            return;
          }
          const outPath = resolve(options.out ?? projectPath);
          const applied = applyRepairProposal(projectPath, proposal, {
            outPath,
            ...(options.reviewer === undefined ? {} : { reviewer: options.reviewer }),
          });
          const result = {
            applied: true,
            projectPath: applied.projectPath,
            backupPath: applied.backupPath,
            historyPath: applied.historyPath,
            proposal: applied.proposal,
            discovery,
            revalidation,
            candidateId: chosen?.candidateId ?? null,
            selection,
          };
          if (options.result !== undefined) writeResultFile(options.result, result);
          runtime.info(`Applied repair to step ${options.step} at ${applied.projectPath}`);
          runtime.info(proposal.unifiedDiff);
          printJson(runtime, options.json, result);
          runtime.report('drift repair', { ok: true, result });
          return;
        }
        const previewResult = { applied: false, ...baseResult };
        if (options.result !== undefined) writeResultFile(options.result, previewResult);
        runtime.info(`Repair discovery: ${discovery.classification} for step ${options.step}`);
        runtime.info(
          `  inspected ${discovery.summary.elementsInspected} element(s), ${discovery.candidates.length} ranked candidate(s)`,
        );
        for (const candidate of discovery.candidates.slice(0, 5)) {
          runtime.info(
            `  ${candidate.rank}. ${candidate.candidateId} ${candidate.evidence.role} "${candidate.evidence.name}" · score ${candidate.score} · ${candidate.confidence}${candidate.target === null ? ' · no unique target' : ''}`,
          );
        }
        for (const reason of discovery.reasons) runtime.info(`  ${reason.code}: ${reason.message}`);
        if (proposal !== null) runtime.info(proposal.unifiedDiff);
        printJson(runtime, options.json, previewResult);
        runtime.report('drift repair', { ok: true, result: previewResult });
        return;
      }
      if (parsedTarget === undefined && options.url === undefined) {
        throw new CliUsageError(
          'Provide a replacement target or URL, or use --discover/--snapshot to find candidates.',
        );
      }
      const proposal = buildRepairProposal(project, {
        stepId: options.step,
        ...(parsedTarget === undefined ? {} : { target: parsedTarget }),
        ...(options.url === undefined ? {} : { url: options.url }),
        ...(options.reason === undefined ? {} : { reason: options.reason }),
        observedFailure,
      });
      if (options.apply === true) {
        const outPath = resolve(options.out ?? projectPath);
        const applied = applyRepairProposal(projectPath, proposal, {
          outPath,
          ...(options.reviewer === undefined ? {} : { reviewer: options.reviewer }),
        });
        const result = {
          applied: true,
          projectPath: applied.projectPath,
          backupPath: applied.backupPath,
          historyPath: applied.historyPath,
          proposal: applied.proposal,
        };
        if (options.result !== undefined) writeResultFile(options.result, result);
        runtime.info(`Applied repair to step ${options.step} at ${applied.projectPath}`);
        runtime.info(proposal.unifiedDiff);
        printJson(runtime, options.json, result);
        runtime.report('drift repair', { ok: true, result });
        return;
      }
      const result = {
        applied: false,
        projectPath: resolve(projectPath),
        proposal,
      };
      if (options.result !== undefined) writeResultFile(options.result, result);
      runtime.info(`Repair proposal for step ${options.step}:`);
      runtime.info(proposal.unifiedDiff);
      printJson(runtime, options.json, result);
      runtime.report('drift repair', { ok: true, result });
    });

  drift
    .command('repair-undo <project>')
    .description('Undo the most recently applied repair in place and append an undo record')
    .option('--reviewer <name>', 'reviewer name recorded in repair history')
    .option('--reason <text>', 'reason for the undo')
    .option('--result <file>', 'write the structured undo result JSON to this file')
    .option('--json', 'print the undo result as JSON')
    .action(
      async (
        projectPath: string,
        options: {
          reviewer?: string | undefined;
          reason?: string | undefined;
          result?: string | undefined;
          json?: boolean | undefined;
        },
      ) => {
        const undone = undoLastRepair(projectPath, {
          ...(options.reviewer === undefined ? {} : { reviewer: options.reviewer }),
          ...(options.reason === undefined ? {} : { reason: options.reason }),
        });
        const result = {
          projectPath: undone.projectPath,
          restoredDigest: undone.restoredDigest,
          reversedDigest: undone.reversedDigest,
          historyPath: undone.historyPath,
          undoneAt: undone.historyRecord.appliedAt,
          stepId: undone.undoneRecord.stepId,
        };
        if (options.result !== undefined) writeResultFile(options.result, result);
        runtime.info(
          `Undid repair for step ${undone.undoneRecord.stepId} at ${undone.projectPath}`,
        );
        printJson(runtime, options.json, result);
        runtime.report('drift repair-undo', { ok: true, result });
      },
    );

  drift
    .command('repair-history <project>')
    .description('Show the recorded apply and undo history for a project')
    .option('--json', 'print the repair history as JSON')
    .action(async (projectPath: string, options: JsonOption) => {
      const resolved = resolve(projectPath);
      const history = readRepairHistory(resolved);
      const result = {
        projectPath: resolved,
        historyPath: repairHistoryPath(resolved),
        repairs: history.repairs,
      };
      runtime.info(`${history.repairs.length} recorded repair action(s) for ${resolved}`);
      for (const entry of history.repairs) {
        runtime.info(
          `  ${entry.appliedAt} ${entry.action} ${entry.stepId} -> ${entry.resultDigest.slice(0, 12)}`,
        );
      }
      printJson(runtime, options.json, result);
      runtime.report('drift repair-history', { ok: true, result });
    });

  drift
    .command('regenerate <run>')
    .description('Regenerate a repaired project, reusing unchanged scene frames when safe')
    .requiredOption('--project <file>', 'repaired project file to regenerate')
    .requiredOption('--out <dir>', 'exact output run directory')
    .option(
      '--step <id>',
      'affected step id (repeatable)',
      (value: string, previous: string[] = []) => [...previous, value],
      [],
    )
    .option('--session-state', 'source run depends on session state; force a full replay')
    .option('--app-revision <value>', 'application revision of the regenerated demonstration')
    .option('--replace', 'atomically replace an existing output directory')
    .option('--plan-only', 'print the dependency and reuse plan without recording')
    .option('--result <file>', 'write the structured regeneration result JSON to this file')
    .option('--json', 'print the regeneration result as JSON')
    .action(async (run: string, options: RegenerateOptions) => {
      const steps = (options.step ?? []).map((step) => step.trim()).filter((step) => step !== '');
      if ((options.step ?? []).some((step) => step.trim() === '')) {
        fail('--step must not be empty.');
      }
      const appRevision = options.appRevision?.trim();
      if (options.appRevision !== undefined && appRevision === '') {
        fail('--app-revision must not be empty.');
      }
      const result = await regenerateSelectively({
        sourceRunDir: assertRunDir(run),
        projectPath: resolve(options.project),
        outDir: resolve(options.out),
        ...(steps.length === 0 ? {} : { affectedStepIds: steps }),
        ...(options.sessionState === true ? { sessionState: true } : {}),
        ...(appRevision === undefined ? {} : { appRevision }),
        ...(options.replace === true ? { replace: true } : {}),
        ...(options.planOnly === true ? { planOnly: true } : {}),
        onProgress: (message) => runtime.info(message),
      });
      if (options.result !== undefined) writeResultFile(options.result, result);
      runtime.info(
        `Regeneration mode: ${result.mode}${result.plan.reasons.length > 0 ? ` (${result.plan.reasons.join(', ')})` : ''}`,
      );
      if (result.runDir !== null) runtime.info(`Run: ${result.runDir}`);
      if (result.videoPath !== null) runtime.info(`Video: ${result.videoPath}`);
      printJson(runtime, options.json, result);
      runtime.report('drift regenerate', { ok: true, result });
    });
}

function readDiscoverySnapshot(path: string, label: string): DriftRepairSnapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(resolve(path), 'utf8')) as unknown;
  } catch (error) {
    throw new CliUsageError(
      `Could not read ${label} "${path}": ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return parseRepairSnapshot(raw);
}

function readProjectStep(
  project: Record<string, unknown>,
  stepId: string,
): { action: string; target?: unknown } {
  const steps = project['steps'];
  if (!Array.isArray(steps)) {
    throw new DriftError('repair.invalid-project', 'Project file has no steps array.');
  }
  const trimmed = stepId.trim();
  for (const entry of steps) {
    if (
      typeof entry === 'object' &&
      entry !== null &&
      !Array.isArray(entry) &&
      (entry as { id?: unknown }).id === trimmed
    ) {
      const record = entry as { action?: unknown; target?: unknown };
      if (typeof record.action !== 'string' || record.action.trim() === '') {
        throw new DriftError('repair.invalid-project', `Step "${trimmed}" has no action.`);
      }
      return {
        action: record.action,
        ...(record.target === undefined ? {} : { target: record.target }),
      };
    }
  }
  throw new DriftError('repair.step-not-found', `Project has no step "${trimmed}".`);
}

function parseRepairTarget(options: RepairOptions): unknown {
  if (options.target !== undefined) {
    if (
      options.selector !== undefined ||
      options.text !== undefined ||
      options.role !== undefined ||
      options.testId !== undefined ||
      options.label !== undefined ||
      options.heading !== undefined
    ) {
      throw new CliUsageError('Use either --target JSON or one shorthand target option, not both.');
    }
    try {
      return JSON.parse(options.target) as unknown;
    } catch {
      throw new CliUsageError('--target must be a JSON object describing a Journey target.');
    }
  }
  const chosen = [
    options.role !== undefined,
    options.label !== undefined,
    options.heading !== undefined,
    options.selector !== undefined,
    options.text !== undefined,
    options.testId !== undefined,
  ].filter(Boolean).length;
  if (chosen === 0) return undefined;
  if (chosen > 1) {
    throw new CliUsageError(
      'Use exactly one shorthand target: --role with --name, --label, --heading, --selector, --text or --test-id.',
    );
  }
  if (options.role !== undefined) {
    if (options.name === undefined || options.name.trim() === '') {
      throw new CliUsageError('--role needs --name for the accessible name.');
    }
    return { strategy: 'role', role: options.role, name: options.name };
  }
  if (options.label !== undefined) {
    if (options.label.trim() === '') throw new CliUsageError('--label must not be empty.');
    return { strategy: 'label', name: options.label };
  }
  if (options.heading !== undefined) {
    if (options.heading.trim() === '') throw new CliUsageError('--heading must not be empty.');
    return { strategy: 'heading', name: options.heading };
  }
  if (options.selector !== undefined) {
    if (options.selector.trim() === '') throw new CliUsageError('--selector must not be empty.');
    return { strategy: 'css', selector: options.selector };
  }
  if (options.text !== undefined) {
    if (options.text.trim() === '') throw new CliUsageError('--text must not be empty.');
    return { strategy: 'text', text: options.text };
  }
  if (options.testId !== undefined) {
    if (options.testId.trim() === '') throw new CliUsageError('--test-id must not be empty.');
    return { strategy: 'testId', value: options.testId };
  }
  return undefined;
}

export { DriftError };
