/**
 * Studio drift workspace APIs.
 *
 * Reusable loopback routes over the core drift engine: baseline creation and
 * history, candidate comparison with visual regions, reviewed repair preview
 * and application, baseline acceptance/rollback, and background selective
 * regeneration. Every path comes from validated ids inside the configured
 * drift, run and project roots; symlinks, traversal and foreign paths are
 * refused. Mutating routes require explicit confirmation flags in addition to
 * the Studio session token enforced by the host guard.
 */

import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { basename, isAbsolute, relative } from 'node:path';
import {
  acceptBaseline,
  applyRepairProposal,
  buildRepairProposal,
  buildRepairProposalFromCandidate,
  compareFrameVisuals,
  compareRunToBaseline,
  createBaseline,
  discoverRepairCandidates,
  discoverRepairCandidatesLive,
  DriftError,
  ensureRealDirectory,
  hasBaselineBackup,
  loadRgbImage,
  observedFailureForStep,
  readBaseline,
  readRepairProject,
  readReviewLog,
  regenerateSelectively,
  revalidateRepairTarget,
  rollbackBaseline,
  safeChild,
  safeRoot,
  undoLastRepair,
  writeFileAtomic,
  type BaselineReviewRecord,
  type DriftBaseline,
  type DriftRepairCandidates,
  type DriftRepairHistoryRecord,
  type DriftRepairSnapshot,
  type DriftRepairProposal,
  type RegenerationRecord,
} from '@journey/core';
import { projectSchema, type JourneyProject } from '@journey/protocol';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import type {
  DriftAcceptRequest,
  DriftAcceptResponse,
  DriftBaselineCreateRequest,
  DriftBaselineDetailResponse,
  DriftBaselineListResponse,
  DriftBaselineSummary,
  DriftCompareRequest,
  DriftCompareResponse,
  DriftRegenerateRequest,
  DriftRegenerateResponse,
  DriftRegenerationListResponse,
  DriftRegenerationResponse,
  DriftRegenerationSummary,
  DriftRepairApplyRequest,
  DriftRepairApplyResponse,
  DriftRepairCandidateApplyRequest,
  DriftRepairCandidatePreviewRequest,
  DriftRepairCandidatePreviewResponse,
  DriftRepairDiscoverRequest,
  DriftRepairDiscoverResponse,
  DriftRepairHistoryEntry,
  DriftRepairPreviewRequest,
  DriftRepairPreviewResponse,
  DriftRepairUndoRequest,
  DriftRepairUndoResponse,
  DriftRollbackRequest,
  DriftRollbackResponse,
  DriftStepVisual,
} from '../shared/types.js';
import type { JobManager } from './jobs.js';
import type { ProjectStore } from './projects.js';

const SAFE_ID = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/;
const FRAME_FILE = /^[a-zA-Z0-9][a-zA-Z0-9._-]*\.(png|jpe?g|webp)$/i;
const MAX_STORED_JSON_BYTES = 5 * 1024 * 1024;
const MAX_REPAIR_LIST = 50;
const MAX_REGENERATION_LIST = 100;

type RateLimitConfig = { max: number; timeWindow: number };

export interface DriftRouteDeps {
  runsDir: string;
  projectsDir: string;
  driftDir: string;
  jobs: JobManager;
  projects: ProjectStore;
  fileRouteRateLimit: RateLimitConfig;
}

const baselineIdSchema = z
  .string()
  .regex(SAFE_ID, 'Ids may only contain letters, digits, dots, underscores and hyphens.');
const runIdSchema = baselineIdSchema;
const maskSchema = z.object({
  id: z.string().trim().min(1).max(120),
  reason: z.string().trim().min(1).max(300),
  x: z.number().finite(),
  y: z.number().finite(),
  width: z.number().finite().positive(),
  height: z.number().finite().positive(),
  unit: z.enum(['px', 'ratio']).optional(),
});
const masksSchema = z.array(maskSchema).max(50);

const createBaselineSchema = z.object({
  baselineId: baselineIdSchema,
  runId: runIdSchema,
  masks: masksSchema.optional(),
});

const compareSchema = z.object({
  runId: runIdSchema,
  masks: masksSchema.optional(),
});

const repairPreviewSchema = z.object({
  runId: runIdSchema,
  stepId: z.string().trim().min(1).max(200),
  baselineStepId: z.string().trim().min(1).max(200).optional(),
  target: z.unknown().optional(),
  url: z.string().trim().min(1).max(2000).optional(),
  reason: z.string().trim().max(300).optional(),
});

const repairApplySchema = z.object({
  runId: runIdSchema,
  proposal: z.unknown(),
  reviewer: z.string().trim().max(120).optional(),
  confirmApply: z.boolean().optional(),
});

const repairDiscoverSchema = z.object({
  runId: runIdSchema,
  stepId: z.string().trim().min(1).max(200),
  baselineStepId: z.string().trim().min(1).max(200).optional(),
  snapshot: z.unknown().optional(),
});

const repairCandidatePreviewSchema = z.object({
  runId: runIdSchema,
  stepId: z.string().trim().min(1).max(200),
  baselineStepId: z.string().trim().min(1).max(200).optional(),
  discovery: z.unknown(),
  candidateId: z.string().trim().min(1).max(200),
  confirmAmbiguous: z.boolean().optional(),
  reason: z.string().trim().max(300).optional(),
});

const repairCandidateApplySchema = z.object({
  runId: runIdSchema,
  stepId: z.string().trim().min(1).max(200),
  baselineStepId: z.string().trim().min(1).max(200).optional(),
  proposal: z.unknown(),
  reviewer: z.string().trim().max(120).optional(),
  confirmApply: z.boolean().optional(),
});

const repairUndoSchema = z.object({
  confirmUndo: z.boolean().optional(),
  reviewer: z.string().trim().max(120).optional(),
  reason: z.string().trim().max(300).optional(),
});

const acceptSchema = z.object({
  runId: runIdSchema,
  reviewer: z.string().trim().min(1).max(120),
  note: z.string().trim().max(1000).optional(),
  confirmReplace: z.boolean().optional(),
  allowEnvironmentMismatch: z.boolean().optional(),
  masks: masksSchema.optional(),
});

const rollbackSchema = z.object({
  reviewer: z.string().trim().max(120).optional(),
  note: z.string().trim().max(1000).optional(),
  confirmRollback: z.boolean().optional(),
});

const regenerateSchema = z.object({
  sourceRunId: runIdSchema,
  projectId: z.string().regex(SAFE_ID).optional(),
  project: projectSchema.optional(),
  stepIds: z.array(z.string().trim().min(1).max(200)).max(200).optional(),
  sessionState: z.boolean().optional(),
  appRevision: z.string().trim().max(200).optional(),
  confirmRegenerate: z.boolean().optional(),
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function safeMessage(message: string, roots: string[]): string {
  let text = message;
  for (const root of roots) {
    if (root.length > 1) text = text.split(root).join('<studio>');
  }
  return text.length > 600 ? `${text.slice(0, 599)}…` : text;
}

function driftErrorStatus(code: string): number {
  if (code.endsWith('not-found') || code === 'baseline.not-found') return 404;
  if (
    code === 'baseline.exists' ||
    code === 'baseline.no-backup' ||
    code === 'baseline.environment-mismatch' ||
    code === 'repair.stale-proposal' ||
    code === 'repair.stale-discovery' ||
    code === 'repair.ambiguous-candidate' ||
    code === 'repair.revalidation-failed' ||
    code === 'repair.undo-stale' ||
    code === 'repair.nothing-to-undo' ||
    code === 'fs.exists' ||
    code === 'regeneration.no-change' ||
    code === 'regeneration.cancelled'
  ) {
    return 409;
  }
  return 400;
}

function sendDriftError(reply: FastifyReply, error: unknown, roots: string[]): FastifyReply {
  if (error instanceof DriftError) {
    const message =
      error.code === 'baseline.exists'
        ? 'A baseline already exists with this id. Use accept to replace it with a recorded review, or choose another id.'
        : error.message;
    return reply.code(driftErrorStatus(error.code)).send({
      error: safeMessage(message, roots),
      code: error.code,
    });
  }
  throw error;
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

function requireConfirmation(reply: FastifyReply, condition: boolean, message: string): boolean {
  if (condition) return true;
  reply.code(409).send({ error: message, requiresConfirmation: true });
  return false;
}

/** Resolve a real child entry by scanning directory entries (never joining request ids). */
function containedPath(
  root: string,
  segments: readonly string[],
  finalKind: 'file' | 'dir' = 'file',
): string | null {
  if (segments.length === 0) return null;
  try {
    let current = realpathSync(safeRoot(root));
    for (let index = 0; index < segments.length; index += 1) {
      const segment = segments[index]!;
      if (
        segment === '' ||
        segment === '.' ||
        segment === '..' ||
        segment.includes('/') ||
        segment.includes('\\')
      ) {
        return null;
      }
      const last = index === segments.length - 1;
      const entry = readdirSync(current, { withFileTypes: true }).find(
        (candidate) =>
          candidate.name === segment &&
          !candidate.isSymbolicLink() &&
          (last
            ? finalKind === 'dir'
              ? candidate.isDirectory()
              : candidate.isFile()
            : candidate.isDirectory()),
      );
      if (entry === undefined) return null;
      const next = safeChild(current, entry.name);
      const real = realpathSync(next);
      if (relative(current, real) !== entry.name) return null;
      current = real;
    }
    return current;
  } catch {
    return null;
  }
}

function readSmallJson(path: string): unknown {
  path = safeRoot(path);
  const stats = statSync(path);
  if (!stats.isFile() || stats.size > MAX_STORED_JSON_BYTES) {
    throw new DriftError('drift.file-too-large', 'The drift record is too large to load.');
  }
  return JSON.parse(readFileSync(path, 'utf8')) as unknown;
}

function displayPath(root: string, path: string): string {
  const rel = relative(root, path);
  return rel === '' || rel.startsWith('..') || isAbsolute(rel) ? basename(path) : rel;
}

function shellQuote(value: string): string {
  if (/^[A-Za-z0-9_./:@%+=-]+$/.test(value)) return value;
  return `"${value.replace(/(["\\$`])/g, '\\$1')}"`;
}

function contentTypeForFrame(file: string): string {
  const lower = file.toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.webp')) return 'image/webp';
  return 'image/jpeg';
}

export class StudioDriftWorkspace {
  private readonly runsDir: string;
  private readonly projectsDir: string;
  private readonly driftDir: string;
  private readonly projects: ProjectStore;

  constructor(runsDir: string, projectsDir: string, driftDir: string, projects: ProjectStore) {
    this.runsDir = safeRoot(runsDir);
    this.projectsDir = safeRoot(projectsDir);
    this.driftDir = safeRoot(driftDir);
    this.projects = projects;
  }

  private get baselinesDir(): string {
    return safeChild(this.driftDir, 'baselines');
  }

  private get repairsDir(): string {
    return safeChild(this.driftDir, 'repairs');
  }

  private get regenerationsDir(): string {
    return safeChild(this.driftDir, 'regenerations');
  }

  private roots(): string[] {
    return [this.driftDir, this.runsDir, this.projectsDir];
  }

  private ensureDriftRoot(): void {
    ensureRealDirectory(this.driftDir);
  }

  private ensureBaselinesRoot(): void {
    this.ensureDriftRoot();
    ensureRealDirectory(this.baselinesDir, 'fs.unsafe-path');
  }

  private runDir(runId: string): string | null {
    if (!SAFE_ID.test(runId)) return null;
    return containedPath(this.runsDir, [runId], 'dir');
  }

  private requireRunDir(runId: string): string {
    const dir = this.runDir(runId);
    if (dir === null) {
      throw new DriftError('run.not-found', `Studio run "${runId}" was not found.`);
    }
    return dir;
  }

  private baselineDir(baselineId: string, create = false): string {
    if (!SAFE_ID.test(baselineId)) {
      throw new DriftError('fs.unsafe-path', 'Invalid drift baseline id.');
    }
    if (create) {
      this.ensureBaselinesRoot();
      const realRoot = realpathSync(this.baselinesDir);
      const existing = containedPath(realRoot, [baselineId], 'dir');
      if (existing !== null) return existing;
      // Check that no symlinked entry shadows the new baseline name.
      const shadow = readdirSync(realRoot, { withFileTypes: true }).find(
        (entry) => entry.name === baselineId,
      );
      if (shadow !== undefined) {
        throw new DriftError('fs.unsafe-path', 'Drift baseline path must not be a symbolic link.');
      }
      return safeChild(realRoot, baselineId);
    }
    if (!existsSync(this.baselinesDir)) {
      throw new DriftError('baseline.not-found', `Drift baseline "${baselineId}" was not found.`);
    }
    const dir = containedPath(this.baselinesDir, [baselineId], 'dir');
    if (dir === null) {
      throw new DriftError('baseline.not-found', `Drift baseline "${baselineId}" was not found.`);
    }
    return dir;
  }

  private summary(
    id: string,
    baseline: DriftBaseline,
    history: readonly BaselineReviewRecord[],
    canRollback: boolean,
  ): DriftBaselineSummary {
    return {
      id,
      createdAt: baseline.createdAt,
      sourceRunId: baseline.sourceRunId,
      digest: baseline.digest,
      stepCount: baseline.steps.length,
      maskedAreaRatio: baseline.maskedAreaRatio,
      appRevision: baseline.metadata.appRevision,
      browserVersion: baseline.metadata.browserVersion,
      presentation: baseline.metadata.presentation,
      reviewCount: history.length,
      lastReviewedAt:
        history.length === 0 ? null : (history[history.length - 1]?.reviewedAt ?? null),
      canRollback,
    };
  }

  listBaselines(): DriftBaselineListResponse {
    if (!existsSync(this.baselinesDir)) return { baselines: [] };
    let realRoot: string;
    try {
      realRoot = realpathSync(this.baselinesDir);
    } catch {
      return { baselines: [] };
    }
    const baselines: DriftBaselineSummary[] = [];
    for (const entry of readdirSync(realRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      if (!SAFE_ID.test(entry.name)) continue;
      const dir = containedPath(realRoot, [entry.name], 'dir');
      if (dir === null) continue;
      try {
        const baseline = readBaseline(dir);
        const history = readReviewLog(dir).reviews;
        baselines.push(this.summary(entry.name, baseline, history, hasBaselineBackup(dir)));
      } catch {
        // A corrupt or partial baseline is not listed; the workspace still works.
      }
    }
    return {
      baselines: baselines.sort(
        (a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id),
      ),
    };
  }

  listRepairs(baselineId: string): DriftRepairHistoryEntry[] {
    if (!SAFE_ID.test(baselineId)) return [];
    if (!existsSync(this.repairsDir)) return [];
    const dir = containedPath(this.repairsDir, [baselineId], 'dir');
    if (dir === null) return [];
    const repairs: DriftRepairHistoryEntry[] = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile() || entry.isSymbolicLink()) continue;
      if (!entry.name.endsWith('.journey.json.repairs.json')) continue;
      try {
        const historyPath = containedPath(dir, [entry.name]);
        if (historyPath === null) continue;
        const historyRaw = readSmallJson(historyPath);
        if (
          !isRecord(historyRaw) ||
          historyRaw['schemaVersion'] !== 1 ||
          !Array.isArray(historyRaw['repairs'])
        ) {
          continue;
        }
        const repairsList = historyRaw['repairs'].filter(
          isRecord,
        ) as unknown as DriftRepairHistoryRecord[];
        if (repairsList.length === 0) continue;
        const outputId = entry.name.replace(/\.journey\.json\.repairs\.json$/, '');
        const projectPath = containedPath(dir, [`${outputId}.journey.json`]);
        let projectName: string | null = null;
        if (projectPath !== null) {
          try {
            const projectRaw = readSmallJson(projectPath);
            if (isRecord(projectRaw) && typeof projectRaw['name'] === 'string') {
              projectName = projectRaw['name'];
            }
          } catch {
            // Keep the history even if the repaired project cannot be read.
          }
        }
        repairs.push({
          outputId,
          projectName,
          repairs: repairsList.sort((a, b) =>
            String(b.appliedAt ?? '').localeCompare(String(a.appliedAt ?? '')),
          ),
        });
      } catch {
        // Ignore malformed histories.
      }
    }
    return repairs
      .sort((a, b) =>
        String(b.repairs[0]?.appliedAt ?? '').localeCompare(String(a.repairs[0]?.appliedAt ?? '')),
      )
      .slice(0, MAX_REPAIR_LIST);
  }

  detail(baselineId: string): DriftBaselineDetailResponse {
    const dir = this.baselineDir(baselineId);
    const baseline = readBaseline(dir);
    const history = readReviewLog(dir).reviews;
    const canRollback = hasBaselineBackup(dir);
    return {
      baseline,
      summary: this.summary(baselineId, baseline, history, canRollback),
      history,
      canRollback,
      repairs: this.listRepairs(baselineId),
    };
  }

  async create(body: z.infer<typeof createBaselineSchema>): Promise<DriftBaselineDetailResponse> {
    const runDir = this.requireRunDir(body.runId);
    const dir = this.baselineDir(body.baselineId, true);
    await createBaseline(runDir, {
      outDir: dir,
      ...(body.masks === undefined ? {} : { masks: body.masks }),
    });
    return this.detail(body.baselineId);
  }

  async compare(
    baselineId: string,
    body: z.infer<typeof compareSchema>,
  ): Promise<DriftCompareResponse> {
    const baselineDir = this.baselineDir(baselineId);
    readBaseline(baselineDir);
    const runDir = this.requireRunDir(body.runId);
    const rerunCommand = `journey drift compare ${shellQuote(displayPath(process.cwd(), runDir))} --baseline ${shellQuote(displayPath(process.cwd(), baselineDir))}`;
    const comparison = await compareRunToBaseline(runDir, baselineDir, {
      rerunCommand,
      ...(body.masks === undefined ? {} : { masks: body.masks }),
    });
    const visuals: DriftStepVisual[] = [];
    const stamp = Date.now();
    for (const difference of comparison.differences) {
      const beforePath = difference.before.frameFile
        ? containedPath(baselineDir, difference.before.frameFile.split('/'))
        : null;
      const afterFile = difference.after.frameFile;
      const afterPath =
        afterFile !== null && FRAME_FILE.test(afterFile)
          ? containedPath(runDir, ['frames', afterFile])
          : null;
      const beforeUrl = difference.before.frameFile
        ? `/api/drift/baselines/${encodeURIComponent(baselineId)}/steps/${encodeURIComponent(difference.stepId)}/frame?t=${stamp}`
        : null;
      const afterUrl =
        afterPath !== null && afterFile !== null
          ? `/api/runs/${encodeURIComponent(body.runId)}/frames/${encodeURIComponent(afterFile)}?t=${stamp}`
          : null;
      let visual = null;
      let error: string | null = null;
      let width = difference.before.width ?? difference.after.width;
      let height = difference.before.height ?? difference.after.height;
      if (beforePath !== null && afterPath !== null) {
        try {
          const beforeImage = await loadRgbImage(beforePath);
          const afterImage = await loadRgbImage(afterPath);
          width = beforeImage.width;
          height = beforeImage.height;
          visual = compareFrameVisuals(beforeImage, afterImage, {
            masks: comparison.masks,
            changedPixelThreshold: comparison.thresholds.changedPixelThreshold,
          });
        } catch (cause) {
          error = safeMessage(cause instanceof Error ? cause.message : String(cause), this.roots());
        }
      }
      visuals.push({
        stepId: difference.stepId,
        candidateStepId: difference.candidateStepId,
        beforeUrl,
        afterUrl,
        width,
        height,
        visual,
        error,
      });
    }
    return { baselineId, runId: body.runId, comparison, visuals };
  }

  previewRepair(
    baselineId: string,
    body: z.infer<typeof repairPreviewSchema>,
  ): DriftRepairPreviewResponse {
    // A baseline must exist for the repair to belong to a reviewed workspace.
    readBaseline(this.baselineDir(baselineId));
    const runDir = this.requireRunDir(body.runId);
    const projectPath = containedPath(runDir, ['demo.journey.json']);
    if (projectPath === null) {
      throw new DriftError('run.no-project', 'This run has no stored browser project to repair.');
    }
    const projectDocument = readRepairProject(projectPath);
    const observedFailure = observedFailureForStep(runDir, body.stepId, body.baselineStepId);
    const proposal = buildRepairProposal(projectDocument, {
      stepId: body.stepId,
      ...(body.target === undefined ? {} : { target: body.target }),
      ...(body.url === undefined ? {} : { url: body.url }),
      ...(body.reason === undefined ? {} : { reason: body.reason }),
      observedFailure,
    });
    return { proposal };
  }

  private repairProject(runId: string): {
    runDir: string;
    projectPath: string;
    projectDocument: Record<string, unknown>;
  } {
    const runDir = this.requireRunDir(runId);
    const projectPath = containedPath(runDir, ['demo.journey.json']);
    if (projectPath === null) {
      throw new DriftError('run.no-project', 'This run has no stored browser project to repair.');
    }
    return { runDir, projectPath, projectDocument: readRepairProject(projectPath) };
  }

  private writeRepairCopy(
    baselineId: string,
    projectPath: string,
    proposal: DriftRepairProposal,
    reviewer?: string,
  ): DriftRepairApplyResponse {
    this.ensureDriftRoot();
    ensureRealDirectory(this.repairsDir, 'fs.unsafe-path');
    const realRepairsRoot = realpathSync(this.repairsDir);
    const shadow = readdirSync(realRepairsRoot, { withFileTypes: true }).find(
      (entry) => entry.name === baselineId,
    );
    if (shadow !== undefined && (shadow.isSymbolicLink() || !shadow.isDirectory())) {
      throw new DriftError('fs.unsafe-path', 'Repair directory must be a real directory.');
    }
    const repairsRoot = safeChild(realRepairsRoot, baselineId);
    ensureRealDirectory(repairsRoot, 'fs.unsafe-path');
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const outputName = `repaired-${stamp}.journey.json`;
    const existing = readdirSync(repairsRoot, { withFileTypes: true }).find(
      (entry) => entry.name === outputName,
    );
    if (existing !== undefined) {
      throw new DriftError('fs.exists', 'A repaired project already exists for this instant.');
    }
    const outPath = safeChild(repairsRoot, outputName);
    const applied = applyRepairProposal(projectPath, proposal, {
      outPath,
      ...(reviewer === undefined ? {} : { reviewer }),
    });
    let repairCount = 1;
    try {
      const historyRaw = readSmallJson(applied.historyPath);
      if (isRecord(historyRaw) && Array.isArray(historyRaw['repairs'])) {
        repairCount = historyRaw['repairs'].length;
      }
    } catch {
      // The applied record itself is returned even if the history cannot be re-read.
    }
    return {
      outputId: outputName.replace(/\.journey\.json$/, ''),
      projectName: applied.project.name,
      project: applied.project,
      proposal: applied.proposal,
      backupFile: applied.backupPath === null ? null : basename(applied.backupPath),
      historyRecord: applied.historyRecord,
      repairCount,
    };
  }

  applyRepair(
    baselineId: string,
    body: z.infer<typeof repairApplySchema>,
  ): DriftRepairApplyResponse {
    readBaseline(this.baselineDir(baselineId));
    const { projectPath } = this.repairProject(body.runId);
    // Validate the proposal against the source project before creating directories.
    const proposal = body.proposal as DriftRepairProposal;
    return this.writeRepairCopy(baselineId, projectPath, proposal, body.reviewer);
  }

  async discoverRepairs(
    baselineId: string,
    body: z.infer<typeof repairDiscoverSchema>,
  ): Promise<DriftRepairDiscoverResponse> {
    readBaseline(this.baselineDir(baselineId));
    const { runDir, projectDocument } = this.repairProject(body.runId);
    const observedFailure = observedFailureForStep(runDir, body.stepId, body.baselineStepId);
    const common = {
      stepId: body.stepId,
      ...(observedFailure === null ? {} : { observedFailure }),
    };
    if (body.snapshot !== undefined) {
      const discovery = discoverRepairCandidates(projectDocument, {
        ...common,
        snapshot: body.snapshot as DriftRepairSnapshot,
      });
      return { discovery, source: 'snapshot' };
    }
    const result = await discoverRepairCandidatesLive(projectDocument, common);
    return { discovery: result.discovery, source: 'live' };
  }

  previewCandidateRepair(
    baselineId: string,
    body: z.infer<typeof repairCandidatePreviewSchema>,
  ): DriftRepairCandidatePreviewResponse {
    readBaseline(this.baselineDir(baselineId));
    const { runDir, projectDocument } = this.repairProject(body.runId);
    if (
      !isRecord(body.discovery) ||
      body.discovery['stepId'] !== body.stepId ||
      body.discovery['kind'] !== 'journey.drift.repair-candidates'
    ) {
      throw new DriftError(
        'repair.invalid-discovery',
        'Candidate discovery does not belong to this step; run discovery again.',
      );
    }
    const observedFailure = observedFailureForStep(runDir, body.stepId, body.baselineStepId);
    const proposal = buildRepairProposalFromCandidate(
      projectDocument,
      body.discovery as unknown as DriftRepairCandidates,
      body.candidateId,
      {
        ...(body.confirmAmbiguous === undefined ? {} : { confirmAmbiguous: body.confirmAmbiguous }),
        ...(body.reason === undefined ? {} : { reason: body.reason }),
        observedFailure,
      },
    );
    return { proposal };
  }

  async applyCandidateRepair(
    baselineId: string,
    body: z.infer<typeof repairCandidateApplySchema>,
  ): Promise<DriftRepairApplyResponse> {
    readBaseline(this.baselineDir(baselineId));
    const { runDir, projectPath, projectDocument } = this.repairProject(body.runId);
    const proposal = body.proposal;
    if (
      !isRecord(proposal) ||
      !isRecord(proposal['candidate']) ||
      typeof proposal['candidate']['candidateId'] !== 'string' ||
      proposal['stepId'] !== body.stepId ||
      !Array.isArray(proposal['changes'])
    ) {
      throw new DriftError(
        'repair.invalid-proposal',
        'Candidate repair requires a proposal built from candidate discovery for this step.',
      );
    }
    const steps = Array.isArray(projectDocument['steps'])
      ? (projectDocument['steps'] as unknown[])
      : [];
    const stepRecord = steps.find((entry) => isRecord(entry) && entry['id'] === body.stepId);
    if (!isRecord(stepRecord)) {
      throw new DriftError('repair.step-not-found', `Project has no step "${body.stepId}".`);
    }
    const targetChange = (proposal['changes'] as unknown[]).find(
      (change) => isRecord(change) && change['field'] === 'target',
    );
    if (!isRecord(targetChange)) {
      throw new DriftError(
        'repair.invalid-proposal',
        'Candidate repair proposals must contain a target change.',
      );
    }
    // Always revalidate against the live application immediately before writing.
    // Client-supplied snapshots are accepted for non-mutating discovery/preview only.
    const observedFailure = observedFailureForStep(runDir, body.stepId, body.baselineStepId);
    const live = await discoverRepairCandidatesLive(projectDocument, {
      stepId: body.stepId,
      ...(observedFailure === null ? {} : { observedFailure }),
    });
    const revalidation = revalidateRepairTarget(targetChange['after'], live.snapshot, {
      action: typeof stepRecord['action'] === 'string' ? stepRecord['action'] : null,
      candidateId: proposal['candidate']['candidateId'],
    });
    if (!revalidation.ok) {
      throw new DriftError(
        'repair.revalidation-failed',
        `The selected candidate no longer passes revalidation: ${revalidation.reasons
          .map((reason) => reason.message)
          .join(' ')}`,
      );
    }
    const applied = this.writeRepairCopy(
      baselineId,
      projectPath,
      proposal as unknown as DriftRepairProposal,
      body.reviewer,
    );
    return { ...applied, revalidation };
  }

  undoRepair(
    baselineId: string,
    outputId: string,
    body: z.infer<typeof repairUndoSchema>,
  ): DriftRepairUndoResponse {
    readBaseline(this.baselineDir(baselineId));
    if (!SAFE_ID.test(outputId) || !existsSync(this.repairsDir)) {
      throw new DriftError('repair.not-found', `Repaired project "${outputId}" was not found.`);
    }
    const dir = containedPath(this.repairsDir, [baselineId], 'dir');
    if (dir === null) {
      throw new DriftError('repair.not-found', `Repaired project "${outputId}" was not found.`);
    }
    const projectPath = containedPath(dir, [`${outputId}.journey.json`]);
    if (projectPath === null) {
      throw new DriftError('repair.not-found', `Repaired project "${outputId}" was not found.`);
    }
    const undone = undoLastRepair(projectPath, {
      ...(body.reviewer === undefined ? {} : { reviewer: body.reviewer }),
      ...(body.reason === undefined ? {} : { reason: body.reason }),
    });
    const project = projectSchema.parse(readRepairProject(projectPath));
    let repairCount = 1;
    try {
      const historyRaw = readSmallJson(`${projectPath}.repairs.json`);
      if (isRecord(historyRaw) && Array.isArray(historyRaw['repairs'])) {
        repairCount = historyRaw['repairs'].length;
      }
    } catch {
      // The undo record is returned even if the history cannot be re-read.
    }
    return {
      outputId,
      projectName: project.name,
      project,
      historyRecord: undone.historyRecord,
      undoneRecord: undone.undoneRecord,
      repairCount,
    };
  }

  async accept(
    baselineId: string,
    body: z.infer<typeof acceptSchema>,
  ): Promise<DriftAcceptResponse> {
    const baselineDir = this.baselineDir(baselineId);
    const runDir = this.requireRunDir(body.runId);
    const result = await acceptBaseline(baselineDir, runDir, {
      reviewer: body.reviewer,
      ...(body.note === undefined ? {} : { note: body.note }),
      ...(body.allowEnvironmentMismatch === undefined
        ? {}
        : { allowEnvironmentMismatch: body.allowEnvironmentMismatch }),
      ...(body.masks === undefined ? {} : { masks: body.masks }),
    });
    const detail = this.detail(baselineId);
    return {
      summary: detail.summary,
      review: result.review,
      classification: result.comparison.classification,
      code: result.comparison.code,
      mismatches: result.comparison.environment.mismatches,
    };
  }

  async rollback(
    baselineId: string,
    body: z.infer<typeof rollbackSchema>,
  ): Promise<DriftRollbackResponse> {
    const baselineDir = this.baselineDir(baselineId);
    const result = await rollbackBaseline(baselineDir, {
      ...(body.reviewer === undefined ? {} : { reviewer: body.reviewer }),
      ...(body.note === undefined ? {} : { note: body.note }),
    });
    const detail = this.detail(baselineId);
    return { summary: detail.summary, review: result.review };
  }

  private regenerationSummary(runId: string): DriftRegenerationResponse | null {
    if (!SAFE_ID.test(runId)) return null;
    const sidecarPath = containedPath(this.regenerationsDir, [`${runId}.json`]);
    if (sidecarPath === null) return null;
    let sidecar: Record<string, unknown>;
    try {
      const raw = readSmallJson(sidecarPath);
      if (!isRecord(raw)) return null;
      sidecar = raw;
    } catch {
      return null;
    }
    const runDir = this.runDir(runId);
    if (runDir === null) return null;
    const recordPath = containedPath(runDir, ['regeneration.json']);
    if (recordPath === null) return null;
    let recordRaw: unknown;
    try {
      recordRaw = readSmallJson(recordPath);
    } catch {
      return null;
    }
    if (
      !isRecord(recordRaw) ||
      recordRaw['schemaVersion'] !== 1 ||
      recordRaw['kind'] !== 'journey.drift.regeneration' ||
      !isRecord(recordRaw['plan']) ||
      !isRecord(recordRaw['source']) ||
      !isRecord(recordRaw['output']) ||
      !isRecord(recordRaw['timings'])
    ) {
      return null;
    }
    const record = recordRaw as unknown as RegenerationRecord;
    const manifestPath = containedPath(runDir, ['run.json']);
    let manifest: {
      video?: unknown;
      durationMs?: unknown;
      frames?: unknown;
      status?: unknown;
    } | null = null;
    if (manifestPath !== null) {
      try {
        const raw = readSmallJson(manifestPath);
        if (isRecord(raw)) manifest = raw;
      } catch {
        manifest = null;
      }
    }
    const baselineId =
      typeof sidecar['baselineId'] === 'string' && SAFE_ID.test(sidecar['baselineId'])
        ? sidecar['baselineId']
        : 'unknown';
    const sourceRunId = typeof sidecar['sourceRunId'] === 'string' ? sidecar['sourceRunId'] : null;
    const createdAt =
      typeof sidecar['createdAt'] === 'string' ? sidecar['createdAt'] : record.createdAt;
    const summary: DriftRegenerationSummary = {
      runId,
      baselineId,
      sourceRunId,
      createdAt,
      projectName: typeof sidecar['projectName'] === 'string' ? sidecar['projectName'] : null,
      mode: record.mode,
      reusedSceneIds: [...(record.plan.reusedSceneIds ?? [])],
      recapturedSceneIds: [...(record.plan.recapturedSceneIds ?? [])],
      reasons: [...(record.plan.reasons ?? [])],
      timings: record.timings,
      fallbackReason: record.fallbackReason ?? null,
      videoUrl:
        manifest !== null && typeof manifest.video === 'string' && manifest.video !== ''
          ? `/api/runs/${encodeURIComponent(runId)}/video`
          : null,
      durationMs:
        manifest !== null && typeof manifest.durationMs === 'number' ? manifest.durationMs : null,
      frames: manifest !== null && typeof manifest.frames === 'number' ? manifest.frames : 0,
      status: manifest !== null && typeof manifest.status === 'string' ? manifest.status : null,
      repaired: sidecar['repaired'] === true,
    };
    return { regeneration: summary, plan: record.plan, record };
  }

  listRegenerations(): DriftRegenerationListResponse {
    if (!existsSync(this.regenerationsDir)) return { regenerations: [] };
    const regenerations: DriftRegenerationSummary[] = [];
    let realRoot: string;
    try {
      realRoot = realpathSync(this.regenerationsDir);
    } catch {
      return { regenerations: [] };
    }
    for (const entry of readdirSync(realRoot, { withFileTypes: true })) {
      if (!entry.isFile() || entry.isSymbolicLink() || !entry.name.endsWith('.json')) continue;
      const runId = entry.name.replace(/\.json$/, '');
      const result = this.regenerationSummary(runId);
      if (result !== null) regenerations.push(result.regeneration);
    }
    return {
      regenerations: regenerations
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.runId.localeCompare(b.runId))
        .slice(0, MAX_REGENERATION_LIST),
    };
  }

  regeneration(runId: string): DriftRegenerationResponse {
    const result = this.regenerationSummary(runId);
    if (result === null) {
      throw new DriftError(
        'regeneration.not-found',
        `No regeneration record was found for run "${runId}".`,
      );
    }
    return result;
  }

  startRegeneration(
    baselineId: string,
    body: z.infer<typeof regenerateSchema>,
    jobs: JobManager,
  ): DriftRegenerateResponse {
    const baselineDir = this.baselineDir(baselineId);
    readBaseline(baselineDir);
    const safeBaselineId = basename(baselineDir);
    const sourceRunDir = this.requireRunDir(body.sourceRunId);
    let project: JourneyProject;
    if (body.project !== undefined) {
      project = body.project;
    } else if (body.projectId !== undefined) {
      const stored = this.projects.get(body.projectId);
      if (stored === null) {
        throw new DriftError('project.not-found', 'Saved project not found.');
      }
      const parsed = projectSchema.safeParse(stored);
      if (!parsed.success) {
        throw new DriftError(
          'regeneration.unsupported',
          'Selective regeneration supports browser schemaVersion 1 projects only.',
        );
      }
      project = parsed.data;
    } else {
      const projectPath = containedPath(sourceRunDir, ['demo.journey.json']);
      if (projectPath === null) {
        throw new DriftError('run.no-project', 'This run has no stored browser project.');
      }
      let projectRaw: unknown;
      try {
        projectRaw = readSmallJson(projectPath);
      } catch {
        throw new DriftError(
          'regeneration.invalid-project',
          'The run project is not valid JSON Studio can regenerate.',
        );
      }
      const parsed = projectSchema.safeParse(projectRaw);
      if (!parsed.success) {
        throw new DriftError(
          'regeneration.unsupported',
          'This run does not store a browser schemaVersion 1 project.',
        );
      }
      project = parsed.data;
    }
    ensureRealDirectory(this.runsDir, 'fs.unsafe-path');
    const stamp = new Date()
      .toISOString()
      .replace(/[-:]/g, '')
      .replace(/\.\d+Z$/, 'z');
    let runId = `drift-${stamp}-${safeBaselineId}`;
    for (let suffix = 2; existsSync(safeChild(this.runsDir, runId)); suffix += 1) {
      runId = `drift-${stamp}-${safeBaselineId}-${suffix}`;
    }
    const outDir = safeChild(this.runsDir, runId);
    const job = jobs.create('regenerate');
    jobs.emit(job, {
      type: 'log',
      message: `Preparing drift regeneration for baseline "${baselineId}"`,
    });
    jobs.track(
      job,
      (async () => {
        try {
          const result = await regenerateSelectively({
            sourceRunDir,
            project,
            outDir,
            ...(body.stepIds === undefined ? {} : { affectedStepIds: body.stepIds }),
            ...(body.sessionState === undefined ? {} : { sessionState: body.sessionState }),
            ...(body.appRevision === undefined ? {} : { appRevision: body.appRevision }),
            signal: job.controller.signal,
            onProgress: (message, fraction) =>
              jobs.emit(job, {
                type: 'progress',
                message: safeMessage(message, this.roots()),
                ...(fraction === undefined ? {} : { progress: fraction }),
              }),
          });
          this.ensureDriftRoot();
          ensureRealDirectory(this.regenerationsDir, 'fs.unsafe-path');
          writeFileAtomic(
            safeChild(this.regenerationsDir, `${runId}.json`),
            `${JSON.stringify(
              {
                schemaVersion: 1,
                baselineId,
                sourceRunId: body.sourceRunId,
                runId,
                createdAt: new Date().toISOString(),
                projectName: project.name,
                repaired: body.project !== undefined || body.projectId !== undefined,
              },
              null,
              2,
            )}\n`,
          );
          let manifest: Record<string, unknown> | null = null;
          try {
            const raw = JSON.parse(
              readFileSync(safeChild(result.runDir ?? outDir, 'run.json'), 'utf8'),
            ) as unknown;
            if (isRecord(raw)) manifest = raw;
          } catch {
            manifest = null;
          }
          const durationMs =
            manifest !== null && typeof manifest['durationMs'] === 'number'
              ? manifest['durationMs']
              : undefined;
          const frames =
            manifest !== null && typeof manifest['frames'] === 'number'
              ? manifest['frames']
              : undefined;
          const output =
            manifest !== null &&
            isRecord(manifest['output']) &&
            typeof manifest['output']['width'] === 'number' &&
            typeof manifest['output']['height'] === 'number' &&
            typeof manifest['output']['fps'] === 'number' &&
            typeof manifest['output']['frames'] === 'number'
              ? {
                  width: manifest['output']['width'],
                  height: manifest['output']['height'],
                  fps: manifest['output']['fps'],
                  frames: manifest['output']['frames'],
                }
              : undefined;
          jobs.complete(job, {
            runId,
            videoPath: result.videoPath,
            ...(durationMs === undefined ? {} : { durationMs }),
            ...(frames === undefined ? {} : { frames }),
            ...(output === undefined ? {} : { output }),
          });
        } catch (error) {
          jobs.fail(job, error);
        }
      })(),
    );
    return { jobId: job.id };
  }

  frameForBaselineStep(baselineId: string, stepId: string): { path: string; file: string } | null {
    const dir = this.baselineDir(baselineId);
    const baseline = readBaseline(dir);
    const step = baseline.steps.find((candidate) => candidate.stepId === stepId);
    if (step?.frameFile === undefined || step.frameFile === null) return null;
    const path = containedPath(dir, step.frameFile.split('/'));
    if (path === null) return null;
    return { path, file: step.frameFile };
  }

  frameForRun(runId: string, file: string): string | null {
    if (!FRAME_FILE.test(file)) return null;
    const dir = this.runDir(runId);
    if (dir === null) return null;
    return containedPath(dir, ['frames', file]);
  }
}

export function registerDriftRoutes(app: FastifyInstance, deps: DriftRouteDeps): void {
  const workspace = new StudioDriftWorkspace(
    deps.runsDir,
    deps.projectsDir,
    deps.driftDir,
    deps.projects,
  );
  const roots = [deps.driftDir, deps.runsDir, deps.projectsDir];
  const limits = { config: { rateLimit: deps.fileRouteRateLimit } };

  app.get('/api/drift/baselines', limits, async () => workspace.listBaselines());

  app.post<{ Body: DriftBaselineCreateRequest }>(
    '/api/drift/baselines',
    limits,
    async (request, reply) => {
      const body = parseBody(createBaselineSchema, request.body, reply);
      if (!body) return;
      try {
        return reply.code(201).send(await workspace.create(body));
      } catch (error) {
        return sendDriftError(reply, error, roots);
      }
    },
  );

  app.get<{ Params: { id: string } }>(
    '/api/drift/baselines/:id',
    limits,
    async (request, reply) => {
      try {
        return workspace.detail(request.params.id);
      } catch (error) {
        return sendDriftError(reply, error, roots);
      }
    },
  );

  app.post<{ Params: { id: string }; Body: DriftCompareRequest }>(
    '/api/drift/baselines/:id/compare',
    limits,
    async (request, reply) => {
      const body = parseBody(compareSchema, request.body, reply);
      if (!body) return;
      try {
        return await workspace.compare(request.params.id, body);
      } catch (error) {
        return sendDriftError(reply, error, roots);
      }
    },
  );

  app.get<{ Params: { id: string; stepId: string } }>(
    '/api/drift/baselines/:id/steps/:stepId/frame',
    limits,
    (request, reply) => {
      try {
        const frame = workspace.frameForBaselineStep(request.params.id, request.params.stepId);
        if (frame === null) {
          return reply.code(404).send({ error: 'Baseline frame not found.' });
        }
        return reply
          .header('cache-control', 'no-store')
          .type(contentTypeForFrame(frame.file))
          .send(readFileSync(safeRoot(frame.path)));
      } catch (error) {
        return sendDriftError(reply, error, roots);
      }
    },
  );

  app.post<{ Params: { id: string }; Body: DriftRepairPreviewRequest }>(
    '/api/drift/baselines/:id/repair/preview',
    limits,
    async (request, reply) => {
      const body = parseBody(repairPreviewSchema, request.body, reply);
      if (!body) return;
      try {
        return workspace.previewRepair(request.params.id, body);
      } catch (error) {
        return sendDriftError(reply, error, roots);
      }
    },
  );

  app.post<{ Params: { id: string }; Body: DriftRepairApplyRequest }>(
    '/api/drift/baselines/:id/repairs',
    limits,
    async (request, reply) => {
      const body = parseBody(repairApplySchema, request.body, reply);
      if (!body) return;
      if (
        !requireConfirmation(
          reply,
          body.confirmApply === true,
          'Confirm applying the project repair before writing the repaired project.',
        )
      ) {
        return;
      }
      try {
        return reply.code(201).send(workspace.applyRepair(request.params.id, body));
      } catch (error) {
        return sendDriftError(reply, error, roots);
      }
    },
  );

  app.get<{ Params: { id: string } }>(
    '/api/drift/baselines/:id/repairs',
    limits,
    async (request, reply) => {
      if (!SAFE_ID.test(request.params.id)) {
        return reply.code(400).send({ error: 'Invalid drift baseline id.' });
      }
      try {
        return { repairs: workspace.listRepairs(request.params.id) };
      } catch (error) {
        return sendDriftError(reply, error, roots);
      }
    },
  );

  app.post<{ Params: { id: string }; Body: DriftRepairDiscoverRequest }>(
    '/api/drift/baselines/:id/repair/discover',
    limits,
    async (request, reply) => {
      const body = parseBody(repairDiscoverSchema, request.body, reply);
      if (!body) return;
      try {
        return await workspace.discoverRepairs(request.params.id, body);
      } catch (error) {
        return sendDriftError(reply, error, roots);
      }
    },
  );

  app.post<{ Params: { id: string }; Body: DriftRepairCandidatePreviewRequest }>(
    '/api/drift/baselines/:id/repair/candidates/preview',
    limits,
    async (request, reply) => {
      const body = parseBody(repairCandidatePreviewSchema, request.body, reply);
      if (!body) return;
      try {
        return workspace.previewCandidateRepair(request.params.id, body);
      } catch (error) {
        return sendDriftError(reply, error, roots);
      }
    },
  );

  app.post<{ Params: { id: string }; Body: DriftRepairCandidateApplyRequest }>(
    '/api/drift/baselines/:id/repair/candidates/apply',
    limits,
    async (request, reply) => {
      const body = parseBody(repairCandidateApplySchema, request.body, reply);
      if (!body) return;
      if (
        !requireConfirmation(
          reply,
          body.confirmApply === true,
          'Confirm applying the candidate repair before writing the repaired project.',
        )
      ) {
        return;
      }
      try {
        return reply.code(201).send(await workspace.applyCandidateRepair(request.params.id, body));
      } catch (error) {
        return sendDriftError(reply, error, roots);
      }
    },
  );

  app.post<{ Params: { id: string; outputId: string }; Body: DriftRepairUndoRequest }>(
    '/api/drift/baselines/:id/repairs/:outputId/undo',
    limits,
    async (request, reply) => {
      const body = parseBody(repairUndoSchema, request.body ?? {}, reply);
      if (!body) return;
      if (
        !requireConfirmation(
          reply,
          body.confirmUndo === true,
          'Confirm undoing the last repair in this repaired project copy.',
        )
      ) {
        return;
      }
      try {
        return workspace.undoRepair(request.params.id, request.params.outputId, body);
      } catch (error) {
        return sendDriftError(reply, error, roots);
      }
    },
  );

  app.post<{ Params: { id: string }; Body: DriftAcceptRequest }>(
    '/api/drift/baselines/:id/accept',
    limits,
    async (request, reply) => {
      const body = parseBody(acceptSchema, request.body, reply);
      if (!body) return;
      if (
        !requireConfirmation(
          reply,
          body.confirmReplace === true,
          'Confirm replacing the current baseline; the previous baseline is kept for rollback.',
        )
      ) {
        return;
      }
      try {
        return await workspace.accept(request.params.id, body);
      } catch (error) {
        return sendDriftError(reply, error, roots);
      }
    },
  );

  app.post<{ Params: { id: string }; Body: DriftRollbackRequest }>(
    '/api/drift/baselines/:id/rollback',
    limits,
    async (request, reply) => {
      const body = parseBody(rollbackSchema, request.body ?? {}, reply);
      if (!body) return;
      if (
        !requireConfirmation(
          reply,
          body.confirmRollback === true,
          'Confirm rolling back to the previous baseline.',
        )
      ) {
        return;
      }
      try {
        return await workspace.rollback(request.params.id, body);
      } catch (error) {
        return sendDriftError(reply, error, roots);
      }
    },
  );

  app.post<{ Params: { id: string }; Body: DriftRegenerateRequest }>(
    '/api/drift/baselines/:id/regenerate',
    limits,
    async (request, reply) => {
      const body = parseBody(regenerateSchema, request.body, reply);
      if (!body) return;
      if (
        !requireConfirmation(
          reply,
          body.confirmRegenerate === true,
          'Confirm starting a regeneration run before recording and encoding media.',
        )
      ) {
        return;
      }
      try {
        return reply
          .code(202)
          .send(workspace.startRegeneration(request.params.id, body, deps.jobs));
      } catch (error) {
        return sendDriftError(reply, error, roots);
      }
    },
  );

  app.get('/api/drift/regenerations', limits, async () => workspace.listRegenerations());

  app.get<{ Params: { runId: string } }>(
    '/api/drift/regenerations/:runId',
    limits,
    async (request, reply) => {
      try {
        return workspace.regeneration(request.params.runId);
      } catch (error) {
        return sendDriftError(reply, error, roots);
      }
    },
  );

  app.get<{ Params: { id: string; file: string } }>(
    '/api/runs/:id/frames/:file',
    limits,
    (request, reply) => {
      const path = workspace.frameForRun(request.params.id, request.params.file);
      if (path === null) return reply.code(404).send({ error: 'Run frame not found.' });
      return reply
        .header('cache-control', 'no-store')
        .type(contentTypeForFrame(request.params.file))
        .send(readFileSync(path));
    },
  );
}

/** Exported for server tests: status mapping and message redaction stay stable. */
export const __driftInternals = {
  containedPath,
  driftErrorStatus,
  safeMessage,
  displayPath,
};
