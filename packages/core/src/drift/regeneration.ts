/**
 * Selective regeneration for demo drift.
 *
 * A project is split into scenes (explicit `step.scene` labels, or navigation
 * boundaries when labels are absent). The dependency planner proves whether a
 * scene can start from a fresh, independently established state before it
 * allows reuse or recapture. When any dependency is uncertain, regeneration
 * falls back to a complete replay.
 *
 * A safe selective run recaptures only the affected scene ranges with real
 * Chromium capture, reuses the unchanged source frames from other scenes,
 * splices the timeline and frame manifests, and re-composes the final video.
 * Staged output is written atomically and never leaves a half-written run.
 */

import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { projectSchema, type JourneyProject } from '@journey/protocol';
import type { CapturedFrame } from '../capture/index.js';
import { framePresentationMs } from '../capture/frames.js';
import { exportRun, recordProject } from '../replay/index.js';
import type { Pace } from '../motion/index.js';
import type { Timeline, TimelineEvent } from '../timeline.js';
import { canonicalJson } from '../replay/cache.js';
import { alignRun } from './align.js';
import { projectDigest, sha256Hex } from './manifest.js';
import {
  assertRealDirectory,
  assertRegularFile,
  ensureRealDirectory,
  framePath,
  readFrameBytes,
  readRun,
  writeFileAtomic,
  type LoadedRun,
} from './run.js';
import {
  DriftError,
  type DriftProject,
  type DriftProjectStep,
  type DriftTimelineInput,
} from './types.js';
import { safeRoot } from './paths.js';

export const DRIFT_REGENERATION_PLAN_KIND = 'journey.drift.regeneration-plan' as const;
export const DRIFT_REGENERATION_KIND = 'journey.drift.regeneration' as const;

export type RegenerationSceneAction = 'reuse' | 'recapture' | 'full-replay';
export type RegenerationDependencyKind =
  | 'navigation'
  | 'prior-state'
  | 'session-state'
  | 'application-data'
  | 'recorded-frames'
  | 'composition';

export interface RegenerationDependency {
  kind: RegenerationDependencyKind;
  stepIds: string[];
  satisfied: boolean;
  detail: string;
}

export interface RegenerationScenePlan {
  sceneIndex: number;
  sceneId: string;
  stepIds: string[];
  action: RegenerationSceneAction;
  independentlyEstablishable: boolean;
  dependencies: RegenerationDependency[];
  reasons: string[];
}

export interface RegenerationRangePlan {
  action: RegenerationSceneAction;
  sceneIndexes: number[];
  fromStepId: string;
  toStepId: string;
  reasons: string[];
}

export interface RegenerationPlan {
  schemaVersion: 1;
  kind: typeof DRIFT_REGENERATION_PLAN_KIND;
  mode: 'selective' | 'full-replay';
  sourceRunId: string | null;
  sourceProjectDigest: string | null;
  projectDigest: string;
  affectedStepIds: string[];
  scenes: RegenerationScenePlan[];
  ranges: RegenerationRangePlan[];
  reusedSceneIds: string[];
  recapturedSceneIds: string[];
  rebuilt: string[];
  mediaCacheIdentity: string;
  reasons: string[];
}

export interface RegenerationPlanInput {
  affectedStepIds?: readonly string[] | undefined;
  sourceProject?: DriftProject | undefined;
  sourceTimeline?: DriftTimelineInput | undefined;
  sourceRunId?: string | null | undefined;
  sessionState?: boolean | undefined;
  mediaCacheIdentity?: string | undefined;
}

export interface RegenerationTimings {
  totalMs: number;
  captureMs: number;
  exportMs: number;
  renderMs: number;
  encodeMs: number;
  reusedFrames: number;
  recapturedFrames: number;
  reusedEvents: number;
  recapturedEvents: number;
  recapturedScenes: string[];
}

export interface RegenerationRecord {
  schemaVersion: 1;
  kind: typeof DRIFT_REGENERATION_KIND;
  createdAt: string;
  mode: 'selective' | 'full-replay';
  plan: RegenerationPlan;
  source: { runId: string | null; projectDigest: string };
  output: {
    run: string;
    video: string | null;
    durationMs: number | null;
    output: { width: number; height: number; fps: number; frames: number } | null;
  };
  timings: RegenerationTimings;
  fallbackReason: string | null;
}

export interface RegenerateSelectivelyOptions {
  sourceRunDir: string;
  project?: unknown;
  projectPath?: string | undefined;
  outDir: string;
  affectedStepIds?: readonly string[] | undefined;
  sessionState?: boolean | undefined;
  /** Explicit application revision to record for the regenerated output. */
  appRevision?: string | undefined;
  replace?: boolean | undefined;
  planOnly?: boolean | undefined;
  onProgress?: ((message: string, fraction?: number) => void) | undefined;
  signal?: AbortSignal | undefined;
}

export interface RegenerateSelectivelyResult {
  mode: 'selective' | 'full-replay';
  plan: RegenerationPlan;
  runDir: string | null;
  videoPath: string | null;
  regenerationPath: string | null;
  timings: RegenerationTimings;
  fallbackReason: string | null;
}

interface SceneRange {
  index: number;
  sceneId: string;
  stepStart: number;
  stepEnd: number;
  steps: DriftProjectStep[];
}

interface SceneBoundary {
  startMs: number;
  endMs: number;
}

const STATE_MUTATING_ACTIONS = new Set([
  'click',
  'type',
  'select',
  'press',
  'upload',
  'drag',
  'drop',
]);
const SAFE_FRAME_EXTENSION = /^\.(jpe?g|png|webp)$/i;
let stagingCounter = 0;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sceneLabel(step: DriftProjectStep): string | null {
  const value = (step as Record<string, unknown>)['scene'];
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

function groupScenes(project: DriftProject): SceneRange[] {
  const steps = project.steps;
  if (steps.length === 0) return [];
  const hasSceneLabels = steps.some((step) => sceneLabel(step) !== null);
  const scenes: SceneRange[] = [];
  let current: SceneRange | null = null;

  for (let index = 0; index < steps.length; index += 1) {
    const step = steps[index]!;
    const label = sceneLabel(step);
    const startsByNavigation =
      !hasSceneLabels && index > 0 && step.action === 'navigate' && current !== null;
    const startsByLabel =
      hasSceneLabels && label !== null && (current === null || current.sceneId !== label);
    if (current === null || startsByNavigation || startsByLabel) {
      const sceneId: string = label ?? `scene-${scenes.length + 1}`;
      current = {
        index: scenes.length,
        sceneId,
        stepStart: index,
        stepEnd: index,
        steps: [],
      };
      scenes.push(current);
    }
    current.steps.push(step);
    current.stepEnd = index + 1;
  }
  return scenes;
}

function captureConfigOf(project: DriftProject): unknown {
  const {
    steps: _steps,
    name: _name,
    schemaVersion: _schemaVersion,
    kind: _kind,
    ...rest
  } = project as unknown as Record<string, unknown>;
  return rest;
}

function stepWithoutId(step: DriftProjectStep): Record<string, unknown> {
  const { id: _id, ...rest } = step as unknown as Record<string, unknown>;
  return rest;
}

function autoAffectedStepIds(
  target: DriftProject,
  source: DriftProject | undefined,
): { affected: Set<string>; structureChanged: boolean; configChanged: boolean } {
  const affected = new Set<string>();
  if (source === undefined) {
    return { affected, structureChanged: false, configChanged: false };
  }
  if (source.steps.length !== target.steps.length) {
    return { affected, structureChanged: true, configChanged: false };
  }
  const configChanged =
    canonicalJson(captureConfigOf(target)) !== canonicalJson(captureConfigOf(source));
  for (let index = 0; index < target.steps.length; index += 1) {
    const targetStep = target.steps[index]!;
    const sourceStep = source.steps[index]!;
    // Compare every capture-affecting field, not only semantic identity:
    // scroll offsets, timings, scene labels and other step metadata can change
    // the recorded output even when action and target stay identical.
    if (canonicalJson(stepWithoutId(targetStep)) !== canonicalJson(stepWithoutId(sourceStep))) {
      affected.add(targetStep.id);
    }
  }
  // Scene grouping and membership must match exactly for frame and timeline
  // reuse. A same-length regrouping is still a structure change.
  const sceneSignature = (project: DriftProject) =>
    groupScenes(project).map((scene) => ({
      sceneId: scene.sceneId,
      stepIds: scene.steps.map((step) => step.id),
    }));
  if (canonicalJson(sceneSignature(target)) !== canonicalJson(sceneSignature(source))) {
    return { affected, structureChanged: true, configChanged };
  }
  return { affected, structureChanged: false, configChanged };
}

function computeSceneBoundaries(
  sourceProject: DriftProject,
  sourceTimeline: DriftTimelineInput,
): { boundaries: SceneBoundary[]; known: boolean } {
  const scenes = groupScenes(sourceProject);
  const aligned = alignRun({
    steps: sourceProject.steps,
    timeline: sourceTimeline,
    frames: [],
    outcomes: [],
  });
  const starts = scenes.map((scene) => aligned.steps[scene.stepStart]?.startMs ?? null);
  const boundaries: SceneBoundary[] = [];
  let known = true;
  scenes.forEach((scene, index) => {
    const start = starts[index];
    const next = starts[index + 1] ?? null;
    if (start === null || start === undefined || (index < scenes.length - 1 && next === null)) {
      known = false;
      boundaries.push({ startMs: 0, endMs: sourceTimeline.endedAtMs });
      return;
    }
    boundaries.push({
      startMs: Math.max(0, Math.round(start)),
      endMs: Math.max(0, Math.round(next ?? sourceTimeline.endedAtMs)),
    });
  });
  return { boundaries, known };
}

function emptyCacheIdentity(project: DriftProject): string {
  return sha256Hex(
    JSON.stringify({
      project: projectDigest(project),
      sceneSteps: groupScenes(project).map((scene) => scene.steps.map((step) => step.id)),
    }),
  );
}

function mediaCacheIdentityFromRun(run: LoadedRun, project: DriftProject): string {
  const framesDir = join(run.runDir, 'frames');
  const frameHashes = run.frames
    .slice()
    .sort((a, b) => framePresentationMs(a) - framePresentationMs(b))
    .map((frame) => ({
      file: frame.file,
      time: framePresentationMs(frame),
      sha256: sha256Hex(readFrameBytes(framePath(framesDir, frame.file))),
    }));
  return sha256Hex(
    JSON.stringify({
      project: projectDigest(project),
      sourceProject: run.projectDigest,
      timeline: run.timeline,
      frames: frameHashes,
    }),
  );
}

/** Content-addressed identity for the source run's reusable media and target project. */
export function computeMediaCacheIdentity(sourceRunDir: string, projectInput: unknown): string {
  const project = projectSchema.parse(projectInput) as unknown as DriftProject;
  return mediaCacheIdentityFromRun(readRun(sourceRunDir), project);
}

/** Build a deterministic selective-regeneration plan. No file is written. */
export function planSelectiveRegeneration(
  projectInput: unknown,
  input: RegenerationPlanInput = {},
): RegenerationPlan {
  const project = projectSchema.parse(projectInput) as unknown as JourneyProject & DriftProject;
  const driftProject = project as unknown as DriftProject;
  const sourceProject = input.sourceProject;
  const {
    affected: autoAffected,
    structureChanged,
    configChanged,
  } = autoAffectedStepIds(driftProject, sourceProject);
  const requested = input.affectedStepIds ?? [];
  const stepIds = new Set(driftProject.steps.map((step) => step.id));
  for (const stepId of requested) {
    if (!stepIds.has(stepId)) {
      throw new DriftError('regeneration.unknown-step', `Project has no step "${stepId}".`);
    }
  }
  const affected = new Set([...autoAffected, ...requested]);
  if (affected.size === 0 && !structureChanged && !configChanged) {
    throw new DriftError(
      'regeneration.no-change',
      'No changed steps, project settings or affected steps were identified; nothing needs regeneration.',
    );
  }

  const sessionState = input.sessionState === true;
  const scenes = groupScenes(driftProject);
  const boundariesResult =
    sourceProject !== undefined && input.sourceTimeline !== undefined
      ? computeSceneBoundaries(sourceProject, input.sourceTimeline)
      : null;
  const boundariesKnown = boundariesResult !== null && boundariesResult.known;
  const globalReasons: string[] = [];
  if (structureChanged) globalReasons.push('project-structure-changed');
  if (configChanged) globalReasons.push('project-configuration-changed');
  if (sessionState) globalReasons.push('session-state');
  if (sourceProject !== undefined && !boundariesKnown) {
    globalReasons.push('timeline-boundary-unknown');
  }

  const scenePlans: RegenerationScenePlan[] = scenes.map((scene) => {
    const firstStep = scene.steps[0]!;
    const startsWithNavigate = firstStep.action === 'navigate';
    const priorSteps = driftProject.steps.slice(0, scene.stepStart);
    const priorStateSteps = priorSteps
      .filter((step) => STATE_MUTATING_ACTIONS.has(step.action))
      .map((step) => step.id);
    const sceneAffected = scene.steps.some((step) => affected.has(step.id));
    const reasons: string[] = [];
    if (!startsWithNavigate) reasons.push('scene-start-no-navigate');
    if (priorStateSteps.length > 0) reasons.push('earlier-state-change');
    if (sessionState) reasons.push('session-state');
    if (structureChanged) reasons.push('project-structure-changed');
    if (configChanged) reasons.push('project-configuration-changed');
    // A selective plan needs proven source scene boundaries. Missing timeline
    // metadata is uncertainty, not permission to reuse frames.
    const boundaryKnown =
      boundariesResult !== null &&
      boundariesResult.known &&
      boundariesResult.boundaries[scene.index] !== undefined;
    if (!boundaryKnown) reasons.push('timeline-boundary-unknown');
    const independentlyEstablishable = reasons.length === 0;
    const action: RegenerationSceneAction = independentlyEstablishable
      ? sceneAffected
        ? 'recapture'
        : 'reuse'
      : 'full-replay';
    if (
      !independentlyEstablishable &&
      !sceneAffected &&
      !reasons.includes('unaffected-scene-needs-full-replay')
    ) {
      reasons.push('unaffected-scene-needs-full-replay');
    }
    const dependencies: RegenerationDependency[] = [
      {
        kind: 'navigation',
        stepIds: [firstStep.id],
        satisfied: startsWithNavigate,
        detail: startsWithNavigate
          ? 'Scene starts with an explicit navigation step.'
          : 'Scene does not start with a navigation step; its starting state is not proven.',
      },
      {
        kind: 'prior-state',
        stepIds: priorStateSteps,
        satisfied: priorStateSteps.length === 0,
        detail:
          priorStateSteps.length === 0
            ? 'No earlier state-changing interaction precedes this scene.'
            : `Earlier state-changing steps (${priorStateSteps.join(', ')}) may affect this scene.`,
      },
      {
        kind: 'session-state',
        stepIds: [],
        satisfied: !sessionState,
        detail: sessionState
          ? 'Session state was provided; a fresh browser context cannot reproduce it.'
          : 'Regeneration uses a fresh browser context.',
      },
      {
        kind: 'application-data',
        stepIds: priorStateSteps,
        satisfied: priorStateSteps.length === 0,
        detail:
          priorStateSteps.length === 0
            ? 'No earlier action can change application data.'
            : 'Earlier actions can change application data; cross-scene state is uncertain.',
      },
      {
        kind: 'recorded-frames',
        stepIds: scene.steps.map((step) => step.id),
        satisfied: action === 'reuse' || action === 'recapture',
        detail:
          action === 'reuse'
            ? 'Unchanged scene frames are reused from the source run.'
            : action === 'recapture'
              ? 'Affected scene is recaptured with real browser capture.'
              : 'Frames must be recaptured by a full replay.',
      },
      {
        kind: 'composition',
        stepIds: scene.steps.map((step) => step.id),
        satisfied: true,
        detail: 'Final video is composed from the spliced frame and timeline manifests.',
      },
    ];
    return {
      sceneIndex: scene.index,
      sceneId: scene.sceneId,
      stepIds: scene.steps.map((step) => step.id),
      action,
      independentlyEstablishable,
      dependencies,
      reasons,
    };
  });

  const ranges: RegenerationRangePlan[] = [];
  for (const scenePlan of scenePlans) {
    const previous = ranges[ranges.length - 1];
    if (previous !== undefined && previous.action === scenePlan.action) {
      previous.sceneIndexes.push(scenePlan.sceneIndex);
      previous.toStepId = scenePlan.stepIds[scenePlan.stepIds.length - 1]!;
      for (const reason of scenePlan.reasons) {
        if (!previous.reasons.includes(reason)) previous.reasons.push(reason);
      }
    } else {
      ranges.push({
        action: scenePlan.action,
        sceneIndexes: [scenePlan.sceneIndex],
        fromStepId: scenePlan.stepIds[0]!,
        toStepId: scenePlan.stepIds[scenePlan.stepIds.length - 1]!,
        reasons: [...scenePlan.reasons],
      });
    }
  }

  const mode: RegenerationPlan['mode'] = scenePlans.some((scene) => scene.action === 'full-replay')
    ? 'full-replay'
    : 'selective';
  const reasons = [...new Set([...globalReasons, ...scenePlans.flatMap((scene) => scene.reasons)])];
  return {
    schemaVersion: 1,
    kind: DRIFT_REGENERATION_PLAN_KIND,
    mode,
    sourceRunId: input.sourceRunId ?? null,
    sourceProjectDigest: sourceProject === undefined ? null : projectDigest(sourceProject),
    projectDigest: projectDigest(driftProject),
    affectedStepIds: [...affected].sort(),
    scenes: scenePlans,
    ranges,
    reusedSceneIds:
      mode === 'selective'
        ? scenePlans.filter((scene) => scene.action === 'reuse').map((scene) => scene.sceneId)
        : [],
    recapturedSceneIds:
      mode === 'selective'
        ? scenePlans.filter((scene) => scene.action === 'recapture').map((scene) => scene.sceneId)
        : [],
    rebuilt: ['frames-manifest', 'timeline', 'video', 'run-manifest', 'regeneration-record'],
    mediaCacheIdentity: input.mediaCacheIdentity ?? emptyCacheIdentity(driftProject),
    reasons,
  };
}

function readProjectInput(options: RegenerateSelectivelyOptions): JourneyProject {
  if (options.project !== undefined && options.projectPath !== undefined) {
    throw new DriftError(
      'regeneration.invalid-input',
      'Provide either a project object or a projectPath, not both.',
    );
  }
  let raw: unknown;
  if (options.projectPath !== undefined) {
    const path = resolve(options.projectPath);
    if (!existsSync(path)) {
      throw new DriftError('regeneration.project-not-found', `Project file not found: ${path}`);
    }
    assertRegularFile(path, 'regeneration.unsafe-path', 'Project file');
    try {
      raw = JSON.parse(readFileSync(path, 'utf8')) as unknown;
    } catch (error) {
      throw new DriftError(
        'regeneration.invalid-project',
        `Project file is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  } else if (options.project !== undefined) {
    raw = options.project;
  } else {
    throw new DriftError(
      'regeneration.invalid-input',
      'A project object or projectPath is required for regeneration.',
    );
  }
  const parsed = projectSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new DriftError(
      'regeneration.invalid-project',
      `The regeneration project is invalid${issue ? ` at ${issue.path.join('.') || 'root'}: ${issue.message}` : '.'}`,
    );
  }
  return parsed.data;
}

function recordingPace(run: LoadedRun): Pace {
  const pace = run.manifest.recordingConfig?.pace;
  return pace === 'fast' || pace === 'normal' || pace === 'slow' ? pace : 'normal';
}

function recordingTheme(project: JourneyProject, run: LoadedRun): 'light' | 'dark' {
  const theme = run.manifest.recordingConfig?.theme;
  if (theme === 'light' || theme === 'dark') return theme;
  return project.presentation.theme;
}

function shiftEvent(event: TimelineEvent, deltaMs: number): TimelineEvent {
  const record = { ...event } as Record<string, unknown>;
  record['tMs'] = Math.max(0, Math.round(event.tMs + deltaMs));
  if (typeof record['dispatchedAtMs'] === 'number') {
    record['dispatchedAtMs'] = Math.max(0, Math.round(record['dispatchedAtMs'] + deltaMs));
  }
  return record as unknown as TimelineEvent;
}

function extensionForFrame(file: string): string {
  const ext = extname(file);
  return SAFE_FRAME_EXTENSION.test(ext) ? ext.toLowerCase() : '.jpg';
}

function ensureSafeOutDir(outDir: string, replace: boolean): void {
  outDir = safeRoot(outDir);
  const parent = dirname(outDir);
  ensureRealDirectory(parent);
  if (existsSync(outDir)) {
    assertRealDirectory(outDir, 'fs.unsafe-path', 'Regeneration output directory');
    if (!replace) {
      throw new DriftError(
        'fs.exists',
        `Regeneration output already exists at ${outDir}; use replace to swap it atomically.`,
      );
    }
  }
}

function commitStagedDirectory(stagedDir: string, outDir: string, replace: boolean): void {
  stagedDir = safeRoot(stagedDir);
  outDir = safeRoot(outDir);
  const parent = dirname(outDir);
  ensureRealDirectory(parent);
  if (!existsSync(outDir)) {
    renameSync(stagedDir, outDir);
    assertRealDirectory(outDir, 'fs.unsafe-path', 'Regeneration output directory');
    return;
  }
  assertRealDirectory(outDir, 'fs.unsafe-path', 'Regeneration output directory');
  if (!replace) {
    throw new DriftError(
      'fs.exists',
      `Regeneration output already exists at ${outDir}; use replace to swap it atomically.`,
    );
  }
  stagingCounter += 1;
  const backup = `${outDir}.backup-${process.pid}-${stagingCounter}`;
  let movedOld = false;
  try {
    renameSync(outDir, backup);
    movedOld = true;
    renameSync(stagedDir, outDir);
    assertRealDirectory(outDir, 'fs.unsafe-path', 'Regeneration output directory');
    rmSync(backup, { recursive: true, force: true });
  } catch (error) {
    if (movedOld && !existsSync(outDir) && existsSync(backup)) {
      try {
        renameSync(backup, outDir);
      } catch {
        // Keep the original error; the backup remains for manual recovery.
      }
    }
    throw error;
  }
}

function writeManifestForSelectiveRun(
  sourceManifestRaw: Record<string, unknown>,
  stagedRunDir: string,
  outDir: string,
  input: {
    frames: CapturedFrame[];
    framesBytes: number;
    endedAtMs: number;
    viewport: { width: number; height: number };
  },
): void {
  const manifest: Record<string, unknown> = {
    ...sourceManifestRaw,
    schemaVersion: 1,
    id: basename(outDir),
    createdAt: new Date().toISOString(),
    status: 'captured',
    project: 'demo.journey.json',
    video: null,
    durationMs: null,
    frames: input.frames.length,
    framesBytes: input.framesBytes,
    captureDurationMs: input.endedAtMs,
    viewport: input.viewport,
  };
  delete manifest['output'];
  delete manifest['failureStage'];
  delete manifest['error'];
  delete manifest['failure'];
  delete manifest['recoveries'];
  delete manifest['timings'];
  if (isRecord(manifest['environment'])) {
    manifest['environment'] = {
      ...manifest['environment'],
      recording: isRecord(manifest['environment']['recording'])
        ? { ...manifest['environment']['recording'], skipExport: false }
        : manifest['environment']['recording'],
    };
  }
  writeFileSync(join(stagedRunDir, 'run.json'), `${JSON.stringify(manifest, null, 2)}\n`);
}

function spliceTimelineAndFrames(input: {
  source: LoadedRun;
  sourceRunDir: string;
  boundaries: SceneBoundary[];
  recaptured: Array<{
    sceneIndexes: number[];
    subRun: LoadedRun;
    subFirstMs: number;
  }>;
  stagingFramesDir: string;
}): {
  frames: CapturedFrame[];
  timeline: Timeline;
  reusedFrames: number;
  recapturedFrames: number;
  reusedEvents: number;
  recapturedEvents: number;
  cumulativeDelta: number;
} {
  const { source, sourceRunDir, boundaries, recaptured, stagingFramesDir } = input;
  const rangeData = recaptured.map((entry) => {
    const firstScene = entry.sceneIndexes[0]!;
    const lastScene = entry.sceneIndexes[entry.sceneIndexes.length - 1]!;
    const rangeStart = boundaries[firstScene]!.startMs;
    const rangeEnd = boundaries[lastScene]!.endMs;
    const subEndedAt = entry.subRun.timeline.endedAtMs;
    return {
      ...entry,
      firstScene,
      lastScene,
      rangeStart,
      rangeEnd,
      subDuration: Math.max(0, Math.round(subEndedAt - entry.subFirstMs)),
      originalDuration: Math.max(0, rangeEnd - rangeStart),
    };
  });
  // Ranges are already in scene order, and therefore in timeline order.
  const rangeMeta = rangeData.map((entry) => ({
    ...entry,
    deltaStart: 0,
    deltaRange: 0,
    cumulativeBefore: 0,
  }));
  let cumulativeDelta = 0;
  for (const entry of rangeMeta) {
    entry.cumulativeBefore = cumulativeDelta;
    entry.deltaStart = entry.rangeStart + cumulativeDelta - entry.subFirstMs;
    entry.deltaRange = entry.subDuration - entry.originalDuration;
    cumulativeDelta += entry.deltaRange;
  }

  const rangeAt = (timeMs: number): { inside: boolean; shift: number } => {
    let shift = 0;
    for (const entry of rangeMeta) {
      if (timeMs >= entry.rangeEnd) {
        shift += entry.deltaRange;
        continue;
      }
      if (timeMs >= entry.rangeStart) return { inside: true, shift };
      break;
    }
    return { inside: false, shift };
  };

  const eventsWithOrder: Array<{ order: number; event: TimelineEvent }> = [];
  let order = 0;
  for (const event of source.timeline.events) {
    const classification = rangeAt(event.tMs);
    if (classification.inside) continue;
    eventsWithOrder.push({ order: order++, event: shiftEvent(event, classification.shift) });
  }
  const reusedEvents = order;
  let recapturedEvents = 0;
  for (const entry of rangeMeta) {
    for (const event of entry.subRun.timeline.events) {
      eventsWithOrder.push({
        order: order++,
        event: shiftEvent(event, entry.deltaStart),
      });
      recapturedEvents += 1;
    }
  }
  eventsWithOrder.sort((a, b) => a.event.tMs - b.event.tMs || a.order - b.order);

  const framesWithTime: Array<{ time: number; order: number; frame: CapturedFrame }> = [];
  const outputFramesDir = stagingFramesDir;
  ensureRealDirectory(outputFramesDir);
  let frameCounter = 0;
  const copyFrame = (sourceDir: string, frame: CapturedFrame, shift: number): CapturedFrame => {
    const bytes = readFrameBytes(framePath(sourceDir, frame.file));
    frameCounter += 1;
    const file = `frame-${String(frameCounter).padStart(5, '0')}${extensionForFrame(frame.file)}`;
    writeFileSync(join(outputFramesDir, file), bytes);
    const tMs = Math.round(frame.tMs + shift);
    const presentedAtMs =
      frame.presentedAtMs === undefined ? undefined : Math.round(frame.presentedAtMs + shift);
    return {
      ...frame,
      file,
      tMs: Math.max(0, tMs),
      ...(presentedAtMs === undefined ? {} : { presentedAtMs }),
      width: frame.width,
      height: frame.height,
    };
  };

  let reusedFrames = 0;
  for (const frame of source.frames) {
    const time = framePresentationMs(frame);
    if (!Number.isFinite(time)) continue;
    const classification = rangeAt(time);
    if (classification.inside) continue;
    const copied = copyFrame(join(sourceRunDir, 'frames'), frame, classification.shift);
    framesWithTime.push({ time: framePresentationMs(copied), order: frameCounter, frame: copied });
    reusedFrames += 1;
  }
  let recapturedFrames = 0;
  for (const entry of rangeMeta) {
    const subFramesDir = join(entry.subRun.runDir, 'frames');
    for (const frame of entry.subRun.frames) {
      const copied = copyFrame(subFramesDir, frame, entry.deltaStart);
      framesWithTime.push({
        time: framePresentationMs(copied),
        order: frameCounter,
        frame: copied,
      });
      recapturedFrames += 1;
    }
  }
  framesWithTime.sort((a, b) => a.time - b.time || a.order - b.order);
  const frames = framesWithTime.map((entry) => entry.frame);
  const endedAtMs = Math.max(0, Math.round(source.timeline.endedAtMs + cumulativeDelta));
  const maxEventMs = eventsWithOrder.reduce((max, entry) => Math.max(max, entry.event.tMs), 0);
  const timeline: Timeline = {
    viewport: source.timeline.viewport ?? { width: 1920, height: 1080 },
    endedAtMs: Math.max(endedAtMs, maxEventMs),
    events: eventsWithOrder.map((entry) => entry.event),
  };
  return {
    frames,
    timeline,
    reusedFrames,
    recapturedFrames,
    reusedEvents,
    recapturedEvents,
    cumulativeDelta,
  };
}

function framesBytesOf(framesDir: string): number {
  let total = 0;
  for (const entry of readdirSync(framesDir, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    total += lstatSync(join(framesDir, entry.name)).size;
  }
  return total;
}

async function fullReplayFallback(input: {
  project: JourneyProject;
  source: LoadedRun;
  categories: RegenerationPlan;
  outDir: string;
  replace: boolean;
  workDir: string;
  startedAt: number;
  appRevision: string | undefined;
  fallbackReason: string | null;
  signal: AbortSignal | undefined;
  onProgress: ((message: string, fraction?: number) => void) | undefined;
}): Promise<RegenerateSelectivelyResult> {
  const { project, source, replace, workDir, startedAt } = input;
  const outDir = safeRoot(input.outDir);
  const recorded = await recordProject(project, {
    outputDir: workDir,
    theme: recordingTheme(project, source),
    pace: recordingPace(source),
    headed: false,
    // Never copy the source run's application revision into a regenerated run;
    // use an explicit override or let the fresh recording capture its own.
    ...(input.appRevision === undefined ? {} : { appRevision: input.appRevision }),
    ...(source.manifest.fixtureSeed !== null ? { fixtureSeed: source.manifest.fixtureSeed } : {}),
    signal: input.signal,
    onProgress: input.onProgress,
  });
  if (input.signal?.aborted) {
    throw new DriftError('regeneration.cancelled', 'Regeneration was cancelled.');
  }
  const totalMs = performance.now() - startedAt;
  // Move into the exact requested directory name and keep the manifest id aligned.
  const manifestPath = join(recorded.runDir, 'run.json');
  const manifestRaw = JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<string, unknown>;
  manifestRaw['id'] = basename(outDir);
  writeFileSync(manifestPath, `${JSON.stringify(manifestRaw, null, 2)}\n`);
  const timings: RegenerationTimings = {
    totalMs: Math.round(totalMs),
    captureMs: Math.round(recorded.timings?.captureMs ?? 0),
    exportMs: Math.round(recorded.timings?.exportMs ?? 0),
    renderMs: Math.round(recorded.timings?.renderMs ?? 0),
    encodeMs: Math.round(recorded.timings?.encodeMs ?? 0),
    reusedFrames: 0,
    recapturedFrames: recorded.frameCount,
    reusedEvents: 0,
    recapturedEvents: 0,
    recapturedScenes: input.categories.scenes.map((scene) => scene.sceneId),
  };
  const videoName = recorded.videoPath === null ? null : basename(recorded.videoPath);
  const regeneration: RegenerationRecord = {
    schemaVersion: 1,
    kind: DRIFT_REGENERATION_KIND,
    createdAt: new Date().toISOString(),
    mode: 'full-replay',
    plan: input.categories,
    source: { runId: source.runId, projectDigest: source.projectDigest },
    output: {
      run: basename(outDir),
      video: videoName,
      durationMs: recorded.durationMs,
      output: recorded.output,
    },
    timings,
    fallbackReason: input.fallbackReason,
  };
  const regenerationPath = join(recorded.runDir, 'regeneration.json');
  writeFileAtomic(regenerationPath, `${JSON.stringify(regeneration, null, 2)}\n`);
  const stagedRun = recorded.runDir;
  commitStagedDirectory(stagedRun, outDir, replace);
  return {
    mode: 'full-replay',
    plan: input.categories,
    runDir: outDir,
    videoPath: videoName === null ? null : join(outDir, videoName),
    regenerationPath: join(outDir, 'regeneration.json'),
    timings,
    fallbackReason: input.fallbackReason,
  };
}

/**
 * Regenerate a project from a source run. Safe independent scenes are
 * recaptured selectively; unchanged scenes reuse recorded frames. Any
 * uncertainty falls back to a complete replay. All output is staged and
 * committed atomically.
 */
export async function regenerateSelectively(
  options: RegenerateSelectivelyOptions,
): Promise<RegenerateSelectivelyResult> {
  if (options.signal?.aborted) {
    throw new DriftError('regeneration.cancelled', 'Regeneration was cancelled.');
  }
  const startedAt = performance.now();
  const sourceRunDir = safeRoot(options.sourceRunDir);
  const outDir = safeRoot(options.outDir);
  const project = readProjectInput(options);
  const source = readRun(sourceRunDir);
  if (source.project.kind === 'desktop' || source.project.schemaVersion !== 1) {
    throw new DriftError(
      'regeneration.unsupported',
      'Selective regeneration currently supports browser schemaVersion 1 runs only.',
    );
  }
  const mediaCacheIdentity = mediaCacheIdentityFromRun(source, project as unknown as DriftProject);
  const plan = planSelectiveRegeneration(project, {
    affectedStepIds: options.affectedStepIds,
    sourceProject: source.project,
    sourceTimeline: source.timeline,
    sourceRunId: source.runId,
    sessionState: options.sessionState,
    mediaCacheIdentity,
  });
  const emptyTimings: RegenerationTimings = {
    totalMs: 0,
    captureMs: 0,
    exportMs: 0,
    renderMs: 0,
    encodeMs: 0,
    reusedFrames: 0,
    recapturedFrames: 0,
    reusedEvents: 0,
    recapturedEvents: 0,
    recapturedScenes: [],
  };
  if (options.planOnly === true) {
    return {
      mode: plan.mode,
      plan,
      runDir: null,
      videoPath: null,
      regenerationPath: null,
      timings: emptyTimings,
      fallbackReason:
        plan.mode === 'full-replay' ? plan.reasons.join(',') || 'dependencies-uncertain' : null,
    };
  }

  const replace = options.replace === true;
  ensureSafeOutDir(outDir, replace);
  const stageRoot = mkdtempSync(join(dirname(outDir), `.${basename(outDir)}.partial-`));
  const workDir = join(stageRoot, 'work');
  ensureRealDirectory(workDir);
  try {
    if (plan.mode === 'full-replay') {
      return await fullReplayFallback({
        project,
        source,
        categories: plan,
        outDir,
        replace,
        workDir,
        startedAt,
        appRevision: options.appRevision,
        fallbackReason: plan.reasons.join(',') || 'dependencies-uncertain',
        signal: options.signal,
        onProgress: options.onProgress,
      });
    }

    const targetDrift = project as unknown as DriftProject;
    const targetScenes = groupScenes(targetDrift);
    const boundariesResult = computeSceneBoundaries(source.project, source.timeline);
    if (!boundariesResult.known) {
      return await fullReplayFallback({
        project,
        source,
        categories: {
          ...plan,
          mode: 'full-replay',
          reasons: [...plan.reasons, 'timeline-boundary-unknown'],
        },
        outDir,
        replace,
        workDir,
        startedAt,
        appRevision: options.appRevision,
        fallbackReason: 'timeline-boundary-unknown',
        signal: options.signal,
        onProgress: options.onProgress,
      });
    }

    const affectedSceneIndexes = plan.scenes
      .filter((scene) => scene.action === 'recapture')
      .map((scene) => scene.sceneIndex);
    if (affectedSceneIndexes.length === 0) {
      throw new DriftError(
        'regeneration.no-change',
        'The selective plan has no recapture scenes; nothing needs regeneration.',
      );
    }
    // Group consecutive affected scenes into one recapture project.
    const groups: number[][] = [];
    for (const index of affectedSceneIndexes) {
      const previous = groups[groups.length - 1];
      if (previous !== undefined && previous[previous.length - 1] === index - 1) {
        previous.push(index);
      } else {
        groups.push([index]);
      }
    }

    let captureMs = 0;
    const recaptured: Array<{
      sceneIndexes: number[];
      subRun: LoadedRun;
      subFirstMs: number;
    }> = [];
    for (const group of groups) {
      if (options.signal?.aborted) {
        throw new DriftError('regeneration.cancelled', 'Regeneration was cancelled.');
      }
      const firstScene = targetScenes[group[0]!]!;
      const lastScene = targetScenes[group[group.length - 1]!]!;
      const steps = targetDrift.steps.slice(firstScene.stepStart, lastScene.stepEnd);
      const subProject = projectSchema.parse({
        schemaVersion: 1,
        name: `${project.name} (${firstScene.sceneId})`,
        target: project.target,
        presentation: project.presentation,
        steps,
      });
      options.onProgress?.(`Recapturing scene ${firstScene.sceneId}`, 0.1);
      const captureStartedAt = performance.now();
      const recorded = await recordProject(subProject, {
        outputDir: workDir,
        skipExport: true,
        theme: recordingTheme(project, source),
        pace: recordingPace(source),
        headed: false,
        ...(options.appRevision === undefined ? {} : { appRevision: options.appRevision }),
        ...(source.manifest.fixtureSeed === null
          ? {}
          : { fixtureSeed: source.manifest.fixtureSeed }),
        signal: options.signal,
        onProgress: options.onProgress,
      });
      captureMs += performance.now() - captureStartedAt;
      const subRun = readRun(recorded.runDir);
      const navEvent = subRun.timeline.events.find((event) => event.type === 'navigate');
      if (navEvent === undefined) {
        throw new DriftError(
          'regeneration.invalid-recapture',
          `Recaptured scene ${firstScene.sceneId} did not record its opening navigation.`,
        );
      }
      recaptured.push({
        sceneIndexes: group,
        subRun,
        subFirstMs: Math.round(navEvent.tMs),
      });
    }
    if (options.signal?.aborted) {
      throw new DriftError('regeneration.cancelled', 'Regeneration was cancelled.');
    }

    const stagedRun = join(stageRoot, 'run');
    ensureRealDirectory(stagedRun);
    const stagedFramesDir = join(stagedRun, 'frames');
    const splice = spliceTimelineAndFrames({
      source,
      sourceRunDir,
      boundaries: boundariesResult.boundaries,
      recaptured,
      stagingFramesDir: stagedFramesDir,
    });
    const framesBytes = framesBytesOf(stagedFramesDir);
    writeFileSync(
      join(stagedRun, 'demo.journey.json'),
      `${JSON.stringify(projectSchema.parse(project), null, 2)}\n`,
    );
    writeFileSync(
      join(stagedRun, 'timeline.json'),
      `${JSON.stringify(splice.timeline, null, 2)}\n`,
    );
    writeFileSync(join(stagedRun, 'frames.json'), `${JSON.stringify(splice.frames, null, 2)}\n`);
    const rawManifestPath = join(sourceRunDir, 'run.json');
    let sourceManifestRaw: Record<string, unknown> = {};
    if (existsSync(rawManifestPath)) {
      const parsed = JSON.parse(readFileSync(rawManifestPath, 'utf8')) as unknown;
      if (isRecord(parsed)) sourceManifestRaw = parsed;
    }
    // Rebuild provenance from the fresh recapture, not from the source run:
    // a repaired demo can target a new application revision and capture state.
    const freshEnvironment = (() => {
      for (const entry of recaptured) {
        const rawPath = join(entry.subRun.runDir, 'run.json');
        if (!existsSync(rawPath)) continue;
        try {
          const parsed = JSON.parse(readFileSync(rawPath, 'utf8')) as unknown;
          if (isRecord(parsed) && isRecord(parsed['environment'])) return parsed['environment'];
        } catch {
          // Fall through to source metadata; the recapture itself succeeded.
        }
      }
      return isRecord(sourceManifestRaw['environment']) ? sourceManifestRaw['environment'] : {};
    })();
    const sourceEnvironment = isRecord(sourceManifestRaw['environment'])
      ? sourceManifestRaw['environment']
      : {};
    const freshRecording = isRecord(freshEnvironment['recording'])
      ? { ...freshEnvironment['recording'], skipExport: false }
      : isRecord(sourceEnvironment['recording'])
        ? { ...sourceEnvironment['recording'], skipExport: false }
        : undefined;
    const freshCapture = isRecord(freshEnvironment['capture'])
      ? { ...freshEnvironment['capture'], format: 'mp4' }
      : isRecord(sourceEnvironment['capture'])
        ? { ...sourceEnvironment['capture'], format: 'mp4' }
        : undefined;
    const freshRevision =
      options.appRevision === undefined
        ? (freshEnvironment['appRevision'] ?? null)
        : options.appRevision;
    sourceManifestRaw = {
      ...sourceManifestRaw,
      environment: {
        ...freshEnvironment,
        appRevision: freshRevision,
        ...(source.manifest.fixtureSeed === null
          ? {}
          : { fixtureSeed: source.manifest.fixtureSeed }),
        ...(freshRecording === undefined ? {} : { recording: freshRecording }),
        ...(freshCapture === undefined ? {} : { capture: freshCapture }),
      },
    };
    writeManifestForSelectiveRun(sourceManifestRaw, stagedRun, outDir, {
      frames: splice.frames,
      framesBytes,
      endedAtMs: splice.timeline.endedAtMs,
      viewport: splice.timeline.viewport,
    });

    options.onProgress?.('Composing regenerated video', 0.5);
    const exportStartedAt = performance.now();
    let exportTimings: { renderMs?: number; encodeMs?: number; exportMs?: number } = {};
    await exportRun(stagedRun, {
      outputPath: join(stagedRun, 'demo.mp4'),
      cache: false,
      pace: recordingPace(source),
      signal: options.signal,
      onTimings: (timings) => {
        exportTimings = {
          renderMs: timings.renderMs,
          encodeMs: timings.encodeMs,
          exportMs: timings.exportMs,
        };
      },
      onProgress: (fraction) =>
        options.onProgress?.('Composing regenerated video', 0.5 + fraction * 0.4),
    });
    const exportMs = performance.now() - exportStartedAt;
    const finalManifest = JSON.parse(readFileSync(join(stagedRun, 'run.json'), 'utf8')) as {
      durationMs?: number | null;
      video?: string | null;
      output?: { width: number; height: number; fps: number; frames: number } | undefined;
    };
    const totalMs = performance.now() - startedAt;
    const timings: RegenerationTimings = {
      totalMs: Math.round(totalMs),
      captureMs: Math.round(captureMs),
      exportMs: Math.round(exportTimings.exportMs ?? exportMs),
      renderMs: Math.round(exportTimings.renderMs ?? 0),
      encodeMs: Math.round(exportTimings.encodeMs ?? 0),
      reusedFrames: splice.reusedFrames,
      recapturedFrames: splice.recapturedFrames,
      reusedEvents: splice.reusedEvents,
      recapturedEvents: splice.recapturedEvents,
      recapturedScenes: plan.recapturedSceneIds,
    };
    const regeneration: RegenerationRecord = {
      schemaVersion: 1,
      kind: DRIFT_REGENERATION_KIND,
      createdAt: new Date().toISOString(),
      mode: 'selective',
      plan,
      source: { runId: source.runId, projectDigest: source.projectDigest },
      output: {
        run: basename(outDir),
        video: finalManifest.video ?? null,
        durationMs: finalManifest.durationMs ?? null,
        output: finalManifest.output ?? null,
      },
      timings,
      fallbackReason: null,
    };
    writeFileAtomic(
      join(stagedRun, 'regeneration.json'),
      `${JSON.stringify(regeneration, null, 2)}\n`,
    );
    options.onProgress?.('Committing regenerated run', 0.95);
    commitStagedDirectory(stagedRun, outDir, replace);
    options.onProgress?.('Regeneration complete', 1);
    return {
      mode: 'selective',
      plan,
      runDir: outDir,
      videoPath: finalManifest.video ? join(outDir, finalManifest.video) : null,
      regenerationPath: join(outDir, 'regeneration.json'),
      timings,
      fallbackReason: null,
    };
  } finally {
    rmSync(stageRoot, { recursive: true, force: true });
  }
}
