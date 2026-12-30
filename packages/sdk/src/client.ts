import { statSync, readFileSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import {
  CORE_VERSION,
  MAX_BATCH_CONCURRENCY,
  MINIMUM_NODE_VERSION,
  SUPPORTED_NODE_RANGE,
  THEMES,
  VIDEO_FORMATS,
  acceptBaseline as acceptBaselineCore,
  applyRepairProposal as applyRepairProposalCore,
  buildRepairProposal as buildRepairProposalCore,
  checkChromium,
  compareRunToBaseline as compareRunToBaselineCore,
  createBaseline as createBaselineCore,
  describeRunFailure,
  exportRun as exportRunCore,
  listRuns as listRunsCore,
  loadBatchConfig,
  plan as planCore,
  planRunRecovery,
  planSelectiveRegeneration as planSelectiveRegenerationCore,
  readBaseline as readBaselineCore,
  readRepairProject as readRepairProjectCore,
  readReviewLog as readReviewLogCore,
  readRun,
  recordProject,
  regenerateSelectively as regenerateSelectivelyCore,
  rollbackBaseline as rollbackBaselineCore,
  runFailureSchema,
  runBatch,
  supportsNodeVersion,
  validateProject as validateProjectCore,
  videoFormatFromPath,
  watchBatchFiles,
  writeDriftReport,
  type BatchEvent,
  type BatchReport,
  type BatchWatchChange,
  type DriftMask,
  type DriftMetadataInput,
  type ExportTimings,
  type LoadedBatchConfig,
  type PlanValidationOptions,
  type RecordOptions,
  type RecordResult,
  type RecoveryPlan,
  type RegenerateSelectivelyResult,
  type RegenerationPlan,
  type RunFailure,
  type RunFailureContext,
  type RunManifest,
  type ThemeName,
  type VideoFormat,
  type WriteDriftReportResult,
} from '@journey/core';
import {
  ACTION_NAMES,
  DESKTOP_PROJECT_VERSION,
  PRESENTATION_PRESETS,
  SCHEMA_VERSION,
  projectSchema,
  type JourneyProject,
  type PresentationPreset,
} from '@journey/protocol';
import { SdkCancelledError, SdkConfirmationError, SdkError, SdkValidationError } from './errors.js';
import {
  asCancellation,
  assertDurationOption,
  assertOptionsObject,
  assertSignal,
  isRecord,
  parseHttpUrl,
  resolveConcurrency,
  resolveWatchPaths,
  throwIfAborted,
} from './input.js';
import {
  completeEvent,
  emitEvent,
  errorEvent,
  progressEvent,
  startEvent,
  type SdkEventListener,
  type SdkOperation,
} from './events.js';
import {
  SDK_API_VERSION,
  type Journey,
  type JourneyOptions,
  type ProjectValidationResult,
  type SdkBatchApi,
  type SdkBatchRecordOptions,
  type SdkBatchResult,
  type SdkCapabilities,
  type SdkDriftAcceptOptions,
  type SdkDriftApi,
  type SdkDriftBaselineCreateOptions,
  type SdkDriftBaselineResult,
  type SdkDriftCompareOptions,
  type SdkDriftCompareResult,
  type SdkDriftRollbackOptions,
  type SdkExportOptions,
  type SdkExportResult,
  type SdkFailureContext,
  type SdkPlanRequest,
  type SdkPlanResult,
  type SdkRecordOptions,
  type SdkRegenerateOptions,
  type SdkRegenerationPlanOptions,
  type SdkRepairApplyOptions,
  type SdkRepairProposalOptions,
  type SdkValidateProjectOptions,
  type SdkWatchCycleInfo,
  type SdkWatchOptions,
  type SdkWatcher,
} from './types.js';

const MAX_PROJECT_FILE_BYTES = 8 * 1024 * 1024;

function readProjectDocumentFile(pathInput: string): unknown {
  if (typeof pathInput !== 'string' || pathInput.trim() === '') {
    throw new SdkError('project.invalid-path', 'Project path must be a non-empty string.');
  }
  const path = resolve(pathInput);
  let stats;
  try {
    stats = statSync(path);
  } catch (error) {
    throw new SdkError('project.not-found', `Project file not found: ${path}`, { cause: error });
  }
  if (!stats.isFile()) {
    throw new SdkError('project.invalid-path', `Project path must be a regular file: ${path}`);
  }
  if (stats.size > MAX_PROJECT_FILE_BYTES) {
    throw new SdkError(
      'project.too-large',
      `Project file is too large (${stats.size} bytes; maximum ${MAX_PROJECT_FILE_BYTES}).`,
    );
  }
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    throw new SdkError('project.unreadable', `Could not read project file: ${path}`, {
      cause: error,
    });
  }
  try {
    return JSON.parse(text) as unknown;
  } catch (error) {
    throw new SdkError('project.invalid-json', `Project file is not valid JSON: ${path}`, {
      cause: error,
    });
  }
}

function parseProjectDocument(input: unknown): JourneyProject {
  const parsed = projectSchema.safeParse(input);
  if (parsed.success) return parsed.data;
  if (isRecord(input)) {
    if (input['schemaVersion'] === DESKTOP_PROJECT_VERSION || input['kind'] === 'desktop') {
      throw new SdkError(
        'project.unsupported',
        'Desktop schemaVersion 2 projects are playback data. Browser SDK operations accept schemaVersion 1 projects only.',
      );
    }
  }
  const details = parsed.error.issues
    .slice(0, 5)
    .map((issue) => `${issue.path.length > 0 ? issue.path.join('.') : 'project'}: ${issue.message}`)
    .join('; ');
  throw new SdkError(
    'project.invalid',
    `Invalid Journey project: ${details || 'schema validation failed.'}`,
  );
}

function applyPresentationPreset(
  project: JourneyProject,
  preset: PresentationPreset | undefined,
): JourneyProject {
  if (preset === undefined) return project;
  if (typeof preset !== 'string' || !Object.hasOwn(PRESENTATION_PRESETS, preset)) {
    throw new SdkError(
      'invalid-option',
      'Unknown presentation preset. Use landscape, portrait or square.',
    );
  }
  const selected = PRESENTATION_PRESETS[preset as PresentationPreset];
  return projectSchema.parse({
    ...project,
    presentation: {
      ...project.presentation,
      width: selected.width,
      height: selected.height,
      captureViewport: { ...selected.captureViewport },
    },
  });
}

function requireDirectory(
  clientValue: string | undefined,
  callValue: string | undefined,
  label: string,
  kind: 'runsDir' | 'baselineDir',
): string {
  const chosen = callValue ?? clientValue;
  if (typeof chosen !== 'string' || chosen.trim() === '') {
    throw new SdkError(
      'config',
      `${label} is required: pass it in the call or configure createJourney({ ${kind} }).`,
    );
  }
  return resolve(chosen);
}

function normalizePath(path: string): string {
  const resolved = resolve(path);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function pathsOverlap(a: string, b: string): boolean {
  const relAB = relative(a, b);
  const relBA = relative(b, a);
  const inside = (value: string): boolean =>
    value === '' || (!value.startsWith('..') && !isAbsolute(value));
  return inside(relAB) || inside(relBA);
}

function assertWatchPathsDoNotOverlapOutputs(
  loaded: LoadedBatchConfig,
  extraWatchPaths: readonly string[] = [],
): void {
  const watchPaths = [...loaded.watchPaths, ...extraWatchPaths];
  if (watchPaths.length === 0) return;
  const outputs = loaded.items.map((item) => normalizePath(item.outputDir));
  for (const raw of watchPaths) {
    const watchPath = normalizePath(raw);
    for (const outputDir of outputs) {
      if (pathsOverlap(watchPath, outputDir)) {
        throw new SdkError(
          'watch.output-overlap',
          `Watch path "${watchPath}" overlaps recording output directory "${outputDir}". Watching output files would cause a feedback loop; watch application source files instead.`,
        );
      }
    }
  }
}

function validateProject(
  input: unknown,
  options: SdkValidateProjectOptions = {},
): ProjectValidationResult {
  const parsed = projectSchema.safeParse(input);
  if (!parsed.success) {
    return {
      valid: false,
      project: null,
      schemaIssues: parsed.error.issues.map((issue) => ({
        path: issue.path.length > 0 ? issue.path.join('.') : 'project',
        message: issue.message,
      })),
      issues: [],
    };
  }
  const coreOptions: Omit<PlanValidationOptions, 'targetUrl'> = {
    ...(options.allowConsequentialActions === undefined
      ? {}
      : { allowConsequentialActions: options.allowConsequentialActions }),
    ...(options.approvedOrigins === undefined ? {} : { approvedOrigins: options.approvedOrigins }),
    ...(options.maxDurationMs === undefined ? {} : { maxDurationMs: options.maxDurationMs }),
    ...(options.maxSteps === undefined ? {} : { maxSteps: options.maxSteps }),
  };
  const issues = validateProjectCore(parsed.data, coreOptions);
  return {
    valid: !issues.some((issue) => issue.severity === 'error'),
    project: parsed.data,
    schemaIssues: [],
    issues,
  };
}

type ComparisonOptionSource = Pick<
  SdkDriftCompareOptions,
  'metadata' | 'masks' | 'outcomes' | 'thresholds' | 'maxMaskedAreaRatio' | 'rerunCommand' | 'now'
>;

function comparisonOptions(options: ComparisonOptionSource): {
  metadata?: DriftMetadataInput;
  masks?: readonly DriftMask[];
  outcomes?: SdkDriftAcceptOptions['outcomes'];
  thresholds?: SdkDriftAcceptOptions['thresholds'];
  maxMaskedAreaRatio?: number;
  rerunCommand?: string;
  now?: Date;
} {
  return {
    ...(options.metadata === undefined ? {} : { metadata: options.metadata }),
    ...(options.masks === undefined ? {} : { masks: options.masks }),
    ...(options.outcomes === undefined ? {} : { outcomes: options.outcomes }),
    ...(options.thresholds === undefined ? {} : { thresholds: options.thresholds }),
    ...(options.maxMaskedAreaRatio === undefined
      ? {}
      : { maxMaskedAreaRatio: options.maxMaskedAreaRatio }),
    ...(options.rerunCommand === undefined ? {} : { rerunCommand: options.rerunCommand }),
    ...(options.now === undefined ? {} : { now: options.now }),
  };
}

interface BatchExecutionOptions {
  loaded: LoadedBatchConfig;
  concurrency: number;
  skipExport: boolean;
  signal: AbortSignal | undefined;
  operation: SdkOperation;
  onEvent: SdkEventListener | undefined;
}

async function executeBatchRecording(
  options: BatchExecutionOptions,
): Promise<BatchReport<RecordResult>> {
  const { loaded, concurrency, skipExport, signal, operation, onEvent } = options;
  return runBatch<RecordResult>(
    loaded.items,
    async (item, context) => {
      const project = parseProjectDocument(readProjectDocumentFile(item.projectPath));
      return recordProject(project, {
        outputDir: item.outputDir,
        skipExport,
        signal: context.signal,
        onProgress: (message, fraction) =>
          emitEvent(onEvent, progressEvent(operation, message, { itemId: item.id, fraction })),
      });
    },
    {
      concurrency,
      ...(signal === undefined ? {} : { signal }),
      onEvent: (event: BatchEvent<RecordResult>) => {
        if (event.type === 'start') {
          emitEvent(onEvent, progressEvent(operation, 'Recording started', { itemId: event.id }));
        } else if (event.type === 'complete') {
          emitEvent(
            onEvent,
            progressEvent(operation, `Completed in ${event.elapsedMs} ms`, {
              itemId: event.id,
              fraction: 1,
            }),
          );
        } else if (event.type === 'fail') {
          emitEvent(
            onEvent,
            progressEvent(operation, `Failed: ${event.error}`, { itemId: event.id }),
          );
        } else if (event.type === 'skip') {
          emitEvent(
            onEvent,
            progressEvent(operation, `Skipped: ${event.error}`, { itemId: event.id }),
          );
        }
      },
    },
  );
}

function createBatchApi(): SdkBatchApi {
  return {
    loadConfig(configPath: string): LoadedBatchConfig {
      if (typeof configPath !== 'string' || configPath.trim() === '') {
        throw new SdkValidationError('config', 'A batch config path is required.');
      }
      return loadBatchConfig(resolve(configPath));
    },
    async record(configPath: string, options: SdkBatchRecordOptions = {}): Promise<SdkBatchResult> {
      assertOptionsObject(options, 'batch.record options');
      const signal = assertSignal(options.signal, 'batch.record signal');
      const operation: SdkOperation = 'batch';
      throwIfAborted(signal, 'Batch recording');
      const started = performance.now();
      emitEvent(options.onEvent, startEvent(operation));
      try {
        if (typeof configPath !== 'string' || configPath.trim() === '') {
          throw new SdkValidationError('config', 'A batch config path is required.');
        }
        const loaded = loadBatchConfig(resolve(configPath));
        const concurrency = resolveConcurrency(
          options.concurrency,
          loaded.concurrency,
          MAX_BATCH_CONCURRENCY,
        );
        const report = await executeBatchRecording({
          loaded,
          concurrency,
          skipExport: options.skipExport === true,
          signal,
          operation,
          onEvent: options.onEvent,
        });
        emitEvent(
          options.onEvent,
          completeEvent(operation, performance.now() - started, {
            message: `${report.completed} completed, ${report.failed} failed, ${report.skipped} skipped`,
          }),
        );
        return { config: loaded, report };
      } catch (error) {
        const failure = asCancellation(error, signal);
        emitEvent(options.onEvent, errorEvent(operation, failure));
        throw failure;
      }
    },
  };
}

function watch(options: SdkWatchOptions): SdkWatcher {
  assertOptionsObject(options, 'watch options');
  if (typeof options.configPath !== 'string' || options.configPath.trim() === '') {
    throw new SdkValidationError('config', 'watch requires a configPath.');
  }
  const signal = assertSignal(options.signal, 'watch signal');
  throwIfAborted(signal, 'Watch');
  const extraWatchPaths = resolveWatchPaths(options.watchPaths);
  assertDurationOption(options.debounceMs, 'debounceMs', { allowZero: true });
  if (options.concurrency !== undefined) {
    resolveConcurrency(options.concurrency, 1, MAX_BATCH_CONCURRENCY);
  }
  const configPath = resolve(options.configPath);
  const initial = loadBatchConfig(configPath);
  assertWatchPathsDoNotOverlapOutputs(initial, extraWatchPaths);

  const operation: SdkOperation = 'watch';
  const cycleAbort = new AbortController();
  let closed = false;
  let cycleCount = 0;
  let activeCycle: Promise<void> | undefined;
  let closePromise: Promise<void> | undefined;

  const onError = (error: unknown): void => {
    emitEvent(options.onEvent, errorEvent(operation, error));
    try {
      options.onError?.(error);
    } catch {
      // An error listener must never stop the watcher.
    }
  };

  const runCycle = (reason: string, change: BatchWatchChange | null): Promise<void> => {
    if (closed) return Promise.resolve();
    cycleCount += 1;
    const cycle = cycleCount;
    const info: SdkWatchCycleInfo = {
      cycle,
      reason,
      startedAt: new Date().toISOString(),
      change,
    };
    const started = performance.now();
    emitEvent(options.onEvent, startEvent(operation, { message: reason }));
    try {
      options.onCycleStart?.(info);
    } catch {
      // A progress listener must never change a cycle's outcome.
    }
    const controller = new AbortController();
    const abortCycle = (): void => controller.abort(cycleAbort.signal.reason);
    if (cycleAbort.signal.aborted) abortCycle();
    else cycleAbort.signal.addEventListener('abort', abortCycle, { once: true });
    const task = (async (): Promise<void> => {
      try {
        const loaded = loadBatchConfig(configPath);
        assertWatchPathsDoNotOverlapOutputs(loaded, extraWatchPaths);
        emitEvent(
          options.onEvent,
          progressEvent(operation, `Recording ${loaded.items.length} project(s)`),
        );
        const report = await executeBatchRecording({
          loaded,
          concurrency: resolveConcurrency(
            options.concurrency,
            loaded.concurrency,
            MAX_BATCH_CONCURRENCY,
          ),
          skipExport: options.skipExport === true,
          signal: controller.signal,
          operation,
          onEvent: options.onEvent,
        });
        emitEvent(
          options.onEvent,
          completeEvent(operation, performance.now() - started, {
            message: `${report.completed} completed, ${report.failed} failed, ${report.skipped} skipped`,
          }),
        );
        try {
          options.onCycleComplete?.({ ...info, report });
        } catch {
          // A progress listener must never change a cycle's outcome.
        }
      } catch (error) {
        const failure = asCancellation(error, controller.signal);
        if (!closed && !controller.signal.aborted) onError(failure);
      } finally {
        cycleAbort.signal.removeEventListener('abort', abortCycle);
      }
    })();
    activeCycle = task;
    void task.finally(() => {
      if (activeCycle === task) activeCycle = undefined;
    });
    return task;
  };

  const watcher = watchBatchFiles({
    configPath,
    loadProjects: () => loadBatchConfig(configPath).items.map((item) => item.projectPath),
    loadWatchPaths: () => {
      const current = loadBatchConfig(configPath);
      const merged = [...current.watchPaths, ...extraWatchPaths];
      assertWatchPathsDoNotOverlapOutputs({ ...current, watchPaths: merged });
      return merged;
    },
    ...(options.debounceMs === undefined ? {} : { debounceMs: options.debounceMs }),
    ...(options.runOnStart === false
      ? {}
      : { initialRun: () => runCycle('initial recording', null) }),
    onChange: (change: BatchWatchChange) => {
      const parts: string[] = [];
      if (change.configChanged) parts.push('config');
      if (change.projectPaths.length > 0) parts.push('project');
      if (change.watchPaths.length > 0) parts.push('application');
      const reason = `${parts.length > 0 ? parts.join('/') : 'watched'} changed`;
      return runCycle(reason, change);
    },
    onError,
  });

  function handleSignalAbort(): void {
    void close();
  }

  const close = (): Promise<void> => {
    if (closePromise !== undefined) return closePromise;
    closed = true;
    signal?.removeEventListener('abort', handleSignalAbort);
    try {
      watcher.close();
    } catch (error) {
      onError(error);
    }
    cycleAbort.abort(new SdkCancelledError('Watch stopped.'));
    closePromise = Promise.resolve(activeCycle?.catch(() => {})).then(() => undefined);
    return closePromise;
  };

  if (signal?.aborted) {
    void close();
  } else {
    signal?.addEventListener('abort', handleSignalAbort, { once: true });
  }

  return {
    close,
    watchedDirectories: () => watcher.watchedDirectories(),
    get closed(): boolean {
      return closed;
    },
    get cycleCount(): number {
      return cycleCount;
    },
  };
}

function createDriftApi(defaultBaselineDir: string | undefined): SdkDriftApi {
  const baselineDirectory = (callValue: string | undefined): string =>
    requireDirectory(defaultBaselineDir, callValue, 'baselineDir', 'baselineDir');

  return {
    async createBaseline(
      runDir: string,
      options: SdkDriftBaselineCreateOptions = {},
    ): Promise<SdkDriftBaselineResult> {
      assertOptionsObject(options, 'drift.createBaseline options');
      if (typeof runDir !== 'string' || runDir.trim() === '') {
        throw new SdkValidationError('config', 'createBaseline requires a run directory path.');
      }
      const baselineDir = baselineDirectory(options.baselineDir);
      const operation: SdkOperation = 'drift.baseline.create';
      const started = performance.now();
      emitEvent(options.onEvent, startEvent(operation));
      try {
        const baseline = await createBaselineCore(resolve(runDir), {
          outDir: baselineDir,
          ...(options.metadata === undefined ? {} : { metadata: options.metadata }),
          ...(options.masks === undefined ? {} : { masks: options.masks }),
          ...(options.maxMaskedAreaRatio === undefined
            ? {}
            : { maxMaskedAreaRatio: options.maxMaskedAreaRatio }),
          ...(options.now === undefined ? {} : { now: options.now }),
        });
        emitEvent(options.onEvent, completeEvent(operation, performance.now() - started));
        return { baseline, baselineDir };
      } catch (error) {
        emitEvent(options.onEvent, errorEvent(operation, error));
        throw error;
      }
    },

    readBaseline(baselineDir?: string) {
      return readBaselineCore(baselineDirectory(baselineDir));
    },

    history(baselineDir?: string) {
      return readReviewLogCore(baselineDirectory(baselineDir));
    },

    async compare(
      runDir: string,
      options: SdkDriftCompareOptions = {},
    ): Promise<SdkDriftCompareResult> {
      assertOptionsObject(options, 'drift.compare options');
      if (typeof runDir !== 'string' || runDir.trim() === '') {
        throw new SdkValidationError('config', 'compare requires a candidate run directory path.');
      }
      const baselineDir = baselineDirectory(options.baselineDir);
      const operation: SdkOperation = 'drift.baseline.compare';
      const started = performance.now();
      emitEvent(options.onEvent, startEvent(operation));
      try {
        const run = resolve(runDir);
        const comparison = await compareRunToBaselineCore(
          run,
          baselineDir,
          comparisonOptions(options),
        );
        let reportPath: string | null = null;
        if (options.reportDir !== undefined) {
          const report: WriteDriftReportResult = await writeDriftReport(comparison, {
            outDir: resolve(options.reportDir),
            baselineDir,
            runDir: run,
            ...(options.generateOverlay === undefined
              ? {}
              : { generateOverlay: options.generateOverlay }),
          });
          reportPath = report.reportPath;
        }
        emitEvent(options.onEvent, completeEvent(operation, performance.now() - started));
        return { comparison, baselineDir, reportPath };
      } catch (error) {
        emitEvent(options.onEvent, errorEvent(operation, error));
        throw error;
      }
    },

    async accept(runDir: string, options: SdkDriftAcceptOptions) {
      assertOptionsObject(options, 'accept options with reviewer');
      if (options.confirmReplace !== true) {
        throw new SdkConfirmationError(
          'Accepting a baseline replaces the reviewed baseline. Review the comparison and pass confirmReplace: true.',
        );
      }
      if (typeof runDir !== 'string' || runDir.trim() === '') {
        throw new SdkValidationError('config', 'accept requires a candidate run directory path.');
      }
      const reviewer = typeof options.reviewer === 'string' ? options.reviewer.trim() : '';
      if (reviewer === '') {
        throw new SdkValidationError(
          'config',
          'Accepting a baseline requires a non-empty reviewer name.',
        );
      }
      const baselineDir = baselineDirectory(options.baselineDir);
      const operation: SdkOperation = 'drift.baseline.accept';
      const started = performance.now();
      emitEvent(options.onEvent, startEvent(operation));
      try {
        const accepted = await acceptBaselineCore(baselineDir, resolve(runDir), {
          reviewer,
          ...(options.note === undefined ? {} : { note: options.note }),
          ...(options.allowEnvironmentMismatch === undefined
            ? {}
            : { allowEnvironmentMismatch: options.allowEnvironmentMismatch }),
          ...comparisonOptions(options),
        });
        emitEvent(options.onEvent, completeEvent(operation, performance.now() - started));
        return accepted;
      } catch (error) {
        emitEvent(options.onEvent, errorEvent(operation, error));
        throw error;
      }
    },

    async rollback(options: SdkDriftRollbackOptions) {
      assertOptionsObject(options, 'rollback options');
      if (options.confirmRollback !== true) {
        throw new SdkConfirmationError(
          'Rolling back replaces the current baseline with the previous backup. Pass confirmRollback: true.',
        );
      }
      const baselineDir = baselineDirectory(options.baselineDir);
      const operation: SdkOperation = 'drift.baseline.rollback';
      const started = performance.now();
      emitEvent(options.onEvent, startEvent(operation));
      try {
        const result = await rollbackBaselineCore(baselineDir, {
          ...(options.reviewer === undefined ? {} : { reviewer: options.reviewer }),
          ...(options.note === undefined ? {} : { note: options.note }),
          ...(options.now === undefined ? {} : { now: options.now }),
        });
        emitEvent(options.onEvent, completeEvent(operation, performance.now() - started));
        return result;
      } catch (error) {
        emitEvent(options.onEvent, errorEvent(operation, error));
        throw error;
      }
    },

    previewRepair(projectInput: unknown, options: SdkRepairProposalOptions) {
      assertOptionsObject(options, 'previewRepair options');
      const document =
        typeof projectInput === 'string' ? readProjectDocumentFile(projectInput) : projectInput;
      return buildRepairProposalCore(document, {
        stepId: options.stepId,
        ...(options.target === undefined ? {} : { target: options.target }),
        ...(options.url === undefined ? {} : { url: options.url }),
        ...(options.reason === undefined ? {} : { reason: options.reason }),
        ...(options.observedFailure === undefined
          ? {}
          : { observedFailure: options.observedFailure }),
        ...(options.now === undefined ? {} : { now: options.now }),
      });
    },

    applyRepair(projectPath: string, options: SdkRepairApplyOptions) {
      assertOptionsObject(options, 'applyRepair options');
      if (options.confirmWrite !== true) {
        throw new SdkConfirmationError(
          'Applying a repair writes a project file. Review the proposal and pass confirmWrite: true.',
        );
      }
      if (typeof projectPath !== 'string' || projectPath.trim() === '') {
        throw new SdkValidationError('config', 'applyRepair requires a project file path.');
      }
      if (typeof options.outPath !== 'string' || options.outPath.trim() === '') {
        throw new SdkValidationError('config', 'applyRepair requires an explicit outPath.');
      }
      const resolvedProject = resolve(projectPath);
      const operation: SdkOperation = 'drift.repair.apply';
      const started = performance.now();
      emitEvent(options.onEvent, startEvent(operation));
      try {
        const proposal = buildRepairProposalCore(readRepairProjectCore(resolvedProject), {
          stepId: options.stepId,
          ...(options.target === undefined ? {} : { target: options.target }),
          ...(options.url === undefined ? {} : { url: options.url }),
          ...(options.reason === undefined ? {} : { reason: options.reason }),
          ...(options.observedFailure === undefined
            ? {}
            : { observedFailure: options.observedFailure }),
          ...(options.now === undefined ? {} : { now: options.now }),
        });
        const applied = applyRepairProposalCore(resolvedProject, proposal, {
          outPath: resolve(options.outPath),
          ...(options.reviewer === undefined ? {} : { reviewer: options.reviewer }),
          ...(options.now === undefined ? {} : { now: options.now }),
        });
        emitEvent(options.onEvent, completeEvent(operation, performance.now() - started));
        return applied;
      } catch (error) {
        emitEvent(options.onEvent, errorEvent(operation, error));
        throw error;
      }
    },

    planRegeneration(options: SdkRegenerationPlanOptions): RegenerationPlan {
      assertOptionsObject(options, 'planRegeneration options');
      if (typeof options.sourceRunDir !== 'string' || options.sourceRunDir.trim() === '') {
        throw new SdkValidationError('config', 'planRegeneration requires a sourceRunDir.');
      }
      if (options.project !== undefined && options.projectPath !== undefined) {
        throw new SdkValidationError(
          'invalid-request',
          'Provide either project or projectPath, not both.',
        );
      }
      let projectDocument: unknown;
      if (options.projectPath !== undefined) {
        projectDocument = readProjectDocumentFile(options.projectPath);
      } else if (options.project !== undefined) {
        projectDocument = options.project;
      } else {
        throw new SdkError(
          'invalid-request',
          'A project object or projectPath is required for regeneration planning.',
        );
      }
      const source = readRun(resolve(options.sourceRunDir));
      return planSelectiveRegenerationCore(projectDocument, {
        ...(options.affectedStepIds === undefined
          ? {}
          : { affectedStepIds: options.affectedStepIds }),
        ...(options.sessionState === undefined ? {} : { sessionState: options.sessionState }),
        sourceProject: source.project,
        sourceTimeline: source.timeline,
        sourceRunId: source.runId,
      });
    },

    async regenerate(options: SdkRegenerateOptions): Promise<RegenerateSelectivelyResult> {
      assertOptionsObject(options, 'regenerate options');
      const signal = assertSignal(options.signal, 'regenerate signal');
      throwIfAborted(signal, 'Regeneration');
      if (options.replace === true && options.confirmReplace !== true) {
        throw new SdkConfirmationError(
          'Replacing an existing output directory during regeneration needs explicit confirmation. Pass confirmReplace: true with replace: true.',
        );
      }
      if (typeof options.sourceRunDir !== 'string' || options.sourceRunDir.trim() === '') {
        throw new SdkValidationError('config', 'regenerate requires a sourceRunDir.');
      }
      if (typeof options.outDir !== 'string' || options.outDir.trim() === '') {
        throw new SdkValidationError('config', 'regenerate requires an outDir.');
      }
      if (options.project !== undefined && options.projectPath !== undefined) {
        throw new SdkValidationError(
          'invalid-request',
          'Provide either project or projectPath, not both.',
        );
      }
      const operation: SdkOperation = 'drift.regenerate';
      const started = performance.now();
      emitEvent(options.onEvent, startEvent(operation));
      try {
        const result = await regenerateSelectivelyCore({
          sourceRunDir: resolve(options.sourceRunDir),
          outDir: resolve(options.outDir),
          ...(options.project === undefined ? {} : { project: options.project }),
          ...(options.projectPath === undefined
            ? {}
            : { projectPath: resolve(options.projectPath) }),
          ...(options.affectedStepIds === undefined
            ? {}
            : { affectedStepIds: options.affectedStepIds }),
          ...(options.sessionState === undefined ? {} : { sessionState: options.sessionState }),
          ...(options.appRevision === undefined ? {} : { appRevision: options.appRevision }),
          ...(options.replace === undefined ? {} : { replace: options.replace }),
          ...(options.planOnly === undefined ? {} : { planOnly: options.planOnly }),
          ...(signal === undefined ? {} : { signal }),
          onProgress: (message, fraction) =>
            emitEvent(options.onEvent, progressEvent(operation, message, { fraction })),
        });
        emitEvent(options.onEvent, completeEvent(operation, performance.now() - started));
        return result;
      } catch (error) {
        const failure = asCancellation(error, signal);
        emitEvent(options.onEvent, errorEvent(operation, failure));
        throw failure;
      }
    },
  };
}

export function createJourney(options: JourneyOptions = {}): Journey {
  const validated = assertOptionsObject(options, 'createJourney options');
  for (const key of Object.keys(validated)) {
    if (key !== 'runsDir' && key !== 'baselineDir') {
      throw new SdkValidationError('invalid-options', `Unknown createJourney option "${key}".`, {
        details: { option: key },
      });
    }
  }
  for (const [label, value] of [
    ['runsDir', validated.runsDir],
    ['baselineDir', validated.baselineDir],
  ] as const) {
    if (value !== undefined && (typeof value !== 'string' || value.trim() === '')) {
      throw new SdkValidationError(
        'invalid-options',
        `${label} must be a non-empty string when provided.`,
        { details: { option: label } },
      );
    }
  }
  const runsDir = validated.runsDir;
  const baselineDir = validated.baselineDir;
  const drift = createDriftApi(baselineDir);
  const batch = createBatchApi();

  return {
    apiVersion: SDK_API_VERSION,

    capabilities(): SdkCapabilities {
      const chromium = checkChromium();
      return {
        apiVersion: SDK_API_VERSION,
        coreVersion: CORE_VERSION,
        protocol: {
          browserSchemaVersion: SCHEMA_VERSION,
          desktopSchemaVersion: DESKTOP_PROJECT_VERSION,
          actionNames: [...ACTION_NAMES],
        },
        runtime: {
          node: process.version,
          nodeSupported: supportsNodeVersion(process.versions.node),
          minimumNodeVersion: MINIMUM_NODE_VERSION,
          supportedNodeRange: SUPPORTED_NODE_RANGE,
          platform: process.platform,
          arch: process.arch,
        },
        operations: {
          planning: {
            modes: ['automatic', 'manual'] as const,
            modelFree: true,
            aiProviders: false,
          },
          validation: true,
          recording: {
            browserCapture: true,
            presets: Object.keys(PRESENTATION_PRESETS) as PresentationPreset[],
            maxBatchConcurrency: MAX_BATCH_CONCURRENCY,
          },
          export: {
            formats: [...VIDEO_FORMATS],
            themes: Object.keys(THEMES) as ThemeName[],
          },
          failureDiagnostics: true,
          drift: {
            baseline: true,
            reviewHistory: true,
            compare: true,
            repairPreview: true,
            repairApply: true,
            regenerationPlan: true,
            selectiveRegeneration: true,
          },
          batch: { record: true, watch: true },
        },
        safety: {
          browserRunsAcceptSchemaV1Only: true,
          approvedOriginContainment: true,
          consequentialActionsBlockedByDefault: true,
          noSideEffectsGuard: 'opt-in',
          sessionState: 'local-secret-never-stored-in-project',
          rawBrowserControl: false,
          shellAccess: false,
          credentialsHandling: false,
          modelProviders: false,
        },
        environment: {
          chromium: {
            available: chromium.ok,
            hint: chromium.hint,
          },
        },
      };
    },

    validateProject,

    validateProjectFile(path: string, validateOptions: SdkValidateProjectOptions = {}) {
      return validateProject(readProjectDocumentFile(path), validateOptions);
    },

    async plan(request: SdkPlanRequest): Promise<SdkPlanResult> {
      assertOptionsObject(request, 'plan request');
      if (isRecord(request)) {
        const providerOption = ['ai', 'provider', 'providers', 'model', 'apiKey', 'baseUrl'].find(
          (key) => request[key] !== undefined,
        );
        if (providerOption !== undefined) {
          throw new SdkValidationError(
            'unsupported-option',
            `Option "${providerOption}" is not exposed by the SDK. Use the CLI with explicit provider configuration.`,
            { details: { option: providerOption } },
          );
        }
      }
      const signal = assertSignal(request.signal, 'plan signal');
      const operation: SdkOperation = 'plan';
      const started = performance.now();
      throwIfAborted(signal, 'plan');
      emitEvent(request.onEvent, startEvent(operation));
      try {
        const url = parseHttpUrl(request.url);
        const mode = request.mode ?? 'automatic';
        if (mode !== 'automatic' && mode !== 'manual') {
          throw new SdkValidationError(
            'invalid-option',
            'plan mode must be "automatic" or "manual".',
          );
        }
        if (
          request.maxSteps !== undefined &&
          (!Number.isInteger(request.maxSteps) || request.maxSteps < 1 || request.maxSteps > 100)
        ) {
          throw new SdkValidationError(
            'invalid-option',
            'maxSteps must be an integer between 1 and 100.',
          );
        }
        if (
          request.goal !== undefined &&
          (typeof request.goal !== 'string' || request.goal.length > 500)
        ) {
          throw new SdkValidationError(
            'invalid-option',
            'goal must be a string of at most 500 characters.',
          );
        }
        emitEvent(
          request.onEvent,
          progressEvent(
            operation,
            mode === 'manual' ? 'Validating manual steps' : 'Planning demonstration',
          ),
        );
        const result = await planCore({
          url,
          mode,
          ...(request.goal === undefined || request.goal.trim() === ''
            ? {}
            : { goal: request.goal }),
          ...(request.manualSteps === undefined ? {} : { manualSteps: request.manualSteps }),
          ...(request.discovery === undefined ? {} : { discovery: request.discovery }),
          ...(request.exclude === undefined ? {} : { exclude: request.exclude }),
          ...(request.maxSteps === undefined ? {} : { maxSteps: request.maxSteps }),
          ...(request.targetDurationMs === undefined
            ? {}
            : { targetDurationMs: request.targetDurationMs }),
          ...(request.explorerTimeoutMs === undefined
            ? {}
            : { explorerTimeoutMs: request.explorerTimeoutMs }),
          ...(request.explorerMaxPages === undefined
            ? {}
            : { explorerMaxPages: request.explorerMaxPages }),
          ...(request.explorerMaxDepth === undefined
            ? {}
            : { explorerMaxDepth: request.explorerMaxDepth }),
          ...(request.noSideEffects === undefined ? {} : { noSideEffects: request.noSideEffects }),
          ...(request.allowRequests === undefined ? {} : { allowRequests: request.allowRequests }),
          ...(request.storageState === undefined ? {} : { storageState: request.storageState }),
          ...(signal === undefined ? {} : { signal }),
        });
        emitEvent(request.onEvent, completeEvent(operation, performance.now() - started));
        return { result, modelFree: true };
      } catch (error) {
        const failure = asCancellation(error, signal);
        emitEvent(request.onEvent, errorEvent(operation, failure));
        throw failure;
      }
    },

    async record(
      projectInput: JourneyProject | string,
      recordOptions: SdkRecordOptions = {},
    ): Promise<RecordResult> {
      assertOptionsObject(recordOptions, 'record options');
      const signal = assertSignal(recordOptions.signal, 'record signal');
      const operation: SdkOperation = 'record';
      throwIfAborted(signal, 'record');
      const started = performance.now();
      emitEvent(recordOptions.onEvent, startEvent(operation));
      try {
        const document =
          typeof projectInput === 'string' ? readProjectDocumentFile(projectInput) : projectInput;
        const project = applyPresentationPreset(
          parseProjectDocument(document),
          recordOptions.preset,
        );
        const outputDir = requireDirectory(
          runsDir,
          recordOptions.outputDir,
          'record outputDir',
          'runsDir',
        );
        const coreOptions: RecordOptions = {
          outputDir,
          ...(recordOptions.headed === undefined ? {} : { headed: recordOptions.headed }),
          ...(recordOptions.theme === undefined ? {} : { theme: recordOptions.theme }),
          ...(recordOptions.pace === undefined ? {} : { pace: recordOptions.pace }),
          ...(recordOptions.viewport === undefined ? {} : { viewport: recordOptions.viewport }),
          ...(recordOptions.deviceScaleFactor === undefined
            ? {}
            : { deviceScaleFactor: recordOptions.deviceScaleFactor }),
          ...(recordOptions.allowConsequentialActions === undefined
            ? {}
            : { allowConsequentialActions: recordOptions.allowConsequentialActions }),
          ...(recordOptions.noSideEffects === undefined
            ? {}
            : { noSideEffects: recordOptions.noSideEffects }),
          ...(recordOptions.allowRequests === undefined
            ? {}
            : { allowRequests: recordOptions.allowRequests }),
          ...(recordOptions.storageState === undefined
            ? {}
            : { storageState: recordOptions.storageState }),
          ...(recordOptions.skipExport === undefined
            ? {}
            : { skipExport: recordOptions.skipExport }),
          ...(recordOptions.appRevision === undefined
            ? {}
            : { appRevision: recordOptions.appRevision }),
          ...(recordOptions.fixtureSeed === undefined
            ? {}
            : { fixtureSeed: recordOptions.fixtureSeed }),
          ...(signal === undefined ? {} : { signal }),
          onProgress: (message, fraction) =>
            emitEvent(recordOptions.onEvent, progressEvent(operation, message, { fraction })),
        };
        const result = await recordProject(project, coreOptions);
        emitEvent(recordOptions.onEvent, completeEvent(operation, performance.now() - started));
        return result;
      } catch (error) {
        const failure = asCancellation(error, signal);
        emitEvent(recordOptions.onEvent, errorEvent(operation, failure));
        throw failure;
      }
    },

    async exportRun(
      runDirInput: string,
      exportOptions: SdkExportOptions = {},
    ): Promise<SdkExportResult> {
      assertOptionsObject(exportOptions, 'exportRun options');
      const signal = assertSignal(exportOptions.signal, 'exportRun signal');
      const operation: SdkOperation = 'export';
      throwIfAborted(signal, 'exportRun');
      if (typeof runDirInput !== 'string' || runDirInput.trim() === '') {
        throw new SdkValidationError('config', 'exportRun requires a run directory path.');
      }
      if (
        exportOptions.format !== undefined &&
        !(VIDEO_FORMATS as readonly string[]).includes(exportOptions.format)
      ) {
        throw new SdkValidationError(
          'invalid-option',
          'Unsupported export format. Use mp4, webm or gif.',
        );
      }
      const started = performance.now();
      emitEvent(exportOptions.onEvent, startEvent(operation));
      try {
        let cacheHit: boolean | null = null;
        let timings: ExportTimings | undefined;
        const outputPath = await exportRunCore(resolve(runDirInput), {
          ...(exportOptions.outputPath === undefined
            ? {}
            : { outputPath: resolve(exportOptions.outputPath) }),
          ...(exportOptions.format === undefined ? {} : { format: exportOptions.format }),
          ...(exportOptions.quality === undefined ? {} : { quality: exportOptions.quality }),
          ...(exportOptions.gifPalette === undefined
            ? {}
            : { gifPalette: exportOptions.gifPalette }),
          ...(exportOptions.theme === undefined ? {} : { theme: exportOptions.theme }),
          ...(exportOptions.fps === undefined ? {} : { fps: exportOptions.fps }),
          ...(exportOptions.stage === undefined ? {} : { stage: exportOptions.stage }),
          ...(exportOptions.pace === undefined ? {} : { pace: exportOptions.pace }),
          ...(exportOptions.motion === undefined ? {} : { motion: exportOptions.motion }),
          ...(exportOptions.cache === undefined ? {} : { cache: exportOptions.cache }),
          ...(signal === undefined ? {} : { signal }),
          onProgress: (fraction) =>
            emitEvent(
              exportOptions.onEvent,
              progressEvent(operation, 'Exporting video', { fraction }),
            ),
          onCache: (hit) => {
            cacheHit = hit;
            try {
              exportOptions.onCache?.(hit);
            } catch {
              // A progress listener must never change the export outcome.
            }
          },
          onTimings: (value) => {
            timings = value;
            try {
              exportOptions.onTimings?.(value);
            } catch {
              // A progress listener must never change the export outcome.
            }
          },
        });
        const format: VideoFormat =
          videoFormatFromPath(outputPath) ?? exportOptions.format ?? 'mp4';
        emitEvent(exportOptions.onEvent, completeEvent(operation, performance.now() - started));
        return {
          outputPath,
          format,
          cacheHit,
          ...(timings === undefined ? {} : { timings }),
        };
      } catch (error) {
        const failure = asCancellation(error, signal);
        emitEvent(exportOptions.onEvent, errorEvent(operation, failure));
        throw failure;
      }
    },

    listRuns(outputDir: string): RunManifest[] {
      if (typeof outputDir !== 'string' || outputDir.trim() === '') {
        throw new SdkValidationError('config', 'listRuns requires an output directory path.');
      }
      return listRunsCore(resolve(outputDir));
    },

    describeFailure(error: unknown, context: SdkFailureContext): RunFailure {
      if (context === null || typeof context !== 'object') {
        throw new SdkValidationError(
          'invalid-request',
          'describeFailure requires a failure context.',
        );
      }
      const failureContext: RunFailureContext = {
        stage: context.stage,
        ...(context.step === undefined ? {} : { step: context.step }),
        ...(context.dispatchUncertain === undefined
          ? {}
          : { dispatchUncertain: context.dispatchUncertain }),
        ...(context.cancelled === undefined ? {} : { cancelled: context.cancelled }),
        ...(context.priorInteractions === undefined
          ? {}
          : { priorInteractions: context.priorInteractions }),
      };
      return describeRunFailure(error, failureContext);
    },

    planRecovery(failure: RunFailure): RecoveryPlan {
      const parsed = runFailureSchema.safeParse(failure);
      if (!parsed.success) {
        throw new SdkError(
          'invalid-request',
          'planRecovery requires a valid structured RunFailure.',
        );
      }
      return planRunRecovery(parsed.data);
    },

    batch,

    watch,

    drift,
  };
}
