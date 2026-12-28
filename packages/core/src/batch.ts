/**
 * Batch demonstrations - bounded, resumable exports from stored captures.
 *
 * A batch specification is a versioned, declarative JSON document
 * (`schemaVersion: 1`). It names existing Journey runs and the outputs to
 * produce from their stored frames. It never records a browser session and
 * never retries browser actions: every output is `exportRun` over an existing
 * capture, so it is local, repeatable and safe to automate in CI.
 *
 * Spec shape (unknown fields are rejected):
 *
 *   {
 *     "schemaVersion": 1,
 *     "outputDir": "artifacts/batch",          // optional, relative to the spec
 *     "defaults": {                            // optional
 *       "theme": "dark", "quality": "balanced", "workers": "auto",
 *       "outputs": [
 *         { "name": "landscape", "format": "mp4", "width": 1920, "height": 1080 },
 *         { "name": "portrait", "format": "mp4", "width": 1080, "height": 1920 },
 *         { "name": "square", "format": "mp4", "width": 1080, "height": 1080 },
 *         { "name": "loop", "format": "gif", "width": 640, "height": 360, "fps": 12 }
 *       ]
 *     },
 *     "jobs": [
 *       { "id": "onboarding", "runDir": "runs/onboarding", "outputs": [ ... ] }
 *     ]
 *   }
 *
 * A job inherits `defaults.outputs` when it omits `outputs`. Per-output fields
 * override `defaults` fields. `runDir` resolves relative to the spec file's
 * directory (or an explicit `baseDir`). Output files and `manifest.json` are
 * written inside the output root only: `<outputRoot>/<jobId>-<outputName>.<format>`
 * with ids restricted to `[A-Za-z0-9][A-Za-z0-9._-]{0,63}`. The output root is
 * the explicit `--out`/`outputDir` option, then `spec.outputDir`, then
 * `artifacts/batch`, resolved against the base directory.
 *
 * Scheduling is explicitly bounded: `concurrency` is 1..4 (default 1). Jobs
 * that share one run directory are serialized so exports cannot race on the
 * same run cache. Results are always ordered like the spec, regardless of
 * completion order. Cancellation uses an `AbortSignal`: queued work is marked
 * cancelled, running exports receive the signal, and the manifest is still
 * written.
 *
 * Resume (`resume: true`) skips an output only when the existing manifest has
 * a completed entry with the same job id, output name, output path and input
 * fingerprint, and the output file still exists and is non-empty. The
 * fingerprint covers the resolved export settings, the run directory, and the
 * exact bytes of `timeline.json`, `frames.json`, `demo.journey.json` and every
 * stored frame file. `run.json` is excluded on purpose because exporting
 * updates it. A corrupt manifest is ignored (outputs are re-exported), never
 * trusted.
 */
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { availableParallelism, freemem, hostname, totalmem } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { z } from 'zod';
import type {
  ComposeStats,
  ComposeWorkers,
  ExportEncoder,
  ExportQuality,
  ThemeName,
  VideoFormat,
} from './capture/compositor.js';
import type { Pace } from './motion/index.js';
import { canonicalJson, EXPORT_CACHE_VERSION } from './replay/cache.js';
import { exportRun } from './replay/index.js';

export const BATCH_SPEC_VERSION = 1;
/** Bump when export identity gains an input or the compositor policy changes. */
export const BATCH_EXECUTION_IDENTITY_VERSION = 1;
export const BATCH_LOCK_FILE = '.journey-batch.lock';
export const BATCH_MAX_JOBS = 100;
export const BATCH_MAX_OUTPUTS_PER_JOB = 12;
export const BATCH_MAX_CONCURRENCY = 4;
export const BATCH_DEFAULT_CONCURRENCY = 1;
export const BATCH_MANIFEST_FILE = 'manifest.json';
/** Conservative peak process-tree memory estimates for one active export. */
export const BATCH_SOFTWARE_MEMORY_MIB = 960;
export const BATCH_HARDWARE_MEMORY_MIB = 600;
/** Kept free for the OS, Node and transient compositor allocations. */
export const BATCH_MEMORY_RESERVE_MIB = 512;

const SAFE_ID = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;

const formatSchema = z.enum(['mp4', 'webm', 'gif']);
const qualitySchema = z.enum(['draft', 'balanced', 'high']);
const themeSchema = z.enum(['light', 'dark']);
const paceSchema = z.enum(['fast', 'normal', 'slow']);
const gifPaletteSchema = z.enum(['auto', 'single-pass', 'two-pass']);
const encoderSchema = z.enum(['software', 'qsv', 'nvenc', 'auto']);
const workersSchema = z.union([z.literal('auto'), z.number().int().min(1).max(8)]);
const idSchema = z
  .string()
  .regex(SAFE_ID, 'must be 1-64 characters of letters, digits, dot, underscore or dash');
const widthSchema = z.number().int().min(320).max(7_680);
const heightSchema = z.number().int().min(240).max(4_320);

const outputSpecSchema = z
  .strictObject({
    name: idSchema,
    format: formatSchema,
    width: widthSchema.optional(),
    height: heightSchema.optional(),
    quality: qualitySchema.optional(),
    theme: themeSchema.optional(),
    pace: paceSchema.optional(),
    fps: z.number().int().min(1).max(120).optional(),
    encoder: encoderSchema.optional(),
    workers: workersSchema.optional(),
    gifPalette: gifPaletteSchema.optional(),
  })
  .superRefine((output, context) => {
    if ((output.width === undefined) !== (output.height === undefined)) {
      context.addIssue({
        code: 'custom',
        path: [output.width === undefined ? 'width' : 'height'],
        message: 'width and height must be given together',
      });
    }
    // Mirror the GIF export bounds early so an impossible output fails as a
    // spec error before any frame is read. A run's stored stage is still
    // checked by the exporter at run time.
    if (output.format === 'gif') {
      if (output.width !== undefined && output.width > 1_280) {
        context.addIssue({
          code: 'custom',
          path: ['width'],
          message: 'GIF width is limited to 1280',
        });
      }
      if (output.height !== undefined && output.height > 720) {
        context.addIssue({
          code: 'custom',
          path: ['height'],
          message: 'GIF height is limited to 720',
        });
      }
      if (output.fps !== undefined && output.fps > 20) {
        context.addIssue({ code: 'custom', path: ['fps'], message: 'GIF fps is limited to 20' });
      }
    }
  });

const defaultsSchema = z.strictObject({
  theme: themeSchema.optional(),
  pace: paceSchema.optional(),
  quality: qualitySchema.optional(),
  encoder: encoderSchema.optional(),
  workers: workersSchema.optional(),
  gifPalette: gifPaletteSchema.optional(),
  outputs: z.array(outputSpecSchema).min(1).max(BATCH_MAX_OUTPUTS_PER_JOB).optional(),
});

const jobSpecSchema = z.strictObject({
  id: idSchema,
  runDir: z.string().min(1).max(1_000),
  outputs: z.array(outputSpecSchema).min(1).max(BATCH_MAX_OUTPUTS_PER_JOB).optional(),
});

const batchSpecSchema = z.strictObject({
  schemaVersion: z.literal(BATCH_SPEC_VERSION),
  outputDir: z.string().min(1).max(1_000).optional(),
  defaults: defaultsSchema.optional(),
  jobs: z.array(jobSpecSchema).min(1).max(BATCH_MAX_JOBS),
});

export type BatchOutputSpec = z.infer<typeof outputSpecSchema>;
export type BatchDefaults = z.infer<typeof defaultsSchema>;
export type BatchJobSpec = z.infer<typeof jobSpecSchema>;
export type BatchSpec = z.infer<typeof batchSpecSchema>;

export type BatchManifestStatus = 'running' | 'completed' | 'failed' | 'cancelled';
export type BatchJobStatus = 'pending' | 'running' | 'completed' | 'failed' | 'cancelled';
export type BatchOutputStatus = 'pending' | 'running' | 'completed' | 'failed' | 'cancelled';
export type BatchFailureKind = 'validation' | 'missing-run' | 'export' | 'cancelled' | 'timeout';

export interface BatchOutputResult {
  name: string;
  format: VideoFormat;
  quality: ExportQuality;
  /** Explicit stage override; null means the run's stored presentation size. */
  stage: { width: number; height: number } | null;
  theme?: ThemeName;
  pace?: Pace;
  fps?: number;
  encoder?: ExportEncoder;
  workers?: ComposeWorkers;
  gifPalette?: 'auto' | 'single-pass' | 'two-pass';
  status: BatchOutputStatus;
  outputPath: string;
  /** Fingerprint for resume: export settings plus the exact run inputs. */
  fingerprint: string;
  /** True when this result was reused from a previous manifest. */
  resumed: boolean;
  elapsedMs: number;
  bytes?: number;
  cacheHit?: boolean;
  compose?: ComposeStats;
  failureKind?: BatchFailureKind;
  error?: string;
}

export interface BatchJobResult {
  id: string;
  runDir: string;
  status: BatchJobStatus;
  outputs: BatchOutputResult[];
  elapsedMs: number;
  failureKind?: BatchFailureKind;
  error?: string;
}

export interface BatchSchedulingInfo {
  requestedConcurrency: number;
  effectiveConcurrency: number;
  freeMemoryMiB: number;
  /** Explicit available-memory budget when given; null means host free memory. */
  memoryBudgetMiB: number | null;
  totalMemoryMiB: number;
  reserveMemoryMiB: number;
  estimatedJobMemoryMiB: number;
  memoryLimited: boolean;
  autoWorkersReduced: boolean;
  reason: string;
}

export interface BatchManifest {
  schemaVersion: 1;
  createdAt: string;
  updatedAt: string;
  /** `running` appears only in intermediate manifests written while work remains. */
  status: BatchManifestStatus;
  outputDir: string;
  manifestPath: string;
  /** Requested concurrency; see effectiveConcurrency for the applied count. */
  concurrency: number;
  effectiveConcurrency: number;
  scheduling: BatchSchedulingInfo;
  resume: boolean;
  totalOutputs: number;
  completedOutputs: number;
  failedOutputs: number;
  cancelledOutputs: number;
  jobs: BatchJobResult[];
}

export type BatchProgressEvent =
  | { type: 'job-start'; jobId: string; jobIndex: number; jobCount: number }
  | { type: 'output-start'; jobId: string; outputName: string }
  | {
      type: 'output-progress';
      jobId: string;
      outputName: string;
      fraction: number;
      overall: number;
    }
  | {
      type: 'output-complete';
      jobId: string;
      outputName: string;
      status: BatchOutputStatus;
      outputPath: string;
      resumed: boolean;
    }
  | { type: 'job-complete'; jobId: string; status: BatchJobStatus }
  | { type: 'batch-complete'; status: BatchManifestStatus; manifestPath: string };

/** Export options accepted by the exporter injection point (matches `exportRun`). */
export type BatchExportOptions = NonNullable<Parameters<typeof exportRun>[1]>;
export type BatchExporter = (runDir: string, options: BatchExportOptions) => Promise<string>;

export interface RunBatchOptions {
  /** Directory relative spec paths resolve against; defaults to the spec's directory. */
  baseDir?: string | undefined;
  /** Output root override; defaults to `spec.outputDir` or `<baseDir>/artifacts/batch`. */
  outputDir?: string | undefined;
  /** Maximum concurrent jobs, 1-4. Default 1. */
  concurrency?: number | undefined;
  /** Skip outputs whose previous manifest entry matches and whose file exists. */
  resume?: boolean | undefined;
  /** Explicit available-memory budget in MiB for scheduling; defaults to host free memory. */
  memoryBudgetMiB?: number | undefined;
  /** Override host memory facts for deterministic scheduling tests. */
  resourceHost?: { freeMemoryMiB: number; totalMemoryMiB: number } | undefined;
  signal?: AbortSignal | undefined;
  onProgress?: ((event: BatchProgressEvent) => void) | undefined;
  /** Injectable export for tests; defaults to the real `exportRun`. */
  exporter?: BatchExporter | undefined;
}

/** Estimated peak memory for one active export, used for conservative worker counts. */
export function estimateExportMemoryMiB(format: VideoFormat, encoder?: ExportEncoder): number {
  if (format !== 'mp4') return BATCH_SOFTWARE_MEMORY_MIB;
  // `auto` can fall back to libx264, so budget for the software path until it resolves.
  return encoder === 'qsv' || encoder === 'nvenc'
    ? BATCH_HARDWARE_MEMORY_MIB
    : BATCH_SOFTWARE_MEMORY_MIB;
}

/**
 * Cap requested concurrency by available memory. One export is always allowed
 * so a low-memory host still makes progress; each queued job gets one
 * encoder, and when more than one job runs at once unspecified/auto sequence
 * workers fall back to a single composition thread to avoid oversubscription.
 */
export function planBatchConcurrency(
  requested: number,
  outputs: ReadonlyArray<{ format: VideoFormat; encoder?: ExportEncoder | undefined }>,
  host: { freeMemoryMiB: number; totalMemoryMiB: number } = {
    freeMemoryMiB: Math.round(freemem() / (1024 * 1024)),
    totalMemoryMiB: Math.round(totalmem() / (1024 * 1024)),
  },
  memoryBudgetMiB: number | null = null,
): Omit<BatchSchedulingInfo, 'requestedConcurrency' | 'autoWorkersReduced'> {
  const freeMemoryMiB = Math.max(0, Math.round(host.freeMemoryMiB));
  const totalMemoryMiB = Math.max(freeMemoryMiB, Math.round(host.totalMemoryMiB));
  const explicitBudgetMiB =
    memoryBudgetMiB === null ? null : Math.max(1, Math.round(memoryBudgetMiB));
  const availableMemoryMiB = explicitBudgetMiB ?? freeMemoryMiB;
  const estimatedJobMemoryMiB =
    outputs.length === 0
      ? BATCH_SOFTWARE_MEMORY_MIB
      : Math.max(
          ...outputs.map((output) => estimateExportMemoryMiB(output.format, output.encoder)),
        );
  const usableMemoryMiB = Math.max(0, availableMemoryMiB - BATCH_MEMORY_RESERVE_MIB);
  const memoryCapacity = Math.max(1, Math.floor(usableMemoryMiB / estimatedJobMemoryMiB));
  const effectiveConcurrency = Math.max(
    1,
    Math.min(requested, memoryCapacity, BATCH_MAX_CONCURRENCY),
  );
  const memoryLimited = effectiveConcurrency < requested;
  const budgetLabel = explicitBudgetMiB === null ? 'available memory' : 'explicit memory budget';
  return {
    effectiveConcurrency,
    freeMemoryMiB,
    memoryBudgetMiB: explicitBudgetMiB,
    totalMemoryMiB,
    reserveMemoryMiB: BATCH_MEMORY_RESERVE_MIB,
    estimatedJobMemoryMiB,
    memoryLimited,
    reason: memoryLimited
      ? `memory budget allowed ${memoryCapacity} concurrent job(s) of ~${estimatedJobMemoryMiB} MiB with ${BATCH_MEMORY_RESERVE_MIB} MiB reserved; capped at ${effectiveConcurrency}`
      : `requested concurrency ${requested} fits the ${budgetLabel}`,
  };
}

/** An invalid spec or option: the caller's input, classified as validation. */
export class BatchValidationError extends Error {
  override name = 'BatchValidationError';
  readonly issues: string[];
  constructor(message: string, issues: string[] = []) {
    super(message);
    this.issues = issues;
  }
}

/** Another live batch process owns the output directory. */
export class BatchConflictError extends Error {
  override name = 'BatchConflictError';
  readonly lockPath: string;
  constructor(message: string, lockPath: string) {
    super(message);
    this.lockPath = lockPath;
  }
}

/** The batch ran but at least one job failed or was cancelled. */
export class BatchFailedError extends Error {
  override name = 'BatchFailedError';
  readonly manifest: BatchManifest;
  constructor(manifest: BatchManifest) {
    super(
      `Batch ${manifest.status}: ${manifest.completedOutputs} completed, ${manifest.failedOutputs} failed, ${manifest.cancelledOutputs} cancelled of ${manifest.totalOutputs} output(s).`,
    );
    this.manifest = manifest;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function formatIssues(error: z.ZodError): string[] {
  return error.issues.map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`);
}

/**
 * Validate an untrusted batch spec. Throws `BatchValidationError` with every
 * issue listed; returns the typed spec unchanged when valid.
 */
export function parseBatchSpec(value: unknown): BatchSpec {
  const parsed = batchSpecSchema.safeParse(value);
  if (!parsed.success) {
    const issues = formatIssues(parsed.error);
    throw new BatchValidationError(`Invalid batch spec: ${issues.join('; ')}`, issues);
  }
  const spec = parsed.data;
  const issues: string[] = [];
  const jobIds = new Set<string>();
  spec.jobs.forEach((job, jobIndex) => {
    if (jobIds.has(job.id)) {
      issues.push(`jobs.${jobIndex}.id: duplicate job id "${job.id}"`);
    }
    jobIds.add(job.id);
    const outputs = job.outputs ?? spec.defaults?.outputs;
    if (!outputs || outputs.length === 0) {
      issues.push(
        `jobs.${jobIndex}.outputs: at least one output is required (or provide defaults.outputs)`,
      );
    } else {
      const names = new Set<string>();
      outputs.forEach((output, outputIndex) => {
        if (names.has(output.name)) {
          issues.push(
            `jobs.${jobIndex}.outputs.${outputIndex}.name: duplicate output name "${output.name}"`,
          );
        }
        names.add(output.name);
        const encoder = output.encoder ?? spec.defaults?.encoder;
        if (output.format !== 'mp4' && (encoder === 'qsv' || encoder === 'nvenc')) {
          issues.push(
            `jobs.${jobIndex}.outputs.${outputIndex}.encoder: encoder "${encoder}" is only available for MP4 exports; use software for ${output.format}`,
          );
        }
      });
    }
  });
  if (issues.length > 0) {
    throw new BatchValidationError(`Invalid batch spec: ${issues.join('; ')}`, issues);
  }
  return spec;
}

/** Read and validate a batch spec file. Relative paths stay unresolved until run time. */
export function readBatchSpec(specPathInput: string): BatchSpec {
  const specPath = resolve(specPathInput);
  let raw: string;
  try {
    raw = readFileSync(specPath, 'utf8');
  } catch {
    throw new BatchValidationError(`Batch spec not found or unreadable: ${specPath}.`);
  }
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch (error) {
    throw new BatchValidationError(`Batch spec ${specPath} is not valid JSON: ${errorText(error)}`);
  }
  try {
    return parseBatchSpec(value);
  } catch (error) {
    if (error instanceof BatchValidationError) {
      throw new BatchValidationError(`${specPath}: ${error.message}`, error.issues);
    }
    throw error;
  }
}

function sha256(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

interface ExecutionIdentityContext {
  identityVersion: number;
  toolchain: {
    node: string;
    platform: string;
    arch: string;
    ffmpeg: string;
    exportCacheVersion: number;
  };
  host: { logicalProcessors: number; totalMemoryMiB: number };
}

let ffmpegVersionCache: string | null | undefined;

/** FFmpeg build string, resolved once per process; unavailable is recorded honestly. */
function ffmpegVersion(): string {
  if (ffmpegVersionCache !== undefined) return ffmpegVersionCache ?? 'unavailable';
  try {
    const result = spawnSync('ffmpeg', ['-version'], {
      encoding: 'utf8',
      timeout: 5_000,
      windowsHide: true,
    });
    ffmpegVersionCache =
      result.status === 0 ? (String(result.stdout).split(/\r?\n/)[0] || 'unknown').trim() : null;
  } catch {
    ffmpegVersionCache = null;
  }
  return ffmpegVersionCache ?? 'unavailable';
}

function executionIdentityContext(): ExecutionIdentityContext {
  return {
    identityVersion: BATCH_EXECUTION_IDENTITY_VERSION,
    toolchain: {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      ffmpeg: ffmpegVersion(),
      exportCacheVersion: EXPORT_CACHE_VERSION,
    },
    host: {
      logicalProcessors: availableParallelism(),
      totalMemoryMiB: Math.round(totalmem() / (1024 * 1024)),
    },
  };
}

/** Stable capture provenance fields from run.json (never output fields). */
function readCaptureIdentity(runDir: string): unknown {
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(runDir, 'run.json'), 'utf8'));
    if (!isRecord(parsed)) return null;
    const probe = isRecord(parsed.browserEngineProbe) ? parsed.browserEngineProbe : null;
    return {
      schemaVersion: typeof parsed.schemaVersion === 'number' ? parsed.schemaVersion : null,
      id: typeof parsed.id === 'string' ? parsed.id : null,
      createdAt: typeof parsed.createdAt === 'string' ? parsed.createdAt : null,
      source: typeof parsed.source === 'string' ? parsed.source : null,
      browserEngine: typeof parsed.browserEngine === 'string' ? parsed.browserEngine : null,
      browserEngineRequested:
        typeof parsed.browserEngineRequested === 'string' ? parsed.browserEngineRequested : null,
      browserEngineReason:
        typeof parsed.browserEngineReason === 'string' ? parsed.browserEngineReason : null,
      probe: probe
        ? {
            version: typeof probe.version === 'string' ? probe.version : null,
            probeVersion: typeof probe.probeVersion === 'number' ? probe.probeVersion : null,
            outcome: typeof probe.outcome === 'string' ? probe.outcome : null,
          }
        : null,
    };
  } catch {
    return null;
  }
}

function isWithinPath(parent: string, child: string, allowEqual = false): boolean {
  const rel = relative(parent, child);
  if (rel === '') return allowEqual;
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/**
 * Lexical and real-path containment: the target must stay under the base
 * directory, including through symlinks or junctions in any existing prefix.
 * The nearest existing ancestor is resolved before the target is created, and
 * callers re-check after mkdir for output roots.
 */
function assertContained(baseDir: string, baseReal: string, target: string, label: string): void {
  if (!isWithinPath(baseDir, target)) {
    throw new BatchValidationError(`${label}: path must stay inside the batch base directory.`);
  }
  let existing = target;
  while (!existsSync(existing)) {
    const parent = dirname(existing);
    if (parent === existing) break;
    existing = parent;
  }
  let existingReal: string;
  try {
    existingReal = realpathSync(existing);
  } catch {
    throw new BatchValidationError(`${label}: path cannot be resolved safely.`);
  }
  if (!isWithinPath(baseReal, existingReal, existing === baseReal)) {
    throw new BatchValidationError(`${label}: resolved path escapes the batch base directory.`);
  }
}

function assertRealContained(baseReal: string, target: string, label: string): void {
  let real: string;
  try {
    real = realpathSync(target);
  } catch {
    throw new BatchValidationError(`${label}: path cannot be resolved safely.`);
  }
  if (!isWithinPath(baseReal, real)) {
    throw new BatchValidationError(`${label}: resolved path escapes the batch base directory.`);
  }
}

interface BatchLock {
  lockPath: string;
  touch: () => void;
  release: () => void;
}

interface BatchLockFile {
  pid: number;
  hostname: string;
  token: string;
  startedAt: string;
}

function lockOwnerAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

function readLockInfo(path: string): BatchLockFile | null {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
    if (
      !isRecord(parsed) ||
      typeof parsed.pid !== 'number' ||
      typeof parsed.hostname !== 'string' ||
      typeof parsed.token !== 'string' ||
      typeof parsed.startedAt !== 'string'
    ) {
      return null;
    }
    return {
      pid: parsed.pid,
      hostname: parsed.hostname,
      token: parsed.token,
      startedAt: parsed.startedAt,
    };
  } catch {
    return null;
  }
}

function lockIsStale(lockPath: string): boolean {
  const info = readLockInfo(lockPath);
  let mtimeMs: number;
  try {
    mtimeMs = statSync(lockPath).mtimeMs;
  } catch {
    return true;
  }
  if (info === null) return Date.now() - mtimeMs > 10 * 60 * 1_000;
  if (info.hostname === hostname()) {
    return Number.isInteger(info.pid) && info.pid > 0 ? !lockOwnerAlive(info.pid) : true;
  }
  const startedMs = Date.parse(info.startedAt);
  return !Number.isFinite(startedMs) || Date.now() - startedMs > 24 * 60 * 60 * 1_000;
}

/**
 * Exclusive local ownership of one output directory. `wx` creation makes the
 * claim atomic across processes; a stale lock from a dead local PID or a
 * corrupt/abandoned file is reclaimed. No server or database is involved.
 */
function acquireBatchLock(outputRoot: string): BatchLock {
  const lockPath = join(outputRoot, BATCH_LOCK_FILE);
  const token = randomUUID();
  const info: BatchLockFile = {
    pid: process.pid,
    hostname: hostname(),
    token,
    startedAt: new Date().toISOString(),
  };
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      writeFileSync(lockPath, `${JSON.stringify(info)}\n`, { flag: 'wx' });
      return {
        lockPath,
        touch: () => {
          try {
            const now = new Date();
            utimesSync(lockPath, now, now);
          } catch {
            // Best effort heartbeat.
          }
        },
        release: () => {
          try {
            const current = readLockInfo(lockPath);
            if (current?.token === token) rmSync(lockPath, { force: true });
          } catch {
            // Best effort release.
          }
        },
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
        throw new BatchValidationError(`Cannot create batch lock ${lockPath}: ${errorText(error)}`);
      }
      if (lockIsStale(lockPath)) {
        try {
          rmSync(lockPath, { force: true });
        } catch {
          // Another process may have reclaimed it first; retry.
        }
        continue;
      }
      const owner = readLockInfo(lockPath);
      const ownerText = owner
        ? `pid ${owner.pid} on ${owner.hostname} since ${owner.startedAt}`
        : 'an unknown owner';
      throw new BatchConflictError(
        `Batch output directory is locked by ${ownerText}: ${outputRoot}. Wait for it to finish or remove a stale lock at ${lockPath}.`,
        lockPath,
      );
    }
  }
  throw new BatchConflictError(
    `Could not acquire the batch lock for ${outputRoot} after retries.`,
    lockPath,
  );
}

/** Remove a partial output only when it is a regular file inside the output root. */
function removePartialOutput(outputRoot: string, outputPath: string): void {
  try {
    if (!isWithinPath(outputRoot, outputPath)) return;
    const stat = lstatSync(outputPath);
    if (stat.isFile() && !stat.isSymbolicLink()) rmSync(outputPath, { force: true });
  } catch {
    // Nothing partial exists.
  }
}

/**
 * Exact fingerprint of the inputs `exportRun` reads for one stored run:
 * timeline, frame list, stored presentation and every frame file's bytes.
 * `run.json` is excluded because exporting updates it, which must not
 * invalidate a resumed output.
 */
function runInputFingerprint(runDir: string): string {
  const hash = createHash('sha256');
  for (const name of ['timeline.json', 'frames.json', 'demo.journey.json']) {
    hash.update(name);
    hash.update('\u0000');
    try {
      hash.update(readFileSync(join(runDir, name)));
    } catch {
      hash.update('missing');
    }
    hash.update('\u0000');
  }
  let frameFiles: string[];
  try {
    frameFiles = readdirSync(join(runDir, 'frames'), { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b));
  } catch {
    frameFiles = [];
  }
  for (const file of frameFiles) {
    hash.update(file);
    hash.update('\u0000');
    try {
      hash.update(readFileSync(join(runDir, 'frames', file)));
    } catch {
      hash.update('unreadable');
    }
    hash.update('\u0000');
  }
  return hash.digest('hex');
}

interface ResumedEntry {
  fingerprint: string;
  outputPath: string;
}

interface PriorManifest {
  state: 'missing' | 'valid' | 'corrupt';
  entries: Map<string, ResumedEntry>;
  ownedPaths: Set<string>;
}

interface ResolvedOutput {
  name: string;
  format: VideoFormat;
  quality: ExportQuality;
  theme?: ThemeName | undefined;
  pace?: Pace | undefined;
  fps?: number | undefined;
  encoder?: ExportEncoder | undefined;
  workers?: ComposeWorkers | undefined;
  gifPalette?: 'auto' | 'single-pass' | 'two-pass' | undefined;
  stage?: { width: number; height: number } | undefined;
  outputPath: string;
  fingerprint: string;
}

interface ResolvedJob {
  id: string;
  runDir: string;
  outputs: ResolvedOutput[];
}

function resolveOutputs(
  spec: BatchSpec,
  job: BatchJobSpec,
  jobIndex: number,
  baseDir: string,
  outputRoot: string,
  context: ExecutionIdentityContext,
  prior: PriorManifest,
): ResolvedOutput[] {
  const defaults = spec.defaults;
  const outputSpecs = job.outputs ?? defaults?.outputs ?? [];
  if (outputSpecs.length === 0) {
    throw new BatchValidationError(`jobs.${jobIndex}.outputs: at least one output is required.`);
  }
  const runDir = resolve(baseDir, job.runDir);
  const inputs = runInputFingerprint(runDir);
  const capture = readCaptureIdentity(runDir);
  return outputSpecs.map((output) => {
    const outputPath = resolve(outputRoot, `${job.id}-${output.name}.${output.format}`);
    // Defense in depth: ids are already restricted, so the path must stay in
    // the output root. Never let a spec name an arbitrary file.
    const rel = relative(outputRoot, outputPath);
    if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) {
      throw new BatchValidationError(
        `jobs.${jobIndex}.outputs: output "${output.name}" escapes the output directory.`,
      );
    }
    let existing: ReturnType<typeof lstatSync> | null;
    try {
      existing = lstatSync(outputPath);
    } catch {
      existing = null;
    }
    if (existing !== null) {
      if (existing.isSymbolicLink() || !existing.isFile()) {
        throw new BatchValidationError(
          `jobs.${jobIndex}.outputs: output path "${output.name}" is a symbolic link or not a regular file; refusing to overwrite it.`,
        );
      }
      // Never clobber an unrelated existing file. A valid prior manifest
      // records which paths this batch owns; a corrupt manifest is ignored
      // for resume and the path is re-exported as before.
      if (
        prior.state === 'missing' ||
        (prior.state === 'valid' && !prior.ownedPaths.has(outputPath))
      ) {
        throw new BatchValidationError(
          `jobs.${jobIndex}.outputs: output file already exists and is not owned by this batch: ${outputPath}.`,
        );
      }
    }
    const quality = output.quality ?? defaults?.quality ?? 'balanced';
    const theme = output.theme ?? defaults?.theme;
    const pace = output.pace ?? defaults?.pace;
    const encoder = output.encoder ?? defaults?.encoder;
    const workers = output.workers ?? defaults?.workers;
    const gifPalette = output.gifPalette ?? defaults?.gifPalette;
    const stage =
      output.width !== undefined && output.height !== undefined
        ? { width: output.width, height: output.height }
        : undefined;
    const fingerprint = sha256(
      canonicalJson({
        identityVersion: context.identityVersion,
        batchSpecVersion: BATCH_SPEC_VERSION,
        runDir,
        inputs,
        capture,
        toolchain: context.toolchain,
        host: context.host,
        exportEngine: encoder ?? 'software',
        compositor: {
          workers: workers ?? 'auto',
          gifPalette: gifPalette ?? 'auto',
          exportCacheVersion: context.toolchain.exportCacheVersion,
        },
        format: output.format,
        quality,
        theme: theme ?? null,
        pace: pace ?? null,
        fps: output.fps ?? null,
        stage: stage ?? null,
      }),
    );
    return {
      name: output.name,
      format: output.format,
      quality,
      ...(theme === undefined ? {} : { theme }),
      ...(pace === undefined ? {} : { pace }),
      ...(output.fps === undefined ? {} : { fps: output.fps }),
      ...(encoder === undefined ? {} : { encoder }),
      ...(workers === undefined ? {} : { workers }),
      ...(gifPalette === undefined ? {} : { gifPalette }),
      ...(stage === undefined ? {} : { stage }),
      outputPath,
      fingerprint,
    };
  });
}

/** Read prior manifest ownership and completed entries; corrupt data is ignored. */
function readPriorManifest(manifestPath: string): PriorManifest {
  const result: PriorManifest = {
    state: 'missing',
    entries: new Map<string, ResumedEntry>(),
    ownedPaths: new Set<string>(),
  };
  if (!existsSync(manifestPath)) return result;
  try {
    const parsed: unknown = JSON.parse(readFileSync(manifestPath, 'utf8'));
    if (!isRecord(parsed) || parsed.schemaVersion !== BATCH_SPEC_VERSION) {
      result.state = 'corrupt';
      return result;
    }
    if (!Array.isArray(parsed.jobs)) {
      result.state = 'corrupt';
      return result;
    }
    let validEntries = 0;
    for (const job of parsed.jobs) {
      if (!isRecord(job) || typeof job.id !== 'string' || !Array.isArray(job.outputs)) continue;
      for (const output of job.outputs) {
        if (!isRecord(output) || typeof output.name !== 'string') continue;
        if (typeof output.outputPath === 'string') result.ownedPaths.add(output.outputPath);
        if (
          output.status !== 'completed' ||
          typeof output.fingerprint !== 'string' ||
          typeof output.outputPath !== 'string'
        ) {
          continue;
        }
        result.entries.set(`${job.id}\u0000${output.name}`, {
          fingerprint: output.fingerprint,
          outputPath: output.outputPath,
        });
        validEntries += 1;
      }
    }
    result.state = validEntries > 0 || result.ownedPaths.size > 0 ? 'valid' : 'corrupt';
  } catch {
    // A corrupt manifest is not trusted: every output runs.
    result.state = 'corrupt';
  }
  return result;
}

function canResume(
  jobId: string,
  output: ResolvedOutput,
  entries: Map<string, ResumedEntry>,
): boolean {
  const entry = entries.get(`${jobId}\u0000${output.name}`);
  if (!entry) return false;
  if (entry.fingerprint !== output.fingerprint || entry.outputPath !== output.outputPath) {
    return false;
  }
  try {
    if (!existsSync(output.outputPath)) return false;
    const stat = statSync(output.outputPath);
    return stat.isFile() && stat.size > 0;
  } catch {
    return false;
  }
}

function isJourneyRun(runDir: string): boolean {
  return existsSync(join(runDir, 'timeline.json')) && existsSync(join(runDir, 'frames.json'));
}

/** Classify one export failure without hiding its message. */
export function classifyBatchExportError(error: unknown, aborted: boolean): BatchFailureKind {
  if (aborted) return 'cancelled';
  const message = errorText(error);
  if (/export cancelled|aborted|abort error/i.test(message)) return 'cancelled';
  if (/not a Journey run|missing timeline|run directory not found/i.test(message)) {
    return 'missing-run';
  }
  if (/timed out|timeout/i.test(message)) return 'timeout';
  if (
    /is limited to|must be (an? )?(whole number|integer|between)|must look like|unknown .*setting|extension but|between 1 and 8|GIF export is limited/i.test(
      message,
    )
  ) {
    return 'validation';
  }
  return 'export';
}

function cloneJob(job: BatchJobResult): BatchJobResult {
  return {
    ...job,
    outputs: job.outputs.map((output) => ({
      ...output,
      stage: output.stage === null ? null : { ...output.stage },
      ...(output.compose === undefined ? {} : { compose: { ...output.compose } }),
    })),
  };
}

function writeManifestAtomic(manifestPath: string, manifest: BatchManifest): void {
  mkdirSync(dirname(manifestPath), { recursive: true });
  const temporary = `${manifestPath}.tmp-${process.pid}-${randomUUID()}`;
  try {
    writeFileSync(temporary, `${JSON.stringify(manifest, null, 2)}\n`);
    renameSync(temporary, manifestPath);
  } catch (error) {
    try {
      rmSync(temporary, { force: true });
    } catch {
      // Best effort cleanup of an incomplete manifest.
    }
    throw error;
  }
}

/**
 * Run a batch spec: validate, resolve paths, export stored runs through a
 * bounded scheduler, and return the manifest (also written to
 * `<outputRoot>/manifest.json`). Job failures and cancellation are recorded in
 * the manifest; only invalid input or an unwritable output directory throws.
 */
export async function runBatch(
  specInput: BatchSpec | string,
  options: RunBatchOptions = {},
): Promise<BatchManifest> {
  const concurrency = options.concurrency ?? BATCH_DEFAULT_CONCURRENCY;
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > BATCH_MAX_CONCURRENCY) {
    throw new BatchValidationError(
      `Batch concurrency must be a whole number between 1 and ${BATCH_MAX_CONCURRENCY}, got ${concurrency}.`,
    );
  }
  if (
    options.memoryBudgetMiB !== undefined &&
    (!Number.isInteger(options.memoryBudgetMiB) || options.memoryBudgetMiB < 1)
  ) {
    throw new BatchValidationError(
      `Batch memoryBudgetMiB must be a positive integer, got ${String(options.memoryBudgetMiB)}.`,
    );
  }
  const spec = typeof specInput === 'string' ? readBatchSpec(specInput) : parseBatchSpec(specInput);
  const baseDir = resolve(
    options.baseDir ??
      (typeof specInput === 'string' ? dirname(resolve(specInput)) : process.cwd()),
  );
  if (!existsSync(baseDir)) {
    throw new BatchValidationError(`Batch base directory not found: ${baseDir}.`);
  }
  let baseReal: string;
  try {
    baseReal = realpathSync(baseDir);
  } catch (error) {
    throw new BatchValidationError(`Batch base directory cannot be resolved: ${errorText(error)}`);
  }
  const outputRoot = resolve(baseDir, options.outputDir ?? spec.outputDir ?? 'artifacts/batch');
  assertContained(baseDir, baseReal, outputRoot, 'outputDir');
  for (let jobIndex = 0; jobIndex < spec.jobs.length; jobIndex += 1) {
    const job = spec.jobs[jobIndex]!;
    assertContained(baseDir, baseReal, resolve(baseDir, job.runDir), `jobs.${jobIndex}.runDir`);
  }
  mkdirSync(outputRoot, { recursive: true });
  assertRealContained(baseReal, outputRoot, 'outputDir');
  const lock = acquireBatchLock(outputRoot);
  try {
    const manifestPath = join(outputRoot, BATCH_MANIFEST_FILE);
    const resume = options.resume === true;
    const exporter: BatchExporter = options.exporter ?? exportRun;
    const identity = executionIdentityContext();
    const prior = readPriorManifest(manifestPath);

    const resolvedJobs: ResolvedJob[] = spec.jobs.map((job, jobIndex) => ({
      id: job.id,
      runDir: resolve(baseDir, job.runDir),
      outputs: resolveOutputs(spec, job, jobIndex, baseDir, outputRoot, identity, prior),
    }));
    const outputPaths = new Set<string>();
    for (const job of resolvedJobs) {
      for (const output of job.outputs) {
        if (outputPaths.has(output.outputPath)) {
          throw new BatchValidationError(`Duplicate output file: ${output.outputPath}`);
        }
        outputPaths.add(output.outputPath);
      }
    }
    const allResolvedOutputs = resolvedJobs.flatMap((job) => job.outputs);
    const schedulingBase =
      options.resourceHost === undefined
        ? planBatchConcurrency(
            concurrency,
            allResolvedOutputs,
            undefined,
            options.memoryBudgetMiB ?? null,
          )
        : planBatchConcurrency(
            concurrency,
            allResolvedOutputs,
            { ...options.resourceHost },
            options.memoryBudgetMiB ?? null,
          );
    const effectiveConcurrency = schedulingBase.effectiveConcurrency;
    const scheduling: BatchSchedulingInfo = {
      requestedConcurrency: concurrency,
      ...schedulingBase,
      autoWorkersReduced: effectiveConcurrency > 1,
    };

    const jobs: BatchJobResult[] = resolvedJobs.map((job) => ({
      id: job.id,
      runDir: job.runDir,
      status: 'pending',
      elapsedMs: 0,
      outputs: job.outputs.map((output) => ({
        name: output.name,
        format: output.format,
        quality: output.quality,
        stage: output.stage ?? null,
        ...(output.theme === undefined ? {} : { theme: output.theme }),
        ...(output.pace === undefined ? {} : { pace: output.pace }),
        ...(output.fps === undefined ? {} : { fps: output.fps }),
        ...(output.encoder === undefined ? {} : { encoder: output.encoder }),
        ...(output.workers === undefined ? {} : { workers: output.workers }),
        ...(output.gifPalette === undefined ? {} : { gifPalette: output.gifPalette }),
        status: 'pending',
        outputPath: output.outputPath,
        fingerprint: output.fingerprint,
        resumed: false,
        elapsedMs: 0,
      })),
    }));
    const totalOutputs = jobs.reduce((sum, job) => sum + job.outputs.length, 0);
    const createdAt = new Date().toISOString();
    const resumeEntries = resume ? prior.entries : new Map<string, ResumedEntry>();

    // Combine the caller's cancellation with an internal controller so a fatal
    // manifest write can stop in-flight exports too.
    const controller = new AbortController();
    const signal = controller.signal;
    const onExternalAbort = (): void => controller.abort();
    if (options.signal?.aborted) controller.abort();
    else options.signal?.addEventListener('abort', onExternalAbort, { once: true });

    const emit = (event: BatchProgressEvent): void => {
      try {
        options.onProgress?.(event);
      } catch {
        // A progress listener must never break an export.
      }
    };

    const snapshot = (statusOverride?: BatchManifestStatus): BatchManifest => {
      const all = jobs.flatMap((job) => job.outputs);
      const completedOutputs = all.filter((output) => output.status === 'completed').length;
      const failedOutputs = all.filter((output) => output.status === 'failed').length;
      const cancelledOutputs = all.filter((output) => output.status === 'cancelled').length;
      let status: BatchManifestStatus;
      if (statusOverride !== undefined) {
        status = statusOverride;
      } else if (failedOutputs > 0) {
        status = 'failed';
      } else if (signal.aborted || cancelledOutputs > 0) {
        status = 'cancelled';
      } else if (all.some((output) => output.status === 'pending' || output.status === 'running')) {
        status = 'running';
      } else {
        status = 'completed';
      }
      return {
        schemaVersion: 1,
        createdAt,
        updatedAt: new Date().toISOString(),
        status,
        outputDir: outputRoot,
        manifestPath,
        concurrency,
        effectiveConcurrency,
        scheduling,
        resume,
        totalOutputs,
        completedOutputs,
        failedOutputs,
        cancelledOutputs,
        jobs: jobs.map(cloneJob),
      };
    };

    let fatalError: unknown = null;
    const persist = (): void => {
      try {
        writeManifestAtomic(manifestPath, snapshot());
        lock.touch();
      } catch (error) {
        fatalError ??= error;
        controller.abort();
      }
    };

    const markOutputCancelled = (output: BatchOutputResult, message: string): void => {
      if (output.status === 'completed' || output.status === 'failed') return;
      output.status = 'cancelled';
      output.failureKind = 'cancelled';
      output.error = message;
    };

    const cancelPending = (message: string): void => {
      for (let index = 0; index < jobs.length; index += 1) {
        const job = jobs[index]!;
        const resolved = resolvedJobs[index]!;
        if (job.status !== 'pending') continue;
        job.status = 'cancelled';
        job.failureKind = 'cancelled';
        job.error = message;
        for (let outputIndex = 0; outputIndex < job.outputs.length; outputIndex += 1) {
          const output = job.outputs[outputIndex]!;
          const resolvedOutput = resolved.outputs[outputIndex]!;
          markOutputCancelled(output, message);
          emit({
            type: 'output-complete',
            jobId: job.id,
            outputName: resolvedOutput.name,
            status: output.status,
            outputPath: output.outputPath,
            resumed: false,
          });
        }
        emit({ type: 'job-complete', jobId: job.id, status: job.status });
      }
    };

    const overallProgress = (runningFraction: number): number => {
      const finished = jobs
        .flatMap((job) => job.outputs)
        .filter(
          (output) =>
            output.status === 'completed' ||
            output.status === 'failed' ||
            output.status === 'cancelled',
        ).length;
      if (totalOutputs === 0) return 1;
      return Math.max(0, Math.min(1, (finished + runningFraction) / totalOutputs));
    };

    /** Serialize jobs that share one run directory. */
    const runLocks = new Map<string, Promise<void>>();
    const withRunLock = async <T>(runDir: string, work: () => Promise<T>): Promise<T> => {
      const previous = runLocks.get(runDir) ?? Promise.resolve();
      let release: () => void = () => {};
      const gate = new Promise<void>((resolveGate) => {
        release = resolveGate;
      });
      const queued = previous.then(() => gate);
      runLocks.set(runDir, queued);
      await previous;
      try {
        return await work();
      } finally {
        release();
        if (runLocks.get(runDir) === queued) runLocks.delete(runDir);
      }
    };

    const executeJob = async (jobIndex: number): Promise<void> => {
      const job = resolvedJobs[jobIndex]!;
      const result = jobs[jobIndex]!;
      const jobStarted = performance.now();
      result.status = 'running';
      emit({ type: 'job-start', jobId: job.id, jobIndex, jobCount: resolvedJobs.length });

      try {
        if (signal.aborted) {
          result.status = 'cancelled';
          result.failureKind = 'cancelled';
          result.error = 'Batch cancelled.';
          for (const output of result.outputs) markOutputCancelled(output, 'Batch cancelled.');
          return;
        }

        await withRunLock(job.runDir, async () => {
          if (signal.aborted) {
            result.status = 'cancelled';
            result.failureKind = 'cancelled';
            result.error = 'Batch cancelled.';
            for (const output of result.outputs) markOutputCancelled(output, 'Batch cancelled.');
            return;
          }
          if (!existsSync(job.runDir)) {
            const message = `Run directory not found: ${job.runDir}.`;
            result.status = 'failed';
            result.failureKind = 'missing-run';
            result.error = message;
            for (const output of result.outputs) {
              output.status = 'failed';
              output.failureKind = 'missing-run';
              output.error = message;
            }
            return;
          }
          if (!isJourneyRun(job.runDir)) {
            const message = `"${job.runDir}" is not a Journey run (missing timeline.json or frames.json).`;
            result.status = 'failed';
            result.failureKind = 'missing-run';
            result.error = message;
            for (const output of result.outputs) {
              output.status = 'failed';
              output.failureKind = 'missing-run';
              output.error = message;
            }
            return;
          }

          let cancelled = false;
          for (let outputIndex = 0; outputIndex < job.outputs.length; outputIndex += 1) {
            const specOutput = job.outputs[outputIndex]!;
            const output = result.outputs[outputIndex]!;
            if (output.status !== 'pending') continue;
            if (signal.aborted || cancelled) {
              markOutputCancelled(output, 'Batch cancelled.');
              emit({
                type: 'output-complete',
                jobId: job.id,
                outputName: specOutput.name,
                status: output.status,
                outputPath: output.outputPath,
                resumed: false,
              });
              continue;
            }
            if (canResume(job.id, specOutput, resumeEntries)) {
              output.status = 'completed';
              output.resumed = true;
              output.elapsedMs = 0;
              try {
                output.bytes = statSync(output.outputPath).size;
              } catch {
                // The resume check already proved the file is readable; size is optional.
              }
              emit({
                type: 'output-complete',
                jobId: job.id,
                outputName: specOutput.name,
                status: output.status,
                outputPath: output.outputPath,
                resumed: true,
              });
              continue;
            }

            output.status = 'running';
            emit({ type: 'output-start', jobId: job.id, outputName: specOutput.name });
            let cacheHit = false;
            let compose: ComposeStats | undefined;
            // With more than one job active, auto/unspecified composition
            // worker threads would multiply encoders and oversubscribe the
            // CPU; one composition thread per concurrent export stays bounded.
            const workersSetting = specOutput.workers ?? 'auto';
            const workers =
              effectiveConcurrency > 1 && workersSetting === 'auto' ? 1 : specOutput.workers;
            const exportOptions: BatchExportOptions = {
              outputPath: specOutput.outputPath,
              format: specOutput.format,
              quality: specOutput.quality,
              ...(specOutput.theme === undefined ? {} : { theme: specOutput.theme }),
              ...(specOutput.pace === undefined ? {} : { pace: specOutput.pace }),
              ...(specOutput.fps === undefined ? {} : { fps: specOutput.fps }),
              ...(specOutput.encoder === undefined ? {} : { encoder: specOutput.encoder }),
              ...(workers === undefined ? {} : { workers }),
              ...(specOutput.gifPalette === undefined ? {} : { gifPalette: specOutput.gifPalette }),
              ...(specOutput.stage === undefined ? {} : { stage: specOutput.stage }),
              signal,
              onCache: (hit) => {
                cacheHit = hit;
              },
              onStats: (stats) => {
                compose = stats;
              },
              onProgress: (fraction) => {
                emit({
                  type: 'output-progress',
                  jobId: job.id,
                  outputName: specOutput.name,
                  fraction,
                  overall: overallProgress(fraction),
                });
              },
            };
            const outputStarted = performance.now();
            const existedBefore = existsSync(specOutput.outputPath);
            try {
              const producedPath = await exporter(job.runDir, exportOptions);
              if (!isWithinPath(outputRoot, resolve(producedPath))) {
                throw new Error(
                  `Exporter returned a path outside the output directory: ${producedPath}`,
                );
              }
              let producedStat: ReturnType<typeof statSync>;
              try {
                producedStat = statSync(producedPath);
              } catch {
                throw new Error(
                  `Exporter reported success but its output is missing: ${producedPath}`,
                );
              }
              if (!producedStat.isFile() || producedStat.size === 0) {
                throw new Error(`Exporter produced an empty or non-file output: ${producedPath}`);
              }
              output.status = 'completed';
              output.outputPath = producedPath;
              output.elapsedMs = Math.round(performance.now() - outputStarted);
              output.cacheHit = cacheHit;
              if (compose !== undefined) output.compose = { ...compose };
              output.bytes = producedStat.size;
            } catch (error) {
              // Clean up a partial new output; an existing previously owned file
              // is left alone so a failed re-export cannot silently delete it.
              if (!existedBefore) removePartialOutput(outputRoot, specOutput.outputPath);
              const kind = classifyBatchExportError(error, signal.aborted);
              output.elapsedMs = Math.round(performance.now() - outputStarted);
              output.failureKind = kind;
              output.error = errorText(error);
              if (kind === 'cancelled') {
                output.status = 'cancelled';
                cancelled = true;
              } else {
                output.status = 'failed';
              }
            }
            emit({
              type: 'output-complete',
              jobId: job.id,
              outputName: specOutput.name,
              status: output.status,
              outputPath: output.outputPath,
              resumed: output.resumed,
            });
          }
        });
      } finally {
        // Read through a typed local: assignments inside the async closures above
        // are not visible to control-flow narrowing here.
        const currentStatus = result.status as BatchJobStatus;
        // Any output that never started (cancelled or skipped path) is settled.
        if (currentStatus === 'running' || currentStatus === 'pending') {
          for (let outputIndex = 0; outputIndex < result.outputs.length; outputIndex += 1) {
            const output = result.outputs[outputIndex]!;
            if (output.status === 'pending' || output.status === 'running') {
              markOutputCancelled(output, 'Batch cancelled.');
              emit({
                type: 'output-complete',
                jobId: result.id,
                outputName: output.name,
                status: output.status,
                outputPath: output.outputPath,
                resumed: false,
              });
            }
          }
          if (result.outputs.every((output) => output.status === 'completed')) {
            result.status = 'completed';
          } else if (result.outputs.some((output) => output.status === 'failed')) {
            result.status = 'failed';
            const first = result.outputs.find((output) => output.status === 'failed');
            if (first?.failureKind !== undefined) result.failureKind = first.failureKind;
            if (first?.error !== undefined) result.error = first.error;
          } else {
            result.status = 'cancelled';
            result.failureKind = 'cancelled';
            result.error = 'Batch cancelled.';
          }
        } else if (currentStatus === 'failed' && result.failureKind === undefined) {
          const first = result.outputs.find((output) => output.status === 'failed');
          if (first?.failureKind !== undefined) result.failureKind = first.failureKind;
          if (first?.error !== undefined) result.error = first.error;
        }
        result.elapsedMs = Math.round(performance.now() - jobStarted);
        emit({ type: 'job-complete', jobId: result.id, status: result.status });
        persist();
      }
    };

    let nextJob = 0;
    const worker = async (): Promise<void> => {
      while (!fatalError) {
        if (signal.aborted) {
          cancelPending('Batch cancelled.');
          return;
        }
        const index = nextJob;
        nextJob += 1;
        if (index >= resolvedJobs.length) return;
        await executeJob(index);
      }
    };

    try {
      const workerCount = Math.min(effectiveConcurrency, resolvedJobs.length);
      await Promise.all(Array.from({ length: workerCount }, () => worker()));
      if (signal.aborted) cancelPending('Batch cancelled.');
    } finally {
      options.signal?.removeEventListener('abort', onExternalAbort);
    }

    const finalManifest = snapshot();
    try {
      writeManifestAtomic(manifestPath, finalManifest);
    } catch (error) {
      fatalError ??= error;
    }
    if (fatalError !== null) {
      throw new Error(`Could not write the batch manifest: ${errorText(fatalError)}`);
    }
    emit({
      type: 'batch-complete',
      status: finalManifest.status,
      manifestPath,
    });
    return finalManifest;
  } finally {
    lock.release();
  }
}
