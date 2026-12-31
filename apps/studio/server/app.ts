import { randomUUID } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import {
  createReadStream,
  existsSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
} from 'node:fs';
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import {
  CORE_VERSION,
  aiProviderFromEnv,
  applyDesktopProjectToRun,
  checkChromium,
  compareRunExportSettings,
  composedRunDurationMs,
  DEFAULT_EXPLORER_OPTIONS,
  describeAiEndpoint,
  discover,
  exportRun,
  FreshReplayPermissionError,
  isSafeFrameFileName,
  listRuns,
  plan,
  planRunRecovery,
  previewProject,
  recordProject,
  renderExportPreviewFrame,
  renderExportPreviewFrames,
  resolveFreshReplayOptions,
  validateProject,
  writeDesktopProjection,
  type CapturedFrame,
  type RecordingViewport,
  type RunManifest,
  type Timeline,
} from '@journey/core';
import {
  DEFAULT_PRESENTATION,
  anyProjectSchema,
  desktopProjectSchema,
  parseAgentSession,
  presentationSchema,
  projectSchema,
  type AnyJourneyProject,
  type JourneyProject,
} from '@journey/protocol';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { z } from 'zod';
import { clipRetentionRuleSchema, type ClipRetentionRule } from '../shared/clip-retention.js';
import type {
  ClipCleanupResponse,
  CreateRunRequest,
  CreateRunResponse,
  ExportClipRequest,
  ExportRequest,
  ExportResponse,
  ExportStateRequest,
  ExportStateResponse,
  HealthCapabilities,
  JobEvent,
  OpenSessionResponse,
  PlanJobResponse,
  PlanRequest,
  PreviewFrameRequest,
  PreviewFrameResponse,
  PreviewFramesRequest,
  PreviewFramesResponse,
  RunClipsResponse,
  RunFramesResponse,
  RunSummary,
  SessionSummary,
  SignalDemoResponse,
} from '../shared/types.js';
import {
  StudioBatchConflictError,
  StudioBatchManager,
  StudioBatchNotFoundError,
  StudioBatchValidationError,
} from './batches.js';
import {
  cleanupRunClips,
  listRunClips,
  pruneRunClips,
  resolveRunClip,
  resolveRunDirectory,
} from './clips.js';
import { registerDriftRoutes } from './drift.js';
import { JobManager, type Job } from './jobs.js';
import { ProjectStore } from './projects.js';

export interface StudioServerOptions {
  port?: number | undefined;
  host?: string | undefined;
  /** Directory containing per-run artifacts (default: ./artifacts/runs). */
  runsDir?: string | undefined;
  /** Directory for saved Studio projects (default: ./artifacts/projects). */
  projectsDir?: string | undefined;
  /** Directory for drift baselines, repaired projects and regeneration links. */
  driftDir?: string | undefined;
  /** Built Studio UI directory. */
  uiDir?: string | undefined;
  logger?: boolean | undefined;
  openBrowser?: boolean | undefined;
  /** Override local capability checks (for tests and embedding). */
  healthCapabilities?: HealthCapabilities | undefined;
  /** Per-client request budget; defaults bound a runaway local script or UI loop. */
  rateLimit?: { max?: number | undefined; timeWindow?: number | undefined } | undefined;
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

const planRequestSchema = z.object({
  url: httpUrl,
  goal: z.string().max(500).optional(),
  mode: z.enum(['automatic', 'ai']).default('automatic'),
  /** Discovery budgets; omitted means the explorer defaults (10 pages, depth 2, 60 s). */
  maxPages: z.number().int().min(1).max(100).optional(),
  maxDepth: z.number().int().min(0).max(10).optional(),
  timeoutSeconds: z.number().int().min(1).max(600).optional(),
  /** Serialized step targets the user excluded in the application map. */
  exclude: z.array(z.string().max(500)).max(200).optional(),
});

const discoverRequestSchema = z.object({
  url: httpUrl,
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

const exportSchema = z.object({
  theme: z.enum(['light', 'dark']).optional(),
  pace: z.enum(['fast', 'normal', 'slow']).optional(),
  format: z.enum(['mp4', 'webm', 'gif']).optional(),
  fps: z.number().int().min(1).max(120).optional(),
  presentation: presentationSchema.optional(),
});

/** Upper bounds for reading the frame manifest and returning preview frames. */
const MAX_FRAMES_MANIFEST_BYTES = 20 * 1024 * 1024;
const MAX_PREVIEW_FRAMES = 5_000;
const MAX_PREVIEW_FRAME_TIME_MS = 60 * 60 * 1_000;

/** Shared preview options; they match the re-export options Studio sends. */
const previewOptionsSchema = {
  presentation: presentationSchema.optional(),
  theme: z.enum(['light', 'dark']).optional(),
  pace: z.enum(['fast', 'normal', 'slow']).optional(),
};

/** One composed preview frame. */
const previewFrameSchema = z.object({
  ...previewOptionsSchema,
  tMs: z.number().finite().min(0).max(MAX_PREVIEW_FRAME_TIME_MS),
});

/** A bounded batch of composed preview frames rendered in one request. */
const previewFramesSchema = z.object({
  ...previewOptionsSchema,
  timesMs: z.array(z.number().finite().min(0).max(MAX_PREVIEW_FRAME_TIME_MS)).min(1).max(24),
});

/** Clip bounds: a short span of the run for a shareable sample video. */
const MIN_CLIP_LENGTH_MS = 100;
const MAX_CLIP_LENGTH_MS = 60_000;
const exportClipSchema = z
  .object({
    ...previewOptionsSchema,
    format: z.enum(['mp4', 'webm', 'gif']).optional(),
    startMs: z.number().finite().min(0).max(MAX_PREVIEW_FRAME_TIME_MS),
    endMs: z.number().finite().min(0).max(MAX_PREVIEW_FRAME_TIME_MS),
  })
  .refine(
    (value) =>
      value.endMs > value.startMs &&
      value.endMs - value.startMs >= MIN_CLIP_LENGTH_MS &&
      value.endMs - value.startMs <= MAX_CLIP_LENGTH_MS,
    {
      message: `Clip length must be between ${MIN_CLIP_LENGTH_MS} ms and ${MAX_CLIP_LENGTH_MS} ms.`,
      path: ['endMs'],
    },
  );

/** Current export settings compared with the run's recorded last export. */
const exportStateSchema = z.object({
  presentation: presentationSchema.optional(),
  theme: z.enum(['light', 'dark']).optional(),
  pace: z.enum(['fast', 'normal', 'slow']).optional(),
  format: z.enum(['mp4', 'webm', 'gif']).optional(),
});

const retryRequestSchema = z.object({
  /** Explicit user confirmation for a fresh replay that repeats earlier interactions. */
  confirmFreshReplay: z.boolean().optional(),
  /**
   * Renewed grant for consequential actions in this fresh replay. Never
   * inherited from the failed run; requires confirmRenewedPermissions too.
   */
  allowConsequentialActions: z.boolean().optional(),
  /** Explicit confirmation for a renewed permission grant on this replay. */
  confirmRenewedPermissions: z.boolean().optional(),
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
  const driftDir = options.driftDir ?? join(process.cwd(), 'artifacts', 'drift');
  const uiDir = options.uiDir ?? fileURLToPath(new URL('../../dist', import.meta.url));

  const app = Fastify({ logger: options.logger ?? false });
  const jobs = new JobManager();
  // preClose runs before Fastify drains connections. onClose would run only
  // after the sockets close - and an open SSE stream stays open for exactly as
  // long as its job runs, which is the case shutdown must interrupt.
  app.addHook('preClose', async () => {
    await batches.shutdown();
    const drained = await jobs.shutdown();
    // A job that ignored its abort signal must not keep the process alive
    // forever: after the bounded drain, drop the remaining connections.
    if (!drained) app.server.closeAllConnections();
  });
  const projects = new ProjectStore(projectsDir);
  const batches = new StudioBatchManager({ runsDir });
  const sessionToken = randomUUID();
  // Capability checks spawn tools; run them once for the server lifetime.
  const healthCapabilities = options.healthCapabilities ?? defaultHealthCapabilities();
  // The bundled sample is static: load it once instead of reading files per request.
  const signalSample = loadSignalSample();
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

  // Bound the request rate per client. Studio is a single-user loopback
  // service, but a runaway script or reconnecting UI must not monopolise the
  // event loop or spawn unbounded file, browser and encoder work. The Host and
  // session checks above run first, so refused requests do not consume budget.
  await app.register(rateLimit, {
    global: true,
    max: options.rateLimit?.max ?? 600,
    timeWindow: options.rateLimit?.timeWindow ?? 60_000,
  });
  // Routes that read files also declare their own limit, so the guarantee is
  // visible at the route and does not depend on the global default alone.
  const fileRouteRateLimit = {
    max: options.rateLimit?.max ?? 120,
    timeWindow: options.rateLimit?.timeWindow ?? 60_000,
  };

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
      capabilities: healthCapabilities,
    };
  });

  // The bundled Signal sample: the Studio server serves the same compact
  // fixture as `journey demo`, with navigate steps pointed at this server.
  app.get<Record<string, never>, SignalDemoResponse | { error: string }>(
    '/api/demo/signal',
    async (request, reply) => {
      if (!signalSample) {
        return reply
          .code(404)
          .send({ error: 'The bundled Signal sample is not available in this checkout.' });
      }
      try {
        const template = signalSample.template;
        const root = new URL('/signal/', `http://${request.headers.host ?? '127.0.0.1'}`).href;
        const steps = template.steps.map((step) => {
          if (step.action !== 'navigate') return step;
          let pathname = '/signal/';
          try {
            pathname = new URL(step.url).pathname;
          } catch {
            // A malformed template URL falls back to the mounted sample root.
          }
          const relative = pathname.startsWith('/signal/')
            ? pathname.slice('/signal/'.length)
            : pathname === '/signal'
              ? ''
              : 'signal/';
          return { ...step, url: `${root}${relative}` };
        });
        const project = projectSchema.parse({
          ...template,
          target: { ...template.target, url: root },
          steps,
        });
        return { project };
      } catch (error) {
        return reply
          .code(500)
          .send({ error: error instanceof Error ? error.message : String(error) });
      }
    },
  );

  app.get('/signal', async (_request, reply) => reply.redirect('/signal/'));
  const serveSignal = async (_request: unknown, reply: FastifyReply) => {
    if (!signalSample) {
      return reply.code(404).type('text/plain; charset=utf-8').send('Signal sample not found.');
    }
    return reply
      .header('cache-control', 'no-store')
      .type('text/html; charset=utf-8')
      .send(signalSample.html);
  };
  app.get('/signal/', serveSignal);
  app.get('/signal/index.html', serveSignal);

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
              timings: result.timings,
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
      ...(body.timeoutSeconds === undefined ? {} : { timeoutMs: body.timeoutSeconds * 1_000 }),
    });
  });

  app.get('/api/runs', async () => ({
    runs: listRuns(runsDir).map((manifest): RunSummary => {
      const failure = manifest.failure;
      return {
        id: manifest.id,
        status: manifest.status,
        createdAt: manifest.createdAt,
        video: manifest.video,
        durationMs: manifest.durationMs,
        frames: manifest.frames,
        ...(manifest.source === undefined ? {} : { source: manifest.source }),
        ...(manifest.recording === undefined ? {} : { recording: manifest.recording }),
        recoverable: manifest.status === 'captured' || manifest.failureStage === 'export',
        ...(failure === undefined ? {} : { failure, recovery: planRunRecovery(failure) }),
      };
    }),
  }));

  const findRun = (id: string): RunManifest | undefined =>
    listRuns(runsDir).find((run) => run.id === id);

  app.get<{ Params: { id: string } }>('/api/runs/:id', async (request, reply) => {
    const manifest = findRun(request.params.id);
    if (!manifest) return reply.code(404).send({ error: 'Run not found.' });
    return manifest;
  });

  app.get<{ Params: { id: string } }>(
    '/api/runs/:id/project',
    { config: { rateLimit: fileRouteRateLimit } },
    async (request, reply) => {
      const manifest = findRun(request.params.id);
      if (!manifest) return reply.code(404).send({ error: 'Run not found.' });
      const stored = readStoredBrowserProject(runsDir, manifest.id);
      if ('error' in stored) return reply.code(stored.status).send({ error: stored.error });
      return { project: stored.project };
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/runs/:id/retry',
    { config: { rateLimit: fileRouteRateLimit } },
    async (request, reply) => {
      const manifest = findRun(request.params.id);
      if (!manifest) return reply.code(404).send({ error: 'Run not found.' });
      // A legacy manifest has no record of which step failed or whether input
      // reached the page: it cannot prove a retry is safe, so the author edits
      // the project instead.
      const failure = manifest.failure;
      if (failure === undefined) {
        return reply.code(409).send({
          error:
            'This run has no structured failure record. Open the project and edit it before running again.',
        });
      }
      // Safety gate enforced by the server, not only hidden in the UI: safe
      // retry is offered only when no earlier interaction and no uncertain
      // dispatch can be repeated. A fresh replay that repeats earlier
      // interactions needs an explicit confirmation in the request.
      const requestBody = retryRequestSchema.safeParse(request.body ?? {});
      if (!requestBody.success) {
        return reply.code(400).send({ error: 'Invalid request body.' });
      }
      const recovery = planRunRecovery(failure);
      const safeRetry = recovery.options.some((option) => option.action === 'retry');
      const freshReplay = recovery.options.some((option) => option.action === 'fresh-replay');
      if (!safeRetry) {
        if (freshReplay && requestBody.data.confirmFreshReplay !== true) {
          return reply.code(409).send({
            error:
              'Earlier steps may have changed the application. Confirm the fresh replay before starting it.',
            failure,
            recovery,
            requiresConfirmation: true,
          });
        }
        if (!freshReplay) {
          const reason =
            recovery.blocked.find((entry) => entry.action === 'retry')?.reason ??
            'This failure is not safe to retry.';
          return reply.code(409).send({ error: reason, failure, recovery });
        }
      }
      const stored = readStoredBrowserProject(runsDir, manifest.id);
      if ('error' in stored) return reply.code(409).send({ error: stored.error });
      const errors = validateProject(stored.project).filter((issue) => issue.severity === 'error');
      if (errors.length > 0) {
        return reply.code(400).send({ error: errors.map((issue) => issue.message).join(' ') });
      }
      // Safe options from the original run are preserved; sensitive permissions
      // are reset unless this request explicitly renews them with confirmation.
      let replayOptions;
      try {
        replayOptions = resolveFreshReplayOptions(manifest.recording, requestBody.data);
      } catch (error) {
        if (error instanceof FreshReplayPermissionError) {
          return reply.code(error.code === 'PERMISSION_CONFIRMATION_REQUIRED' ? 409 : 400).send({
            error: error.message,
            code: error.code,
            ...(error.code === 'PERMISSION_CONFIRMATION_REQUIRED'
              ? { requiresPermissionConfirmation: true }
              : {}),
          });
        }
        throw error;
      }
      const replayRequest: ExecuteRunRequest = {
        project: stored.project,
        kind: 'record',
        ...(replayOptions.theme === undefined ? {} : { theme: replayOptions.theme }),
        ...(replayOptions.pace === undefined ? {} : { pace: replayOptions.pace }),
        headed: replayOptions.headed,
        noSideEffects: replayOptions.noSideEffects,
        skipExport: replayOptions.skipExport,
        viewport: replayOptions.viewport,
        deviceScaleFactor: replayOptions.deviceScaleFactor,
        allowConsequentialActions: replayOptions.allowConsequentialActions,
      };
      const job = jobs.create('record');
      jobs.track(
        job,
        executeRun(job, replayRequest, stored.project, {
          jobs,
          runsDir,
        }),
      );
      const response: CreateRunResponse = { jobId: job.id };
      return reply.code(202).send(response);
    },
  );

  app.get<{ Params: { id: string } }>(
    '/api/runs/:id/video',
    { config: { rateLimit: fileRouteRateLimit } },
    (request, reply) => {
      const manifest = findRun(request.params.id);
      if (!manifest) return reply.code(404).send({ error: 'Run not found.' });
      const videoPath = resolveRunVideo(runsDir, manifest);
      if (!videoPath) return reply.code(404).send({ error: 'This run has no exported video.' });
      return sendVideo(request, reply, videoPath);
    },
  );

  app.get<{ Params: { id: string } }>(
    '/api/runs/:id/clips',
    { config: { rateLimit: fileRouteRateLimit } },
    (request, reply) => {
      const manifest = findRun(request.params.id);
      if (!manifest) return reply.code(404).send({ error: 'Run not found.' });
      const response: RunClipsResponse = listRunClips(
        runsDir,
        manifest.id,
        resolveRunVideo(runsDir, manifest),
      );
      return reply.header('cache-control', 'no-store').send(response);
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/runs/:id/clips/cleanup',
    { config: { rateLimit: fileRouteRateLimit } },
    (request, reply) => {
      const manifest = findRun(request.params.id);
      if (!manifest) return reply.code(404).send({ error: 'Run not found.' });
      // A clip can be writing its output file while a cleanup runs: wait so
      // cleanup never removes an export that is still in progress.
      if (jobs.runningJobs().some((job) => job.kind === 'export')) {
        return reply
          .code(409)
          .send({ error: 'Wait for the running export to finish before cleaning up clips.' });
      }
      const response: ClipCleanupResponse = cleanupRunClips(
        runsDir,
        manifest.id,
        resolveRunVideo(runsDir, manifest),
      );
      return reply.header('cache-control', 'no-store').send(response);
    },
  );

  app.post<{ Params: { id: string }; Body: ClipRetentionRule }>(
    '/api/runs/:id/clips/retention',
    { config: { rateLimit: fileRouteRateLimit } },
    (request, reply) => {
      const manifest = findRun(request.params.id);
      if (!manifest) return reply.code(404).send({ error: 'Run not found.' });
      // Retention deletes clips too, so it waits while an export job writes one.
      if (jobs.runningJobs().some((job) => job.kind === 'export')) {
        return reply
          .code(409)
          .send({ error: 'Wait for the running export to finish before cleaning up clips.' });
      }
      const body = parseBody(clipRetentionRuleSchema, request.body ?? {}, reply);
      if (!body) return;
      const response: ClipCleanupResponse = pruneRunClips(
        runsDir,
        manifest.id,
        resolveRunVideo(runsDir, manifest),
        body,
      );
      return reply.header('cache-control', 'no-store').send(response);
    },
  );

  app.get<{ Params: { id: string; file: string } }>(
    '/api/runs/:id/clips/:file',
    { config: { rateLimit: fileRouteRateLimit } },
    (request, reply) => {
      const manifest = findRun(request.params.id);
      if (!manifest) return reply.code(404).send({ error: 'Run not found.' });
      const clipPath = resolveRunClip(runsDir, manifest.id, request.params.file);
      if (!clipPath) return reply.code(404).send({ error: 'Clip not found.' });
      return sendVideo(request, reply, clipPath);
    },
  );

  app.get<{ Params: { id: string } }>(
    '/api/runs/:id/frames',
    { config: { rateLimit: fileRouteRateLimit } },
    async (request, reply) => {
      const manifest = findRun(request.params.id);
      if (!manifest) return reply.code(404).send({ error: 'Run not found.' });
      return readRunFrames(runsDir, manifest);
    },
  );

  // The in-editor preview renders composed frames through the export
  // compositor, so transitions, captions and pacing can be reviewed before a
  // re-export. Rendering is local and bounded to preview-sized bitmaps; its
  // own route budget fits live playback without loosening the global limit,
  // and the client keeps at most one request in flight. The batch route
  // serves a prefetch window with one shared renderer for smooth playback.
  const previewFrameRateLimit = {
    max: options.rateLimit?.max ?? 1_800,
    timeWindow: options.rateLimit?.timeWindow ?? 60_000,
  };
  // A batch renders up to 24 frames, so its own budget is lower; steady
  // playback needs about two batches per second at most.
  const previewBatchRateLimit = {
    max: options.rateLimit?.max ?? 300,
    timeWindow: options.rateLimit?.timeWindow ?? 60_000,
  };
  const previewResponse = (
    frame: Awaited<ReturnType<typeof renderExportPreviewFrame>>,
  ): PreviewFrameResponse => {
    const { image, contentType, ...metadata } = frame;
    return {
      image: `data:${contentType};base64,${image.toString('base64')}`,
      ...metadata,
    };
  };
  app.post<{ Params: { id: string }; Body: PreviewFrameRequest }>(
    '/api/runs/:id/preview-frame',
    { config: { rateLimit: previewFrameRateLimit } },
    async (request, reply) => {
      const manifest = findRun(request.params.id);
      if (!manifest) return reply.code(404).send({ error: 'Run not found.' });
      const body = parseBody(previewFrameSchema, request.body ?? {}, reply);
      if (!body) return;
      try {
        const frame = await renderExportPreviewFrame(join(runsDir, manifest.id), {
          tMs: body.tMs,
          ...(body.presentation === undefined ? {} : { presentation: body.presentation }),
          ...(body.theme === undefined ? {} : { theme: body.theme }),
          ...(body.pace === undefined ? {} : { pace: body.pace }),
        });
        return reply.header('cache-control', 'no-store').send(previewResponse(frame));
      } catch (error) {
        return reply
          .code(422)
          .send({ error: error instanceof Error ? error.message : String(error) });
      }
    },
  );

  app.post<{ Params: { id: string }; Body: PreviewFramesRequest }>(
    '/api/runs/:id/preview-frames',
    { config: { rateLimit: previewBatchRateLimit } },
    async (request, reply) => {
      const manifest = findRun(request.params.id);
      if (!manifest) return reply.code(404).send({ error: 'Run not found.' });
      const body = parseBody(previewFramesSchema, request.body ?? {}, reply);
      if (!body) return;
      try {
        const frames = await renderExportPreviewFrames(join(runsDir, manifest.id), {
          timesMs: body.timesMs,
          ...(body.presentation === undefined ? {} : { presentation: body.presentation }),
          ...(body.theme === undefined ? {} : { theme: body.theme }),
          ...(body.pace === undefined ? {} : { pace: body.pace }),
        });
        const response: PreviewFramesResponse = { frames: frames.map(previewResponse) };
        return reply.header('cache-control', 'no-store').send(response);
      } catch (error) {
        return reply
          .code(422)
          .send({ error: error instanceof Error ? error.message : String(error) });
      }
    },
  );

  // Compare the editor's current export settings with the run's recorded last
  // full export. The same resolution runs here as in the export, so the UI can
  // name exactly which edits a re-export would apply.
  app.post<{ Params: { id: string }; Body: ExportStateRequest }>(
    '/api/runs/:id/export-state',
    { config: { rateLimit: previewFrameRateLimit } },
    async (request, reply) => {
      const manifest = findRun(request.params.id);
      if (!manifest) return reply.code(404).send({ error: 'Run not found.' });
      const body = parseBody(exportStateSchema, request.body ?? {}, reply);
      if (!body) return;
      try {
        const result: ExportStateResponse = compareRunExportSettings(join(runsDir, manifest.id), {
          ...(body.presentation === undefined ? {} : { presentation: body.presentation }),
          ...(body.theme === undefined ? {} : { theme: body.theme }),
          ...(body.pace === undefined ? {} : { pace: body.pace }),
          ...(body.format === undefined ? {} : { format: body.format }),
        });
        return reply.header('cache-control', 'no-store').send(result);
      } catch (error) {
        return reply
          .code(422)
          .send({ error: error instanceof Error ? error.message : String(error) });
      }
    },
  );

  app.post<{ Params: { id: string }; Body: ExportClipRequest }>(
    '/api/runs/:id/export-clip',
    { config: { rateLimit: fileRouteRateLimit } },
    async (request, reply) => {
      const manifest = findRun(request.params.id);
      if (!manifest) return reply.code(404).send({ error: 'Run not found.' });
      const body = parseBody(exportClipSchema, request.body ?? {}, reply);
      if (!body) return;
      const job = jobs.create('export');
      jobs.track(
        job,
        (async () => {
          try {
            const videoPath = await exportRun(join(runsDir, manifest.id), {
              ...(body.theme === undefined ? {} : { theme: body.theme }),
              ...(body.pace === undefined ? {} : { pace: body.pace }),
              ...(body.format === undefined ? {} : { format: body.format }),
              ...(body.presentation === undefined ? {} : { presentation: body.presentation }),
              clip: { startMs: body.startMs, endMs: body.endMs },
              signal: job.controller.signal,
              onProgress: (fraction) =>
                jobs.emit(job, {
                  type: 'progress',
                  message: 'Composing clip',
                  progress: fraction,
                }),
            });
            jobs.complete(job, {
              runId: manifest.id,
              videoPath,
              durationMs: body.endMs - body.startMs,
              clipFile: basename(videoPath),
              clip: { startMs: body.startMs, endMs: body.endMs },
            });
          } catch (error) {
            jobs.fail(job, error);
          }
        })(),
      );
      const response: ExportResponse = { jobId: job.id };
      return reply.code(202).send(response);
    },
  );

  app.post<{ Params: { id: string }; Body: ExportRequest }>(
    '/api/runs/:id/export',
    async (request, reply) => {
      const manifest = findRun(request.params.id);
      if (!manifest) return reply.code(404).send({ error: 'Run not found.' });
      const body = parseBody(exportSchema, request.body ?? {}, reply);
      if (!body) return;

      const job = jobs.create('export');
      jobs.track(
        job,
        (async () => {
          try {
            const videoPath = await exportRun(join(runsDir, manifest.id), {
              theme: body.theme,
              pace: body.pace,
              format: body.format,
              fps: body.fps,
              ...(body.presentation === undefined ? {} : { presentation: body.presentation }),
              signal: job.controller.signal,
              onCache: (hit) => {
                if (hit) {
                  jobs.emit(job, {
                    type: 'progress',
                    message: 'Reused a cached export for identical inputs',
                    progress: 1,
                  });
                }
              },
              onProgress: (fraction) =>
                jobs.emit(job, {
                  type: 'progress',
                  message: 'Composing video',
                  progress: fraction,
                }),
            });
            jobs.complete(job, { runId: manifest.id, videoPath });
          } catch (error) {
            jobs.fail(job, error);
          }
        })(),
      );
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
    jobs.track(job, executeRun(job, body, body.project, { jobs, runsDir }));
    const response: CreateRunResponse = { jobId: job.id };
    return reply.code(202).send(response);
  });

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

  // Batch exports: jobs name existing runs by id. Output paths are derived
  // from validated ids and every served file is re-checked for containment.
  const sendBatchError = (reply: FastifyReply, error: unknown): FastifyReply => {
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

  app.get('/api/batches', { config: { rateLimit: fileRouteRateLimit } }, async () => ({
    batches: batches.list(),
  }));

  app.post<{ Body: unknown }>(
    '/api/batches',
    { config: { rateLimit: fileRouteRateLimit } },
    async (request, reply) => {
      try {
        return reply.code(202).send(batches.create(request.body));
      } catch (error) {
        return sendBatchError(reply, error);
      }
    },
  );

  app.get<{ Params: { id: string } }>(
    '/api/batches/:id',
    { config: { rateLimit: fileRouteRateLimit } },
    async (request, reply) => {
      try {
        return batches.get(request.params.id);
      } catch (error) {
        return sendBatchError(reply, error);
      }
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/batches/:id/cancel',
    { config: { rateLimit: fileRouteRateLimit } },
    async (request, reply) => {
      try {
        return reply.code(202).send(batches.cancel(request.params.id));
      } catch (error) {
        return sendBatchError(reply, error);
      }
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/batches/:id/resume',
    { config: { rateLimit: fileRouteRateLimit } },
    async (request, reply) => {
      try {
        return reply.code(202).send(batches.resume(request.params.id));
      } catch (error) {
        return sendBatchError(reply, error);
      }
    },
  );

  app.get<{ Params: { id: string; jobId: string; outputName: string } }>(
    '/api/batches/:id/outputs/:jobId/:outputName',
    { config: { rateLimit: fileRouteRateLimit } },
    (request, reply) => {
      try {
        const filePath = batches.outputFile(
          request.params.id,
          request.params.jobId,
          request.params.outputName,
        );
        return sendVideo(request, reply, filePath);
      } catch (error) {
        if (
          error instanceof StudioBatchNotFoundError ||
          error instanceof StudioBatchValidationError
        ) {
          return reply.code(404).send({ error: 'Output not found.' });
        }
        return sendBatchError(reply, error);
      }
    },
  );

  const sessionSummary = (id: string): SessionSummary | null => {
    if (!RUN_ID_PATTERN.test(id)) return null;
    const sessionPath = containedRunFile(runsDir, id, 'session.json');
    if (sessionPath === null) return null;
    try {
      if (statSync(sessionPath).size > MAX_SESSION_BYTES) return null;
      const session = parseAgentSession(JSON.parse(readFileSync(sessionPath, 'utf8')));
      const projectPath = containedRunFile(runsDir, id, 'demo.journey.json');
      let projected = false;
      let steps = 0;
      let redactedEntries = 0;
      if (projectPath !== null && statSync(projectPath).size <= MAX_SESSION_BYTES) {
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
        const recordingPath = containedRunFile(runsDir, id, 'recording.json');
        if (recordingPath !== null && statSync(recordingPath).size <= MAX_SESSION_BYTES) {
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
    // Session files can be symlinks or junctions too: resolve them through the
    // same containment check as stored browser projects.
    const sessionPath = containedRunFile(runsDir, id, 'session.json');
    if (sessionPath === null) return reply.code(404).send({ error: 'Session not found.' });
    const runDir = dirname(sessionPath);
    try {
      const projectPath = containedRunFile(runsDir, id, 'demo.journey.json');
      if (projectPath !== null) {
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

  registerDriftRoutes(app, {
    runsDir,
    projectsDir,
    driftDir,
    jobs,
    projects,
    fileRouteRateLimit,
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

/** Build start-screen capabilities from raw probe results. Pure for tests. */
export function healthCapabilitiesFromProbe(probe: {
  chromium: ReturnType<typeof checkChromium>;
  ffmpeg: boolean;
  ffprobe: boolean;
}): HealthCapabilities {
  const missing = [!probe.ffmpeg ? 'ffmpeg' : null, !probe.ffprobe ? 'ffprobe' : null].filter(
    (name): name is string => name !== null,
  );
  return {
    recording: {
      ready: probe.chromium.ok,
      detail: probe.chromium.ok
        ? 'Playwright Chromium is installed.'
        : 'Playwright Chromium is missing or incomplete.',
      hint: probe.chromium.hint,
    },
    export: {
      ready: missing.length === 0,
      detail:
        missing.length === 0
          ? 'FFmpeg and ffprobe are available.'
          : `Missing on PATH: ${missing.join(' and ')}.`,
      hint: 'Install FFmpeg and ffprobe from the same installation and add its bin directory to PATH, or run journey doctor for a full environment check: https://ffmpeg.org/download.html',
    },
  };
}

/** Probe the tools Studio needs. The environment is injectable so missing tools are testable. */
export function probeHealthCapabilities(env: NodeJS.ProcessEnv = process.env): HealthCapabilities {
  const available = (tool: 'ffmpeg' | 'ffprobe'): boolean =>
    spawnSync(tool, ['-version'], { stdio: 'ignore', env }).status === 0;
  return healthCapabilitiesFromProbe({
    chromium: checkChromium(),
    ffmpeg: available('ffmpeg'),
    ffprobe: available('ffprobe'),
  });
}

/** Local capabilities shown as non-blocking warnings on the start screen. */
function defaultHealthCapabilities(): HealthCapabilities {
  return probeHealthCapabilities();
}

/** Locate the Signal fixture packaged with Studio (assets/signal). */
function signalFixtureDir(): string | null {
  const candidates = [
    // Source server path (server/app.ts) and built path (dist-server/server/app.js).
    fileURLToPath(new URL('../assets/signal/', import.meta.url)),
    fileURLToPath(new URL('../../assets/signal/', import.meta.url)),
  ];
  return (
    candidates.find(
      (dir) => existsSync(join(dir, 'index.html')) && existsSync(join(dir, 'demo.journey.json')),
    ) ?? null
  );
}

function loadSignalSample() {
  const fixtureDir = signalFixtureDir();
  if (!fixtureDir) return null;
  try {
    return {
      template: projectSchema.parse(
        JSON.parse(readFileSync(join(fixtureDir, 'demo.journey.json'), 'utf8')),
      ),
      html: readFileSync(join(fixtureDir, 'index.html')),
    };
  } catch {
    return null;
  }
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
}

/**
 * Internal run request. Public `/api/runs` accepts CreateRunRequest fields;
 * replay adds the safe recording options from the failed run's snapshot.
 */
interface ExecuteRunRequest extends CreateRunRequest {
  headed?: boolean | undefined;
  noSideEffects?: boolean | undefined;
  skipExport?: boolean | undefined;
  viewport?: RecordingViewport | undefined;
  deviceScaleFactor?: number | undefined;
}

async function executeRun(
  job: Job,
  request: ExecuteRunRequest,
  project: JourneyProject,
  context: RunContext,
): Promise<void> {
  try {
    if (request.kind === 'preview') {
      context.jobs.emit(job, { type: 'log', message: 'Opening a visible browser' });
      await previewProject(project, {
        headed: true,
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
      ...(request.headed === undefined ? {} : { headed: request.headed }),
      ...(request.noSideEffects === undefined ? {} : { noSideEffects: request.noSideEffects }),
      ...(request.skipExport === undefined ? {} : { skipExport: request.skipExport }),
      ...(request.viewport === undefined ? {} : { viewport: request.viewport }),
      ...(request.deviceScaleFactor === undefined
        ? {}
        : { deviceScaleFactor: request.deviceScaleFactor }),
      allowConsequentialActions: request.allowConsequentialActions,
      signal: job.controller.signal,
      onProgress: (message, progress) =>
        context.jobs.emit(job, { type: 'progress', message, progress }),
    });
    context.jobs.complete(job, {
      runId: basename(result.runDir),
      runDir: result.runDir,
      videoPath: result.videoPath,
      durationMs: result.durationMs,
      frames: result.frameCount,
      output: result.output ?? undefined,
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
 * Read the stored browser project of a run for opening, re-planning or a
 * retry. Only a schema-valid browser schemaVersion 1 project is returned:
 * desktop projections are playback data and are never re-run.
 */
function containedRunFile(runsDir: string, id: string, name: string): string | null {
  if (!RUN_ID_PATTERN.test(id)) return null;
  // Find the file by scanning real directory entries instead of joining a
  // request value into a path, and reject links before reading.
  const realRunDir = resolveRunDirectory(runsDir, id);
  if (realRunDir === null) return null;
  try {
    const fileEntry = readdirSync(realRunDir, { withFileTypes: true }).find(
      (entry) => entry.name === name && entry.isFile() && !entry.isSymbolicLink(),
    );
    if (fileEntry === undefined) return null;
    const realFile = realpathSync(join(realRunDir, fileEntry.name));
    if (relative(realRunDir, realFile) !== name) return null;
    return realFile;
  } catch {
    return null;
  }
}

function readStoredBrowserProject(
  runsDir: string,
  id: string,
): { project: JourneyProject } | { error: string; status: 400 | 404 } {
  if (!RUN_ID_PATTERN.test(id)) return { error: 'Run not found.', status: 404 };
  // A run is local data, but it can be crafted or shared: the run folder must
  // be a real directory inside the runs root, and the stored project must be a
  // regular file inside that folder. Symlinks, junctions and traversal fail.
  const realProject = containedRunFile(runsDir, id, 'demo.journey.json');
  if (realProject === null) return { error: 'This run has no stored project.', status: 404 };
  try {
    const stats = statSync(realProject);
    if (!stats.isFile()) return { error: 'This run has no stored project.', status: 404 };
    if (stats.size > MAX_SESSION_BYTES) {
      return { error: 'The stored project is too large to load.', status: 400 };
    }
    const parsed = projectSchema.safeParse(
      JSON.parse(readFileSync(realProject, 'utf8')) as unknown,
    );
    if (!parsed.success) {
      return {
        error: 'The stored project is not a browser project Studio can open or re-run.',
        status: 400,
      };
    }
    return { project: parsed.data };
  } catch {
    return { error: 'The stored project could not be read.', status: 400 };
  }
}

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
/**
 * The composition clock used by the export compositor: the recorded timeline
 * plus the final hold. The composed preview maps its playhead onto this same
 * clock, so preview frames and exported frames share one time model.
 */
function readCompositionDurationMs(
  runsDir: string,
  id: string,
  frames: readonly CapturedFrame[],
): number | undefined {
  if (frames.length === 0) return undefined;
  const timelinePath = containedRunFile(runsDir, id, 'timeline.json');
  if (!timelinePath) return undefined;
  try {
    const stats = statSync(timelinePath);
    if (!stats.isFile() || stats.size > MAX_FRAMES_MANIFEST_BYTES) return undefined;
    const parsed: unknown = JSON.parse(readFileSync(timelinePath, 'utf8'));
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
    const record = parsed as { endedAtMs?: unknown; events?: unknown };
    if (
      typeof record.endedAtMs !== 'number' ||
      !Number.isFinite(record.endedAtMs) ||
      record.endedAtMs < 0 ||
      record.endedAtMs > MAX_PREVIEW_FRAME_TIME_MS
    ) {
      return undefined;
    }
    if (!Array.isArray(record.events) || record.events.length > 10_000) return undefined;
    const events: Array<{ type: string; tMs: number; scene?: string | null }> = [];
    for (const raw of record.events) {
      if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) continue;
      const event = raw as { type?: unknown; tMs?: unknown; scene?: unknown };
      if (typeof event.type !== 'string' || typeof event.tMs !== 'number') continue;
      if (!Number.isFinite(event.tMs)) continue;
      events.push({
        type: event.type,
        tMs: event.tMs,
        ...(typeof event.scene === 'string' || event.scene === null ? { scene: event.scene } : {}),
      });
    }
    const duration = composedRunDurationMs(
      { endedAtMs: record.endedAtMs, events: events as Timeline['events'] },
      frames,
    );
    return Number.isFinite(duration) && duration > 0 ? Math.round(duration) : undefined;
  } catch {
    return undefined;
  }
}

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

/**
 * List the recorded frames of a run for scene thumbnails and scrubbing. The
 * file is untrusted input: only safe plain frame names and bounded timestamps
 * are returned, in presentation order, and a missing or malformed manifest is
 * an empty list rather than an error.
 */
function readRunFrames(runsDir: string, manifest: RunManifest): RunFramesResponse {
  const manifestDuration =
    typeof manifest.durationMs === 'number' &&
    Number.isFinite(manifest.durationMs) &&
    manifest.durationMs >= 0
      ? Math.round(manifest.durationMs)
      : null;
  // Derive scenes from the final clock: the manifest duration can be null,
  // in which case the last valid frame time sets the run duration.
  const response = (
    durationMs: number,
    frames: Array<{ file: string; tMs: number }>,
    compositionDurationMs?: number,
  ): RunFramesResponse => {
    // Scene spans end on the shared composition clock when it is known, so the
    // last scene matches the preview length and its clip range.
    const scenes = readRunScenes(runsDir, manifest.id, compositionDurationMs ?? durationMs);
    return {
      durationMs,
      frames,
      ...(scenes.length > 0 ? { scenes } : {}),
      ...(compositionDurationMs === undefined ? {} : { compositionDurationMs }),
    };
  };
  const framesPath = containedRunFile(runsDir, manifest.id, 'frames.json');
  if (!framesPath) return response(manifestDuration ?? 0, []);
  try {
    const stats = statSync(framesPath);
    if (!stats.isFile() || stats.size > MAX_FRAMES_MANIFEST_BYTES) {
      return response(manifestDuration ?? 0, []);
    }
    const parsed: unknown = JSON.parse(readFileSync(framesPath, 'utf8'));
    if (!Array.isArray(parsed)) return response(manifestDuration ?? 0, []);
    const frames: Array<{ file: string; tMs: number }> = [];
    const compositionFrames: CapturedFrame[] = [];
    for (const entry of parsed) {
      if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) continue;
      const record = entry as Record<string, unknown>;
      if (!isSafeFrameFileName(record.file)) continue;
      const presentedAtMs =
        typeof record.presentedAtMs === 'number' && Number.isFinite(record.presentedAtMs)
          ? record.presentedAtMs
          : undefined;
      const rawTime = presentedAtMs ?? record.tMs;
      if (typeof rawTime !== 'number' || !Number.isFinite(rawTime)) continue;
      const tMs = Math.round(rawTime);
      if (tMs < 0 || tMs > MAX_PREVIEW_FRAME_TIME_MS) continue;
      frames.push({ file: record.file, tMs });
      compositionFrames.push({
        file: record.file,
        tMs: rawTime,
        ...(presentedAtMs === undefined ? {} : { presentedAtMs }),
        width: manifest.viewport.width,
        height: manifest.viewport.height,
      });
    }
    frames.sort((a, b) => a.tMs - b.tMs || a.file.localeCompare(b.file));
    const capped = frames.slice(0, MAX_PREVIEW_FRAMES);
    const lastFrame = capped[capped.length - 1];
    const compositionDurationMs = readCompositionDurationMs(
      runsDir,
      manifest.id,
      compositionFrames,
    );
    return response(manifestDuration ?? lastFrame?.tMs ?? 0, capped, compositionDurationMs);
  } catch {
    return response(manifestDuration ?? 0, []);
  }
}

/**
 * Group recorded timeline events by their `scene` label to derive real scene
 * spans for thumbnail selection. Timelines without labels return no spans, so
 * the UI falls back to overall-time matching. The timeline is untrusted input:
 * malformed files or events are ignored rather than failing the frame list.
 */
function readRunScenes(
  runsDir: string,
  id: string,
  durationMs: number,
): NonNullable<RunFramesResponse['scenes']> {
  if (durationMs <= 0) return [];
  const timelinePath = containedRunFile(runsDir, id, 'timeline.json');
  if (!timelinePath) return [];
  try {
    const stats = statSync(timelinePath);
    if (!stats.isFile() || stats.size > MAX_FRAMES_MANIFEST_BYTES) return [];
    const parsed: unknown = JSON.parse(readFileSync(timelinePath, 'utf8'));
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return [];
    const events = (parsed as { events?: unknown }).events;
    if (!Array.isArray(events) || events.length > 10_000) return [];
    const spans: Array<{ scene: string | null; startMs: number; endMs: number }> = [];
    let started = false;
    let current: string | null = null;
    let startMs = 0;
    for (const raw of events) {
      if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) continue;
      const event = raw as { tMs?: unknown; scene?: unknown };
      if (typeof event.tMs !== 'number' || !Number.isFinite(event.tMs) || event.tMs < 0) {
        continue;
      }
      const atMs = Math.min(durationMs, Math.round(event.tMs));
      const scene =
        typeof event.scene === 'string' && event.scene.trim().length > 0
          ? event.scene.trim().slice(0, 120)
          : null;
      if (!started) {
        started = true;
        current = scene;
        startMs = 0;
        continue;
      }
      if (scene !== current) {
        if (atMs > startMs) spans.push({ scene: current, startMs, endMs: atMs });
        current = scene;
        startMs = Math.max(startMs, atMs);
      }
    }
    if (started && durationMs > startMs) {
      spans.push({ scene: current, startMs, endMs: durationMs });
    }
    return spans.slice(0, 500);
  } catch {
    return [];
  }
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
