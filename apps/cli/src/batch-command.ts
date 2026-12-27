/**
 * `journey batch <spec>` - export multiple stored runs from one declarative
 * batch spec. Thin shell over the core batch module: parsing and validation
 * belong to the core, and this file only maps options, progress, cancellation
 * and exit classification onto the CLI runtime.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import {
  BATCH_MAX_CONCURRENCY,
  BatchConflictError,
  BatchFailedError,
  BatchValidationError,
  readBatchSpec,
  runBatch,
  type BatchManifest,
  type BatchProgressEvent,
  type BatchSpec,
} from '@journey/core';
import type { Command } from 'commander';
import { CliUsageError, type CliRuntime } from './ci.js';

interface BatchCommandOptions {
  out?: string | undefined;
  jobs?: string | undefined;
  memoryBudget?: string | undefined;
  resume?: boolean | undefined;
  json?: boolean | undefined;
}

function parseMemoryBudget(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 1_000_000) {
    throw new CliUsageError(
      `--memory-budget must be an integer between 1 and 1000000 MiB, got "${value}".`,
    );
  }
  return parsed;
}

function parseConcurrency(value: string | undefined): number {
  const raw = value ?? '1';
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > BATCH_MAX_CONCURRENCY) {
    throw new CliUsageError(
      `--jobs must be an integer between 1 and ${BATCH_MAX_CONCURRENCY}, got "${raw}".`,
    );
  }
  return parsed;
}

function reportProgress(
  runtime: CliRuntime,
  event: BatchProgressEvent,
  state: { progressOpen: boolean },
): void {
  switch (event.type) {
    case 'job-start':
      if (state.progressOpen) {
        runtime.info('');
        state.progressOpen = false;
      }
      runtime.info(`\n[${event.jobIndex + 1}/${event.jobCount}] ${event.jobId}`);
      break;
    case 'output-start':
      if (state.progressOpen) {
        runtime.info('');
        state.progressOpen = false;
      }
      runtime.info(`  ${event.outputName} (${event.jobId}) ...`);
      break;
    case 'output-progress':
      runtime.progress(`Batch ${event.jobId} ${event.outputName}`, event.overall);
      state.progressOpen = event.overall < 1;
      break;
    case 'output-complete':
      if (state.progressOpen) {
        runtime.info('');
        state.progressOpen = false;
      }
      runtime.info(
        `  ${event.outputName}: ${event.status}${event.resumed ? ' (resumed)' : ''} -> ${event.outputPath}`,
      );
      break;
    case 'job-complete':
    case 'batch-complete':
      break;
  }
}

function printSummary(runtime: CliRuntime, manifest: BatchManifest): void {
  for (const job of manifest.jobs) {
    const marker = job.status === 'completed' ? 'done' : job.status.toUpperCase();
    runtime.info(`${marker.padEnd(9)} ${job.id}${job.error ? ` - ${job.error}` : ''}`);
    for (const output of job.outputs) {
      const state = output.resumed
        ? 'resumed'
        : output.cacheHit === true
          ? 'cached'
          : output.status;
      const size = output.bytes === undefined ? '' : ` ${(output.bytes / 1024).toFixed(0)} KiB`;
      runtime.info(
        `          ${output.name} [${output.format}${output.stage ? ` ${output.stage.width}x${output.stage.height}` : ''}] ${state}${size} -> ${output.outputPath}${output.error ? ` (${output.error})` : ''}`,
      );
    }
  }
  runtime.info(
    `\nBatch ${manifest.status}: ${manifest.completedOutputs} completed, ${manifest.failedOutputs} failed, ${manifest.cancelledOutputs} cancelled of ${manifest.totalOutputs} output(s).`,
  );
  runtime.info(`Manifest: ${manifest.manifestPath}`);
}

export function registerBatchCommand(program: Command, runtime: CliRuntime): void {
  program
    .command('batch <spec>')
    .description('Export stored runs from a declarative batch specification')
    .option('-o, --out <dir>', 'output root directory (overrides the spec outputDir)')
    .option('--jobs <n>', `maximum concurrent jobs (1-${BATCH_MAX_CONCURRENCY})`, '1')
    .option(
      '--memory-budget <MiB>',
      'available memory budget for scheduling (default: host free memory)',
    )
    .option('--resume', 'skip outputs already completed in the existing manifest')
    .option('--json', 'print the manifest as JSON')
    .action(async (spec: string, options: BatchCommandOptions) => {
      // Validate CLI options before reading the spec, like the other commands.
      const concurrency = parseConcurrency(options.jobs);
      const memoryBudgetMiB = parseMemoryBudget(options.memoryBudget);
      const specPath = resolve(spec);
      if (!existsSync(specPath)) {
        throw new CliUsageError(`Batch spec not found: ${specPath}.`);
      }
      let parsed: BatchSpec;
      try {
        parsed = readBatchSpec(specPath);
      } catch (error) {
        if (error instanceof BatchValidationError) throw new CliUsageError(error.message);
        throw error;
      }
      const outputDir = options.out === undefined ? undefined : resolve(options.out);
      const human = !(options.json === true && !runtime.ci);
      const state = { progressOpen: false };
      const controller = new AbortController();
      const abort = (): void => controller.abort();
      const signals = ['SIGINT', 'SIGTERM'] as const;
      for (const signal of signals) process.once(signal, abort);
      let manifest: BatchManifest;
      try {
        manifest = await runBatch(parsed, {
          baseDir: dirname(specPath),
          ...(outputDir === undefined ? {} : { outputDir }),
          concurrency,
          ...(memoryBudgetMiB === undefined ? {} : { memoryBudgetMiB }),
          resume: options.resume === true,
          signal: controller.signal,
          ...(human
            ? {
                onProgress: (event: BatchProgressEvent) => reportProgress(runtime, event, state),
              }
            : {}),
        });
      } catch (error) {
        if (error instanceof BatchValidationError || error instanceof BatchConflictError) {
          throw new CliUsageError(error.message);
        }
        throw error;
      } finally {
        for (const signal of signals) process.off(signal, abort);
      }
      if (options.json === true && !runtime.ci) {
        console.log(JSON.stringify(manifest, null, 2));
      } else if (human) {
        printSummary(runtime, manifest);
      }
      if (manifest.status === 'completed') {
        runtime.report('batch', { ok: true, result: manifest });
      } else {
        runtime.report('batch', {
          ok: false,
          error: new BatchFailedError(manifest),
          result: manifest,
        });
      }
    });
}
