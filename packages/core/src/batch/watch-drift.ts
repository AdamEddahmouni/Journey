/**
 * Drift-aware watch workflow.
 *
 * One deterministic cycle inspects every affected project, compares a fresh
 * recording against its reviewed baseline, and decides what to regenerate:
 *
 * - Application or config changes force a full recording (affected steps are
 *   unknown until the application is replayed), followed by a baseline
 *   comparison when a baseline is configured.
 * - Project-only changes use the existing selective-regeneration plan. Proven
 *   independent scenes are reused; affected scenes are recaptured; uncertain
 *   dependencies fall back to a full replay.
 * - A project event with no project content change is skipped, so touching a
 *   file without changing it does not produce duplicate media.
 * - A single-pass mode runs exactly one cycle for CI and deterministic use.
 *
 * This module never accepts a baseline. Baseline replacement stays an explicit
 * reviewed action (`journey drift accept`), and reports always record
 * `baselineAccepted: false`.
 */

import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { projectSchema, slug, type JourneyProject } from '@journey/protocol';
import { readBaseline, compareRunToBaseline } from '../drift/baseline.js';
import { projectDigest } from '../drift/manifest.js';
import {
  planSelectiveRegeneration,
  regenerateSelectively,
  type RegenerationPlan,
  type RegenerationTimings,
} from '../drift/regeneration.js';
import { readRun, type LoadedRun } from '../drift/run.js';
import {
  DriftError,
  type DriftBaseline,
  type DriftClassification,
  type DriftCode,
  type DriftComparison,
  type DriftProject,
} from '../drift/types.js';
import { redactDiagnosticText } from '../replay/failure.js';
import { recordProject, type RecordResult } from '../replay/index.js';
import { watchBatchFiles, type BatchWatchOptions, type WatchFactory } from './watch.js';

export const WATCH_DRIFT_REPORT_KIND = 'journey.watch-drift.report' as const;
/** At most this many extra watch paths are watched by the drift pipeline. */
export const MAX_WATCH_DRIFT_PATHS = 100;
/** At most this many distinct pending paths are remembered before coalescing. */
export const MAX_WATCH_DRIFT_PENDING_PATHS = 1_000;

export interface WatchDriftItem {
  id: string;
  projectPath: string;
  outputDir: string;
  /** Existing reviewed baseline directory; never created or accepted automatically. */
  baselineDir?: string | undefined;
  /** Explicit source run directory used as the selective-regeneration source. */
  sourceRunDir?: string | undefined;
}

export interface WatchDriftTrigger {
  applicationChanged: boolean;
  projectChanged: boolean;
  configChanged: boolean;
  /** Paths that caused the cycle; project changes match only their own item. */
  paths: readonly string[];
  /** Process every item even without a matching path (single-pass mode). */
  all?: boolean | undefined;
}

export type WatchDriftStatus = 'completed' | 'failed' | 'skipped';
export type WatchDriftAction = 'none' | 'record' | 'regenerate';
export type WatchDriftOutcome =
  | 'not-affected'
  | 'unchanged'
  | 'recorded'
  | 'recaptured'
  | 'regenerated'
  | 'drift-detected'
  | 'failed'
  | 'cancelled';

export interface WatchDriftSummary {
  ok: boolean;
  classification: DriftClassification;
  code: DriftCode;
  changedStepIds: string[];
  targetChangedStepIds: string[];
  missingStepIds: string[];
  addedStepIds: string[];
  environmentMismatchFields: string[];
  /** True for target loss, wrong outcome, added steps or environment mismatch. */
  requiresReview: boolean;
}

export interface WatchDriftRunInfo {
  runId: string;
  runDir: string;
  videoPath: string | null;
  durationMs: number | null;
  output: { width: number; height: number; fps: number; frames: number } | null;
}

export interface WatchDriftRegenerationInfo {
  mode: 'selective' | 'full-replay';
  affectedStepIds: string[];
  reusedSceneIds: string[];
  recapturedSceneIds: string[];
  fallbackReason: string | null;
  timings: RegenerationTimings;
}

export interface WatchDriftItemResult {
  index: number;
  id: string;
  projectPath: string;
  outputDir: string;
  baselineDir: string | null;
  status: WatchDriftStatus;
  action: WatchDriftAction;
  outcome: WatchDriftOutcome;
  projectDigest: string | null;
  projectChanged: boolean;
  baselineAccepted: false;
  requiresReview: boolean;
  run: WatchDriftRunInfo | null;
  regeneration: WatchDriftRegenerationInfo | null;
  drift: WatchDriftSummary | null;
  notes: string[];
  error?: string;
  elapsedMs: number;
}

export interface WatchDriftCycleReport {
  schemaVersion: 1;
  kind: typeof WATCH_DRIFT_REPORT_KIND;
  mode: 'once' | 'watch';
  cycle: number;
  startedAt: string;
  finishedAt: string;
  elapsedMs: number;
  trigger: {
    applicationChanged: boolean;
    projectChanged: boolean;
    configChanged: boolean;
    paths: string[];
    all: boolean;
  };
  ok: boolean;
  total: number;
  completed: number;
  failed: number;
  skipped: number;
  driftDetected: number;
  cancelled: boolean;
  error?: string;
  items: WatchDriftItemResult[];
}

export interface WatchDriftDependencies {
  record: typeof recordProject;
  compare: typeof compareRunToBaseline;
  regenerate: typeof regenerateSelectively;
  plan: typeof planSelectiveRegeneration;
  readRun: typeof readRun;
  readBaseline: typeof readBaseline;
}

export interface RunWatchDriftCycleOptions {
  items: readonly WatchDriftItem[];
  trigger: WatchDriftTrigger;
  mode?: 'once' | 'watch' | undefined;
  cycle?: number | undefined;
  skipExport?: boolean | undefined;
  /** Force a complete replay instead of selective project regeneration. */
  forceFullReplay?: boolean | undefined;
  appRevision?: string | undefined;
  signal?: AbortSignal | undefined;
  onProgress?: ((message: string) => void) | undefined;
  /** Injectable operations for tests and embedding. */
  dependencies?: Partial<WatchDriftDependencies> | undefined;
  now?: (() => Date) | undefined;
}

export interface RunWatchDriftOnceOptions extends Omit<
  RunWatchDriftCycleOptions,
  'mode' | 'cycle' | 'trigger'
> {
  trigger?: Partial<WatchDriftTrigger> | undefined;
  reportPath?: string | undefined;
}

export interface WatchDriftProtectedPaths {
  outputDirs: readonly string[];
  baselineDirs: readonly string[];
  reportPath?: string | undefined;
}

export interface WatchDriftBatchOptions {
  configPath: string;
  /** Reloaded for every cycle so config edits apply; may throw on invalid edits. */
  loadItems: () => readonly WatchDriftItem[];
  /** Config watch paths (usually resolved by the caller). */
  loadWatchPaths?: (() => readonly string[]) | undefined;
  extraWatchPaths?: readonly string[] | undefined;
  debounceMs?: number | undefined;
  watchFactory?: WatchFactory | undefined;
  skipExport?: boolean | undefined;
  forceFullReplay?: boolean | undefined;
  appRevision?: string | undefined;
  signal?: AbortSignal | undefined;
  /** Latest cycle report is written atomically here after every cycle. */
  reportPath?: string | undefined;
  maxPendingPaths?: number | undefined;
  onCycle?: ((report: WatchDriftCycleReport) => void) | undefined;
  onError?: ((error: unknown) => void) | undefined;
  onProgress?: ((message: string) => void) | undefined;
  dependencies?: Partial<WatchDriftDependencies> | undefined;
  now?: (() => Date) | undefined;
}

export interface WatchDriftBatchHandle {
  close(): void;
  watchedDirectories(): string[];
  /** Resolve when the active cycle (if any) has finished its cleanup. */
  idle(): Promise<void>;
}

const DEFAULT_DEPENDENCIES: WatchDriftDependencies = {
  record: recordProject,
  compare: compareRunToBaseline,
  regenerate: regenerateSelectively,
  plan: planSelectiveRegeneration,
  readRun,
  readBaseline,
};

function resolveDependencies(partial: Partial<WatchDriftDependencies> | undefined) {
  const missing = Object.keys(partial ?? {}).filter(
    (key) => partial?.[key as keyof WatchDriftDependencies] === undefined,
  );
  if (missing.length > 0) {
    throw new Error(`Watch drift dependency overrides are undefined: ${missing.join(', ')}.`);
  }
  return { ...DEFAULT_DEPENDENCIES, ...(partial ?? {}) };
}

function signalAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

function samePath(left: string, right: string): boolean {
  if (left === right) return true;
  return process.platform === 'win32' && left.toLowerCase() === right.toLowerCase();
}

function isWithin(child: string, parent: string): boolean {
  if (samePath(child, parent)) return true;
  const rel = relative(parent, child);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/** True when a changed path belongs to generated output, baseline or report files. */
export function isProtectedWatchPath(
  changedPath: string,
  protectedPaths: WatchDriftProtectedPaths,
): boolean {
  const candidate = resolve(changedPath);
  for (const directory of [...protectedPaths.outputDirs, ...protectedPaths.baselineDirs]) {
    if (isWithin(candidate, resolve(directory))) return true;
  }
  if (protectedPaths.reportPath !== undefined) {
    const report = resolve(protectedPaths.reportPath);
    if (samePath(candidate, report) || candidate.startsWith(`${report}.tmp-`)) return true;
  }
  return false;
}

function protectedPathsFor(
  items: readonly WatchDriftItem[],
  reportPath: string | undefined,
): WatchDriftProtectedPaths {
  return {
    outputDirs: items.map((item) => resolve(item.outputDir)),
    baselineDirs: items
      .flatMap((item) => (item.baselineDir === undefined ? [] : [resolve(item.baselineDir)]))
      .sort(),
    ...(reportPath === undefined ? {} : { reportPath }),
  };
}

function redactError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const redacted = redactDiagnosticText(message).trim();
  const safe = redacted === '' ? 'Watch drift cycle failed.' : redacted;
  return safe.length > 1_000 ? `${safe.slice(0, 999)}…` : safe;
}

function readProjectFile(projectPath: string): JourneyProject {
  const path = resolve(projectPath);
  if (!existsSync(path)) throw new Error(`Project file not found: ${path}.`);
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (error) {
    throw new Error(
      `Could not read project file ${path}: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch (error) {
    throw new Error(
      `Project file ${path} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  const result = projectSchema.safeParse(parsed);
  if (!result.success) {
    const issue = result.error.issues[0];
    throw new Error(
      `Project file ${path} is invalid${issue === undefined ? '' : ` at ${issue.path.join('.') || 'root'}: ${issue.message}`}.`,
    );
  }
  return result.data;
}

function isDeliverableRun(run: LoadedRun): boolean {
  return (
    run.manifest.status === null ||
    run.manifest.status === 'completed' ||
    run.manifest.status === 'captured'
  );
}

function findSourceRun(
  item: WatchDriftItem,
  outputDir: string,
  baseline: DriftBaseline | null,
  dependencies: WatchDriftDependencies,
): { dir: string; run: LoadedRun } | null {
  if (item.sourceRunDir !== undefined) {
    const dir = resolve(item.sourceRunDir);
    if (!existsSync(dir)) {
      throw new DriftError(
        'watch-drift.source-run-missing',
        `Configured source run not found: ${dir}.`,
      );
    }
    const run = dependencies.readRun(dir);
    if (!isDeliverableRun(run)) {
      throw new DriftError(
        'watch-drift.source-run-incomplete',
        `Configured source run at ${dir} is not a completed capture.`,
      );
    }
    return { dir, run };
  }
  const sourceRunId = baseline?.sourceRunId ?? null;
  if (
    sourceRunId === null ||
    sourceRunId === '' ||
    sourceRunId === '.' ||
    sourceRunId === '..' ||
    basename(sourceRunId) !== sourceRunId
  ) {
    return null;
  }
  // Resolve by scanning real directory entries: an untrusted run id is never
  // joined into a path with separators.
  let entries: string[];
  try {
    entries = existsSync(outputDir) ? readdirSync(outputDir) : [];
  } catch {
    return null;
  }
  if (!entries.includes(sourceRunId)) return null;
  const dir = join(outputDir, sourceRunId);
  try {
    const run = dependencies.readRun(dir);
    if (run.runId !== sourceRunId || !isDeliverableRun(run)) return null;
    return { dir, run };
  } catch {
    return null;
  }
}

function allocateRegenerationDir(outputDir: string, project: JourneyProject): string {
  mkdirSync(outputDir, { recursive: true });
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 23);
  const base = `${timestamp}-${slug(project.name, 'demo')}-watch`;
  for (let attempt = 1; attempt <= 100; attempt += 1) {
    const candidate = join(outputDir, attempt === 1 ? base : `${base}-${attempt}`);
    if (!existsSync(candidate)) return candidate;
  }
  throw new Error(`Could not allocate a unique regeneration output directory in ${outputDir}.`);
}

function snapshotRunDirectories(outputDir: string): Set<string> {
  try {
    return existsSync(outputDir)
      ? new Set(
          readdirSync(outputDir, { withFileTypes: true })
            .filter((entry) => entry.isDirectory())
            .map((entry) => entry.name),
        )
      : new Set();
  } catch {
    return new Set();
  }
}

function findNewRunDirectory(outputDir: string, before: ReadonlySet<string>): string | null {
  let after: string[];
  try {
    if (!existsSync(outputDir)) return null;
    after = readdirSync(outputDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !before.has(entry.name))
      .map((entry) => join(outputDir, entry.name))
      .sort();
  } catch {
    return null;
  }
  // The newest run is the last one created if several appeared concurrently.
  return after.length === 0 ? null : after[after.length - 1]!;
}

function summarizeComparison(comparison: DriftComparison): WatchDriftSummary {
  const requiresReview =
    comparison.classification === 'target-loss' ||
    comparison.classification === 'wrong-outcome' ||
    comparison.classification === 'environmental-mismatch';
  return {
    ok: comparison.ok,
    classification: comparison.classification,
    code: comparison.code,
    changedStepIds: [
      ...new Set(
        comparison.differences
          .filter((difference) => difference.classification !== 'pass')
          .map((difference) => difference.stepId),
      ),
    ].sort(),
    targetChangedStepIds: [...comparison.alignment.targetChangedStepIds].sort(),
    missingStepIds: [...comparison.alignment.missingStepIds].sort(),
    addedStepIds: [...comparison.alignment.addedStepIds].sort(),
    environmentMismatchFields: comparison.environment.mismatches
      .map((mismatch) => mismatch.field)
      .sort(),
    requiresReview,
  };
}

function baseItemResult(item: WatchDriftItem, index: number): WatchDriftItemResult {
  return {
    index,
    id: item.id,
    projectPath: resolve(item.projectPath),
    outputDir: resolve(item.outputDir),
    baselineDir: item.baselineDir === undefined ? null : resolve(item.baselineDir),
    status: 'skipped',
    action: 'none',
    outcome: 'not-affected',
    projectDigest: null,
    projectChanged: false,
    baselineAccepted: false,
    requiresReview: false,
    run: null,
    regeneration: null,
    drift: null,
    notes: [],
    elapsedMs: 0,
  };
}

async function processItem(
  item: WatchDriftItem,
  index: number,
  options: RunWatchDriftCycleOptions,
  dependencies: WatchDriftDependencies,
): Promise<WatchDriftItemResult> {
  const startedAt = performance.now();
  const result = baseItemResult(item, index);
  const finish = (): WatchDriftItemResult => {
    result.elapsedMs = Math.max(0, Math.round(performance.now() - startedAt));
    return result;
  };
  const progress = (message: string): void => {
    try {
      options.onProgress?.(message);
    } catch {
      // Progress listeners never break a cycle.
    }
  };
  const trigger = options.trigger;
  if (signalAborted(options.signal)) {
    result.outcome = 'cancelled';
    result.status = 'skipped';
    return finish();
  }
  const projectPath = resolve(item.projectPath);
  const projectMatches = trigger.paths.some((path) => samePath(resolve(path), projectPath));
  const relevant =
    trigger.all === true ||
    trigger.applicationChanged ||
    trigger.configChanged ||
    (trigger.projectChanged && (trigger.paths.length === 0 || projectMatches));
  if (!relevant) return finish();

  const eventProjectChanged =
    trigger.all !== true &&
    trigger.projectChanged &&
    (trigger.paths.length === 0 || projectMatches);
  const appOrConfigChanged = trigger.applicationChanged || trigger.configChanged;
  const forceFullReplay = options.forceFullReplay === true;

  try {
    const project = readProjectFile(projectPath);
    result.projectDigest = projectDigest(project as unknown as DriftProject);

    let baseline: DriftBaseline | null = null;
    if (result.baselineDir !== null) {
      baseline = dependencies.readBaseline(result.baselineDir);
      // The baseline is compared or used as a regeneration reference only. It
      // is never accepted, replaced or rolled back by this workflow.
      result.notes.push('baseline-review-required-for-changes');
    }

    const source = findSourceRun(item, result.outputDir, baseline, dependencies);
    if (baseline !== null && source === null) {
      result.notes.push('source-run-unavailable');
    }

    let plan: RegenerationPlan | null = null;
    if (!appOrConfigChanged && !forceFullReplay && source !== null) {
      try {
        plan = dependencies.plan(project, {
          sourceProject: source.run.project,
          sourceTimeline: source.run.timeline,
          sourceRunId: source.run.runId,
        });
      } catch (error) {
        if (error instanceof DriftError && error.code === 'regeneration.no-change') {
          if (trigger.all !== true) {
            // A project event without a project content change must not
            // produce duplicate media.
            result.status = 'completed';
            result.outcome = 'unchanged';
            result.projectChanged = false;
            result.notes.push('project-unchanged');
            return finish();
          }
          // Single-pass mode still records once to compare against the
          // baseline when the project did not change.
        } else {
          throw error;
        }
      }
    }

    if (plan !== null) {
      result.projectChanged = true;
      result.action = 'regenerate';
      progress(`[${item.id}] Planning selective regeneration`);
      const outDir = allocateRegenerationDir(result.outputDir, project);
      const regeneration = await dependencies.regenerate({
        sourceRunDir: source!.dir,
        project,
        outDir,
        affectedStepIds: plan.affectedStepIds,
        ...(options.appRevision === undefined ? {} : { appRevision: options.appRevision }),
        ...(options.signal === undefined ? {} : { signal: options.signal }),
        onProgress: (message) => progress(`[${item.id}] ${message}`),
      });
      if (regeneration.runDir === null) {
        throw new Error('Selective regeneration did not produce an output run.');
      }
      result.regeneration = {
        mode: regeneration.mode,
        affectedStepIds: [...regeneration.plan.affectedStepIds],
        reusedSceneIds: [...regeneration.plan.reusedSceneIds],
        recapturedSceneIds: [...regeneration.plan.recapturedSceneIds],
        fallbackReason: regeneration.fallbackReason,
        timings: regeneration.timings,
      };
      result.run = {
        runId: basename(regeneration.runDir),
        runDir: regeneration.runDir,
        videoPath: regeneration.videoPath,
        durationMs: null,
        output: null,
      };
      if (result.baselineDir !== null) {
        const comparison = await dependencies.compare(regeneration.runDir, result.baselineDir);
        result.drift = summarizeComparison(comparison);
        result.requiresReview = result.drift.requiresReview;
      }
      result.status = 'completed';
      result.outcome = result.requiresReview ? 'drift-detected' : 'regenerated';
      return finish();
    }

    // Full recording: application/config changes, single-pass with no project
    // diff, missing source run, or an explicit full-replay request.
    result.action = 'record';
    result.projectChanged = eventProjectChanged;
    if (appOrConfigChanged && source !== null) {
      result.notes.push('application-change-forces-full-recording');
    } else if (forceFullReplay) {
      result.notes.push('full-replay-requested');
    } else if (source === null && baseline !== null) {
      result.notes.push('full-recording-no-source-run');
    }
    const before = snapshotRunDirectories(result.outputDir);
    progress(`[${item.id}] Recording project`);
    // Match the baseline's safe recording presentation options so repeated
    // watch cycles do not report an environment mismatch solely because the
    // baseline used another pace, theme or headed mode.
    const baselineRecording = baseline?.metadata.recordingConfig ?? null;
    const inheritedTheme =
      baselineRecording?.theme === 'light' || baselineRecording?.theme === 'dark'
        ? baselineRecording.theme
        : undefined;
    const inheritedPace =
      baselineRecording?.pace === 'fast' ||
      baselineRecording?.pace === 'normal' ||
      baselineRecording?.pace === 'slow'
        ? baselineRecording.pace
        : undefined;
    const inheritedHeaded = baselineRecording?.headed === true ? true : undefined;
    let recorded: RecordResult;
    try {
      recorded = await dependencies.record(project, {
        outputDir: result.outputDir,
        ...(options.skipExport === undefined ? {} : { skipExport: options.skipExport }),
        ...(inheritedTheme === undefined ? {} : { theme: inheritedTheme }),
        ...(inheritedPace === undefined ? {} : { pace: inheritedPace }),
        ...(inheritedHeaded === undefined ? {} : { headed: inheritedHeaded }),
        ...(options.appRevision === undefined ? {} : { appRevision: options.appRevision }),
        ...(options.signal === undefined ? {} : { signal: options.signal }),
        onProgress: (message) => progress(`[${item.id}] ${message}`),
      });
    } catch (error) {
      // A failed recording still leaves evidence for drift classification.
      const failedRunDir = findNewRunDirectory(result.outputDir, before);
      if (failedRunDir !== null) {
        result.run = {
          runId: basename(failedRunDir),
          runDir: failedRunDir,
          videoPath: null,
          durationMs: null,
          output: null,
        };
        if (result.baselineDir !== null) {
          try {
            const comparison = await dependencies.compare(failedRunDir, result.baselineDir);
            result.drift = summarizeComparison(comparison);
            result.requiresReview = result.drift.requiresReview;
          } catch {
            // Keep the original recording failure as the item error.
          }
        }
      }
      throw error;
    }
    result.run = {
      runId: basename(recorded.runDir),
      runDir: recorded.runDir,
      videoPath: recorded.videoPath,
      durationMs: recorded.durationMs,
      output: recorded.output,
    };
    if (result.baselineDir !== null) {
      const comparison = await dependencies.compare(recorded.runDir, result.baselineDir);
      result.drift = summarizeComparison(comparison);
      result.requiresReview = result.drift.requiresReview;
    }
    result.status = 'completed';
    result.outcome =
      result.drift === null ? 'recorded' : result.requiresReview ? 'drift-detected' : 'recaptured';
    return finish();
  } catch (error) {
    result.status = 'failed';
    result.outcome = signalAborted(options.signal) ? 'cancelled' : 'failed';
    result.error = redactError(error);
    return finish();
  }
}

/** Run one deterministic drift-aware watch cycle. Nothing is written except outputs. */
export async function runWatchDriftCycle(
  options: RunWatchDriftCycleOptions,
): Promise<WatchDriftCycleReport> {
  const now = options.now ?? (() => new Date());
  const startedPerf = performance.now();
  const startedAt = now().toISOString();
  const dependencies = resolveDependencies(options.dependencies);
  const items: WatchDriftItemResult[] = [];
  for (let index = 0; index < options.items.length; index += 1) {
    items.push(await processItem(options.items[index]!, index, options, dependencies));
  }
  const finishedAt = now().toISOString();
  const completed = items.filter((item) => item.status === 'completed').length;
  const failed = items.filter((item) => item.status === 'failed').length;
  const skipped = items.filter((item) => item.status === 'skipped').length;
  const driftDetected = items.filter((item) => item.requiresReview).length;
  const cancelled =
    options.signal?.aborted === true || items.some((item) => item.outcome === 'cancelled');
  const trigger = options.trigger;
  return {
    schemaVersion: 1,
    kind: WATCH_DRIFT_REPORT_KIND,
    mode: options.mode ?? 'once',
    cycle: options.cycle ?? 1,
    startedAt,
    finishedAt,
    elapsedMs: Math.max(0, Math.round(performance.now() - startedPerf)),
    trigger: {
      applicationChanged: trigger.applicationChanged,
      projectChanged: trigger.projectChanged,
      configChanged: trigger.configChanged,
      paths: [...trigger.paths],
      all: trigger.all === true,
    },
    ok: failed === 0 && driftDetected === 0 && !cancelled,
    total: items.length,
    completed,
    failed,
    skipped,
    driftDetected,
    cancelled,
    items,
  };
}

/** Write one cycle report atomically so readers never see a partial document. */
export function writeWatchDriftReport(reportPath: string, report: WatchDriftCycleReport): void {
  const target = resolve(reportPath);
  mkdirSync(dirname(target), { recursive: true });
  const temporary = `${target}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  try {
    writeFileSync(temporary, `${JSON.stringify(report, null, 2)}\n`, { flag: 'wx' });
    renameSync(temporary, target);
  } catch (error) {
    try {
      rmSync(temporary, { force: true });
    } catch {
      // Cleanup failure must not hide the report error.
    }
    throw error;
  }
}

/** Deterministic single pass for CI: inspect, compare, regenerate if needed, report. */
export async function runWatchDriftOnce(
  options: RunWatchDriftOnceOptions,
): Promise<WatchDriftCycleReport> {
  const { trigger: triggerInput, reportPath, ...cycleOptions } = options;
  const trigger: WatchDriftTrigger = {
    applicationChanged: triggerInput?.applicationChanged ?? false,
    projectChanged: triggerInput?.projectChanged ?? false,
    configChanged: triggerInput?.configChanged ?? false,
    paths: triggerInput?.paths ?? [],
    all: triggerInput?.all ?? true,
  };
  const report = await runWatchDriftCycle({
    ...cycleOptions,
    trigger,
    mode: 'once',
    cycle: 1,
  });
  if (reportPath !== undefined) writeWatchDriftReport(reportPath, report);
  return report;
}

/**
 * Long-running drift-aware watcher. Changes to output directories, baseline
 * directories and the report file are ignored to prevent feedback loops;
 * watchBatchFiles already serializes cycles, coalesces bursts and reloads
 * config targets after config edits.
 */
export function watchDriftBatch(options: WatchDriftBatchOptions): WatchDriftBatchHandle {
  const configPath = resolve(options.configPath);
  const now = options.now ?? (() => new Date());
  const onError = (error: unknown): void => {
    try {
      options.onError?.(error);
    } catch {
      // Error listeners must never stop the watcher.
    }
  };
  const reportPath = options.reportPath === undefined ? undefined : resolve(options.reportPath);
  let lastItems: readonly WatchDriftItem[] = [];
  let cycleNumber = 0;
  let activeCycle: Promise<void> | undefined;

  const runCycle = (trigger: WatchDriftTrigger): Promise<void> => {
    const startedPerf = performance.now();
    const startedAt = now();
    const cycle = (async () => {
      cycleNumber += 1;
      let report: WatchDriftCycleReport;
      try {
        const items = options.loadItems();
        lastItems = items;
        report = await runWatchDriftCycle({
          items,
          trigger,
          mode: 'watch',
          cycle: cycleNumber,
          ...(options.skipExport === undefined ? {} : { skipExport: options.skipExport }),
          ...(options.forceFullReplay === undefined
            ? {}
            : { forceFullReplay: options.forceFullReplay }),
          ...(options.appRevision === undefined ? {} : { appRevision: options.appRevision }),
          ...(options.signal === undefined ? {} : { signal: options.signal }),
          ...(options.onProgress === undefined ? {} : { onProgress: options.onProgress }),
          ...(options.dependencies === undefined ? {} : { dependencies: options.dependencies }),
          now: options.now ?? (() => new Date()),
        });
      } catch (error) {
        const finished = now();
        report = {
          schemaVersion: 1,
          kind: WATCH_DRIFT_REPORT_KIND,
          mode: 'watch',
          cycle: cycleNumber,
          startedAt: startedAt.toISOString(),
          finishedAt: finished.toISOString(),
          elapsedMs: Math.max(0, Math.round(performance.now() - startedPerf)),
          trigger: {
            applicationChanged: trigger.applicationChanged,
            projectChanged: trigger.projectChanged,
            configChanged: trigger.configChanged,
            paths: [...trigger.paths],
            all: trigger.all === true,
          },
          ok: false,
          total: 0,
          completed: 0,
          failed: 0,
          skipped: 0,
          driftDetected: 0,
          cancelled: options.signal?.aborted === true,
          error: redactError(error),
          items: [],
        };
      }
      if (reportPath !== undefined) {
        try {
          writeWatchDriftReport(reportPath, report);
        } catch (error) {
          onError(error);
        }
      }
      try {
        options.onCycle?.(report);
      } catch (error) {
        onError(error);
      }
    })();
    const tracked = cycle.finally(() => {
      if (activeCycle === tracked) activeCycle = undefined;
    });
    activeCycle = tracked;
    return tracked;
  };

  const filterWatchPaths = (): string[] => {
    let items: readonly WatchDriftItem[] = lastItems;
    try {
      items = options.loadItems();
      lastItems = items;
    } catch {
      // Keep the previous items so a temporary invalid config does not
      // swing watchers to a different directory set.
    }
    const protectedPaths = protectedPathsFor(items, reportPath);
    const raw = [...(options.loadWatchPaths?.() ?? []), ...(options.extraWatchPaths ?? [])].map(
      (watchPath) => resolve(watchPath),
    );
    const unique = [...new Set(raw)];
    if (unique.length > MAX_WATCH_DRIFT_PATHS) {
      onError(
        new Error(
          `Watch drift accepts at most ${MAX_WATCH_DRIFT_PATHS} watch paths; ignoring extra paths.`,
        ),
      );
    }
    return unique
      .filter((watchPath) => !isProtectedWatchPath(watchPath, protectedPaths))
      .slice(0, MAX_WATCH_DRIFT_PATHS)
      .sort();
  };

  const watchOptions: BatchWatchOptions = {
    configPath,
    loadProjects: () => options.loadItems().map((item) => resolve(item.projectPath)),
    loadWatchPaths: filterWatchPaths,
    onChange: async (change) => {
      if (options.signal?.aborted === true) return;
      const protectedPaths = protectedPathsFor(lastItems, reportPath);
      const legitimatePaths = [configPath, ...lastItems.map((item) => resolve(item.projectPath))];
      const allow = (changedPath: string): boolean => {
        const candidate = resolve(changedPath);
        if (legitimatePaths.some((path) => samePath(path, candidate))) return true;
        return !isProtectedWatchPath(candidate, protectedPaths);
      };
      const paths = change.paths.map((path) => resolve(path)).filter(allow);
      const projectPaths = change.projectPaths.map((path) => resolve(path)).filter(allow);
      const watchPaths = change.watchPaths.map((path) => resolve(path)).filter(allow);
      const configChanged =
        change.configChanged &&
        (paths.length === 0 || paths.some((path) => samePath(path, configPath)));
      if (
        !configChanged &&
        projectPaths.length === 0 &&
        watchPaths.length === 0 &&
        paths.length === 0
      ) {
        // Only generated output/report files changed: this is a feedback loop,
        // not an application change.
        return;
      }
      await runCycle({
        applicationChanged: watchPaths.length > 0,
        projectChanged: projectPaths.length > 0,
        configChanged,
        paths,
        all: false,
      });
    },
    initialRun: () =>
      runCycle({
        applicationChanged: true,
        projectChanged: false,
        configChanged: false,
        paths: [],
        all: true,
      }),
    ...(options.debounceMs === undefined ? {} : { debounceMs: options.debounceMs }),
    ...(options.watchFactory === undefined ? {} : { watchFactory: options.watchFactory }),
    onError,
  };
  if (options.maxPendingPaths !== undefined) {
    watchOptions.maxPendingPaths = options.maxPendingPaths;
  }
  const watcher = watchBatchFiles(watchOptions);

  return {
    close(): void {
      watcher.close();
    },
    watchedDirectories(): string[] {
      return watcher.watchedDirectories();
    },
    async idle(): Promise<void> {
      await activeCycle?.catch(() => {});
    },
  };
}
