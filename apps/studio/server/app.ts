import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import {
  createReadStream,
  existsSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
} from 'node:fs';
import { basename, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import fastifyStatic from '@fastify/static';
import {
  CORE_VERSION,
  aiProviderFromEnv,
  applyDesktopProjectToRun,
  DEFAULT_EXPLORER_OPTIONS,
  describeAiEndpoint,
  discover,
  exportRun,
  listRuns,
  plan,
  previewProject,
  recordProject,
  validateProject,
  writeDesktopProjection,
  type ResolvedPresentationVariant,
  type RunManifest,
} from '@journey/core';
import {
  DEFAULT_PRESENTATION,
  anyProjectSchema,
  desktopProjectSchema,
  parseAgentSession,
  projectSchema,
  type AnyJourneyProject,
  type JourneyProject,
} from '@journey/protocol';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { z } from 'zod';
import type {
  ComposeDiagnostics,
  CreateRunRequest,
  CreateRunResponse,
  ExportRequest,
  ExportResponse,
  JobEvent,
  JobResult,
  OpenSessionResponse,
  PlanJobResponse,
  PlanRequest,
  PresentationDiagnosticsResponse,
  PresentationVariantsResponse,
  RunSummary,
  SessionSummary,
} from '../shared/types.js';
import {
  StudioPresentationError,
  buildRunDiagnostics,
  listPresentationVariantInfos,
  readStoredPresentation,
  resolveVariantForExport,
} from './presentation.js';
import {
  StudioBatchConflictError,
  StudioBatchManager,
  StudioBatchNotFoundError,
  StudioBatchValidationError,
  type StudioBatchRequest,
} from './batches.js';
import { buildWarnings, toProbeDiagnostics, toRunDetail, toRunSummary } from './diagnostics.js';
import { JobManager, type Job } from './jobs.js';
import { PreviewScheduler } from './preview-scheduler.js';
import { ProjectStore } from './projects.js';

export interface StudioServerOptions {
  port?: number | undefined;
  host?: string | undefined;
  /** Directory containing per-run artifacts (default: ./artifacts/runs). */
  runsDir?: string | undefined;
  /** Directory for saved Studio projects (default: ./artifacts/projects). */
  projectsDir?: string | undefined;
  /** Built Studio UI directory. */
  uiDir?: string | undefined;
  logger?: boolean | undefined;
  openBrowser?: boolean | undefined;
  /**
   * When false, preview jobs run headless (for CI and harnesses without a display).
   * The interactive Studio default is a visible browser (`true`).
   */
  previewHeaded?: boolean | undefined;
}

export interface StudioServerHandle {
  url: string;
  app: FastifyInstance;
  close: () => Promise<void>;
}

const httpUrl = z
  .string()
  .min(1)
  .refine((value) => {
    try {
      const url = new URL(value);
      return url.protocol === 'http:' || url.protocol === 'https:';
    } catch {
      return false;
    }
  }, 'Must be an http(s) URL');

const browserEngineSchema = z.enum(['chromium', 'auto', 'blood']);

const planRequestSchema = z.object({
  url: httpUrl,
  goal: z.string().max(500).optional(),
  mode: z.enum(['automatic', 'ai']).default('automatic'),
  /** Browser engine (ADR 0011); Chromium unless explicitly requested. */
  engine: browserEngineSchema.optional(),
  /** Discovery budgets; omitted means the explorer defaults (10 pages, depth 2, 60 s). */
  maxPages: z.number().int().min(1).max(100).optional(),
  maxDepth: z.number().int().min(0).max(10).optional(),
  timeoutSeconds: z.number().int().min(1).max(600).optional(),
  /** Serialized step targets the user excluded in the application map. */
  exclude: z.array(z.string().max(500)).max(200).optional(),
});

const discoverRequestSchema = z.object({
  url: httpUrl,
  /** Optional objective; orders discovery toward relevant pages and reports coverage. */
  goal: z.string().max(500).optional(),
  /** Browser engine (ADR 0011); Chromium unless explicitly requested. */
  engine: browserEngineSchema.optional(),
  maxPages: z.number().int().min(1).max(100).optional(),
  maxDepth: z.number().int().min(0).max(10).optional(),
  timeoutSeconds: z.number().int().min(1).max(600).optional(),
});

const createRunSchema = z.object({
  project: projectSchema,
  kind: z.enum(['preview', 'record']),
  theme: z.enum(['light', 'dark']).optional(),
  pace: z.enum(['fast', 'normal', 'slow']).optional(),
  allowConsequentialActions: z.boolean().optional(),
});

const studioBatchRequestSchema = z.strictObject({
  jobs: z
    .array(
      z.strictObject({
        runId: z.string().min(1).max(200),
        outputs: z.array(z.unknown()).min(1).max(12).optional(),
      }),
    )
    .min(1)
    .max(100),
  defaults: z.unknown().optional(),
  concurrency: z.number().int().min(1).max(4).optional(),
  memoryBudgetMiB: z.number().int().min(1).max(65_536).optional(),
  resume: z.boolean().optional(),
});

const exportSchema = z.object({
  /** Built-in presentation variant id; explicit fields override its defaults. */
  variant: z.string().trim().min(1).max(80).optional(),
  theme: z.enum(['light', 'dark']).optional(),
  pace: z.enum(['fast', 'normal', 'slow']).optional(),
  format: z.enum(['mp4', 'webm', 'gif']).optional(),
  fps: z.number().int().min(1).max(120).optional(),
  motion: z.enum(['smooth', 'none']).optional(),
  // Draft previews re-render stored frames without opening a browser.
  quality: z.enum(['draft', 'balanced', 'high']).optional(),
  /** Explicit preview request; draft quality implies preview unless overridden. */
  preview: z.boolean().optional(),
  stage: z
    .object({
      width: z.number().int().min(320).max(7680),
      height: z.number().int().min(240).max(4320),
    })
    .optional(),
});

/** A save-directory name: no separators, no traversal, no leading dot. */
const RUN_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;

const projectBodySchema = z.object({
  project: anyProjectSchema,
  /** Projected desktop run whose stored project and timeline the save updates. */
  runId: z.string().regex(RUN_ID_PATTERN).optional(),
});

/** Build the Studio API without listening, for tests and embedding. */
export async function createStudioServer(
  options: StudioServerOptions = {},
): Promise<FastifyInstance> {
  const runsDir = options.runsDir ?? join(process.cwd(), 'artifacts', 'runs');
  const projectsDir = options.projectsDir ?? join(process.cwd(), 'artifacts', 'projects');
  const uiDir = options.uiDir ?? fileURLToPath(new URL('../../dist', import.meta.url));

  const app = Fastify({ logger: options.logger ?? false });
  const jobs = new JobManager();
  const previews = new PreviewScheduler();
  const batches = new StudioBatchManager({ runsDir });
  // preClose runs before Fastify drains connections. onClose would run only
  // after the sockets close - and an open SSE stream stays open for exactly as
  // long as its job runs, which is the case shutdown must interrupt.
  app.addHook('preClose', async () => {
    const drained = await jobs.shutdown();
    await batches.shutdown();
    // A job that ignored its abort signal must not keep the process alive
    // forever: after the bounded drain, drop the remaining connections.
    if (!drained) app.server.closeAllConnections();
  });
  const projects = new ProjectStore(projectsDir);
  const previewHeaded = options.previewHeaded !== false;
  const sessionToken = randomUUID();
  // An ephemeral port (0) is only known after listen, so it is not pinned.
  const expectedPort = options.port === 0 ? null : (options.port ?? 4317);

  // DNS-rebinding and CSRF protection for the local API.
  app.addHook('onRequest', async (request, reply) => {
    if (!hostAllowed(request.headers.host, expectedPort)) {
      return reply.code(403).send({ error: 'Unexpected Host header.' });
    }
    if (!isMutating(request.method)) return;
    // A missing Origin is allowed: non-browser clients do not send one, and
    // the session token is the CSRF barrier. A present but empty, null,
    // malformed or non-loopback Origin is refused.
    const origin = request.headers.origin;
    if (origin !== undefined && !originAllowed(origin)) {
      return reply.code(403).send({ error: 'Cross-origin request refused.' });
    }
    if (request.headers['x-journey-token'] !== sessionToken) {
      return reply.code(403).send({ error: 'Missing or invalid session token.' });
    }
  });

  // Thrown route errors must use the same { error } envelope the UI reads;
  // Fastify's default body has a different shape.
  app.setErrorHandler((error: Error & { statusCode?: number }, _request, reply) => {
    const statusCode =
      error.statusCode && error.statusCode >= 400 && error.statusCode < 500
        ? error.statusCode
        : 500;
    return reply.code(statusCode).send({ error: error.message });
  });

  app.get('/api/health', async () => {
    const ai = aiProviderFromEnv();
    const endpoint = ai ? describeAiEndpoint(ai.baseUrl) : null;
    return {
      ok: true,
      service: 'journey-studio',
      version: CORE_VERSION,
      ai: {
        configured: Boolean(ai),
        endpoint: endpoint?.origin ?? null,
        local: endpoint?.local ?? false,
      },
    };
  });

  app.get('/api/session', async () => ({ token: sessionToken }));

  app.post<{ Body: PlanRequest }>('/api/plan', async (request, reply) => {
    const body = parseBody(planRequestSchema, request.body, reply);
    if (!body) return;
    // Planning is a job like preview and record: the UI can cancel the browser
    // work instead of waiting for it, and shutdown aborts it.
    const job = jobs.create('plan');
    jobs.emit(job, { type: 'log', message: `Planning ${new URL(body.url).hostname}` });
    jobs.track(
      job,
      (async () => {
        try {
          const result = await plan({
            url: body.url,
            goal: body.goal,
            mode: body.mode,
            ai: aiProviderFromEnv(),
            signal: job.controller.signal,
            explorerMaxPages: body.maxPages,
            explorerMaxDepth: body.maxDepth,
            browserEngine: body.engine,
            ...(body.exclude ? { exclude: body.exclude } : {}),
            ...(body.timeoutSeconds === undefined
              ? {}
              : { explorerTimeoutMs: body.timeoutSeconds * 1_000 }),
          });
          const project: JourneyProject = projectSchema.parse({
            schemaVersion: 1,
            name: `${new URL(body.url).hostname} demonstration`,
            target: { url: body.url },
            presentation: DEFAULT_PRESENTATION,
            steps: result.steps,
          });
          jobs.complete(job, {
            plan: {
              project,
              planner: result.planner,
              notes: result.notes,
              browserEngine: result.engine?.engine ?? null,
              browserEngineRequested: result.engine?.requested ?? null,
              browserEngineReason: result.engine?.reason ?? null,
            },
          });
        } catch (error) {
          jobs.fail(job, error);
        }
      })(),
    );
    const response: PlanJobResponse = { jobId: job.id };
    return reply.code(202).send(response);
  });

  app.post('/api/discover', async (request, reply) => {
    const body = parseBody(discoverRequestSchema, request.body, reply);
    if (!body) return;
    return discover(body.url, {
      ...DEFAULT_EXPLORER_OPTIONS,
      maxPages: body.maxPages ?? DEFAULT_EXPLORER_OPTIONS.maxPages,
      maxDepth: body.maxDepth ?? DEFAULT_EXPLORER_OPTIONS.maxDepth,
      browserEngine: body.engine,
      ...(body.goal?.trim() ? { objective: body.goal } : {}),
      ...(body.timeoutSeconds === undefined ? {} : { timeoutMs: body.timeoutSeconds * 1_000 }),
    });
  });

  app.get('/api/runs', async () => ({
    runs: listRuns(runsDir).map((manifest): RunSummary => toRunSummary(manifest)),
  }));

  const findRun = (id: string): RunManifest | undefined =>
    listRuns(runsDir).find((run) => run.id === id);

  app.get<{ Params: { id: string } }>('/api/runs/:id', async (request, reply) => {
    const manifest = findRun(request.params.id);
    if (!manifest) return reply.code(404).send({ error: 'Run not found.' });
    return toRunDetail(manifest);
  });

  // Presentation variants come from the same core presets the CLI uses.
  app.get('/api/presentation-variants', async (request, reply) => {
    const query = request.query as { runId?: unknown };
    const runId = typeof query.runId === 'string' && query.runId !== '' ? query.runId : undefined;
    if (runId !== undefined && !RUN_ID_PATTERN.test(runId)) {
      return reply.code(400).send({ error: 'Invalid run id.' });
    }
    let presentation;
    if (runId !== undefined) {
      const manifest = findRun(runId);
      if (!manifest) return reply.code(404).send({ error: 'Run not found.' });
      presentation = readStoredPresentation(resolve(runsDir, manifest.id)) ?? undefined;
    }
    const response: PresentationVariantsResponse = listPresentationVariantInfos(presentation);
    return response;
  });

  // Presentation diagnostics with explicit evidence coverage for one run.
  app.get<{ Params: { id: string }; Querystring: { variant?: string } }>(
    '/api/runs/:id/diagnostics',
    async (request, reply) => {
      const manifest = findRun(request.params.id);
      if (!manifest) return reply.code(404).send({ error: 'Run not found.' });
      const rawVariant = request.query.variant;
      if (rawVariant !== undefined && (typeof rawVariant !== 'string' || rawVariant === '')) {
        return reply.code(400).send({ error: 'Invalid presentation variant.' });
      }
      try {
        const response: PresentationDiagnosticsResponse = buildRunDiagnostics(
          manifest.id,
          resolve(runsDir, manifest.id),
          rawVariant,
        );
        return response;
      } catch (error) {
        if (error instanceof StudioPresentationError) {
          return reply.code(error.statusCode).send({ error: error.message });
        }
        throw error;
      }
    },
  );

  app.get<{ Params: { id: string } }>('/api/runs/:id/video', (request, reply) => {
    const manifest = findRun(request.params.id);
    if (!manifest) return reply.code(404).send({ error: 'Run not found.' });
    const videoPath = resolveRunVideo(runsDir, manifest);
    if (!videoPath) return reply.code(404).send({ error: 'This run has no exported video.' });
    return sendVideo(request, reply, videoPath);
  });

  const PREVIEW_FILE_PATTERN = /^preview-[a-f0-9-]+\.(mp4|webm|gif)$/i;
  app.get<{ Params: { id: string; file: string } }>(
    '/api/runs/:id/previews/:file',
    (request, reply) => {
      const manifest = findRun(request.params.id);
      if (!manifest) return reply.code(404).send({ error: 'Run not found.' });
      const file = request.params.file;
      if (!PREVIEW_FILE_PATTERN.test(file) || basename(file) !== file) {
        return reply.code(404).send({ error: 'Preview not found.' });
      }
      const runDir = resolve(runsDir, manifest.id);
      const previewDir = resolve(runDir, 'previews');
      const candidate = resolve(previewDir, file);
      const rel = relative(previewDir, candidate);
      if (rel !== file || isAbsolute(rel) || !existsSync(candidate)) {
        return reply.code(404).send({ error: 'Preview not found.' });
      }
      try {
        if (!statSync(candidate).isFile()) {
          return reply.code(404).send({ error: 'Preview not found.' });
        }
      } catch {
        return reply.code(404).send({ error: 'Preview not found.' });
      }
      return sendVideo(request, reply, candidate);
    },
  );

  app.post<{ Params: { id: string }; Body: ExportRequest }>(
    '/api/runs/:id/export',
    async (request, reply) => {
      const manifest = findRun(request.params.id);
      if (!manifest) return reply.code(404).send({ error: 'Run not found.' });
      const body = parseBody(exportSchema, request.body ?? {}, reply);
      if (!body) return;

      // Precedence: explicit request fields, then variant defaults, then the
      // standard export defaults. Unknown variant ids fail before a job starts.
      let resolvedVariant: ResolvedPresentationVariant | undefined;
      if (body.variant !== undefined) {
        try {
          resolvedVariant = resolveVariantForExport(body.variant, resolve(runsDir, manifest.id));
        } catch (error) {
          if (error instanceof StudioPresentationError) {
            return reply.code(error.statusCode).send({ error: error.message });
          }
          throw error;
        }
      }
      const variantOptions = resolvedVariant?.exportOptions;
      const job = jobs.create('export');
      const quality =
        body.quality ?? variantOptions?.quality ?? (body.preview === true ? 'draft' : 'balanced');
      const format = body.format ?? variantOptions?.format ?? 'mp4';
      const theme = body.theme ?? variantOptions?.theme;
      const fps = body.fps ?? variantOptions?.fps;
      const motion = body.motion ?? variantOptions?.motion;
      const pace = body.pace ?? variantOptions?.pace;
      const stage = body.stage ?? variantOptions?.stage;
      // Draft previews never replace canonical run artifacts: they get a
      // unique file under previews/ and exportRun leaves run.json alone.
      const preview = body.preview === true || quality === 'draft';
      const executeExport = async (): Promise<void> => {
        try {
          const runDir = join(runsDir, manifest.id);
          const outputPath = preview
            ? join(runDir, 'previews', `preview-${job.id}.${format}`)
            : undefined;
          let compose: ComposeDiagnostics | undefined;
          let cacheHit = false;
          let resultInfo:
            | {
                durationMs: number;
                width: number;
                height: number;
                fps: number;
                frames: number;
              }
            | undefined;
          const videoPath = await exportRun(runDir, {
            ...(outputPath === undefined ? {} : { outputPath }),
            ...(preview ? { preview: true } : {}),
            theme,
            pace,
            format,
            fps,
            quality,
            ...(motion === undefined ? {} : { motion }),
            ...(stage === undefined ? {} : { stage }),
            signal: job.controller.signal,
            onCache: (hit) => {
              cacheHit = hit;
              if (hit) {
                jobs.emit(job, {
                  type: 'progress',
                  message: 'Reused a cached export for identical inputs',
                  progress: 1,
                });
              }
            },
            onStats: (stats) => {
              compose = stats;
            },
            onResult: (info) => {
              resultInfo = info;
            },
            onProgress: (fraction) =>
              jobs.emit(job, {
                type: 'progress',
                message: 'Composing video',
                progress: fraction,
              }),
          });
          const refreshed = findRun(manifest.id);
          const probe = toProbeDiagnostics(refreshed?.browserEngineProbe);
          const warnings = buildWarnings({
            status: refreshed?.status,
            failureStage: refreshed?.failureStage,
            error: refreshed?.error,
            probe,
            probeError: refreshed?.browserEngineProbeError,
            quality,
            cacheHit,
          });
          const durationMs = resultInfo?.durationMs ?? refreshed?.durationMs;
          const output = resultInfo
            ? {
                width: resultInfo.width,
                height: resultInfo.height,
                fps: resultInfo.fps,
                frames: resultInfo.frames,
              }
            : refreshed?.output;
          const result: JobResult = {
            runId: manifest.id,
            videoPath,
            ...(durationMs == null ? {} : { durationMs }),
            ...(output === undefined ? {} : { output }),
            ...(compose === undefined ? {} : { compose }),
            ...(preview
              ? {
                  preview: true,
                  previewOfRunId: manifest.id,
                  previewUrl: `/api/runs/${encodeURIComponent(manifest.id)}/previews/${encodeURIComponent(basename(videoPath))}`,
                  canonicalManifestUnchanged: true,
                }
              : {}),
            cacheHit,
            quality,
            format,
            ...(resolvedVariant === undefined
              ? {}
              : { presentationVariant: resolvedVariant.variantId }),
            ...(warnings.length > 0 ? { warnings } : {}),
          };
          jobs.complete(job, result);
        } catch (error) {
          jobs.fail(job, error);
        }
      };
      if (preview) {
        jobs.emit(job, { type: 'progress', message: 'Queued draft preview', progress: 0 });
        jobs.track(
          job,
          previews
            .schedule(
              {
                id: job.id,
                key: manifest.id,
                signal: job.controller.signal,
                abort: () => job.controller.abort(),
              },
              executeExport,
            )
            .catch((error: unknown) => {
              if (job.status === 'running') jobs.fail(job, error);
            }),
        );
      } else {
        jobs.track(job, executeExport());
      }
      const response: ExportResponse = { jobId: job.id };
      return reply.code(202).send(response);
    },
  );

  app.post<{ Body: CreateRunRequest }>('/api/runs', async (request, reply) => {
    const body = parseBody(createRunSchema, request.body, reply);
    if (!body) return;

    // Reject an invalid plan before a job (and a browser) starts.
    const errors = validateProject(body.project, {
      allowConsequentialActions: body.allowConsequentialActions,
    }).filter((issue) => issue.severity === 'error');
    if (errors.length > 0) {
      return reply.code(400).send({ error: errors.map((issue) => issue.message).join(' ') });
    }

    const job = jobs.create(body.kind);
    jobs.track(job, executeRun(job, body, body.project, { jobs, runsDir, previewHeaded }));
    const response: CreateRunResponse = { jobId: job.id };
    return reply.code(202).send(response);
  });

  app.get('/api/batches', async () => ({ batches: batches.list() }));

  const sendBatchError = (reply: FastifyReply, error: unknown) => {
    if (error instanceof StudioBatchValidationError) {
      return reply.code(400).send({ error: error.message });
    }
    if (error instanceof StudioBatchNotFoundError) {
      return reply.code(404).send({ error: error.message });
    }
    if (error instanceof StudioBatchConflictError) {
      return reply.code(409).send({ error: error.message });
    }
    throw error;
  };

  app.post('/api/batches', async (request, reply) => {
    const body = parseBody(studioBatchRequestSchema, request.body, reply);
    if (!body) return;
    try {
      return reply.code(202).send(batches.create(body as StudioBatchRequest));
    } catch (error) {
      return sendBatchError(reply, error);
    }
  });

  app.get<{ Params: { id: string } }>('/api/batches/:id', async (request, reply) => {
    try {
      return batches.get(request.params.id);
    } catch (error) {
      return sendBatchError(reply, error);
    }
  });

  app.post<{ Params: { id: string } }>('/api/batches/:id/cancel', async (request, reply) => {
    try {
      return reply.code(202).send(batches.cancel(request.params.id));
    } catch (error) {
      return sendBatchError(reply, error);
    }
  });

  app.post<{ Params: { id: string } }>('/api/batches/:id/resume', async (request, reply) => {
    try {
      return reply.code(202).send(batches.resume(request.params.id));
    } catch (error) {
      return sendBatchError(reply, error);
    }
  });

  app.get<{ Params: { id: string; jobId: string; outputName: string } }>(
    '/api/batches/:id/outputs/:jobId/:outputName',
    (request, reply) => {
      try {
        const filePath = batches.outputFile(
          request.params.id,
          request.params.jobId,
          request.params.outputName,
        );
        return sendVideo(request, reply, filePath);
      } catch (error) {
        return sendBatchError(reply, error);
      }
    },
  );

  app.get('/api/jobs', async () => ({ jobs: jobs.list() }));

  app.get<{ Params: { id: string } }>('/api/jobs/:id', async (request, reply) => {
    const job = jobs.get(request.params.id);
    if (!job) return reply.code(404).send({ error: 'Job not found.' });
    return jobs.summary(job);
  });

  app.post<{ Params: { id: string } }>('/api/jobs/:id/cancel', async (request, reply) => {
    const cancelled = jobs.cancel(request.params.id);
    if (!cancelled) return reply.code(409).send({ error: 'Job is not running.' });
    return { cancelled: true };
  });

  app.get<{ Params: { id: string } }>('/api/jobs/:id/events', (request, reply) => {
    const job = jobs.get(request.params.id);
    if (!job) return reply.code(404).send({ error: 'Job not found.' });

    reply.hijack();
    const raw = reply.raw;
    raw.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    const write = (event: JobEvent) => raw.write(`data: ${JSON.stringify(event)}\n\n`);
    for (const event of job.events) write(event);

    if (job.status !== 'running') {
      raw.end();
      return reply;
    }

    const listener = (event: JobEvent) => {
      write(event);
      if (event.type === 'done') {
        job.emitter.off('event', listener);
        raw.end();
      }
    };
    job.emitter.on('event', listener);
    request.raw.on('close', () => job.emitter.off('event', listener));
    return reply;
  });

  const sessionSummary = (id: string): SessionSummary | null => {
    if (!RUN_ID_PATTERN.test(id)) return null;
    const runDir = resolve(runsDir, id);
    const sessionPath = join(runDir, 'session.json');
    if (!existsSync(sessionPath)) return null;
    try {
      if (statSync(sessionPath).size > MAX_SESSION_BYTES) return null;
      const session = parseAgentSession(JSON.parse(readFileSync(sessionPath, 'utf8')));
      const projectPath = join(runDir, 'demo.journey.json');
      let projected = false;
      let steps = 0;
      let redactedEntries = 0;
      if (existsSync(projectPath) && statSync(projectPath).size <= MAX_SESSION_BYTES) {
        const parsed = desktopProjectSchema.safeParse(
          JSON.parse(readFileSync(projectPath, 'utf8')),
        );
        if (parsed.success) {
          projected = true;
          steps = parsed.data.steps.length;
          redactedEntries = parsed.data.source?.redaction.redactedEntries ?? 0;
        }
      }
      const manifest = listRuns(runsDir).find((run) => run.id === id);
      let frames = manifest?.frames ?? 0;
      if (!projected) {
        const recordingPath = join(runDir, 'recording.json');
        if (existsSync(recordingPath) && statSync(recordingPath).size <= MAX_SESSION_BYTES) {
          const recording = JSON.parse(readFileSync(recordingPath, 'utf8')) as { frames?: unknown };
          if (typeof recording.frames === 'number' && Number.isInteger(recording.frames)) {
            frames = recording.frames;
          }
        }
      }
      return {
        id,
        sessionId: session.id,
        instruction: session.instruction,
        platform: session.platform,
        createdAt: session.createdAt,
        ...(session.outcome === undefined ? {} : { outcome: session.outcome }),
        projected,
        steps,
        frames,
        redactedEntries,
        video: manifest?.video ?? null,
      };
    } catch {
      return null;
    }
  };

  app.get('/api/sessions', async () => {
    const sessions: SessionSummary[] = [];
    if (existsSync(runsDir)) {
      for (const entry of readdirSync(runsDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const summary = sessionSummary(entry.name);
        if (summary !== null) sessions.push(summary);
      }
    }
    return {
      sessions: sessions.sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    };
  });

  app.post<{ Params: { id: string } }>('/api/sessions/:id/open', async (request, reply) => {
    const id = request.params.id;
    if (!RUN_ID_PATTERN.test(id)) return reply.code(400).send({ error: 'Invalid session id.' });
    const runDir = resolve(runsDir, id);
    const sessionPath = join(runDir, 'session.json');
    if (!existsSync(sessionPath)) return reply.code(404).send({ error: 'Session not found.' });
    try {
      const projectPath = join(runDir, 'demo.journey.json');
      if (existsSync(projectPath)) {
        const parsed = anyProjectSchema.safeParse(JSON.parse(readFileSync(projectPath, 'utf8')));
        if (!parsed.success) {
          return reply.code(422).send({ error: 'The projected project file is invalid.' });
        }
        const response: OpenSessionResponse = { project: parsed.data, runId: id };
        return response;
      }
      // A raw recording is projected on first open; frames are copied into a
      // new run directory, never re-recorded.
      const sessionRaw = JSON.parse(readFileSync(sessionPath, 'utf8')) as unknown;
      parseAgentSession(sessionRaw);
      const written = writeDesktopProjection(sessionRaw, runDir, { outputDir: runsDir });
      const response: OpenSessionResponse = {
        project: written.project,
        runId: basename(written.runDir),
      };
      return response;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return reply.code(422).send({ error: message });
    }
  });

  app.get('/api/projects', async () => ({ projects: projects.list() }));

  const applyRunEdit = (
    runId: string,
    project: AnyJourneyProject,
  ): { project: AnyJourneyProject } | { error: string; statusCode: number } => {
    if (project.schemaVersion !== 2) {
      return { error: 'Only desktop projects can update a run.', statusCode: 400 };
    }
    const manifest = findRun(runId);
    if (!manifest) return { error: 'Run not found.', statusCode: 404 };
    if (manifest.source !== 'desktop') {
      return {
        error: 'Only projected desktop runs accept edited desktop projects.',
        statusCode: 400,
      };
    }
    try {
      return { project: applyDesktopProjectToRun(join(runsDir, manifest.id), project).project };
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error), statusCode: 400 };
    }
  };

  app.get<{ Params: { id: string } }>('/api/projects/:id', async (request, reply) => {
    const project = projects.get(request.params.id);
    if (!project) return reply.code(404).send({ error: 'Project not found.' });
    const runId = projects.runIdFor(request.params.id);
    return { project, ...(runId === null ? {} : { runId }) };
  });

  app.post('/api/projects', async (request, reply) => {
    const body = parseBody(projectBodySchema, request.body, reply);
    if (!body) return;
    let project = body.project;
    if (body.runId !== undefined) {
      const applied = applyRunEdit(body.runId, project);
      if ('error' in applied) return reply.code(applied.statusCode).send({ error: applied.error });
      project = applied.project;
    }
    return reply.code(201).send(projects.save(project, undefined, body.runId));
  });

  app.put<{ Params: { id: string } }>('/api/projects/:id', async (request, reply) => {
    const body = parseBody(projectBodySchema, request.body, reply);
    if (!body) return;
    if (!projects.get(request.params.id)) {
      return reply.code(404).send({ error: 'Project not found.' });
    }
    let project = body.project;
    if (body.runId !== undefined) {
      const applied = applyRunEdit(body.runId, project);
      if ('error' in applied) return reply.code(applied.statusCode).send({ error: applied.error });
      project = applied.project;
    }
    return projects.save(project, request.params.id, body.runId);
  });

  app.delete<{ Params: { id: string } }>('/api/projects/:id', async (request, reply) => {
    if (!projects.remove(request.params.id)) {
      return reply.code(404).send({ error: 'Project not found.' });
    }
    return reply.code(204).send();
  });

  if (existsSync(uiDir)) {
    await app.register(fastifyStatic, { root: uiDir, wildcard: false });
    app.setNotFoundHandler((request, reply) => {
      if (request.url.startsWith('/api/')) {
        return reply.code(404).send({ error: 'Not found.' });
      }
      return reply.type('text/html').send(readFileSync(join(uiDir, 'index.html')));
    });
  } else {
    app.get('/', async () => ({
      service: 'journey-studio',
      message: 'The Studio UI is not built. Run: pnpm --filter @journey/studio build',
    }));
  }

  return app;
}

/** Create and start the Studio server, optionally opening a browser. */
export async function startStudioServer(
  options: StudioServerOptions = {},
): Promise<StudioServerHandle> {
  const port = options.port ?? Number(process.env.JOURNEY_STUDIO_PORT ?? 4317);
  const host = options.host ?? '127.0.0.1';
  // Studio has no network authentication: its token and Origin checks assume
  // the caller is on this machine. A non-loopback bind would expose it.
  if (!isLoopbackHost(host)) {
    throw new Error(
      `Studio only binds to loopback hosts (127.0.0.1 or ::1), got "${host}". It has no network authentication.`,
    );
  }
  const app = await createStudioServer({ ...options, port, host });
  await app.listen({ host, port });
  // Report the port that was actually bound (an ephemeral port is only known
  // after listen).
  const address = app.server.address();
  const boundPort = typeof address === 'object' && address !== null ? address.port : port;
  const displayHost = host === '::1' ? '[::1]' : host;
  const url = `http://${displayHost}:${boundPort}`;
  if (options.openBrowser) openInBrowser(url);
  return { url, app, close: () => app.close() };
}

/** True for the addresses that mean "this machine only". */
export function isLoopbackHost(host: string): boolean {
  return host === '127.0.0.1' || host === '::1' || host === 'localhost';
}

interface RunContext {
  jobs: JobManager;
  runsDir: string;
  previewHeaded: boolean;
}

async function executeRun(
  job: Job,
  request: CreateRunRequest,
  project: JourneyProject,
  context: RunContext,
): Promise<void> {
  try {
    if (request.kind === 'preview') {
      const headed = context.previewHeaded;
      context.jobs.emit(job, {
        type: 'log',
        message: headed ? 'Opening a visible browser' : 'Running preview headless',
      });
      await previewProject(project, {
        headed,
        pace: request.pace,
        allowConsequentialActions: request.allowConsequentialActions,
        signal: job.controller.signal,
        onProgress: (message) => context.jobs.emit(job, { type: 'log', message }),
      });
      context.jobs.complete(job, {});
      return;
    }

    const result = await recordProject(project, {
      outputDir: context.runsDir,
      theme: request.theme,
      pace: request.pace,
      allowConsequentialActions: request.allowConsequentialActions,
      signal: job.controller.signal,
      onProgress: (message, progress) =>
        context.jobs.emit(job, { type: 'progress', message, progress }),
    });
    const probe = result.browserEngineProbe
      ? toProbeDiagnostics(result.browserEngineProbe)
      : undefined;
    const warnings = buildWarnings({
      status: 'completed',
      probe,
      probeError: result.browserEngineProbeError,
    });
    context.jobs.complete(job, {
      runId: basename(result.runDir),
      runDir: result.runDir,
      videoPath: result.videoPath,
      durationMs: result.durationMs,
      frames: result.frameCount,
      output: result.output ?? undefined,
      ...(result.browserEngine === undefined ? {} : { browserEngine: result.browserEngine }),
      ...(result.browserEngineRequested === undefined
        ? {}
        : { browserEngineRequested: result.browserEngineRequested }),
      ...(result.browserEngineReason === undefined
        ? {}
        : { browserEngineReason: result.browserEngineReason }),
      ...(probe === undefined ? {} : { browserEngineProbe: probe }),
      ...(result.browserEngineProbeError === undefined
        ? {}
        : { browserEngineProbeError: result.browserEngineProbeError }),
      ...(warnings.length > 0 ? { warnings } : {}),
    });
  } catch (error) {
    context.jobs.fail(job, error);
  }
}

function parseBody<T>(schema: z.ZodType<T>, value: unknown, reply: FastifyReply): T | undefined {
  const result = schema.safeParse(value);
  if (!result.success) {
    reply.code(400).send({
      error: 'Invalid request body.',
      issues: result.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      })),
    });
    return undefined;
  }
  return result.data;
}

/**
 * Loopback hostnames accepted by the Studio API, in the form a Host header
 * carries them. Studio is a single-user loopback service; it never claims a
 * public interface, so anything else is refused.
 */
const LOOPBACK_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]']);
/** Upper bound for reading a session or recording metadata file. */
const MAX_SESSION_BYTES = 5 * 1024 * 1024;

/** Media the Studio may serve from a run directory; nothing else. */
const SERVED_MEDIA_EXTENSIONS = new Set(['.mp4', '.webm', '.gif']);

/**
 * Validate the Host header of a local API request.
 *
 * The header is parsed rather than prefix-matched, because `localhost` is a
 * prefix of `localhost.attacker.example` - exactly the hostname a
 * DNS-rebinding page would send. The port must be the port Studio listens on
 * (an ephemeral port is not known before listen, so it is not pinned).
 * IPv6 loopback is accepted in its URL form for forward compatibility even
 * though the default listener binds IPv4 loopback only.
 */
function hostAllowed(hostHeader: string | undefined, expectedPort: number | null): boolean {
  if (!hostHeader || hostHeader.includes(',')) return false; // missing or duplicated header
  let parsed: URL;
  try {
    parsed = new URL(`http://${hostHeader}`);
  } catch {
    return false;
  }
  if (parsed.username || parsed.password || parsed.pathname !== '/') return false;
  const port = parsed.port ? Number(parsed.port) : 80;
  const portMatches = expectedPort === null || port === expectedPort;
  return LOOPBACK_HOSTNAMES.has(parsed.hostname.toLowerCase()) && portMatches;
}

/**
 * The Origin header of a mutation must be a loopback page: any port is
 * accepted because the Vite dev server proxies the UI from a different port
 * than the API. The session token, not this check, is the CSRF barrier.
 */
function originAllowed(origin: string): boolean {
  try {
    // IPv6 hosts are bracketed in WHATWG URLs: "[::1]", never "::1".
    const { hostname, protocol } = new URL(origin);
    if (protocol !== 'http:' && protocol !== 'https:') return false;
    return LOOPBACK_HOSTNAMES.has(hostname.toLowerCase());
  } catch {
    return false;
  }
}

function isMutating(method: string): boolean {
  return method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS';
}

/**
 * Resolve the video file for a run manifest.
 *
 * `run.json` is local data, but it is untrusted input: it can be crafted, or
 * arrive with a shared artifact directory. Only an existing regular media file
 * (MP4, WebM or GIF) whose resolved path stays inside the run's own directory
 * is served. Absolute paths, traversal, and symlinks or junctions pointing
 * elsewhere are rejected; legacy manifests that recorded an absolute path
 * inside the run directory still work.
 */
function resolveRunVideo(runsDir: string, manifest: RunManifest): string | null {
  if (!manifest.video || !RUN_ID_PATTERN.test(manifest.id)) return null;
  const runDir = resolve(runsDir, manifest.id);
  const candidate = resolve(runDir, manifest.video);
  let realRunDir: string;
  let realCandidate: string;
  try {
    realRunDir = realpathSync(runDir);
    realCandidate = realpathSync(candidate);
  } catch {
    return null;
  }
  const relativePath = relative(realRunDir, realCandidate);
  if (relativePath === '' || relativePath.startsWith('..') || isAbsolute(relativePath)) return null;
  if (!SERVED_MEDIA_EXTENSIONS.has(extname(realCandidate).toLowerCase())) return null;
  try {
    if (!statSync(realCandidate).isFile()) return null;
  } catch {
    return null;
  }
  return realCandidate;
}

function sendVideo(request: FastifyRequest, reply: FastifyReply, filePath: string): FastifyReply {
  const stats = statSync(filePath);
  const range = request.headers.range;
  const match = range ? /^bytes=(\d*)-(\d*)$/.exec(range) : null;
  const contentType = videoContentType(filePath);

  if (match) {
    const start = match[1] ? Number(match[1]) : 0;
    const end = match[2] ? Math.min(Number(match[2]), stats.size - 1) : stats.size - 1;
    if (start <= end && end < stats.size) {
      return reply
        .code(206)
        .headers({
          'content-range': `bytes ${start}-${end}/${stats.size}`,
          'accept-ranges': 'bytes',
          'content-length': end - start + 1,
          'content-type': contentType,
        })
        .send(createReadStream(filePath, { start, end }));
    }
  }

  return reply
    .headers({
      'content-length': stats.size,
      'accept-ranges': 'bytes',
      'content-type': contentType,
    })
    .send(createReadStream(filePath));
}

/** The manifest decides the actual container; it is not always MP4. */
function videoContentType(filePath: string): string {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.webm')) return 'video/webm';
  if (lower.endsWith('.gif')) return 'image/gif';
  return 'video/mp4';
}

function openInBrowser(url: string): void {
  const [command, args] =
    process.platform === 'win32'
      ? (['cmd', ['/c', 'start', '', url]] as const)
      : process.platform === 'darwin'
        ? (['open', [url]] as const)
        : (['xdg-open', [url]] as const);
  try {
    const child = spawn(command, args, { stdio: 'ignore', detached: true });
    child.unref();
  } catch {
    // Opening a browser is best effort; the URL is printed anyway.
  }
}
