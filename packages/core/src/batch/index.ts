/**
 * Batch recording scheduler: bounded concurrency over independent projects.
 *
 * The scheduler owns ordering, concurrency, cancellation and the report
 * format; the worker owns project parsing, browser recording and export.
 * Results stay in input order regardless of completion order, so reports are
 * deterministic and diffable.
 */

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { z } from 'zod';
import { redactDiagnosticText } from '../replay/failure.js';

export * from './watch.js';
export * from './watch-drift.js';

/** Upper bound for parallel recordings to protect local memory and browsers. */
export const MAX_BATCH_CONCURRENCY = 16;

function validItemId(value: string): boolean {
  if (value.length < 1 || value.length > 64) return false;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    const alpha = (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
    const digit = code >= 48 && code <= 57;
    if (index === 0) {
      if (!alpha && !digit) return false;
    } else if (!alpha && !digit && code !== 45 && code !== 95) {
      return false;
    }
  }
  return true;
}

const itemIdSchema = z
  .string()
  .refine(validItemId, 'Ids use letters, digits, "-" and "_" and start with a letter or digit');

const batchItemSchema = z.object({
  id: itemIdSchema.optional(),
  /** Project file path, relative to the batch config or absolute. */
  project: z.string().min(1).max(1_024),
  /** Runs directory for this item, relative to the batch config or absolute. */
  out: z.string().min(1).max(1_024).optional(),
  /** Existing reviewed drift baseline directory for drift-aware watch cycles. */
  baseline: z.string().min(1).max(1_024).optional(),
  /** Explicit source run directory for selective regeneration. */
  sourceRun: z.string().min(1).max(1_024).optional(),
});

export const batchConfigSchema = z
  .object({
    schemaVersion: z.literal(1),
    /** Default parallel recordings; CLI --concurrency overrides it. */
    concurrency: z.number().int().min(1).max(MAX_BATCH_CONCURRENCY).optional(),
    /** Default runs directory, relative to the batch config. */
    out: z.string().min(1).max(1_024).optional(),
    /**
     * Additional application files or directories that trigger a watch rerun
     * when they change, relative to the batch config. Directories are watched
     * non-recursively. Do not point these at recording output directories.
     */
    watchPaths: z.array(z.string().min(1).max(1_024)).max(100).optional(),
    projects: z.array(batchItemSchema).min(1).max(100),
  })
  .superRefine((config, context) => {
    const seen = new Set<string>();
    config.projects.forEach((item, index) => {
      const id = item.id ?? `project-${index + 1}`;
      if (seen.has(id)) {
        context.addIssue({
          code: 'custom',
          path: ['projects', index, 'id'],
          message: `Duplicate batch item id "${id}".`,
        });
      }
      seen.add(id);
    });
  });

export type BatchConfig = z.infer<typeof batchConfigSchema>;
export type BatchConfigItem = z.infer<typeof batchItemSchema>;

/** One resolved batch item with absolute paths and a stable id. */
export interface BatchItem {
  id: string;
  projectPath: string;
  outputDir: string;
  /** Resolved existing drift baseline directory, when configured. */
  baselineDir?: string | undefined;
  /** Resolved explicit regression source run directory, when configured. */
  sourceRunDir?: string | undefined;
}

export interface LoadedBatchConfig {
  configPath: string;
  baseDir: string;
  concurrency: number;
  items: BatchItem[];
  /** Absolute extra files or directories watched by `journey batch --watch`. */
  watchPaths: string[];
}

/** Parse untrusted batch config input. */
export function parseBatchConfig(input: unknown): BatchConfig {
  return batchConfigSchema.parse(input);
}

/**
 * Read and resolve a batch config. Relative paths are resolved against the
 * config file's directory so a config and its projects move together.
 */
export function loadBatchConfig(configPathInput: string): LoadedBatchConfig {
  const configPath = resolve(configPathInput);
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(configPath, 'utf8'));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Batch config "${configPath}" is not valid JSON: ${message}`, { cause: error });
  }
  const parsed = batchConfigSchema.safeParse(raw);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map(
        (issue) => `${issue.path.length > 0 ? issue.path.join('.') : 'config'}: ${issue.message}`,
      )
      .join('; ');
    throw new Error(`Batch config "${configPath}" is invalid: ${details}`);
  }
  const config = parsed.data;
  const baseDir = dirname(configPath);
  const defaultOut = config.out ?? 'artifacts/runs';
  const items = config.projects.map((item, index) => ({
    id: item.id ?? `project-${index + 1}`,
    projectPath: resolve(baseDir, item.project),
    outputDir: resolve(baseDir, item.out ?? defaultOut),
    ...(item.baseline === undefined ? {} : { baselineDir: resolve(baseDir, item.baseline) }),
    ...(item.sourceRun === undefined ? {} : { sourceRunDir: resolve(baseDir, item.sourceRun) }),
  }));
  const watchPaths = (config.watchPaths ?? []).map((watchPath) => resolve(baseDir, watchPath));
  return { configPath, baseDir, concurrency: config.concurrency ?? 1, items, watchPaths };
}

export interface BatchItemResult<T = unknown> {
  index: number;
  id: string;
  projectPath: string;
  outputDir: string;
  status: 'completed' | 'failed' | 'skipped';
  elapsedMs: number;
  value?: T;
  error?: string;
}

export interface BatchReport<T = unknown> {
  schemaVersion: 1;
  createdAt: string;
  finishedAt: string;
  elapsedMs: number;
  concurrency: number;
  total: number;
  completed: number;
  failed: number;
  skipped: number;
  items: BatchItemResult<T>[];
}

export type BatchEvent<T = unknown> =
  | { type: 'start'; index: number; id: string }
  | { type: 'complete'; index: number; id: string; value: T; elapsedMs: number }
  | { type: 'fail'; index: number; id: string; error: string; elapsedMs: number }
  | { type: 'skip'; index: number; id: string; error: string }
  | { type: 'done'; report: BatchReport<T> };

export interface RunBatchOptions<T = unknown> {
  /** Maximum parallel workers; defaults to 1. */
  concurrency?: number;
  signal?: AbortSignal;
  onEvent?: (event: BatchEvent<T>) => void;
}

function errorMessage(error: unknown): string {
  return redactDiagnosticText(error instanceof Error ? error.message : String(error));
}

/**
 * Run a worker over items with bounded concurrency.
 *
 * A failing item does not stop the rest of the batch. When the caller aborts,
 * running workers receive the abort signal and items not yet started are
 * marked skipped; a started worker that rejects after the abort is also
 * recorded as skipped. Results always follow input order.
 */
export async function runBatch<T>(
  items: readonly BatchItem[],
  worker: (item: BatchItem, context: { signal: AbortSignal; index: number }) => Promise<T>,
  options: RunBatchOptions<T> = {},
): Promise<BatchReport<T>> {
  const concurrency = options.concurrency ?? 1;
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > MAX_BATCH_CONCURRENCY) {
    throw new Error(
      `Batch concurrency must be an integer between 1 and ${MAX_BATCH_CONCURRENCY}, got ${String(concurrency)}.`,
    );
  }
  const emit = (event: BatchEvent<T>): void => {
    try {
      options.onEvent?.(event);
    } catch {
      // A progress listener must never change recording outcomes.
    }
  };
  const external = options.signal;
  const controller = new AbortController();
  const forwardAbort = (): void => controller.abort(external?.reason);
  if (external?.aborted) forwardAbort();
  else external?.addEventListener('abort', forwardAbort, { once: true });
  const isCancelled = (): boolean => external?.aborted === true || controller.signal.aborted;

  const startedAt = performance.now();
  const createdAt = new Date().toISOString();
  const results = new Array<BatchItemResult<T>>(items.length);
  let nextIndex = 0;

  const execute = async (index: number): Promise<void> => {
    const item = items[index]!;
    if (isCancelled()) {
      results[index] = {
        index,
        id: item.id,
        projectPath: item.projectPath,
        outputDir: item.outputDir,
        status: 'skipped',
        elapsedMs: 0,
        error: 'Cancelled before start.',
      };
      emit({ type: 'skip', index, id: item.id, error: 'Cancelled before start.' });
      return;
    }
    emit({ type: 'start', index, id: item.id });
    const itemStartedAt = performance.now();
    try {
      const value = await worker(item, { signal: controller.signal, index });
      const elapsedMs = Math.round(performance.now() - itemStartedAt);
      results[index] = {
        index,
        id: item.id,
        projectPath: item.projectPath,
        outputDir: item.outputDir,
        status: 'completed',
        elapsedMs,
        ...(value === undefined ? {} : { value }),
      };
      emit({ type: 'complete', index, id: item.id, value, elapsedMs });
    } catch (error) {
      const elapsedMs = Math.round(performance.now() - itemStartedAt);
      const message = errorMessage(error);
      if (isCancelled()) {
        results[index] = {
          index,
          id: item.id,
          projectPath: item.projectPath,
          outputDir: item.outputDir,
          status: 'skipped',
          elapsedMs,
          error: message,
        };
        emit({ type: 'skip', index, id: item.id, error: message });
      } else {
        results[index] = {
          index,
          id: item.id,
          projectPath: item.projectPath,
          outputDir: item.outputDir,
          status: 'failed',
          elapsedMs,
          error: message,
        };
        emit({ type: 'fail', index, id: item.id, error: message, elapsedMs });
      }
    }
  };

  const workerLoop = async (): Promise<void> => {
    while (true) {
      const index = nextIndex;
      nextIndex += 1;
      if (index >= items.length) return;
      await execute(index);
    }
  };

  const workerCount = Math.min(concurrency, items.length);
  await Promise.all(Array.from({ length: workerCount }, () => workerLoop()));
  external?.removeEventListener('abort', forwardAbort);

  const ordered = results as BatchItemResult<T>[];
  const finishedAt = new Date().toISOString();
  const report: BatchReport<T> = {
    schemaVersion: 1,
    createdAt,
    finishedAt,
    elapsedMs: Math.round(performance.now() - startedAt),
    concurrency,
    total: ordered.length,
    completed: ordered.filter((item) => item.status === 'completed').length,
    failed: ordered.filter((item) => item.status === 'failed').length,
    skipped: ordered.filter((item) => item.status === 'skipped').length,
    items: ordered,
  };
  emit({ type: 'done', report });
  return report;
}
