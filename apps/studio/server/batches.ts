/**
 * Studio adapter for the hardened core batch exporter.
 *
 * Studio never trusts filesystem paths from the browser: jobs name existing
 * runs by id, outputs live under a per-batch directory inside the authorized
 * runs root, and completed artifacts are only served after re-checking
 * manifest membership and real-path containment.
 */
import {
  BATCH_MAX_CONCURRENCY,
  BATCH_MAX_JOBS,
  BATCH_MAX_OUTPUTS_PER_JOB,
  parseBatchSpec,
  runBatch,
  type BatchManifest,
  type BatchOutputResult,
  type BatchProgressEvent,
  type BatchSpec,
} from '@journey/core';
import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';

const RUN_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;
const BATCH_ID_PATTERN = /^batch-[a-z0-9-]{4,64}$/;
const BATCH_ROOT_DIR = '.batch-exports';
const SPEC_FILE = 'spec.json';
const META_FILE = 'studio-batch.json';
const MAX_EVENTS = 200;

export class StudioBatchValidationError extends Error {}
export class StudioBatchNotFoundError extends Error {}
export class StudioBatchConflictError extends Error {}

export type StudioBatchStatus = 'running' | 'completed' | 'failed' | 'cancelled' | 'interrupted';

export interface StudioBatchRequest {
  jobs: Array<{ runId: string; outputs?: unknown }>;
  defaults?: unknown;
  concurrency?: number | undefined;
  memoryBudgetMiB?: number | undefined;
  resume?: boolean | undefined;
}

export interface StudioBatchView {
  id: string;
  createdAt: string;
  status: StudioBatchStatus;
  fraction: number;
  concurrency: number;
  memoryBudgetMiB?: number | undefined;
  error?: string | undefined;
  events: BatchProgressEvent[];
  manifest?: BatchManifest | undefined;
  spec: BatchSpec;
}

interface BatchRecord {
  id: string;
  createdAt: string;
  status: StudioBatchStatus;
  spec: BatchSpec;
  concurrency: number;
  memoryBudgetMiB?: number | undefined;
  error?: string | undefined;
  events: BatchProgressEvent[];
  manifest?: BatchManifest | undefined;
  controller?: AbortController | undefined;
  running?: Promise<void> | undefined;
}

function contained(rootReal: string, candidate: string): boolean {
  const rel = relative(rootReal, candidate);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return undefined;
  }
}

function readManifest(batchDir: string): BatchManifest | undefined {
  const raw = readJson(join(batchDir, 'manifest.json')) as Partial<BatchManifest> | undefined;
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.jobs)) return undefined;
  return raw as BatchManifest;
}

function isVideoOutput(output: BatchOutputResult): boolean {
  return output.status === 'completed' && /\.(mp4|webm|gif)$/i.test(output.outputPath);
}

export class StudioBatchManager {
  private readonly runsDir: string;
  private readonly batchRoot: string;
  private readonly records = new Map<string, BatchRecord>();
  private loaded = false;

  constructor(options: { runsDir: string }) {
    this.runsDir = resolve(options.runsDir);
    this.batchRoot = join(this.runsDir, BATCH_ROOT_DIR);
    mkdirSync(this.batchRoot, { recursive: true });
  }

  /** Authorized output root for all Studio batches. */
  get outputRoot(): string {
    return this.batchRoot;
  }

  private ensureLoaded(): void {
    if (this.loaded) return;
    this.loaded = true;
    if (!existsSync(this.batchRoot)) return;
    let runsReal: string;
    let batchRootReal: string;
    try {
      runsReal = realpathSync(this.runsDir);
      batchRootReal = realpathSync(this.batchRoot);
    } catch {
      return;
    }
    // A junction or symlink for .batch-exports must not point outside runsDir.
    if (!contained(runsReal, batchRootReal)) return;
    for (const entry of readdirSync(this.batchRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || !BATCH_ID_PATTERN.test(entry.name)) continue;
      const batchDir = join(this.batchRoot, entry.name);
      let batchDirReal: string;
      try {
        batchDirReal = realpathSync(batchDir);
      } catch {
        continue;
      }
      if (!contained(batchRootReal, batchDirReal)) continue;
      const specRaw = readJson(join(batchDir, SPEC_FILE));
      if (specRaw === undefined) continue;
      let spec: BatchSpec;
      try {
        spec = parseBatchSpec(specRaw);
      } catch {
        continue;
      }
      const meta = readJson(join(batchDir, META_FILE)) as
        { createdAt?: unknown; concurrency?: unknown; memoryBudgetMiB?: unknown } | undefined;
      const manifest = readManifest(batchDir);
      const status: StudioBatchStatus =
        manifest?.status === 'running' ||
        manifest?.status === 'completed' ||
        manifest?.status === 'failed'
          ? manifest.status === 'running'
            ? 'interrupted'
            : manifest.status
          : manifest?.status === 'cancelled'
            ? 'cancelled'
            : 'interrupted';
      this.records.set(entry.name, {
        id: entry.name,
        createdAt: typeof meta?.createdAt === 'string' ? meta.createdAt : new Date(0).toISOString(),
        status,
        spec,
        concurrency:
          typeof meta?.concurrency === 'number' && Number.isInteger(meta.concurrency)
            ? Math.min(Math.max(meta.concurrency, 1), BATCH_MAX_CONCURRENCY)
            : 1,
        memoryBudgetMiB:
          typeof meta?.memoryBudgetMiB === 'number' ? meta.memoryBudgetMiB : undefined,
        events: [],
        manifest,
      });
    }
  }

  private validateRunId(runId: string): void {
    if (!RUN_ID_PATTERN.test(runId)) {
      throw new StudioBatchValidationError('Each batch job must name an existing run id.');
    }
    const candidate = resolve(this.runsDir, runId);
    const rel = relative(this.runsDir, candidate);
    if (rel !== runId || rel.startsWith('..') || isAbsolute(rel)) {
      throw new StudioBatchValidationError(
        'Batch run ids must stay inside the Studio runs folder.',
      );
    }
    if (!existsSync(candidate)) {
      throw new StudioBatchValidationError(`Run not found: ${runId}.`);
    }
    let runsReal: string;
    let runReal: string;
    try {
      runsReal = realpathSync(this.runsDir);
      runReal = realpathSync(candidate);
    } catch {
      throw new StudioBatchValidationError(`Run not found: ${runId}.`);
    }
    if (!contained(runsReal, runReal)) {
      throw new StudioBatchValidationError(
        'Batch run ids must stay inside the Studio runs folder.',
      );
    }
    if (!existsSync(join(runReal, 'run.json'))) {
      throw new StudioBatchValidationError(`Run not found: ${runId}.`);
    }
  }

  list(): StudioBatchView[] {
    this.ensureLoaded();
    return [...this.records.values()]
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))
      .map((record) => this.view(record));
  }

  get(id: string): StudioBatchView {
    this.ensureLoaded();
    return this.view(this.require(id));
  }

  private require(id: string): BatchRecord {
    if (!BATCH_ID_PATTERN.test(id)) throw new StudioBatchNotFoundError('Batch not found.');
    const record = this.records.get(id);
    if (!record) throw new StudioBatchNotFoundError('Batch not found.');
    return record;
  }

  private view(record: BatchRecord): StudioBatchView {
    // While running, the core scheduler atomically rewrites manifest.json;
    // reading it gives live per-job and per-output states without a second
    // scheduler or duplicate bookkeeping.
    if (record.status === 'running') {
      const disk = readManifest(join(this.batchRoot, record.id));
      if (disk) record.manifest = disk;
    }
    const manifest = record.manifest;
    const total = manifest?.totalOutputs ?? 0;
    const done = manifest
      ? manifest.completedOutputs + manifest.failedOutputs + manifest.cancelledOutputs
      : 0;
    return {
      id: record.id,
      createdAt: record.createdAt,
      status: record.status,
      fraction: total > 0 ? Math.min(1, Math.max(0, done / total)) : 0,
      concurrency: record.concurrency,
      memoryBudgetMiB: record.memoryBudgetMiB,
      error: record.error,
      events: [...record.events],
      manifest,
      spec: record.spec,
    };
  }

  create(request: StudioBatchRequest): StudioBatchView {
    this.ensureLoaded();
    if (!Array.isArray(request.jobs) || request.jobs.length === 0) {
      throw new StudioBatchValidationError('A batch needs at least one recording.');
    }
    if (request.jobs.length > BATCH_MAX_JOBS) {
      throw new StudioBatchValidationError(`A batch can hold at most ${BATCH_MAX_JOBS} jobs.`);
    }
    const seen = new Set<string>();
    const jobs = request.jobs.map((job, index) => {
      if (!job || typeof job.runId !== 'string') {
        throw new StudioBatchValidationError(`jobs.${index}.runId is required.`);
      }
      if (!RUN_ID_PATTERN.test(job.runId)) {
        throw new StudioBatchValidationError(`Run not found: ${job.runId}.`);
      }
      this.validateRunId(job.runId);
      if (seen.has(job.runId)) {
        throw new StudioBatchValidationError(`Run is already in this batch: ${job.runId}.`);
      }
      seen.add(job.runId);
      if (Array.isArray(job.outputs)) {
        if (job.outputs.length === 0 || job.outputs.length > BATCH_MAX_OUTPUTS_PER_JOB) {
          throw new StudioBatchValidationError(
            `Each job needs 1-${BATCH_MAX_OUTPUTS_PER_JOB} outputs.`,
          );
        }
      }
      return {
        id: job.runId,
        runDir: job.runId,
        ...(job.outputs === undefined ? {} : { outputs: job.outputs }),
      };
    });
    const id = `batch-${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`;
    const specRaw = {
      schemaVersion: 1,
      outputDir: `${BATCH_ROOT_DIR}/${id}`,
      ...(request.defaults === undefined ? {} : { defaults: request.defaults }),
      jobs,
    };
    let spec: BatchSpec;
    try {
      spec = parseBatchSpec(specRaw);
    } catch (error) {
      throw new StudioBatchValidationError(
        error instanceof Error ? error.message : 'Invalid batch request.',
      );
    }
    const concurrency = request.concurrency ?? 1;
    if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > BATCH_MAX_CONCURRENCY) {
      throw new StudioBatchValidationError(
        `Batch concurrency must be between 1 and ${BATCH_MAX_CONCURRENCY}.`,
      );
    }
    if (
      request.memoryBudgetMiB !== undefined &&
      (!Number.isInteger(request.memoryBudgetMiB) || request.memoryBudgetMiB < 1)
    ) {
      throw new StudioBatchValidationError('Batch memory budget must be a positive integer.');
    }
    const batchDir = join(this.batchRoot, id);
    mkdirSync(batchDir, { recursive: true });
    const createdAt = new Date().toISOString();
    writeFileSync(join(batchDir, SPEC_FILE), JSON.stringify(spec, null, 2));
    writeFileSync(
      join(batchDir, META_FILE),
      JSON.stringify(
        {
          createdAt,
          concurrency,
          ...(request.memoryBudgetMiB === undefined
            ? {}
            : { memoryBudgetMiB: request.memoryBudgetMiB }),
        },
        null,
        2,
      ),
    );
    const record: BatchRecord = {
      id,
      createdAt,
      status: 'running',
      spec,
      concurrency,
      memoryBudgetMiB: request.memoryBudgetMiB,
      events: [],
    };
    this.records.set(id, record);
    this.execute(record, request.resume === true);
    return this.view(record);
  }

  private execute(record: BatchRecord, resume: boolean): void {
    const controller = new AbortController();
    record.controller = controller;
    record.status = 'running';
    record.error = undefined;
    record.events = [];
    const run = (async () => {
      try {
        const manifest = await runBatch(record.spec, {
          baseDir: this.runsDir,
          concurrency: record.concurrency,
          memoryBudgetMiB: record.memoryBudgetMiB,
          resume,
          signal: controller.signal,
          onProgress: (event) => {
            record.events.push(event);
            if (record.events.length > MAX_EVENTS)
              record.events.splice(0, record.events.length - MAX_EVENTS);
          },
        });
        record.manifest = manifest;
        record.status = manifest.status;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const disk = readManifest(join(this.batchRoot, record.id));
        if (disk) record.manifest = disk;
        if (controller.signal.aborted) {
          record.status = 'cancelled';
        } else {
          record.status = 'failed';
          record.error = message;
        }
      } finally {
        if (record.controller === controller) record.controller = undefined;
        record.running = undefined;
      }
    })();
    record.running = run;
  }

  cancel(id: string): StudioBatchView {
    this.ensureLoaded();
    const record = this.require(id);
    if (record.status !== 'running' || !record.controller) {
      throw new StudioBatchConflictError('This batch is not running.');
    }
    record.controller.abort();
    return this.view(record);
  }

  resume(id: string): StudioBatchView {
    this.ensureLoaded();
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
    this.execute(record, true);
    return this.view(record);
  }

  /** Resolve a completed artifact strictly through its batch manifest. */
  outputFile(id: string, jobId: string, outputName: string): string {
    this.ensureLoaded();
    const record = this.require(id);
    const manifest =
      record.status === 'running'
        ? (readManifest(join(this.batchRoot, id)) ?? record.manifest)
        : record.manifest;
    if (!manifest) throw new StudioBatchNotFoundError('Output not found.');
    const job = manifest.jobs.find((entry) => entry.id === jobId);
    const output = job?.outputs.find((entry) => entry.name === outputName);
    if (!job || !output || !isVideoOutput(output)) {
      throw new StudioBatchNotFoundError('Output not found.');
    }
    const batchDir = join(this.batchRoot, id);
    let realBatch: string;
    let realCandidate: string;
    let runsReal: string;
    let batchRootReal: string;
    try {
      runsReal = realpathSync(this.runsDir);
      batchRootReal = realpathSync(this.batchRoot);
      realBatch = realpathSync(batchDir);
      const candidate = isAbsolute(output.outputPath)
        ? resolve(output.outputPath)
        : resolve(realBatch, output.outputPath);
      if (!existsSync(candidate)) throw new Error('missing');
      realCandidate = realpathSync(candidate);
    } catch {
      throw new StudioBatchNotFoundError('Output not found.');
    }
    if (
      !contained(runsReal, batchRootReal) ||
      !contained(batchRootReal, realBatch) ||
      !contained(realBatch, realCandidate)
    ) {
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
