/**
 * Watch mode for `journey batch`.
 *
 * The batch config and every referenced project file are watched. Changes are
 * debounced, a batch never overlaps itself, and at most one rerun is queued
 * with the latest changed paths. A config change reloads the config and
 * updates the watched file set; report files and output directories are
 * ignored so recording output never triggers another run.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, resolve, sep } from 'node:path';
import {
  createWatchScheduler,
  loadBatchConfig,
  MAX_BATCH_CONCURRENCY,
  parseWatchDebounceMs,
  recordProject,
  redactDiagnosticText,
  runBatch,
  type BatchReport,
  type LoadedBatchConfig,
  type RecordOptions,
  type RecordResult,
  type WatchSchedulerHandle,
} from '@journey/core';
import { parseProject, type JourneyProject } from '@journey/protocol';
import type { Command } from 'commander';
import { CliUsageError, type CliRuntime } from './ci.js';

export interface BatchWatchCliOptions {
  /** Commander maps `--watch` to true and its absence to undefined. */
  watch?: boolean | undefined;
  /** Bounded debounce in milliseconds (50-10000, default 300). */
  debounce?: string | undefined;
  report?: string | undefined;
  export?: boolean | undefined;
  plan?: boolean | undefined;
}

export interface BatchWatchRunSummary {
  runNumber: number;
  changedPaths: string[];
  startedAt: string;
  elapsedMs: number;
  total: number;
  completed: number;
  failed: number;
  skipped: number;
  reportPath: string | null;
}

export interface BatchWatchSummary {
  watch: true;
  stopped: true;
  debounceMs: number;
  configPath: string;
  reportPath: string | null;
  runs: BatchWatchRunSummary[];
  lastReport: BatchReport | null;
}

export interface BatchWatchDependencies {
  /** Test seam: replace browser recording with a deterministic fake. */
  recordProject?:
    ((project: JourneyProject, options: RecordOptions) => Promise<RecordResult>) | undefined;
  /** Test seam: stop watch mode with an AbortSignal instead of a process signal. */
  signal?: AbortSignal | undefined;
}

/** Add the watch options to the existing `batch` command. */
export function addBatchWatchOptions(command: Command): Command {
  return command
    .option('--watch', 'watch the config and projects, and re-record after debounced changes')
    .option('--debounce <ms>', 'watch debounce in milliseconds, 50-10000 (default 300)');
}

function formatProjectError(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'issues' in error) {
    const issues = (error as { issues: Array<{ path: Array<string | number>; message: string }> })
      .issues;
    if (Array.isArray(issues)) {
      return issues
        .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
        .join('; ');
    }
  }
  return error instanceof Error ? error.message : String(error);
}

function readProjectFile(file: string): JourneyProject {
  const path = resolve(file);
  if (!existsSync(path)) throw new Error(`Project file not found: ${path}`);
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8')) as unknown;
  } catch (error) {
    throw new Error(`Invalid project ${path}: ${formatProjectError(error)}`, { cause: error });
  }
  try {
    return parseProject(raw);
  } catch (error) {
    throw new Error(`Invalid project ${path}: ${formatProjectError(error)}`, { cause: error });
  }
}

function batchWatchTargets(loaded: LoadedBatchConfig): string[] {
  const paths = new Set<string>([resolve(loaded.configPath)]);
  for (const item of loaded.items) paths.add(resolve(item.projectPath));
  return [...paths];
}

/**
 * Ignore recording outputs and the report file, unless ignoring a directory
 * would also hide a watched input (for example `out: "."` beside the config).
 */
function batchWatchIgnoredPaths(loaded: LoadedBatchConfig, reportPath: string | null): string[] {
  const targets = batchWatchTargets(loaded);
  const candidates = [
    ...loaded.items.map((item) => resolve(item.outputDir)),
    ...(reportPath === null ? [] : [resolve(reportPath)]),
  ];
  return candidates.filter((candidate) => {
    const prefix = candidate.endsWith(sep) ? candidate : `${candidate}${sep}`;
    return !targets.some((target) => target === candidate || target.startsWith(prefix));
  });
}

function messageOf(error: unknown): string {
  return redactDiagnosticText(error instanceof Error ? error.message : String(error));
}

/**
 * Run the initial batch and keep re-recording on debounced changes until
 * SIGINT/SIGTERM (or the optional test AbortSignal). Reports the final watch
 * summary once, so `--ci` still writes exactly one JSON document.
 */
export async function runBatchWatchMode(
  runtime: CliRuntime,
  initialLoaded: LoadedBatchConfig,
  options: BatchWatchCliOptions,
  concurrency: number,
  dependencies: BatchWatchDependencies = {},
): Promise<BatchWatchSummary> {
  if (options.plan === true) {
    throw new CliUsageError('--watch cannot be combined with --plan.');
  }
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > MAX_BATCH_CONCURRENCY) {
    throw new CliUsageError(
      `Batch concurrency must be an integer between 1 and ${MAX_BATCH_CONCURRENCY}, got "${String(concurrency)}".`,
    );
  }
  let debounceMs: number;
  try {
    debounceMs = parseWatchDebounceMs(options.debounce);
  } catch (error) {
    throw new CliUsageError(messageOf(error));
  }

  const record = dependencies.recordProject ?? recordProject;
  const externalSignal = dependencies.signal;
  const reportPath = options.report === undefined ? null : resolve(options.report);
  const controller = new AbortController();
  const stop = (): void => controller.abort();
  const signals = ['SIGINT', 'SIGTERM'] as const;
  for (const signal of signals) process.once(signal, stop);
  const onExternalAbort = (): void => controller.abort();
  if (externalSignal !== undefined) {
    if (externalSignal.aborted) controller.abort();
    else externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }

  let currentLoaded = initialLoaded;
  const runs: BatchWatchRunSummary[] = [];
  // Hold the last report in an object so TypeScript does not narrow the
  // initial null past the scheduler callbacks that assign it.
  const state: { lastReport: BatchReport | null } = { lastReport: null };
  let scheduler!: WatchSchedulerHandle;

  try {
    scheduler = createWatchScheduler({
      targets: batchWatchTargets(currentLoaded),
      debounceMs,
      ignoredPaths: batchWatchIgnoredPaths(currentLoaded, reportPath),
      signal: controller.signal,
      run: async ({ runNumber, changedPaths, signal }) => {
        const startedAt = new Date().toISOString();
        const startedMs = performance.now();

        if (runNumber > 1 && changedPaths.includes(resolve(currentLoaded.configPath))) {
          try {
            currentLoaded = loadBatchConfig(initialLoaded.configPath);
          } catch (error) {
            runtime.info(
              `Batch watch: reloading ${initialLoaded.configPath} failed: ${messageOf(error)}. Watching for a fix.`,
            );
            return;
          }
          scheduler.updateTargets(batchWatchTargets(currentLoaded));
          scheduler.updateIgnoredPaths(batchWatchIgnoredPaths(currentLoaded, reportPath));
          runtime.info(
            `Batch watch: reloaded config with ${currentLoaded.items.length} project(s), concurrency ${concurrency}.`,
          );
        }

        const changedNote =
          changedPaths.length === 0
            ? ''
            : ` (changed: ${changedPaths.map((path) => basename(path)).join(', ')})`;
        runtime.info(
          `\nBatch watch run ${runNumber}: recording ${currentLoaded.items.length} project(s) with concurrency ${concurrency}${changedNote}.`,
        );

        const report = await runBatch(
          currentLoaded.items,
          (item, context) => {
            const project = readProjectFile(item.projectPath);
            return record(project, {
              outputDir: item.outputDir,
              skipExport: options.export === false,
              signal: context.signal,
              onProgress: (message) => runtime.info(`[${item.id}] ${message}`),
            });
          },
          {
            concurrency,
            signal,
            onEvent: (event) => {
              if (event.type === 'complete') {
                runtime.info(`Completed ${event.id} in ${(event.elapsedMs / 1_000).toFixed(1)} s`);
              } else if (event.type === 'fail') {
                runtime.info(`Failed ${event.id}: ${event.error}`);
              } else if (event.type === 'skip') {
                runtime.info(`Skipped ${event.id}: ${event.error}`);
              }
            },
          },
        );

        let writtenReportPath: string | null = null;
        if (reportPath !== null) {
          try {
            mkdirSync(dirname(reportPath), { recursive: true });
            writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
            writtenReportPath = reportPath;
            runtime.info(`Wrote batch report to ${reportPath}`);
          } catch (error) {
            runtime.info(`Failed to write batch report ${reportPath}: ${messageOf(error)}`);
          }
        }

        const summary: BatchWatchRunSummary = {
          runNumber,
          changedPaths: [...changedPaths],
          startedAt,
          elapsedMs: Math.round(performance.now() - startedMs),
          total: report.total,
          completed: report.completed,
          failed: report.failed,
          skipped: report.skipped,
          reportPath: writtenReportPath,
        };
        runs.push(summary);
        state.lastReport = report;
        runtime.info(
          `Batch complete (run ${runNumber}): ${report.completed} completed, ${report.failed} failed, ${report.skipped} skipped in ${(report.elapsedMs / 1_000).toFixed(1)} s.`,
        );
      },
      onError: (error, context) => {
        runtime.info(`Batch watch run ${context.runNumber} failed: ${messageOf(error)}`);
      },
    });

    await new Promise<void>((resolveStop) => {
      if (controller.signal.aborted) {
        resolveStop();
        return;
      }
      controller.signal.addEventListener('abort', () => resolveStop(), { once: true });
    });
    await scheduler.close();
  } finally {
    for (const signal of signals) process.off(signal, stop);
    externalSignal?.removeEventListener('abort', onExternalAbort);
  }

  const summary: BatchWatchSummary = {
    watch: true,
    stopped: true,
    debounceMs,
    configPath: initialLoaded.configPath,
    reportPath,
    runs,
    lastReport: state.lastReport,
  };
  runtime.info(`\nBatch watch stopped after ${runs.length} run(s).`);
  if (state.lastReport !== null && (state.lastReport.failed > 0 || state.lastReport.skipped > 0)) {
    runtime.report('batch', {
      ok: false,
      error: new Error(
        `Batch finished with ${state.lastReport.failed} failed and ${state.lastReport.skipped} skipped project(s).`,
      ),
      result: summary,
    });
  } else {
    runtime.report('batch', { ok: true, result: summary });
  }
  return summary;
}
