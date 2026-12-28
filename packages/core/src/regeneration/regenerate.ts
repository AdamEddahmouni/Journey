/**
 * Selective demonstration regeneration (Sprint 3 B3 execution phase).
 *
 * A regeneration plan is built read-only from an assessment and provenance.
 * Execution requires an explicit approval flag, verifies source digests, can
 * only recapture scenes that start with their own same-origin navigation in a
 * fresh browser context, and writes assembled output to a new destination.
 * Original recordings, timelines, frame manifests and exports are never
 * changed. Scenes that depend on earlier state or need review are not
 * executed automatically.
 */
import { createHash, randomUUID } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { projectSchema, type JourneyProject } from '@journey/protocol';
import { z } from 'zod';
import type { CapturedFrame } from '../capture/index.js';
import type { Pace } from '../motion/index.js';
import { exportRun, recordProject, type RecordResult } from '../replay/index.js';
import type { Timeline, TimelineEvent } from '../timeline.js';
import { validateProject } from '../validation/index.js';
import {
  groupProjectScenes,
  loadProvenanceFromRun,
  parseSceneProvenanceDocument,
  stepDigest,
  type ProjectAssessment,
  type SceneProvenanceDocument,
  type SceneProvenanceRecord,
} from './index.js';

export const REGENERATION_PLAN_VERSION = 1;

const validityStatusSchema = z.enum([
  'current',
  'potentially_stale',
  'invalidated',
  'requires_recapture',
  'requires_review',
  'unknown',
]);

const captureRangeSchema = z.strictObject({
  startMs: z.number().nonnegative(),
  endMs: z.number().nonnegative(),
  durationMs: z.number().nonnegative(),
  startFrame: z.number().int().nonnegative(),
  endFrame: z.number().int().nonnegative(),
  frameCount: z.number().int().nonnegative(),
});

const planSceneSchema = z.strictObject({
  id: z.string().min(1).max(120),
  name: z.string().min(1).max(120),
  index: z.number().int().nonnegative(),
  action: z.enum(['reuse', 'recapture', 'review', 'blocked']),
  status: validityStatusSchema,
  provenanceSceneId: z.string().nullable(),
  stepIds: z.array(z.string().min(1)).min(1).max(500),
  stepDigest: z.string().min(1).nullable(),
  independent: z.boolean(),
  requiresRender: z.boolean(),
  reason: z.string().min(1).max(2_000),
  capture: captureRangeSchema.nullable(),
});

const regenerationPlanSchema = z.strictObject({
  schemaVersion: z.literal(REGENERATION_PLAN_VERSION),
  createdAt: z.string(),
  projectName: z.string().min(1).max(120),
  targetUrl: z.string().min(1).max(2_000),
  source: z.strictObject({
    runId: z.string().min(1).max(200),
    projectDigest: z.string().length(64),
    provenanceDigest: z.string().length(64),
    timelineDigest: z.string().length(64),
    framesManifestDigest: z.string().length(64),
    sceneCount: z.number().int().nonnegative(),
    durationMs: z.number().nonnegative(),
  }),
  scenes: z.array(planSceneSchema).min(1).max(100),
  summary: z.strictObject({
    reuseScenes: z.number().int().nonnegative(),
    recaptureScenes: z.number().int().nonnegative(),
    reviewScenes: z.number().int().nonnegative(),
    blockedScenes: z.number().int().nonnegative(),
    reusableMs: z.number().nonnegative(),
    estimatedRecaptureMs: z.number().nonnegative(),
    fullRecaptureMs: z.number().nonnegative(),
    executable: z.boolean(),
  }),
  execution: z.strictObject({
    approvalRequired: z.literal(true),
    browserEngine: z.literal('chromium'),
    concurrentRecapture: z.literal(false),
  }),
  limits: z.array(z.string().max(500)).max(20),
});

export type RegenerationPlanScene = z.infer<typeof planSceneSchema>;
export type RegenerationPlan = z.infer<typeof regenerationPlanSchema>;

export class RegenerationPlanError extends Error {}
export class RegenerationExecutionError extends Error {}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, entry]) => entry !== undefined)
      .sort(([left], [right]) => left.localeCompare(right));
    return Object.fromEntries(entries.map(([key, entry]) => [key, canonicalize(entry)]));
  }
  return value;
}

function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}

function sha256(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

function originOf(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

function sceneStepDigest(group: { steps: JourneyProject['steps'] }): string {
  return stepDigest(group.steps as Parameters<typeof stepDigest>[0]);
}

const READ_ONLY_PRECEDING_ACTIONS = new Set<JourneyProject['steps'][number]['action']>([
  'navigate',
  'wait',
  'assert',
]);

/** Non-final scenes in a batched recapture may only use read-only step types. */
const BATCH_INTERMEDIATE_STEP_ACTIONS = new Set<JourneyProject['steps'][number]['action']>([
  ...READ_ONLY_PRECEDING_ACTIONS,
  'scroll',
]);

export function assertBatchedIntermediateScenesReadOnly(
  groups: ReturnType<typeof groupProjectScenes>,
): void {
  for (let index = 0; index < groups.length - 1; index += 1) {
    const group = groups[index]!;
    for (const step of group.steps.slice(1)) {
      if (!BATCH_INTERMEDIATE_STEP_ACTIONS.has(step.action)) {
        throw new RegenerationExecutionError(
          `Batched recapture scene ${group.name} includes ${step.action}; only the final batched scene may perform interactions.`,
        );
      }
    }
  }
}

/**
 * A scene is independently recapturable only when it navigates first and no
 * earlier scene performed an interaction that could change server, session or
 * browser-storage state. Navigations alone do not establish a restored state
 * for authenticated or mutated applications, so any earlier interaction
 * blocks independent recapture.
 */
export function sceneIsIndependent(
  project: JourneyProject,
  steps: JourneyProject['steps'],
  precedingSteps: JourneyProject['steps'] = [],
): { independent: boolean; reason: string } {
  const mutatingEarlier = precedingSteps.filter(
    (step) => !READ_ONLY_PRECEDING_ACTIONS.has(step.action),
  );
  if (mutatingEarlier.length > 0) {
    return {
      independent: false,
      reason:
        'Earlier scenes perform interactions that may change application, session or storage state; no qualified starting-state restoration exists, so recapture requires earlier scenes or a full recapture.',
    };
  }
  const first = steps[0];
  if (!first || first.action !== 'navigate') {
    return {
      independent: false,
      reason:
        'Scene does not begin with a navigation, so it depends on earlier application state; recapture requires earlier scenes or a full recapture.',
    };
  }
  const targetOrigin = originOf(project.target.url);
  const firstOrigin = originOf(first.url);
  if (targetOrigin === null || firstOrigin === null || targetOrigin !== firstOrigin) {
    return {
      independent: false,
      reason: 'Scene navigates outside the recorded application origin.',
    };
  }
  return {
    independent: true,
    reason:
      'Scene starts with a same-origin navigation in a fresh browser context, so it can be recaptured alone.',
  };
}

/** Parse and validate an untrusted regeneration plan. */
export function validateRegenerationPlan(
  value: unknown,
): { ok: true; plan: RegenerationPlan } | { ok: false; error: string } {
  const parsed = regenerationPlanSchema.safeParse(value);
  if (!parsed.success) {
    return {
      ok: false,
      error: parsed.error.issues
        .slice(0, 8)
        .map((issue) => `${issue.path.join('.') || 'plan'}: ${issue.message}`)
        .join('; '),
    };
  }
  const ids = new Set<string>();
  for (let index = 0; index < parsed.data.scenes.length; index += 1) {
    const scene = parsed.data.scenes[index]!;
    if (ids.has(scene.id)) return { ok: false, error: `duplicate scene id: ${scene.id}` };
    if (scene.index !== index) return { ok: false, error: `scene index out of order: ${scene.id}` };
    if (scene.action === 'reuse' && scene.capture === null) {
      return { ok: false, error: `reused scene ${scene.id} needs a capture range` };
    }
    ids.add(scene.id);
  }
  if (parsed.data.source.sceneCount !== parsed.data.scenes.length) {
    return { ok: false, error: 'plan scene count does not match source.sceneCount' };
  }
  const count = (action: RegenerationPlanScene['action']): number =>
    parsed.data.scenes.filter((scene) => scene.action === action).length;
  if (
    parsed.data.summary.reuseScenes !== count('reuse') ||
    parsed.data.summary.recaptureScenes !== count('recapture') ||
    parsed.data.summary.reviewScenes !== count('review') ||
    parsed.data.summary.blockedScenes !== count('blocked')
  ) {
    return { ok: false, error: 'plan summary counts do not match its scenes' };
  }
  if (
    parsed.data.summary.executable !==
    (count('review') === 0 && count('blocked') === 0 && count('recapture') > 0)
  ) {
    return { ok: false, error: 'plan summary executable flag does not match its scenes' };
  }
  return { ok: true, plan: parsed.data };
}

/**
 * Build a read-only regeneration plan from an assessment and the recorded
 * provenance. Never executes application actions.
 */
export function buildRegenerationPlan(
  projectInput: JourneyProject,
  assessment: ProjectAssessment,
  provenanceInput: SceneProvenanceDocument,
  options: { generatedAt?: string } = {},
): RegenerationPlan {
  const project = projectSchema.parse(projectInput);
  const parsedProvenance = parseSceneProvenanceDocument(provenanceInput);
  if (!parsedProvenance.ok) {
    throw new RegenerationPlanError(`Cannot build plan: ${parsedProvenance.error}`);
  }
  const provenance = parsedProvenance.document;
  if (!assessment.provenance.found) {
    throw new RegenerationPlanError(
      `Cannot build plan: ${assessment.provenance.error ?? 'missing provenance'}`,
    );
  }
  if (!assessment.captureDependencies.ok) {
    throw new RegenerationPlanError(
      `Cannot build plan: source capture artifacts failed verification (${assessment.captureDependencies.issues.join('; ') || 'digest mismatch'}); full recapture is required.`,
    );
  }
  if (originOf(project.target.url) !== provenance.application.origin) {
    throw new RegenerationPlanError(
      'Cannot build plan: project origin no longer matches the recorded application origin.',
    );
  }
  const groups = groupProjectScenes(project);
  const assessmentById = new Map(assessment.scenes.map((scene) => [scene.id, scene]));
  const provenanceById = new Map(provenance.scenes.map((scene) => [scene.id, scene]));
  const precedingSteps: JourneyProject['steps'] = [];
  const scenes: RegenerationPlanScene[] = groups.map((group) => {
    const scene = assessmentById.get(group.id);
    const recorded = scene?.provenanceSceneId
      ? (provenanceById.get(scene.provenanceSceneId) ?? null)
      : null;
    const independence = sceneIsIndependent(project, group.steps, precedingSteps);
    precedingSteps.push(...group.steps);
    const digest = sceneStepDigest(group);
    const provenanceMatches =
      recorded !== null &&
      recorded.stepDigest === digest &&
      recorded.stepIds.join('\u0000') === group.steps.map((s) => s.id).join('\u0000');
    const capture =
      recorded !== null
        ? {
            startMs: recorded.startMs,
            endMs: recorded.endMs,
            durationMs: recorded.durationMs,
            startFrame: recorded.startFrame,
            endFrame: recorded.endFrame,
            frameCount: recorded.frameCount,
          }
        : null;
    const status = scene?.status ?? 'unknown';
    const base = {
      id: group.id,
      name: group.name,
      index: group.index,
      status,
      provenanceSceneId: recorded?.id ?? null,
      stepIds: group.steps.map((step) => step.id),
      stepDigest: digest,
      independent: independence.independent,
      requiresRender: scene?.requiresRender ?? false,
      capture,
    };
    if (scene?.reusable && status === 'current' && recorded !== null && provenanceMatches) {
      return {
        ...base,
        action: 'reuse',
        reason: scene.requiresRender
          ? 'Recorded capture verified current; presentation or output changed, so re-render only.'
          : 'Recorded capture verified current; reuse without recapture.',
      };
    }
    if (scene?.recaptureRequired && status === 'requires_recapture') {
      if (!independence.independent) {
        return { ...base, action: 'blocked', reason: independence.reason };
      }
      return {
        ...base,
        action: 'recapture',
        reason: provenanceMatches
          ? `Confirmed change requires recapture. ${independence.reason}`
          : `Scene steps changed since recording and the scene starts independently; recapture will record the updated steps. ${independence.reason}`,
      };
    }
    if (status === 'requires_review' || status === 'potentially_stale' || status === 'unknown') {
      return {
        ...base,
        action: 'review',
        reason:
          scene?.reasons.join('; ') ||
          'Freshness is not established; a human must review before reuse or recapture.',
      };
    }
    return {
      ...base,
      action: 'blocked',
      reason:
        scene?.reasons.join('; ') ||
        'Scene cannot be reused or independently recaptured; full recapture is required.',
    };
  });
  const count = (action: RegenerationPlanScene['action']): number =>
    scenes.filter((scene) => scene.action === action).length;
  const reusableMs = scenes
    .filter((scene) => scene.action === 'reuse')
    .reduce((total, scene) => total + (scene.capture?.durationMs ?? 0), 0);
  const fullRecaptureMs = assessment.summary.fullRecaptureMs;
  const estimatedRecaptureMs = scenes
    .filter((scene) => scene.action !== 'reuse')
    .reduce((total, scene) => total + (scene.capture?.durationMs ?? 0), 0);
  return {
    schemaVersion: REGENERATION_PLAN_VERSION,
    createdAt: options.generatedAt ?? new Date().toISOString(),
    projectName: project.name,
    targetUrl: project.target.url,
    source: {
      runId: provenance.capture.runId,
      projectDigest: sha256(canonicalJson(project)),
      provenanceDigest: sha256(canonicalJson(provenance)),
      timelineDigest: provenance.capture.timelineDigest,
      framesManifestDigest: provenance.capture.framesManifestDigest,
      sceneCount: groups.length,
      durationMs: provenance.capture.durationMs,
    },
    scenes,
    summary: {
      reuseScenes: count('reuse'),
      recaptureScenes: count('recapture'),
      reviewScenes: count('review'),
      blockedScenes: count('blocked'),
      reusableMs,
      estimatedRecaptureMs,
      fullRecaptureMs,
      executable: count('review') === 0 && count('blocked') === 0 && count('recapture') > 0,
    },
    execution: {
      approvalRequired: true,
      browserEngine: 'chromium',
      concurrentRecapture: false,
    },
    limits: [
      'Plan generation is read-only and never executes application actions.',
      'Only scenes that begin with their own same-origin navigation are independently recapturable.',
      'A human must review potentially stale, unknown or review-required scenes; they are not executed automatically.',
      'Recapture runs in Chromium in a fresh browser context without stored session state and without permitting consequential actions.',
      'A scene after any earlier click, input or other interaction is not independently recaptured because server, session or storage state may depend on those actions.',
      'Unchanged URLs or semantic fingerprints do not prove visual equivalence; reused scenes rely on the recorded assessment.',
      'Re-encoding the assembled presentation recomputes camera transitions across scene boundaries; it is not a frame-identical copy of the source video.',
      'Independent scenes use separate Chromium contexts by default. Experimental opt-in batching shares browser state and is not qualified for session- or storage-sensitive applications.',
    ],
  };
}

// ---------------------------------------------------------------------------
// Execution
// ---------------------------------------------------------------------------

type SafeFrame = CapturedFrame;

interface ReadRun {
  timeline: Timeline;
  frames: SafeFrame[];
  timelineRaw: string;
  framesRaw: string;
}

function parseRun(runDir: string, label: string): ReadRun {
  const timelinePath = join(runDir, 'timeline.json');
  const framesPath = join(runDir, 'frames.json');
  if (!existsSync(timelinePath) || !existsSync(framesPath)) {
    throw new RegenerationExecutionError(`${label} is missing timeline.json or frames.json.`);
  }
  const timelineRaw = readFileSync(timelinePath, 'utf8');
  const framesRaw = readFileSync(framesPath, 'utf8');
  let timeline: Timeline;
  let frameList: unknown;
  try {
    timeline = JSON.parse(timelineRaw) as Timeline;
    frameList = JSON.parse(framesRaw);
  } catch {
    throw new RegenerationExecutionError(`${label} has unreadable timeline or frame data.`);
  }
  if (
    !timeline ||
    typeof timeline !== 'object' ||
    typeof timeline.endedAtMs !== 'number' ||
    !Number.isFinite(timeline.endedAtMs) ||
    timeline.endedAtMs < 0 ||
    !Array.isArray(timeline.events) ||
    !timeline.viewport ||
    typeof timeline.viewport.width !== 'number' ||
    typeof timeline.viewport.height !== 'number'
  ) {
    throw new RegenerationExecutionError(`${label} has an invalid timeline.`);
  }
  if (!Array.isArray(frameList) || frameList.length === 0 || frameList.length > 20_000) {
    throw new RegenerationExecutionError(`${label} has an invalid frame list.`);
  }
  const framesDir = join(runDir, 'frames');
  const frames: SafeFrame[] = [];
  for (const raw of frameList as Array<Record<string, unknown>>) {
    if (!raw || typeof raw !== 'object') {
      throw new RegenerationExecutionError(`${label} contains an invalid frame entry.`);
    }
    const file = raw.file;
    if (
      typeof file !== 'string' ||
      file.length === 0 ||
      file.length > 200 ||
      basename(file) !== file ||
      file.includes('..')
    ) {
      throw new RegenerationExecutionError(`${label} contains an unsafe frame file name.`);
    }
    if (
      typeof raw.tMs !== 'number' ||
      !Number.isFinite(raw.tMs) ||
      raw.tMs < 0 ||
      raw.tMs > timeline.endedAtMs + 1_000 ||
      typeof raw.width !== 'number' ||
      typeof raw.height !== 'number' ||
      raw.width <= 0 ||
      raw.height <= 0
    ) {
      throw new RegenerationExecutionError(`${label} contains an invalid frame time or size.`);
    }
    if (!existsSync(join(framesDir, file))) {
      throw new RegenerationExecutionError(`${label} is missing frame file ${file}.`);
    }
    const frame: SafeFrame = {
      file,
      tMs: raw.tMs,
      width: raw.width,
      height: raw.height,
    };
    if (typeof raw.presentedAtMs === 'number' && Number.isFinite(raw.presentedAtMs)) {
      frame.presentedAtMs = raw.presentedAtMs;
    }
    if (typeof raw.stepId === 'string') frame.stepId = raw.stepId;
    if (raw.phase === 'before' || raw.phase === 'after') frame.phase = raw.phase;
    frames.push(frame);
  }
  frames.sort(
    (left, right) => (left.presentedAtMs ?? left.tMs) - (right.presentedAtMs ?? right.tMs),
  );
  return { timeline, frames, timelineRaw, framesRaw };
}

function frameTime(frame: CapturedFrame): number {
  return frame.presentedAtMs ?? frame.tMs;
}

/**
 * Independent groups start with an explicit navigation; before the final group
 * they contain only read-only actions. Match those navigation events in order
 * against their exact requested URLs. Never infer missing boundaries from an
 * unrelated event type or silently reuse a previous timestamp.
 */
function batchSceneStarts(
  groups: ReturnType<typeof groupProjectScenes>,
  events: TimelineEvent[],
): number[] {
  const navigations = events.filter((event) => event.type === 'navigate');
  const starts: number[] = [];
  let cursor = 0;
  for (const [index, group] of groups.entries()) {
    for (const [stepIndex, step] of group.steps.entries()) {
      if (stepIndex === 0 && step.action !== 'navigate') {
        throw new RegenerationExecutionError(
          'Batched recapture scene does not start with navigation.',
        );
      }
      if (step.action !== 'navigate') continue;
      const event = navigations[cursor++];
      if (!event || event.url !== step.url || !Number.isFinite(event.tMs) || event.tMs < 0) {
        throw new RegenerationExecutionError(
          `Batched recapture has no matching navigation for ${step.id} in scene ${group.name}.`,
        );
      }
      if (stepIndex === 0) {
        const previous = starts.at(-1);
        if (previous !== undefined && event.tMs <= previous) {
          throw new RegenerationExecutionError(
            'Batched recapture scene boundaries must be increasing.',
          );
        }
        starts.push(event.tMs);
      }
      // Later actions in the final scene can legitimately navigate implicitly;
      // no further scene boundary is needed.
      if (index === groups.length - 1) break;
    }
  }
  return starts;
}

function countFramesInRange(
  frames: CapturedFrame[],
  startMs: number,
  endMs: number,
  includeEnd: boolean,
): number {
  return frames.filter((frame) => {
    const time = frameTime(frame);
    return time >= startMs && (includeEnd ? time <= endMs : time < endMs);
  }).length;
}

function shiftEvent(event: TimelineEvent, offset: number, sceneStart: number): TimelineEvent {
  const shifted = {
    ...event,
    tMs: Math.max(offset, offset + (event.tMs - sceneStart)),
  } as TimelineEvent;
  if (
    'dispatchedAtMs' in event &&
    typeof (event as { dispatchedAtMs?: unknown }).dispatchedAtMs === 'number'
  ) {
    (shifted as { dispatchedAtMs?: number }).dispatchedAtMs = Math.max(
      offset,
      offset + ((event as { dispatchedAtMs: number }).dispatchedAtMs - sceneStart),
    );
  }
  return shifted;
}

function isDelivered(
  event: TimelineEvent,
  sceneStart: number,
  sceneEnd: number,
  last: boolean,
): boolean {
  const time = event.tMs;
  return time >= sceneStart && (last ? time <= sceneEnd : time < sceneEnd);
}

export interface RegenerateOptions {
  project: JourneyProject;
  runDir: string;
  outputDir: string;
  /** Must be true; the caller records explicit approval of this plan. */
  approve: boolean;
  applicationVersion?: string | undefined;
  format?: 'mp4' | 'webm' | 'gif' | undefined;
  quality?: 'draft' | 'balanced' | 'high' | undefined;
  /** Skip composition/encoding for capture-only verification. Default true export. */
  export?: boolean | undefined;
  /** Demonstration pacing for scene recaptures; preserves the normal recorder default. */
  recapturePace?: Pace | undefined;
  /** Experimental: share one browser context across independently navigable scenes. Defaults false. */
  batchIndependentRecaptures?: boolean | undefined;
  signal?: AbortSignal | undefined;
  onProgress?: ((message: string, fraction?: number) => void) | undefined;
  /** Injectable recorder for tests; defaults to the real recordProject. */
  recorder?:
    | ((
        project: JourneyProject,
        options: {
          outputDir: string;
          skipExport?: boolean;
          pace?: Pace;
          browserEngine?: 'chromium';
          applicationVersion?: string;
          capture?: { viewport?: { width: number; height: number }; deviceScaleFactor?: number };
          signal?: AbortSignal;
        },
      ) => Promise<RecordResult>)
    | undefined;
  /** Injectable exporter for tests; defaults to exportRun. */
  exporter?: ((runDir: string, options: Record<string, unknown>) => Promise<string>) | undefined;
}

export interface RegenerateResult {
  schemaVersion: 1;
  planDigest: string;
  sourceRunDir: string;
  outputRunDir: string;
  outputPath: string | null;
  reusedScenes: string[];
  recapturedScenes: string[];
  recapturedRuns: Array<{
    sceneId: string;
    sceneName: string;
    runDir: string;
    frames: number;
    durationMs: number;
  }>;
  timeline: { durationMs: number; frames: number; events: number; width: number; height: number };
  validation: {
    projectValid: boolean;
    sourceDigestsVerified: boolean;
    sourceUnchanged: boolean;
  };
  limits: string[];
}

type RecorderFn = NonNullable<RegenerateOptions['recorder']>;
type ExporterFn = NonNullable<RegenerateOptions['exporter']>;

function contained(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/** Resolve an existing ancestor so symlinked parents cannot hide lexical escapes. */
function realPathOfPotential(target: string): string {
  let probe = resolve(target);
  const suffix: string[] = [];
  while (!existsSync(probe)) {
    const parent = dirname(probe);
    if (parent === probe) break;
    suffix.unshift(basename(probe));
    probe = parent;
  }
  let resolved = existsSync(probe) ? realpathSync(probe) : probe;
  for (const part of suffix) resolved = join(resolved, part);
  return resolve(resolved);
}

function framesContentDigest(runDir: string, frames: CapturedFrame[]): string {
  const hash = createHash('sha256');
  for (const frame of [...frames].sort((left, right) => left.file.localeCompare(right.file))) {
    hash.update(frame.file);
    hash.update('\u0000');
    hash.update(readFileSync(join(runDir, 'frames', frame.file)));
    hash.update('\u0000');
  }
  return hash.digest('hex');
}

/**
 * Execute an approved regeneration plan into a new destination. Returns only
 * after the original run is verified unchanged and the new output exists.
 */
export async function executeRegeneration(
  planInput: unknown,
  options: RegenerateOptions,
): Promise<RegenerateResult> {
  const validated = validateRegenerationPlan(planInput);
  if (!validated.ok) throw new RegenerationExecutionError(`Invalid plan: ${validated.error}`);
  const plan = validated.plan;
  if (options.approve !== true) {
    throw new RegenerationExecutionError(
      'Regeneration requires explicit approval (--approve) of the validated plan.',
    );
  }
  if (!plan.summary.executable) {
    const blocked = plan.scenes.filter(
      (scene) => scene.action === 'review' || scene.action === 'blocked',
    );
    throw new RegenerationExecutionError(
      `Plan is not executable: ${blocked.map((scene) => `${scene.name} (${scene.action})`).join(', ') || 'no recapturable scenes'}. Review or blocked scenes need a human decision before execution.`,
    );
  }
  const project = projectSchema.parse(options.project);
  const runDir = resolve(options.runDir);
  const outputDir = resolve(options.outputDir);
  if (!existsSync(runDir)) throw new RegenerationExecutionError('Source run folder not found.');
  const runReal = realpathSync(runDir);
  const outputTargetReal = realPathOfPotential(outputDir);
  if (contained(runReal, outputTargetReal) || contained(runDir, outputDir)) {
    throw new RegenerationExecutionError(
      'Regeneration output must be a new destination outside the source run folder (symlinks are resolved).',
    );
  }
  if (existsSync(outputDir)) {
    throw new RegenerationExecutionError('Regeneration output destination already exists.');
  }
  const projectDigest = sha256(canonicalJson(project));
  if (projectDigest !== plan.source.projectDigest) {
    throw new RegenerationExecutionError(
      'Project changed since the plan was built; re-run assessment and approve a new plan.',
    );
  }
  const loaded = loadProvenanceFromRun(runDir);
  if (!loaded.document) {
    throw new RegenerationExecutionError(
      `Source provenance unavailable: ${loaded.error ?? 'missing'}`,
    );
  }
  const parsedProvenance = parseSceneProvenanceDocument(loaded.document);
  if (!parsedProvenance.ok) {
    throw new RegenerationExecutionError(`Source provenance is invalid: ${parsedProvenance.error}`);
  }
  const provenance = parsedProvenance.document;
  if (sha256(canonicalJson(provenance)) !== plan.source.provenanceDigest) {
    throw new RegenerationExecutionError('Source provenance changed since the plan was built.');
  }
  if (provenance.capture.runId !== plan.source.runId) {
    throw new RegenerationExecutionError('Source run identity does not match the plan.');
  }
  const sourceRun = parseRun(runDir, 'Source run');
  const sourceFramesDigest = framesContentDigest(runDir, sourceRun.frames);
  if (
    sha256(sourceRun.timelineRaw) !== provenance.capture.timelineDigest ||
    sha256(sourceRun.framesRaw) !== provenance.capture.framesManifestDigest ||
    plan.source.timelineDigest !== provenance.capture.timelineDigest ||
    plan.source.framesManifestDigest !== provenance.capture.framesManifestDigest
  ) {
    throw new RegenerationExecutionError(
      'Source timeline or frame manifest failed digest verification; full recapture is required.',
    );
  }
  const groups = groupProjectScenes(project);
  if (groups.length !== plan.scenes.length) {
    throw new RegenerationExecutionError('Plan scene list does not match the project.');
  }
  const provenanceById = new Map<string, SceneProvenanceRecord>(
    provenance.scenes.map((scene) => [scene.id, scene]),
  );
  for (let index = 0; index < groups.length; index += 1) {
    const group = groups[index]!;
    const scene = plan.scenes[index]!;
    if (
      scene.id !== group.id ||
      scene.name !== group.name ||
      scene.stepIds.join('\u0000') !== group.steps.map((step) => step.id).join('\u0000') ||
      scene.stepDigest !== sceneStepDigest(group)
    ) {
      throw new RegenerationExecutionError(
        `Plan scene ${scene.name} no longer matches the project.`,
      );
    }
    if (scene.action === 'reuse') {
      const recorded = scene.provenanceSceneId
        ? provenanceById.get(scene.provenanceSceneId)
        : undefined;
      if (
        !recorded ||
        recorded.stepDigest !== scene.stepDigest ||
        !scene.capture ||
        recorded.startMs !== scene.capture.startMs ||
        recorded.endMs !== scene.capture.endMs ||
        recorded.frameCount !== scene.capture.frameCount
      ) {
        throw new RegenerationExecutionError(
          `Reused scene ${scene.name} no longer matches recorded provenance.`,
        );
      }
      if (recorded.frameCount === 0) {
        throw new RegenerationExecutionError(`Reused scene ${scene.name} has no recorded frames.`);
      }
    } else if (scene.action === 'recapture') {
      const preceding = groups.slice(0, index).flatMap((entry) => entry.steps);
      const independence = sceneIsIndependent(project, group.steps, preceding);
      if (!independence.independent) {
        throw new RegenerationExecutionError(
          `Scene ${scene.name} is not independently recapturable: ${independence.reason}`,
        );
      }
    } else {
      throw new RegenerationExecutionError(`Plan contains non-executable scene ${scene.name}.`);
    }
  }

  const recorder: RecorderFn = options.recorder ?? (recordProject as unknown as RecorderFn);
  const exporter: ExporterFn = options.exporter ?? (exportRun as unknown as ExporterFn);
  const staging = join(
    dirname(outputDir),
    `.${basename(outputDir)}.staging-${randomUUID().slice(0, 8)}`,
  );
  mkdirSync(dirname(outputDir), { recursive: true });
  if (contained(runReal, realpathSync(dirname(outputDir)))) {
    throw new RegenerationExecutionError(
      'Regeneration output parent resolves inside the source run folder.',
    );
  }
  mkdirSync(staging, { recursive: false });

  try {
    const recaptureRoot = join(staging, 'recaptured');
    const recapturedData = new Map<
      string,
      {
        runDir: string;
        run: ReadRun;
        segmentStart: number;
        segmentEnd: number;
        includeEnd: boolean;
        frames: number;
        durationMs: number;
      }
    >();
    const recapturedRuns: RegenerateResult['recapturedRuns'] = [];
    const recaptureIndices = plan.scenes
      .map((scene, index) => (scene.action === 'recapture' ? index : -1))
      .filter((index) => index >= 0);
    const recordRecapture = async (
      subproject: JourneyProject,
      label: string,
    ): Promise<RecordResult> => {
      const issues = validateProject(subproject).filter((issue) => issue.severity === 'error');
      if (issues.length > 0) {
        throw new RegenerationExecutionError(
          `${label} cannot be recaptured safely: ${issues.map((issue) => issue.message).join(' ')}`,
        );
      }
      mkdirSync(recaptureRoot, { recursive: true });
      try {
        return await recorder(subproject, {
          outputDir: recaptureRoot,
          skipExport: true,
          ...(options.recapturePace === undefined ? {} : { pace: options.recapturePace }),
          browserEngine: 'chromium',
          // Recapture at the source run's viewport so portrait captures keep
          // their mobile layout and frame geometry. Device scale factor is not
          // persisted in provenance and falls back to the recorder default (2).
          capture: { viewport: sourceRun.timeline.viewport },
          ...(options.applicationVersion === undefined
            ? {}
            : { applicationVersion: options.applicationVersion }),
          ...(options.signal === undefined ? {} : { signal: options.signal }),
        });
      } catch (error) {
        if (error instanceof RegenerationExecutionError) throw error;
        throw new RegenerationExecutionError(
          `Recapture of ${label} failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    };
    const storeRecapturedScene = (
      scene: RegenerationPlanScene,
      recorded: RecordResult,
      recRun: ReadRun,
      segmentStart: number,
      segmentEnd: number,
      includeEnd: boolean,
    ): void => {
      if (recRun.frames.length === 0 || recRun.timeline.endedAtMs <= 0) {
        throw new RegenerationExecutionError(
          `Recapture of scene ${scene.name} produced no usable frames.`,
        );
      }
      if (
        recRun.timeline.viewport.width !== sourceRun.timeline.viewport.width ||
        recRun.timeline.viewport.height !== sourceRun.timeline.viewport.height
      ) {
        throw new RegenerationExecutionError(
          `Recapture of scene ${scene.name} used viewport ${recRun.timeline.viewport.width}x${recRun.timeline.viewport.height} instead of source viewport ${sourceRun.timeline.viewport.width}x${sourceRun.timeline.viewport.height}.`,
        );
      }
      if (segmentEnd <= segmentStart || segmentEnd > recRun.timeline.endedAtMs) {
        throw new RegenerationExecutionError(
          `Invalid batched capture boundary for scene ${scene.name}.`,
        );
      }
      const durationMs = segmentEnd - segmentStart;
      const frames = countFramesInRange(recRun.frames, segmentStart, segmentEnd, includeEnd);
      if (frames === 0) {
        throw new RegenerationExecutionError(
          `Recapture of scene ${scene.name} produced no frames in its capture range.`,
        );
      }
      recapturedData.set(scene.id, {
        runDir: recorded.runDir,
        run: recRun,
        segmentStart,
        segmentEnd,
        includeEnd,
        frames,
        durationMs,
      });
      recapturedRuns.push({
        sceneId: scene.id,
        sceneName: scene.name,
        runDir: recorded.runDir,
        frames,
        durationMs,
      });
    };

    if (recaptureIndices.length === 1 || options.batchIndependentRecaptures !== true) {
      for (const index of recaptureIndices) {
        const scene = plan.scenes[index]!;
        options.signal?.throwIfAborted();
        options.onProgress?.(
          `Recapturing scene ${scene.name} in Chromium`,
          index / plan.scenes.length,
        );
        const group = groups[index]!;
        const subproject = projectSchema.parse({
          schemaVersion: 1,
          name: `${project.name} - ${scene.name}`.slice(0, 120),
          target: project.target,
          presentation: project.presentation,
          steps: group.steps,
        });
        const recorded = await recordRecapture(subproject, `scene ${scene.name}`);
        options.signal?.throwIfAborted();
        const recRun = parseRun(recorded.runDir, `Recaptured scene ${scene.name}`);
        storeRecapturedScene(scene, recorded, recRun, 0, recRun.timeline.endedAtMs, true);
      }
    } else if (recaptureIndices.length > 1) {
      const batchGroups = recaptureIndices.map((index) => groups[index]!);
      assertBatchedIntermediateScenesReadOnly(batchGroups);
      const batchedSteps = batchGroups.flatMap((group) => group.steps);
      const sceneLabel = batchGroups.map((group) => group.name).join(' + ');
      options.signal?.throwIfAborted();
      options.onProgress?.(
        `Recapturing ${batchGroups.length} scenes (${sceneLabel}) in one Chromium session`,
        recaptureIndices[0]! / plan.scenes.length,
      );
      const subproject = projectSchema.parse({
        schemaVersion: 1,
        name: `${project.name} - ${sceneLabel}`.slice(0, 120),
        target: project.target,
        presentation: project.presentation,
        steps: batchedSteps,
      });
      const recorded = await recordRecapture(subproject, `scenes ${sceneLabel}`);
      options.signal?.throwIfAborted();
      const recRun = parseRun(recorded.runDir, `Recaptured scenes ${sceneLabel}`);
      const batchSceneGroups = groupProjectScenes(subproject);
      if (batchSceneGroups.length !== recaptureIndices.length) {
        throw new RegenerationExecutionError(
          'Batched recapture scene count no longer matches the plan.',
        );
      }
      const sceneStarts = batchSceneStarts(batchSceneGroups, recRun.timeline.events);
      for (let batchIndex = 0; batchIndex < recaptureIndices.length; batchIndex += 1) {
        const planIndex = recaptureIndices[batchIndex]!;
        const scene = plan.scenes[planIndex]!;
        const rangeGroup = batchSceneGroups[batchIndex]!;
        if (rangeGroup.name !== scene.name) {
          throw new RegenerationExecutionError(
            `Batched recapture scene order no longer matches the plan (${scene.name}).`,
          );
        }
        const includeEnd = batchIndex === batchSceneGroups.length - 1;
        const startMs = sceneStarts[batchIndex]!;
        const endMs = includeEnd ? recRun.timeline.endedAtMs : sceneStarts[batchIndex + 1]!;
        storeRecapturedScene(scene, recorded, recRun, startMs, endMs, includeEnd);
      }
      const stored = recaptureIndices.map((planIndex) =>
        recapturedData.get(plan.scenes[planIndex]!.id)!,
      );
      for (let index = 1; index < stored.length; index += 1) {
        const previous = stored[index - 1]!;
        const current = stored[index]!;
        if (previous.segmentEnd !== current.segmentStart) {
          throw new RegenerationExecutionError(
            'Batched recapture scene ranges must meet at navigation boundaries without overlap.',
          );
        }
        if (previous.includeEnd) {
          throw new RegenerationExecutionError(
            'Intermediate batched recapture scenes must exclude their closing boundary.',
          );
        }
      }
    }

    const outFramesDir = join(staging, 'frames');
    mkdirSync(outFramesDir);
    const outFrames: CapturedFrame[] = [];
    const outEvents: TimelineEvent[] = [];
    let offset = 0;
    const reusedScenes: string[] = [];
    const recapturedScenes: string[] = [];
    const mappings: Array<Record<string, unknown>> = [];
    for (let index = 0; index < plan.scenes.length; index += 1) {
      const scene = plan.scenes[index]!;
      const last = index === plan.scenes.length - 1;
      const group = groups[index]!;
      let segmentStart: number;
      let segmentEnd: number;
      let duration: number;
      let segment: ReadRun;
      let sourceRunDir: string;
      let includeEnd: boolean;
      if (scene.action === 'reuse') {
        const recorded = provenanceById.get(scene.provenanceSceneId!)!;
        segmentStart = recorded.startMs;
        segmentEnd = recorded.endMs;
        duration = Math.max(0, segmentEnd - segmentStart);
        segment = sourceRun;
        sourceRunDir = runDir;
        includeEnd = last;
        reusedScenes.push(scene.name);
      } else {
        const rec = recapturedData.get(scene.id)!;
        segmentStart = rec.segmentStart;
        segmentEnd = rec.segmentEnd;
        duration = Math.max(0, segmentEnd - segmentStart);
        segment = rec.run;
        sourceRunDir = rec.runDir;
        includeEnd = rec.includeEnd;
        recapturedScenes.push(scene.name);
      }
      const segmentFrames = segment.frames.filter((frame) => {
        const time = frameTime(frame);
        return time >= segmentStart && (includeEnd ? time <= segmentEnd : time < segmentEnd);
      });
      if (segmentFrames.length === 0) {
        throw new RegenerationExecutionError(
          `Scene ${scene.name} has no frames in its capture range.`,
        );
      }
      let copied = 0;
      for (const frame of segmentFrames) {
        const order = outFrames.length + 1;
        const targetName = `${String(order).padStart(6, '0')}-${basename(frame.file)}`;
        copyFileSync(join(sourceRunDir, 'frames', frame.file), join(outFramesDir, targetName));
        const sourceTime = frameTime(frame);
        const newTime = Math.min(
          offset + duration,
          Math.max(offset, offset + (sourceTime - segmentStart)),
        );
        const copy: CapturedFrame = {
          file: targetName,
          tMs: newTime,
          width: frame.width,
          height: frame.height,
        };
        if (frame.presentedAtMs !== undefined) {
          copy.presentedAtMs = newTime;
        }
        if (frame.stepId !== undefined && group.steps.some((step) => step.id === frame.stepId)) {
          copy.stepId = frame.stepId;
        }
        if (frame.phase !== undefined) copy.phase = frame.phase;
        outFrames.push(copy);
        copied += 1;
      }
      let shifted = 0;
      for (const event of segment.timeline.events) {
        if (!isDelivered(event, segmentStart, segmentEnd, includeEnd)) continue;
        const next = shiftEvent(event, offset, segmentStart);
        const maxTime = offset + duration;
        if (next.tMs > maxTime) {
          next.tMs = maxTime;
          if (
            'dispatchedAtMs' in next &&
            typeof (next as { dispatchedAtMs?: number }).dispatchedAtMs === 'number'
          ) {
            (next as { dispatchedAtMs?: number }).dispatchedAtMs = maxTime;
          }
        }
        outEvents.push(next);
        shifted += 1;
      }
      mappings.push({
        sceneId: scene.id,
        sceneName: scene.name,
        action: scene.action,
        sourceRunDir,
        sourceStartMs: segmentStart,
        sourceEndMs: segmentEnd,
        outputStartMs: offset,
        outputEndMs: offset + duration,
        frames: copied,
        events: shifted,
      });
      offset += duration;
    }

    const totalDuration = offset;
    const timeline: Timeline = {
      viewport: sourceRun.timeline.viewport,
      endedAtMs: totalDuration,
      events: outEvents,
    };
    const timelineRaw = `${JSON.stringify(timeline, null, 2)}\n`;
    const framesRaw = `${JSON.stringify(outFrames, null, 2)}\n`;
    writeFileSync(join(staging, 'timeline.json'), timelineRaw);
    writeFileSync(join(staging, 'frames.json'), framesRaw);
    writeFileSync(join(staging, 'demo.journey.json'), `${JSON.stringify(project, null, 2)}\n`);
    const planDigest = sha256(canonicalJson(plan));
    const baseReport = {
      schemaVersion: 1 as const,
      planDigest,
      regeneratedAt: new Date().toISOString(),
      source: plan.source,
      scenes: mappings,
      timeline: {
        durationMs: totalDuration,
        frames: outFrames.length,
        events: outEvents.length,
        width: timeline.viewport.width,
        height: timeline.viewport.height,
      },
      recapturedRuns,
    };
    writeFileSync(join(staging, 'regeneration.json'), `${JSON.stringify(baseReport, null, 2)}\n`);

    let outputPath: string | null = null;
    if (options.export !== false) {
      options.onProgress?.('Exporting regenerated presentation', 0.85);
      const format = options.format ?? 'mp4';
      const quality = options.quality ?? 'balanced';
      const exported = await exporter(staging, {
        format,
        quality,
        theme: project.presentation.theme,
        fps: project.presentation.fps,
        motion: project.presentation.motion,
        ...(options.signal === undefined ? {} : { signal: options.signal }),
      });
      if (!contained(staging, exported) || !existsSync(exported)) {
        throw new RegenerationExecutionError(
          'Export did not produce a file inside the new output.',
        );
      }
      outputPath = exported;
    }

    const sourceAfter = parseRun(runDir, 'Source run');
    if (
      sha256(sourceAfter.timelineRaw) !== provenance.capture.timelineDigest ||
      sha256(sourceAfter.framesRaw) !== provenance.capture.framesManifestDigest ||
      framesContentDigest(runDir, sourceAfter.frames) !== sourceFramesDigest
    ) {
      throw new RegenerationExecutionError(
        'Source run changed during regeneration; refusing to commit.',
      );
    }
    const finalOutputPath = outputPath ? join(outputDir, relative(staging, outputPath)) : null;
    const result: RegenerateResult = {
      schemaVersion: 1,
      planDigest,
      sourceRunDir: runDir,
      outputRunDir: outputDir,
      outputPath: finalOutputPath,
      reusedScenes,
      recapturedScenes,
      recapturedRuns: recapturedRuns.map((entry) => ({
        ...entry,
        runDir: join(outputDir, relative(staging, entry.runDir)),
      })),
      timeline: {
        durationMs: totalDuration,
        frames: outFrames.length,
        events: outEvents.length,
        width: timeline.viewport.width,
        height: timeline.viewport.height,
      },
      validation: {
        projectValid: true,
        sourceDigestsVerified: true,
        sourceUnchanged: true,
      },
      limits: plan.limits,
    };
    // Write the final report before the commit rename: after rename there are
    // no fallible operations, so a failed export never leaves a partial output.
    writeFileSync(
      join(staging, 'regeneration.json'),
      `${JSON.stringify({ ...baseReport, outputPath: finalOutputPath, result }, null, 2)}\n`,
    );
    renameSync(staging, outputDir);
    return result;
  } catch (error) {
    rmSync(staging, { recursive: true, force: true });
    throw error;
  }
}

/** Small helper for tests and CI: list generated scene recapture directories. */
export function listRecapturedSceneDirs(outputRunDir: string): string[] {
  const root = join(outputRunDir, 'recaptured');
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(root, entry.name));
}
