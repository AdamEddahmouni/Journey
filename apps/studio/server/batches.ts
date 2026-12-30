/**
 * Studio batch exporter.
 *
 * A batch re-exports existing Studio runs into a separate folder inside the
 * authorized runs root (`.batch-exports/<batch-id>`), with bounded
 * concurrency. Studio never trusts filesystem paths from the browser or from
 * manifests: jobs name existing runs by id, outputs are derived from validated
 * ids, and every served file is re-checked against real-path containment.
 */
import { randomUUID } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import {
  MAX_BATCH_CONCURRENCY,
  exportRun,
  redactDiagnosticText,
  runBatch,
  type BatchItem,
  type ExportOptions,
} from '@journey/core';
import { z } from 'zod';

export const MAX_BATCH_JOBS = 16;
export const MAX_BATCH_OUTPUTS_PER_JOB = 8;
const BATCH_ROOT_DIR = '.batch-exports';
const SPEC_FILE = 'spec.json';
const MANIFEST_FILE = 'manifest.json';

const RUN_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
const BATCH_ID_PATTERN = /^batch-[a-z0-9-]{4,64}$/;
const OUTPUT_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,31}$/;
/** The only manifest path shape the exporter writes and serves. */
const OUTPUT_PATH_PATTERN =
  /^outputs\/[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}\/[a-z0-9][a-z0-9-]{0,31}\.(mp4|webm|gif)$/;

const BATCH_STATUSES = ['running', 'completed', 'failed', 'cancelled', 'interrupted'] as const;
const OUTPUT_STATUSES = ['pending', 'running', 'completed', 'failed', 'cancelled'] as const;
const FORMATS = ['mp4', 'webm', 'gif'] as const;

export type StudioBatchStatus = (typeof BATCH_STATUSES)[number];
export type StudioBatchOutputStatus = (typeof OUTPUT_STATUSES)[number];
export type StudioBatchFormat = (typeof FORMATS)[number];

export class StudioBatchValidationError extends Error {}
export class StudioBatchNotFoundError extends Error {}
export class StudioBatchConflictError extends Error {}

export interface StudioBatchOutputRequest {
  name?: string | undefined;
  format?: StudioBatchFormat | undefined;
  theme?: 'light' | 'dark' | undefined;
  pace?: 'fast' | 'normal' | 'slow' | undefined;
  fps?: number | undefined;
}

export interface StudioBatchRequest {
  jobs: Array<{ runId: string; outputs?: StudioBatchOutputRequest[] | undefined }>;
  concurrency?: number | undefined;
}

export interface StudioBatchOutputView {
  name: string;
  format: StudioBatchFormat;
  status: StudioBatchOutputStatus;
  outputPath?: string | undefined;
  bytes?: number | undefined;
  error?: string | undefined;
  url?: string | undefined;
}

export interface StudioBatchJobView {
  runId: string;
  outputs: StudioBatchOutputView[];
}

export interface StudioBatchView {
  id: string;
  createdAt: string;
  finishedAt?: string | undefined;
  status: StudioBatchStatus;
  concurrency: number;
  error?: string | undefined;
  jobs: StudioBatchJobView[];
}

interface NormalizedOutput {
  name: string;
  format: StudioBatchFormat;
  theme?: 'light' | 'dark' | undefined;
  pace?: 'fast' | 'normal' | 'slow' | undefined;
  fps?: number | undefined;
}

interface NormalizedJob {
  runId: string;
  outputs: NormalizedOutput[];
}

interface NormalizedSpec {
  schemaVersion: 1;
  id: string;
  createdAt: string;
  concurrency: number;
  jobs: NormalizedJob[];
}

interface BatchOutputRecord {
  name: string;
  format: StudioBatchFormat;
  status: StudioBatchOutputStatus;
  outputPath?: string | undefined;
  bytes?: number | undefined;
  error?: string | undefined;
}

interface BatchJobRecord {
  runId: string;
  outputs: BatchOutputRecord[];
}

interface BatchManifest {
  schemaVersion: 1;
  id: string;
  createdAt: string;
  finishedAt?: string | undefined;
  status: StudioBatchStatus;
  concurrency: number;
  jobs: BatchJobRecord[];
}

interface BatchRecord {
  id: string;
  createdAt: string;
  status: StudioBatchStatus;
  concurrency: number;
  error?: string | undefined;
  spec: NormalizedSpec;
  manifest: BatchManifest;
  controller?: AbortController | undefined;
  running?: Promise<void> | undefined;
}

/** Export one output file. Injectable so containment tests need no encoder. */
export type BatchExporter = (runDir: string, options: ExportOptions) => Promise<string>;

const outputRequestSchema = z
  .object({
    name: z.string().optional(),
    format: z.enum(FORMATS).optional(),
    theme: z.enum(['light', 'dark']).optional(),
    pace: z.enum(['fast', 'normal', 'slow']).optional(),
    fps: z.number().int().min(1).max(60).optional(),
  })
  .strict();

const batchRequestSchema = z
  .object({
    jobs: z
      .array(
        z
          .object({
            runId: z.string(),
            outputs: z.array(outputRequestSchema).min(1).max(MAX_BATCH_OUTPUTS_PER_JOB).optional(),
          })
          .strict(),
      )
      .min(1)
      .max(MAX_BATCH_JOBS),
    concurrency: z.number().int().min(1).max(MAX_BATCH_CONCURRENCY).optional(),
  })
  .strict();

const outputRecordSchema = z.object({
  name: z.string().regex(OUTPUT_NAME_PATTERN),
  format: z.enum(FORMATS),
  status: z.enum(OUTPUT_STATUSES),
  outputPath: z.string().max(512).optional(),
  bytes: z.number().int().min(0).optional(),
  error: z.string().max(2_000).optional(),
});

const jobRecordSchema = z.object({
  runId: z.string().regex(RUN_ID_PATTERN),
  outputs: z.array(outputRecordSchema).min(1).max(MAX_BATCH_OUTPUTS_PER_JOB),
});

const manifestSchema = z.object({
  schemaVersion: z.literal(1),
  id: z.string().regex(BATCH_ID_PATTERN),
  createdAt: z.string(),
  finishedAt: z.string().optional(),
  status: z.enum(BATCH_STATUSES),
  concurrency: z.number().int().min(1).max(MAX_BATCH_CONCURRENCY),
  jobs: z.array(jobRecordSchema).min(1).max(MAX_BATCH_JOBS),
});

const specOutputSchema = z.object({
  name: z.string().regex(OUTPUT_NAME_PATTERN),
  format: z.enum(FORMATS),
  theme: z.enum(['light', 'dark']).optional(),
  pace: z.enum(['fast', 'normal', 'slow']).optional(),
  fps: z.number().int().min(1).max(60).optional(),
});

const specSchema = z.object({
  schemaVersion: z.literal(1),
  id: z.string().regex(BATCH_ID_PATTERN),
  createdAt: z.string(),
  concurrency: z.number().int().min(1).max(MAX_BATCH_CONCURRENCY),
  jobs: z
    .array(
      z.object({
        runId: z.string().regex(RUN_ID_PATTERN),
        outputs: z.array(specOutputSchema).min(1).max(MAX_BATCH_OUTPUTS_PER_JOB),
      }),
    )
    .min(1)
    .max(MAX_BATCH_JOBS),
});

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return undefined;
  }
}

function writeJsonAtomic(path: string, value: unknown): void {
  const temporary = `${path}.tmp-${randomUUID()}`;
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(temporary, path);
}

/** True when a path exists as a real directory, not a symlink or junction. */
function isRealDirectory(path: string): boolean {
  try {
    const stats = lstatSync(path);
    return stats.isDirectory() && !stats.isSymbolicLink();
  } catch {
    return false;
  }
}

/** True when a path exists as a regular file, not a symlink or junction. */
function isRealFile(path: string): boolean {
  try {
    const stats = lstatSync(path);
    return stats.isFile() && !stats.isSymbolicLink() && statSync(path).isFile();
  } catch {
    return false;
  }
}

function errorMessage(error: unknown): string {
  return redactDiagnosticText(error instanceof Error ? error.message : String(error));
}

function expectedRelativePath(
  jobId: string,
  outputName: string,
  format: StudioBatchFormat,
): string {
  return `outputs/${jobId}/${outputName}.${format}`;
}

export interface StudioBatchManagerOptions {
  /** Studio runs root. Batch output lives in `<runsDir>/.batch-exports`. */
  runsDir: string;
  /** Override the exporter (tests inject a fake that writes the file). */
  exporter?: BatchExporter | undefined;
}

export class StudioBatchManager {
  private readonly runsDir: string;
  private readonly batchRoot: string;
  private readonly exporter: BatchExporter;
  private readonly records = new Map<string, BatchRecord>();
  private loaded = false;

  constructor(options: StudioBatchManagerOptions) {
    this.runsDir = resolve(options.runsDir);
    this.batchRoot = join(this.runsDir, BATCH_ROOT_DIR);
    this.exporter = options.exporter ?? exportRun;
  }

  /** Authorized output root for all Studio batches. */
  get outputRoot(): string {
    return this.batchRoot;
  }

  /**
   * Real paths for the runs root and batch root. Returns null unless the
   * batch root is a real directory at exactly `<runsReal>/.batch-exports`,
   * so a symlinked or junctioned root cannot redirect exports elsewhere.
   */
  private rootPaths(): { runsReal: string; batchRootReal: string } | null {
    if (!isRealDirectory(this.runsDir) || !isRealDirectory(this.batchRoot)) return null;
    let runsReal: string;
    let batchRootReal: string;
    try {
      runsReal = realpathSync(this.runsDir);
      batchRootReal = realpathSync(this.batchRoot);
    } catch {
      return null;
    }
    if (relative(runsReal, batchRootReal) !== BATCH_ROOT_DIR) return null;
    return { runsReal, batchRootReal };
  }

  private ensureBatchRoot(): { runsReal: string; batchRootReal: string } {
    mkdirSync(this.runsDir, { recursive: true });
    if (existsSync(this.batchRoot) && !isRealDirectory(this.batchRoot)) {
      throw new StudioBatchValidationError(
        'The batch export folder must be a real folder inside the Studio runs folder.',
      );
    }
    mkdirSync(this.batchRoot, { recursive: true });
    const paths = this.rootPaths();
    if (!paths) {
      throw new StudioBatchValidationError(
        'The batch export folder must be a real folder inside the Studio runs folder.',
      );
    }
    return paths;
  }

  private ensureLoaded(): void {
    if (this.loaded) return;
    this.loaded = true;
    const paths = this.rootPaths();
    if (!paths) return;
    for (const entry of readdirSync(this.batchRoot, { withFileTypes: true })) {
      if (entry.isSymbolicLink() || !entry.isDirectory()) continue;
      if (!BATCH_ID_PATTERN.test(entry.name)) continue;
      const batchDir = join(this.batchRoot, entry.name);
      if (!isRealDirectory(batchDir)) continue;
      let batchDirReal: string;
      try {
        batchDirReal = realpathSync(batchDir);
      } catch {
        continue;
      }
      if (relative(paths.batchRootReal, batchDirReal) !== entry.name) continue;
      const spec = specSchema.safeParse(readJson(join(batchDir, SPEC_FILE)));
      const manifestParsed = manifestSchema.safeParse(readJson(join(batchDir, MANIFEST_FILE)));
      if (!spec.success || !manifestParsed.success) continue;
      const manifest = manifestParsed.data;
      if (manifest.id !== entry.name || spec.data.id !== entry.name) continue;
      if (manifest.jobs.length !== spec.data.jobs.length) continue;
      // The manifest and spec must describe the same jobs and outputs. A
      // tampered manifest that renamed or dropped an output is not loaded.
      const consistent = manifest.jobs.every((job, jobIndex) => {
        const specJob = spec.data.jobs[jobIndex];
        if (
          !specJob ||
          job.runId !== specJob.runId ||
          job.outputs.length !== specJob.outputs.length
        ) {
          return false;
        }
        return job.outputs.every((output, outputIndex) => {
          const specOutput = specJob.outputs[outputIndex];
          return Boolean(
            specOutput && output.name === specOutput.name && output.format === specOutput.format,
          );
        });
      });
      if (!consistent) continue;
      this.records.set(entry.name, {
        id: entry.name,
        createdAt: manifest.createdAt,
        status: manifest.status === 'running' ? 'interrupted' : manifest.status,
        concurrency: manifest.concurrency,
        spec: spec.data as NormalizedSpec,
        manifest: {
          ...manifest,
          status: manifest.status === 'running' ? 'interrupted' : manifest.status,
        },
      });
    }
  }

  private validateRunId(runId: string, paths: { runsReal: string }): string {
    if (!RUN_ID_PATTERN.test(runId)) {
      throw new StudioBatchValidationError('Each batch job must name an existing run id.');
    }
    // Pick the run folder from a real directory listing. The request string is
    // only compared with listed names, never used to build a path.
    const entry = isRealDirectory(this.runsDir)
      ? readdirSync(this.runsDir, { withFileTypes: true }).find(
          (candidate) =>
            candidate.name === runId && candidate.isDirectory() && !candidate.isSymbolicLink(),
        )
      : undefined;
    if (!entry) {
      throw new StudioBatchValidationError(`Run not found: ${runId}.`);
    }
    const candidate = join(this.runsDir, entry.name);
    if (!isRealDirectory(candidate)) {
      throw new StudioBatchValidationError(`Run not found: ${runId}.`);
    }
    let runReal: string;
    try {
      runReal = realpathSync(candidate);
    } catch {
      throw new StudioBatchValidationError(`Run not found: ${runId}.`);
    }
    if (relative(paths.runsReal, runReal) !== runId) {
      throw new StudioBatchValidationError(
        'Batch run ids must stay inside the Studio runs folder.',
      );
    }
    if (!existsSync(join(runReal, 'run.json'))) {
      throw new StudioBatchValidationError(`Run not found: ${runId}.`);
    }
    return runReal;
  }

  list(): StudioBatchView[] {
    this.ensureLoaded();
    return [...this.records.values()]
      .map((record) => this.view(record))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
  }

  get(id: string): StudioBatchView {
    this.ensureLoaded();
    return this.view(this.require(id));
  }

  private require(id: string): BatchRecord {
    if (!BATCH_ID_PATTERN.test(id)) throw new StudioBatchNotFoundError('Batch not found.');
    this.ensureLoaded();
    const record = this.records.get(id);
    if (!record) throw new StudioBatchNotFoundError('Batch not found.');
    return record;
  }

  private view(record: BatchRecord): StudioBatchView {
    return {
      id: record.id,
      createdAt: record.createdAt,
      ...(record.manifest.finishedAt === undefined
        ? {}
        : { finishedAt: record.manifest.finishedAt }),
      status: record.status,
      concurrency: record.concurrency,
      ...(record.error === undefined ? {} : { error: record.error }),
      jobs: record.manifest.jobs.map((job) => ({
        runId: job.runId,
        outputs: job.outputs.map((output) => {
          const servable =
            output.status === 'completed' &&
            typeof output.outputPath === 'string' &&
            OUTPUT_PATH_PATTERN.test(output.outputPath) &&
            output.outputPath === expectedRelativePath(job.runId, output.name, output.format);
          return {
            name: output.name,
            format: output.format,
            status: output.status,
            ...(output.outputPath === undefined ? {} : { outputPath: output.outputPath }),
            ...(output.bytes === undefined ? {} : { bytes: output.bytes }),
            ...(output.error === undefined ? {} : { error: output.error }),
            ...(servable
              ? {
                  url: `/api/batches/${encodeURIComponent(record.id)}/outputs/${encodeURIComponent(job.runId)}/${encodeURIComponent(output.name)}`,
                }
              : {}),
          };
        }),
      })),
    };
  }

  private persistManifest(batchDir: string, manifest: BatchManifest): void {
    writeJsonAtomic(join(batchDir, MANIFEST_FILE), manifest);
  }

  create(request: unknown): StudioBatchView {
    this.ensureLoaded();
    const parsed = batchRequestSchema.safeParse(request);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const where = issue && issue.path.length > 0 ? `${issue.path.join('.')}: ` : '';
      throw new StudioBatchValidationError(
        `Invalid batch request. ${where}${issue?.message ?? ''}`.trim(),
      );
    }
    const paths = this.ensureBatchRoot();
    const body = parsed.data;
    const seenRuns = new Set<string>();
    const jobs: NormalizedJob[] = body.jobs.map((job, jobIndex) => {
      this.validateRunId(job.runId, paths);
      if (seenRuns.has(job.runId)) {
        throw new StudioBatchValidationError(`Run is already in this batch: ${job.runId}.`);
      }
      seenRuns.add(job.runId);
      const usedNames = new Set<string>();
      const requested = job.outputs ?? [{}];
      const outputs = requested.map((output, outputIndex): NormalizedOutput => {
        const name = output.name ?? `output-${outputIndex + 1}`;
        if (!OUTPUT_NAME_PATTERN.test(name)) {
          throw new StudioBatchValidationError(
            `jobs.${jobIndex}.outputs.${outputIndex}.name must use lowercase letters, digits and "-".`,
          );
        }
        if (usedNames.has(name)) {
          throw new StudioBatchValidationError(
            `Output name "${name}" is repeated in run ${job.runId}.`,
          );
        }
        usedNames.add(name);
        return {
          name,
          format: output.format ?? 'mp4',
          ...(output.theme === undefined ? {} : { theme: output.theme }),
          ...(output.pace === undefined ? {} : { pace: output.pace }),
          ...(output.fps === undefined ? {} : { fps: output.fps }),
        };
      });
      return { runId: job.runId, outputs };
    });
    const concurrency = body.concurrency ?? 1;
    const id = `batch-${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`;
    const createdAt = new Date().toISOString();
    const spec: NormalizedSpec = {
      schemaVersion: 1,
      id,
      createdAt,
      concurrency,
      jobs,
    };
    const batchDir = join(this.batchRoot, id);
    mkdirSync(batchDir, { recursive: false });
    if (!isRealDirectory(batchDir)) {
      throw new StudioBatchValidationError('Could not create the batch export folder.');
    }
    writeJsonAtomic(join(batchDir, SPEC_FILE), spec);
    const manifest: BatchManifest = {
      schemaVersion: 1,
      id,
      createdAt,
      status: 'running',
      concurrency,
      jobs: jobs.map((job) => ({
        runId: job.runId,
        outputs: job.outputs.map((output) => ({
          name: output.name,
          format: output.format,
          status: 'pending' as const,
        })),
      })),
    };
    this.persistManifest(batchDir, manifest);
    const record: BatchRecord = {
      id,
      createdAt,
      status: 'running',
      concurrency,
      spec,
      manifest,
    };
    this.records.set(id, record);
    this.execute(record);
    return this.view(record);
  }

  private execute(record: BatchRecord): void {
    const controller = new AbortController();
    record.controller = controller;
    record.status = 'running';
    record.error = undefined;
    record.manifest.status = 'running';
    delete record.manifest.finishedAt;
    // Outputs that did not complete yet are retried; completed files are kept.
    for (const job of record.manifest.jobs) {
      for (const output of job.outputs) {
        if (output.status !== 'completed') {
          output.status = 'pending';
          delete output.error;
          delete output.outputPath;
          delete output.bytes;
        }
      }
    }
    const batchDir = join(this.batchRoot, record.id);
    this.persistManifest(batchDir, record.manifest);

    // Only jobs with unfinished outputs run; a resumed batch skips finished work.
    const recordOutputFor = (
      jobRecord: BatchJobRecord,
      output: NormalizedOutput,
    ): BatchOutputRecord | undefined =>
      jobRecord.outputs.find(
        (candidate) => candidate.name === output.name && candidate.format === output.format,
      );
    const work = record.spec.jobs
      .map((job, jobIndex) => ({
        job,
        jobIndex,
        pending: job.outputs.filter((output) => {
          const existing = record.manifest.jobs[jobIndex]?.outputs.find(
            (o) => o.name === output.name && o.format === output.format,
          );
          return existing?.status !== 'completed';
        }),
      }))
      .filter((entry) => entry.pending.length > 0);

    const run = (async () => {
      try {
        if (work.length > 0) {
          const items: BatchItem[] = work.map((entry) => ({
            id: entry.job.runId,
            projectPath: entry.job.runId,
            outputDir: batchDir,
          }));
          await runBatch(
            items,
            async (item, context) => {
              const entry = work.find((candidate) => candidate.job.runId === item.id)!;
              const paths = this.rootPaths();
              if (!paths) throw new Error('Batch export folder is not available.');
              const runReal = this.validateRunId(entry.job.runId, paths);
              const jobRecord = record.manifest.jobs[entry.jobIndex];
              if (!jobRecord) throw new Error('Batch job record is missing.');
              for (const output of entry.pending) {
                const recordOutput = recordOutputFor(jobRecord, output);
                if (!recordOutput) {
                  throw new Error(`Batch output record is missing: ${output.name}.`);
                }
                if (context.signal.aborted) {
                  recordOutput.status = 'cancelled';
                  recordOutput.error = 'Export cancelled.';
                  this.persistManifest(batchDir, record.manifest);
                  continue;
                }
                const relativePath = expectedRelativePath(
                  entry.job.runId,
                  output.name,
                  output.format,
                );
                const outputDir = join(batchDir, 'outputs', entry.job.runId);
                mkdirSync(outputDir, { recursive: true });
                if (!isRealDirectory(join(batchDir, 'outputs')) || !isRealDirectory(outputDir)) {
                  recordOutput.status = 'failed';
                  recordOutput.error = 'Output folder is not safe.';
                  this.persistManifest(batchDir, record.manifest);
                  continue;
                }
                const outputPath = join(batchDir, ...relativePath.split('/'));
                recordOutput.status = 'running';
                delete recordOutput.error;
                this.persistManifest(batchDir, record.manifest);
                try {
                  await this.exporter(runReal, {
                    outputPath,
                    format: output.format,
                    quality: 'balanced',
                    ...(output.theme === undefined ? {} : { theme: output.theme }),
                    ...(output.pace === undefined ? {} : { pace: output.pace }),
                    ...(output.fps === undefined ? {} : { fps: output.fps }),
                    signal: context.signal,
                  });
                  const outputDirReal = realpathSync(outputDir);
                  const batchDirReal = realpathSync(batchDir);
                  const fileReal = realpathSync(outputPath);
                  if (
                    !isRealFile(outputPath) ||
                    relative(batchDirReal, outputDirReal) !== join('outputs', entry.job.runId) ||
                    relative(outputDirReal, fileReal) !== `${output.name}.${output.format}`
                  ) {
                    throw new Error('Exported file is outside the batch output folder.');
                  }
                  recordOutput.status = 'completed';
                  recordOutput.outputPath = relativePath;
                  recordOutput.bytes = statSync(outputPath).size;
                  delete recordOutput.error;
                } catch (error) {
                  if (context.signal.aborted) {
                    recordOutput.status = 'cancelled';
                    recordOutput.error = 'Export cancelled.';
                  } else {
                    recordOutput.status = 'failed';
                    recordOutput.error = errorMessage(error).slice(0, 2_000);
                  }
                }
                this.persistManifest(batchDir, record.manifest);
              }
              return entry.job.runId;
            },
            {
              concurrency: record.concurrency,
              signal: controller.signal,
              onEvent: (event) => {
                if (event.type === 'fail' || event.type === 'skip') {
                  const entry = work.find((candidate) => candidate.job.runId === event.id);
                  if (!entry) return;
                  const jobRecord = record.manifest.jobs[entry.jobIndex];
                  if (!jobRecord) return;
                  for (const output of entry.pending) {
                    const recordOutput = recordOutputFor(jobRecord, output);
                    if (!recordOutput || recordOutput.status === 'completed') continue;
                    recordOutput.status = controller.signal.aborted ? 'cancelled' : 'failed';
                    recordOutput.error = (event.error || 'Export failed.').slice(0, 2_000);
                  }
                  this.persistManifest(batchDir, record.manifest);
                }
              },
            },
          );
        }
        const outputs = record.manifest.jobs.flatMap((job) => job.outputs);
        const failed = outputs.filter((output) => output.status === 'failed');
        const cancelled = controller.signal.aborted;
        record.manifest.finishedAt = new Date().toISOString();
        if (cancelled) {
          for (const output of outputs) {
            if (output.status === 'pending' || output.status === 'running') {
              output.status = 'cancelled';
              output.error = 'Export cancelled.';
            }
          }
          record.status = 'cancelled';
          record.manifest.status = 'cancelled';
        } else if (failed.length > 0 || outputs.some((output) => output.status !== 'completed')) {
          record.status = 'failed';
          record.manifest.status = 'failed';
          record.error = `${Math.max(failed.length, outputs.filter((output) => output.status !== 'completed').length)} of ${outputs.length} outputs failed.`;
        } else {
          record.status = 'completed';
          record.manifest.status = 'completed';
        }
      } catch (error) {
        const message = errorMessage(error);
        record.manifest.finishedAt = new Date().toISOString();
        if (controller.signal.aborted) {
          record.status = 'cancelled';
          record.manifest.status = 'cancelled';
        } else {
          record.status = 'failed';
          record.manifest.status = 'failed';
          record.error = message;
        }
      } finally {
        this.persistManifest(batchDir, record.manifest);
        if (record.controller === controller) record.controller = undefined;
        record.running = undefined;
      }
    })();
    record.running = run;
  }

  cancel(id: string): StudioBatchView {
    const record = this.require(id);
    if (record.status !== 'running' || !record.controller) {
      throw new StudioBatchConflictError('This batch is not running.');
    }
    record.controller.abort();
    return this.view(record);
  }

  resume(id: string): StudioBatchView {
    const record = this.require(id);
    if (record.status === 'running') {
      throw new StudioBatchConflictError('This batch is already running.');
    }
    if (
      record.status !== 'cancelled' &&
      record.status !== 'failed' &&
      record.status !== 'interrupted'
    ) {
      throw new StudioBatchConflictError('Only stopped or interrupted batches can be resumed.');
    }
    this.execute(record);
    return this.view(record);
  }

  /**
   * Resolve a completed artifact strictly through its batch manifest.
   *
   * The manifest is untrusted input. Only a path that matches the shape the
   * exporter writes for this exact batch, run and output, stays inside this
   * batch folder through every real-path check, and is a regular file is
   * returned. Absolute paths, drive letters, UNC prefixes, mixed separators,
   * traversal, symlinks and junctions are rejected.
   */
  outputFile(id: string, jobId: string, outputName: string): string {
    const record = this.require(id);
    if (!RUN_ID_PATTERN.test(jobId) || !OUTPUT_NAME_PATTERN.test(outputName)) {
      throw new StudioBatchNotFoundError('Output not found.');
    }
    const job = record.manifest.jobs.find((entry) => entry.runId === jobId);
    const output = job?.outputs.find((entry) => entry.name === outputName);
    if (!job || !output || output.status !== 'completed') {
      throw new StudioBatchNotFoundError('Output not found.');
    }
    const relativePath = output.outputPath;
    if (
      typeof relativePath !== 'string' ||
      relativePath.includes('\\') ||
      relativePath.includes('\0') ||
      isAbsolute(relativePath) ||
      /^[a-zA-Z]:/.test(relativePath) ||
      relativePath.startsWith('//') ||
      relativePath.split('/').includes('..') ||
      !OUTPUT_PATH_PATTERN.test(relativePath) ||
      relativePath !== expectedRelativePath(jobId, outputName, output.format)
    ) {
      throw new StudioBatchNotFoundError('Output not found.');
    }
    const paths = this.rootPaths();
    if (!paths || !isRealDirectory(this.batchRoot)) {
      throw new StudioBatchNotFoundError('Output not found.');
    }
    // Map every validated name onto a real directory entry. Request and
    // manifest strings are only compared with listed names; filesystem paths
    // are built from the listing, so no untrusted text reaches a path sink.
    const batchName = readdirSync(this.batchRoot).find((entry) => entry === id);
    if (!batchName || !BATCH_ID_PATTERN.test(batchName)) {
      throw new StudioBatchNotFoundError('Output not found.');
    }
    const batchDir = join(this.batchRoot, batchName);
    if (!isRealDirectory(batchDir)) throw new StudioBatchNotFoundError('Output not found.');
    let batchDirReal: string;
    try {
      batchDirReal = realpathSync(batchDir);
    } catch {
      throw new StudioBatchNotFoundError('Output not found.');
    }
    if (relative(paths.batchRootReal, batchDirReal) !== batchName) {
      throw new StudioBatchNotFoundError('Output not found.');
    }
    const outputsName = readdirSync(batchDirReal).find((entry) => entry === 'outputs');
    if (!outputsName) throw new StudioBatchNotFoundError('Output not found.');
    const outputsDir = join(batchDirReal, outputsName);
    if (!isRealDirectory(outputsDir)) throw new StudioBatchNotFoundError('Output not found.');
    let outputsDirReal: string;
    try {
      outputsDirReal = realpathSync(outputsDir);
    } catch {
      throw new StudioBatchNotFoundError('Output not found.');
    }
    if (relative(batchDirReal, outputsDirReal) !== 'outputs') {
      throw new StudioBatchNotFoundError('Output not found.');
    }
    const jobName = readdirSync(outputsDirReal).find((entry) => entry === jobId);
    if (!jobName || !RUN_ID_PATTERN.test(jobName)) {
      throw new StudioBatchNotFoundError('Output not found.');
    }
    const jobDir = join(outputsDirReal, jobName);
    if (!isRealDirectory(jobDir)) throw new StudioBatchNotFoundError('Output not found.');
    let jobDirReal: string;
    try {
      jobDirReal = realpathSync(jobDir);
    } catch {
      throw new StudioBatchNotFoundError('Output not found.');
    }
    if (relative(outputsDirReal, jobDirReal) !== jobName) {
      throw new StudioBatchNotFoundError('Output not found.');
    }
    const expectedName = `${outputName}.${output.format}`;
    const fileName = readdirSync(jobDirReal).find((entry) => entry === expectedName);
    if (!fileName) throw new StudioBatchNotFoundError('Output not found.');
    const candidate = join(jobDirReal, fileName);
    if (!isRealFile(candidate)) throw new StudioBatchNotFoundError('Output not found.');
    let realCandidate: string;
    try {
      realCandidate = realpathSync(candidate);
    } catch {
      throw new StudioBatchNotFoundError('Output not found.');
    }
    if (relative(jobDirReal, realCandidate) !== fileName) {
      throw new StudioBatchNotFoundError('Output not found.');
    }
    return realCandidate;
  }

  async shutdown(): Promise<void> {
    const running: Promise<void>[] = [];
    for (const record of this.records.values()) {
      record.controller?.abort();
      if (record.running) running.push(record.running.catch(() => undefined));
    }
    if (running.length === 0) return;
    await Promise.race([
      Promise.allSettled(running),
      new Promise<void>((resolveWait) => setTimeout(resolveWait, 15_000)),
    ]);
  }
}
