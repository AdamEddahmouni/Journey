/**
 * Selective demonstration regeneration: scene provenance and read-only
 * freshness assessment (Sprint 3 B3).
 *
 * Provenance is additive metadata (provenance.json beside a run) and never
 * changes canonical recordings, timeline, frames or the project schema.
 * Assessment is read-only: it compares the current project and a fresh,
 * bounded semantic observation of the live application against recorded
 * provenance, then labels every scene with a conservative validity state.
 * It never invents footage or rewrites a run.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, join, relative } from 'node:path';
import type {
  ElementTarget,
  JourneyProject,
  JourneyStep,
  Presentation,
  StepMotion,
} from '@journey/protocol';
import type { CapturedFrame } from '../capture/index.js';
import type {
  DiscoveredElement,
  DiscoveredPage,
  DiscoveryResult,
  DiscoveryDiagnostics,
} from '../explorer/index.js';
import type { Timeline } from '../timeline.js';
import {
  normalizeWorkflowText,
  workflowRoutePath,
  workflowStateFingerprint,
} from '../workflow/index.js';

export const SCENE_PROVENANCE_VERSION = 1;
export const PROVENANCE_FILE = 'provenance.json';

export type SceneValidityStatus =
  | 'current'
  | 'potentially_stale'
  | 'invalidated'
  | 'requires_recapture'
  | 'requires_review'
  | 'unknown';

/** What each status establishes. Documented in the architecture overview. */
export const SCENE_VALIDITY_MEANING: Record<SceneValidityStatus, string> = {
  current:
    'Recorded route, targets and recorded structural evidence matched the live application; capture can be reused, with re-render if only presentation/camera settings changed.',
  potentially_stale:
    'Live route and targets matched, but content/layout evidence changed or was not recorded, so the scene may be stale and needs review before reuse.',
  invalidated:
    'Capture artifacts, application identity or required routes no longer support reuse; do not present this footage as current.',
  requires_recapture:
    'A confirmed application or project change (missing control, removed route, changed scene steps) means the scene needs a new recording.',
  requires_review:
    'The evidence is ambiguous (possible rename, moved route, new prerequisite, unverifiable target strategy, version mismatch); a human must decide.',
  unknown:
    'No provenance or no live application observation exists, so validity cannot be established.',
};

export interface SceneTargetSnapshot {
  stateFingerprint: string;
  title?: string | undefined;
  headings?: string[] | undefined;
  layoutSignature?: string | undefined;
}

export interface SceneProvenanceRecord {
  id: string;
  name: string;
  index: number;
  stepIds: string[];
  /** Action names in scene order (executed actions). */
  actions: string[];
  /** Structural digest of scene steps excluding per-step motion overrides. */
  stepDigest: string;
  route: string;
  routes: string[];
  urls: string[];
  view: string | null;
  targets: ElementTarget[];
  stateFingerprint: string | null;
  title: string | null;
  headings: string[];
  layoutSignature: string | null;
  startMs: number;
  endMs: number;
  durationMs: number;
  startFrame: number;
  endFrame: number;
  frameCount: number;
  camera: {
    digest: string;
    motions: Array<{ stepId: string; motion: StepMotion | null }>;
  };
  presentationDigest: string;
}

export interface SceneProvenanceDocument {
  version: typeof SCENE_PROVENANCE_VERSION;
  createdAt: string;
  application: {
    identity: string;
    targetUrl: string;
    origin: string;
    version?: string | undefined;
  };
  capture: {
    runId: string;
    projectFile: string;
    videoFile: string | null;
    timelineDigest: string;
    framesManifestDigest: string;
    frames: number;
    durationMs: number;
    browserEngine: string | null;
    browserEngineRequested: string | null;
    viewport: { width: number; height: number };
  };
  toolchain: {
    coreVersion: string;
    node: string;
    platform: string;
  };
  presentation: Presentation;
  scenes: SceneProvenanceRecord[];
}

export interface SceneCaptureSource {
  runId: string;
  projectFile: string;
  videoFile: string | null;
  timeline: Timeline;
  frames: CapturedFrame[];
  browserEngine?: string | null | undefined;
  browserEngineRequested?: string | null | undefined;
  viewport?: { width: number; height: number } | undefined;
  timelineDigest: string;
  framesManifestDigest: string;
}

export interface SceneProvenanceOptions {
  createdAt?: string | undefined;
  applicationVersion?: string | undefined;
  journeyVersion?: string | undefined;
  nodeVersion?: string | undefined;
  platform?: string | undefined;
  /** Optional structural snapshots keyed by normalized route path. */
  snapshots?: Record<string, SceneTargetSnapshot> | undefined;
}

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

function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return '';
  }
}

function normalizeRoute(url: string): string {
  return workflowRoutePath(url);
}

function stepMaterial(step: JourneyStep): Record<string, unknown> {
  const base: Record<string, unknown> = { action: step.action, scene: step.scene ?? null };
  if ('target' in step) base.target = step.target;
  if (step.action === 'navigate') base.url = step.url;
  if (step.action === 'type') base.text = step.text;
  if (step.action === 'select') base.value = step.value;
  if (step.action === 'wait') base.durationMs = step.durationMs;
  if (step.action === 'scroll' && step.offsetY !== undefined) base.offsetY = step.offsetY;
  if (step.action === 'assert') {
    base.state = step.state ?? null;
    if (step.text !== undefined) base.text = step.text;
  }
  return base;
}

export function stepDigest(steps: JourneyStep[]): string {
  return sha256(canonicalJson(steps.map(stepMaterial)));
}

function cameraMaterial(
  steps: JourneyStep[],
): Array<{ stepId: string; motion: StepMotion | null }> {
  return steps.map((step) => ({ stepId: step.id, motion: step.motion ?? null }));
}

export function layoutSignature(page: DiscoveredPage): string {
  const items = page.elements
    .filter((element) => element.name.length > 0 && element.targetable && element.hidden !== true)
    .map(
      (element) =>
        `${element.role}\u0000${normalizeWorkflowText(element.name, 60)}\u0000${Math.round(element.top / 64)}`,
    )
    .sort();
  return sha256(canonicalJson(items));
}

/** Structural snapshots for provenance, keyed by normalized route path. */
export function snapshotsFromDiscovery(
  discovery: DiscoveryResult,
): Record<string, SceneTargetSnapshot> {
  const snapshots: Record<string, SceneTargetSnapshot> = {};
  for (const page of discovery.pages) {
    const route = normalizeRoute(page.url);
    snapshots[route] = {
      stateFingerprint: workflowStateFingerprint(page, { route }),
      title: page.title,
      headings: page.headings.slice(0, 12),
      layoutSignature: layoutSignature(page),
    };
  }
  return snapshots;
}

interface ProjectSceneGroup {
  id: string;
  name: string;
  index: number;
  steps: JourneyStep[];
  startIndex: number;
  endIndex: number;
}

/** Contiguous step groups by optional `scene` label; unlabelled steps form implicit scenes. */
export function groupProjectScenes(project: JourneyProject): ProjectSceneGroup[] {
  const groups: Array<{ label: string | null; steps: JourneyStep[]; startIndex: number }> = [];
  let currentLabel: string | null | undefined;
  project.steps.forEach((step, index) => {
    const label = step.scene ?? null;
    if (groups.length === 0 || label !== currentLabel) {
      groups.push({ label, steps: [], startIndex: index });
      currentLabel = label;
    }
    groups[groups.length - 1]!.steps.push(step);
  });
  return groups.map((group, index) => ({
    id: `scene-${String(index + 1).padStart(2, '0')}`,
    name: group.label ?? `Scene ${index + 1}`,
    index,
    steps: group.steps,
    startIndex: group.startIndex,
    endIndex: group.startIndex + group.steps.length - 1,
  }));
}

function targetLabel(target: ElementTarget): string {
  if (target.strategy === 'role') return `${target.role} "${target.name}"`;
  if (target.strategy === 'text') return `text "${target.text}"`;
  if (target.strategy === 'testId') return `testId "${target.value}"`;
  if (target.strategy === 'css') return `css "${target.selector}"`;
  return `${target.strategy} "${target.name}"`;
}

function targetKey(target: ElementTarget): string {
  return canonicalJson(target);
}

function eventKindForStep(step: JourneyStep): string | null {
  if (step.action === 'click') return 'click';
  if (step.action === 'hover') return 'hover';
  if (step.action === 'type') return 'type';
  if (step.action === 'select') return 'select';
  if (step.action === 'focus') return 'focus';
  if (step.action === 'navigate') return 'navigate';
  if (step.action === 'scroll') return 'scroll';
  if (step.action === 'wait') return 'wait';
  return null;
}

/** Build versioned scene provenance from a project and one recorded capture. */
export function buildSceneProvenance(
  project: JourneyProject,
  source: SceneCaptureSource,
  options: SceneProvenanceOptions = {},
): SceneProvenanceDocument {
  const groups = groupProjectScenes(project);
  const events = source.timeline.events;
  const stepTimes: number[] = [];
  let eventCursor = 0;
  for (const step of project.steps) {
    const kind = eventKindForStep(step);
    let time: number | null = null;
    if (kind !== null) {
      for (let index = eventCursor; index < events.length; index += 1) {
        if (events[index]!.type === kind) {
          time = events[index]!.tMs;
          eventCursor = index + 1;
          break;
        }
      }
    }
    stepTimes.push(time ?? (eventCursor > 0 ? (events[eventCursor - 1]?.tMs ?? 0) : 0));
  }
  const frameTime = (frame: CapturedFrame): number => frame.presentedAtMs ?? frame.tMs;
  const presentationDigest = sha256(canonicalJson(project.presentation));
  const origin = originOf(project.target.url);
  const snapshots = options.snapshots ?? {};
  const scenes: SceneProvenanceRecord[] = [];
  let runningUrl = project.target.url;
  for (const group of groups) {
    const startMs = Math.max(0, stepTimes[group.startIndex] ?? 0);
    const nextGroup = groups[group.index + 1];
    const endMs = Math.max(
      startMs,
      nextGroup
        ? (stepTimes[nextGroup.startIndex] ?? source.timeline.endedAtMs)
        : source.timeline.endedAtMs,
    );
    const routes: string[] = [];
    const urls: string[] = [];
    const targets: ElementTarget[] = [];
    const targetSeen = new Set<string>();
    const actions: string[] = [];
    for (const step of group.steps) {
      actions.push(step.action);
      if (step.action === 'navigate') runningUrl = step.url;
      const route = normalizeRoute(runningUrl);
      if (!routes.includes(route)) routes.push(route);
      if (!urls.includes(runningUrl)) urls.push(runningUrl);
      if ('target' in step) {
        const key = targetKey(step.target);
        if (!targetSeen.has(key)) {
          targetSeen.add(key);
          targets.push(step.target);
        }
      }
    }
    const primaryRoute = routes[0] ?? normalizeRoute(project.target.url);
    const snapshot = snapshots[primaryRoute];
    const framesInRange: number[] = [];
    source.frames.forEach((frame, index) => {
      const time = frameTime(frame);
      const inRange = nextGroup
        ? time >= startMs && time < endMs
        : time >= startMs && time <= endMs;
      if (inRange) framesInRange.push(index);
    });
    const startFrame =
      framesInRange[0] ??
      Math.min(
        Math.max(0, source.frames.length - 1),
        source.frames.findIndex((frame) => frameTime(frame) >= startMs) >= 0
          ? source.frames.findIndex((frame) => frameTime(frame) >= startMs)
          : Math.max(0, source.frames.length - 1),
      );
    const endFrame = framesInRange.at(-1) ?? startFrame;
    const motions = cameraMaterial(group.steps);
    scenes.push({
      id: group.id,
      name: group.name,
      index: group.index,
      stepIds: group.steps.map((step) => step.id),
      actions,
      stepDigest: stepDigest(group.steps),
      route: primaryRoute,
      routes,
      urls,
      view: null,
      targets,
      stateFingerprint: snapshot?.stateFingerprint ?? null,
      title: snapshot?.title ?? null,
      headings: snapshot?.headings ?? [],
      layoutSignature: snapshot?.layoutSignature ?? null,
      startMs,
      endMs,
      durationMs: Math.max(0, endMs - startMs),
      startFrame,
      endFrame,
      frameCount: framesInRange.length,
      camera: {
        digest: sha256(canonicalJson(motions)),
        motions,
      },
      presentationDigest,
    });
  }
  return {
    version: SCENE_PROVENANCE_VERSION,
    createdAt: options.createdAt ?? new Date().toISOString(),
    application: {
      identity: origin || project.target.url,
      targetUrl: project.target.url,
      origin,
      ...(options.applicationVersion ? { version: options.applicationVersion } : {}),
    },
    capture: {
      runId: source.runId,
      projectFile: source.projectFile,
      videoFile: source.videoFile,
      timelineDigest: source.timelineDigest,
      framesManifestDigest: source.framesManifestDigest,
      frames: source.frames.length,
      durationMs: source.timeline.endedAtMs,
      browserEngine: source.browserEngine ?? null,
      browserEngineRequested: source.browserEngineRequested ?? null,
      viewport: source.viewport ?? source.timeline.viewport,
    },
    toolchain: {
      coreVersion: options.journeyVersion ?? '0.3.0',
      node: options.nodeVersion ?? process.version,
      platform: options.platform ?? `${process.platform}-${process.arch}`,
    },
    presentation: project.presentation,
    scenes,
  };
}

// ---------------------------------------------------------------------------
// Read-only assessment
// ---------------------------------------------------------------------------

export interface SceneAssessment {
  id: string;
  name: string;
  provenanceSceneId: string | null;
  status: SceneValidityStatus;
  /** True only when the recorded capture may be reused without review. */
  reusable: boolean;
  /** Confirmed recapture needed (missing target/route, changed steps, bad capture). */
  recaptureRequired: boolean;
  /** Human review needed before reuse or recapture (ambiguous or stale evidence). */
  reviewRequired: boolean;
  /** True when presentation/camera/video-output changes need a re-render. */
  requiresRender: boolean;
  reasons: string[];
  dependencies: string[];
  presentationChanged: boolean;
  cameraChanged: boolean;
  capture: {
    runId: string;
    videoFile: string | null;
    startMs: number;
    endMs: number;
    durationMs: number;
    startFrame: number;
    endFrame: number;
    frameCount: number;
  } | null;
}

export interface ProjectAssessment {
  schemaVersion: 1;
  generatedAt: string;
  project: { name: string; targetUrl: string; sceneCount: number; stepCount: number };
  provenance: {
    found: boolean;
    version: number | null;
    error: string | null;
    runId: string | null;
    createdAt: string | null;
    applicationIdentity: string | null;
    applicationVersion: string | null;
    browserEngine: string | null;
    toolchain: { coreVersion: string; node: string; platform: string } | null;
  };
  application: {
    checked: boolean;
    origin: string;
    currentVersion: string | null;
    versionMatches: boolean | null;
    discovery: {
      pages: number;
      elements: number;
      stopReason: DiscoveryDiagnostics['stopReason'] | null;
    } | null;
    error: string | null;
  };
  presentationOnlyChanges: string[];
  captureDependencies: {
    runDir: string | null;
    checked: boolean;
    ok: boolean;
    timelineDigestVerified: boolean;
    framesManifestDigestVerified: boolean;
    videoPresent: boolean | null;
    issues: string[];
  };
  scenes: SceneAssessment[];
  provenanceScenesNotInProject: string[];
  summary: {
    totalScenes: number;
    current: number;
    potentiallyStale: number;
    invalidated: number;
    requiresRecapture: number;
    requiresReview: number;
    unknown: number;
    reusableScenes: number;
    reusableMs: number;
    nonReusableScenes: number;
    recaptureRequiredScenes: number;
    reviewRequiredScenes: number;
    requiresRenderScenes: number;
    fullRecaptureMs: number;
    estimatedRecaptureMs: number;
    reuseRatio: number;
  };
  limits: string[];
}

export interface AssessOptions {
  runDir?: string | undefined;
  /** Direct provenance document (tests and embedded callers); disables file load. */
  provenance?: SceneProvenanceDocument | null | undefined;
  provenanceError?: string | undefined;
  freshDiscovery?: DiscoveryResult | undefined;
  discoveryError?: string | undefined;
  /** Current live application version, when known by the caller. */
  applicationVersion?: string | undefined;
  /** Human reason recorded when live observation is intentionally skipped. */
  noLiveReason?: string | undefined;
  generatedAt?: string | undefined;
}

const PRESENTATION_FIELDS: Array<keyof Presentation> = [
  'width',
  'height',
  'fps',
  'theme',
  'motion',
  'stage',
  'cursor',
  'elements',
  'brand',
];

function presentationChanges(recorded: unknown, current: Presentation): string[] {
  if (recorded === null || typeof recorded !== 'object') return ['presentation (snapshot missing)'];
  const changed: string[] = [];
  for (const field of PRESENTATION_FIELDS) {
    const before = (recorded as Record<string, unknown>)[field];
    const after = current[field];
    if (canonicalJson(before ?? null) !== canonicalJson(after ?? null)) changed.push(field);
  }
  return changed;
}

function isSafeRelativeFile(runDir: string, relativeFile: string): string | null {
  if (relativeFile.length === 0 || relativeFile.includes('\0')) return null;
  const resolved = resolveUnder(runDir, relativeFile);
  if (resolved === null) return null;
  return existsSync(resolved) ? resolved : null;
}

function resolveUnder(runDir: string, relativeFile: string): string | null {
  const resolved = join(runDir, relativeFile);
  const rel = relative(runDir, resolved);
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) return null;
  return resolved;
}

/**
 * Validate untrusted provenance.json defensively. Returns null with a reason
 * for unsupported versions, missing fields or absurd bounds.
 */
export function parseSceneProvenanceDocument(
  value: unknown,
): { ok: true; document: SceneProvenanceDocument } | { ok: false; error: string } {
  if (value === null || typeof value !== 'object') return { ok: false, error: 'not a JSON object' };
  const raw = value as Record<string, unknown>;
  if (raw.version !== SCENE_PROVENANCE_VERSION) {
    return {
      ok: false,
      error:
        typeof raw.version === 'number'
          ? `unsupported provenance version ${String(raw.version)}`
          : 'missing provenance version',
    };
  }
  const application = raw.application;
  const capture = raw.capture;
  const toolchain = raw.toolchain;
  if (
    application === null ||
    typeof application !== 'object' ||
    capture === null ||
    typeof capture !== 'object' ||
    toolchain === null ||
    typeof toolchain !== 'object'
  ) {
    return { ok: false, error: 'missing application, capture or toolchain block' };
  }
  const app = application as Record<string, unknown>;
  const cap = capture as Record<string, unknown>;
  const tool = toolchain as Record<string, unknown>;
  const isString = (entry: unknown): entry is string => typeof entry === 'string';
  if (
    !isString(raw.createdAt) ||
    !isString(app.identity) ||
    !isString(app.targetUrl) ||
    !isString(app.origin) ||
    !isString(cap.runId) ||
    !isString(cap.projectFile) ||
    !isString(cap.timelineDigest) ||
    !isString(cap.framesManifestDigest) ||
    typeof cap.frames !== 'number' ||
    typeof cap.durationMs !== 'number' ||
    !isString(tool.coreVersion) ||
    !isString(tool.node) ||
    !isString(tool.platform) ||
    raw.presentation === null ||
    typeof raw.presentation !== 'object'
  ) {
    return { ok: false, error: 'provenance metadata has invalid or missing fields' };
  }
  if (!Array.isArray(raw.scenes) || raw.scenes.length > 500) {
    return { ok: false, error: 'provenance scenes must be an array of at most 500 entries' };
  }
  const scenes: SceneProvenanceRecord[] = [];
  for (const candidate of raw.scenes) {
    if (candidate === null || typeof candidate !== 'object') {
      return { ok: false, error: 'provenance scene is not an object' };
    }
    const scene = candidate as Record<string, unknown>;
    if (
      !isString(scene.id) ||
      !isString(scene.name) ||
      typeof scene.index !== 'number' ||
      !Array.isArray(scene.stepIds) ||
      !Array.isArray(scene.actions) ||
      !isString(scene.stepDigest) ||
      !isString(scene.route) ||
      !Array.isArray(scene.routes) ||
      !Array.isArray(scene.urls) ||
      !Array.isArray(scene.targets) ||
      typeof scene.startMs !== 'number' ||
      typeof scene.endMs !== 'number' ||
      typeof scene.durationMs !== 'number' ||
      typeof scene.startFrame !== 'number' ||
      typeof scene.endFrame !== 'number' ||
      typeof scene.frameCount !== 'number' ||
      scene.camera === null ||
      typeof scene.camera !== 'object' ||
      !isString((scene.camera as Record<string, unknown>).digest) ||
      !Array.isArray((scene.camera as Record<string, unknown>).motions) ||
      !isString(scene.presentationDigest)
    ) {
      return { ok: false, error: `provenance scene ${String(scene.name ?? '?')} is incomplete` };
    }
    if (scene.targets.length > 500 || scene.routes.length > 100 || scene.urls.length > 100) {
      return { ok: false, error: 'provenance scene has too many targets or routes' };
    }
    if (
      !scene.routes.every(isString) ||
      !scene.urls.every(isString) ||
      !scene.stepIds.every(isString) ||
      !scene.actions.every(isString)
    ) {
      return { ok: false, error: 'provenance scene has invalid routes, steps or actions' };
    }
    const targets: ElementTarget[] = [];
    for (const target of scene.targets) {
      if (target === null || typeof target !== 'object') {
        return { ok: false, error: 'provenance target is not an object' };
      }
      const entry = target as Record<string, unknown>;
      if (entry.strategy === 'role') {
        if (!isString(entry.role) || !isString(entry.name)) {
          return { ok: false, error: 'provenance role target is incomplete' };
        }
        targets.push({ strategy: 'role', role: entry.role, name: entry.name });
      } else if (entry.strategy === 'testId') {
        if (!isString(entry.value))
          return { ok: false, error: 'provenance testId target is incomplete' };
        targets.push({ strategy: 'testId', value: entry.value });
      } else if (entry.strategy === 'css') {
        if (!isString(entry.selector))
          return { ok: false, error: 'provenance css target is incomplete' };
        targets.push({ strategy: 'css', selector: entry.selector });
      } else if (entry.strategy === 'text') {
        if (!isString(entry.text))
          return { ok: false, error: 'provenance text target is incomplete' };
        targets.push({ strategy: 'text', text: entry.text });
      } else if (entry.strategy === 'label' || entry.strategy === 'heading') {
        if (!isString(entry.name)) return { ok: false, error: 'provenance target is incomplete' };
        targets.push({ strategy: entry.strategy, name: entry.name });
      } else {
        return { ok: false, error: `unknown provenance target strategy ${String(entry.strategy)}` };
      }
    }
    scenes.push({
      id: scene.id,
      name: scene.name,
      index: scene.index,
      stepIds: scene.stepIds as string[],
      actions: scene.actions as string[],
      stepDigest: scene.stepDigest,
      route: scene.route,
      routes: scene.routes as string[],
      urls: scene.urls as string[],
      view: isString(scene.view) ? scene.view : null,
      targets,
      stateFingerprint: isString(scene.stateFingerprint) ? scene.stateFingerprint : null,
      title: isString(scene.title) ? scene.title : null,
      headings:
        Array.isArray(scene.headings) && scene.headings.every(isString)
          ? (scene.headings as string[])
          : [],
      layoutSignature: isString(scene.layoutSignature) ? scene.layoutSignature : null,
      startMs: scene.startMs,
      endMs: scene.endMs,
      durationMs: scene.durationMs,
      startFrame: scene.startFrame,
      endFrame: scene.endFrame,
      frameCount: scene.frameCount,
      camera: {
        digest: (scene.camera as Record<string, unknown>).digest as string,
        motions: (
          (scene.camera as Record<string, unknown>)
            .motions as SceneProvenanceRecord['camera']['motions']
        ).map((entry) => ({
          stepId: String(entry?.stepId ?? ''),
          motion: entry?.motion ?? null,
        })),
      },
      presentationDigest: scene.presentationDigest,
    });
  }
  if (!isString(cap.videoFile ?? null) && cap.videoFile !== null && cap.videoFile !== undefined) {
    return { ok: false, error: 'provenance capture videoFile must be a string or null' };
  }
  const viewport = cap.viewport as { width?: unknown; height?: unknown } | undefined;
  if (
    viewport === undefined ||
    typeof viewport !== 'object' ||
    typeof viewport.width !== 'number' ||
    typeof viewport.height !== 'number'
  ) {
    return { ok: false, error: 'provenance capture viewport is invalid' };
  }
  return {
    ok: true,
    document: {
      version: SCENE_PROVENANCE_VERSION,
      createdAt: raw.createdAt,
      application: {
        identity: app.identity,
        targetUrl: app.targetUrl,
        origin: app.origin,
        ...(isString(app.version) ? { version: app.version } : {}),
      },
      capture: {
        runId: cap.runId,
        projectFile: cap.projectFile,
        videoFile: isString(cap.videoFile) ? cap.videoFile : null,
        timelineDigest: cap.timelineDigest,
        framesManifestDigest: cap.framesManifestDigest,
        frames: cap.frames,
        durationMs: cap.durationMs,
        browserEngine: isString(cap.browserEngine) ? cap.browserEngine : null,
        browserEngineRequested: isString(cap.browserEngineRequested)
          ? cap.browserEngineRequested
          : null,
        viewport: { width: viewport.width, height: viewport.height },
      },
      toolchain: {
        coreVersion: tool.coreVersion,
        node: tool.node,
        platform: tool.platform,
      },
      presentation: raw.presentation as Presentation,
      scenes,
    },
  };
}

export function loadProvenanceFromRun(runDir: string): {
  document: SceneProvenanceDocument | null;
  error: string | null;
} {
  const path = join(runDir, PROVENANCE_FILE);
  if (!existsSync(path)) return { document: null, error: `missing ${PROVENANCE_FILE}` };
  try {
    const raw = readFileSync(path, 'utf8');
    if (raw.length > 4_000_000) return { document: null, error: `${PROVENANCE_FILE} is too large` };
    const parsed = parseSceneProvenanceDocument(JSON.parse(raw));
    return parsed.ok
      ? { document: parsed.document, error: null }
      : { document: null, error: parsed.error };
  } catch (error) {
    return {
      document: null,
      error: `cannot read ${PROVENANCE_FILE}: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

function matchFreshTarget(
  pages: DiscoveredPage[],
  target: ElementTarget,
):
  | { kind: 'found'; element?: DiscoveredElement; headingFound?: boolean }
  | { kind: 'unverifiable' }
  | { kind: 'missing' } {
  if (target.strategy === 'testId' || target.strategy === 'css') return { kind: 'unverifiable' };
  if (target.strategy === 'heading') {
    const headingFound = pages.some((page) => page.headings.includes(target.name));
    if (headingFound) return { kind: 'found', headingFound: true };
    const element = pages
      .flatMap((page) => page.elements)
      .find((entry) => entry.name === target.name || entry.text === target.name);
    return element ? { kind: 'found', element } : { kind: 'missing' };
  }
  const elements = pages.flatMap((page) => page.elements);
  const found = elements.find((element) => {
    if (target.strategy === 'role') {
      return element.role === target.role && element.name === target.name;
    }
    if (target.strategy === 'text') {
      return element.name === target.text || element.text === target.text;
    }
    return element.name === target.name || element.text === target.name;
  });
  return found ? { kind: 'found', element: found } : { kind: 'missing' };
}

function nameTokens(text: string): Set<string> {
  return new Set(
    (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter(
      (token) => token.length >= 3 && !['the', 'and', 'for', 'with', 'button'].includes(token),
    ),
  );
}

function renameCandidate(
  pages: DiscoveredPage[],
  target: ElementTarget,
  alreadyMatched: Set<string>,
): DiscoveredElement | null {
  if (target.strategy !== 'role' && target.strategy !== 'label' && target.strategy !== 'heading') {
    return null;
  }
  const expected = nameTokens(target.name);
  if (expected.size === 0) return null;
  for (const element of pages.flatMap((page) => page.elements)) {
    if (!element.targetable || element.sensitive) continue;
    if (alreadyMatched.has(`${element.role}\u0000${element.name}`)) continue;
    if (target.strategy === 'role' && element.role !== target.role) continue;
    const candidate = nameTokens(element.name);
    for (const token of expected) {
      if (candidate.has(token)) return element;
    }
  }
  return null;
}

function sceneEvidenceChanged(
  provenanceScene: SceneProvenanceRecord,
  primaryPage: DiscoveredPage | undefined,
): string[] {
  const reasons: string[] = [];
  if (!primaryPage) return reasons;
  const route = provenanceScene.route;
  const freshFingerprint = workflowStateFingerprint(primaryPage, { route });
  if (provenanceScene.stateFingerprint) {
    if (freshFingerprint !== provenanceScene.stateFingerprint) {
      reasons.push('structural state fingerprint changed; content or layout may differ');
    }
  } else {
    reasons.push('no structural fingerprint was recorded; content change cannot be excluded');
    if (provenanceScene.title !== null && primaryPage.title !== provenanceScene.title) {
      reasons.push('page title changed since recording');
    }
    if (
      provenanceScene.headings.length > 0 &&
      canonicalJson(provenanceScene.headings) !== canonicalJson(primaryPage.headings.slice(0, 12))
    ) {
      reasons.push('page headings changed since recording');
    }
  }
  if (provenanceScene.layoutSignature) {
    const freshLayout = layoutSignature(primaryPage);
    if (
      freshLayout !== provenanceScene.layoutSignature &&
      freshFingerprint === provenanceScene.stateFingerprint
    ) {
      reasons.push('layout positions changed while control structure stayed the same');
    }
  }
  return reasons;
}

/** Read-only scene validity assessment for one project against provenance and fresh discovery. */
export function assessProject(
  project: JourneyProject,
  options: AssessOptions = {},
): ProjectAssessment {
  const runDir = options.runDir ?? null;
  let provenance: SceneProvenanceDocument | null = options.provenance ?? null;
  let provenanceError: string | null = options.provenanceError ?? null;
  if (options.provenance === undefined && runDir !== null) {
    const loaded = loadProvenanceFromRun(runDir);
    provenance = loaded.document;
    provenanceError = loaded.error;
  }
  if (provenance !== null && options.provenance !== undefined) {
    const parsed = parseSceneProvenanceDocument(provenance);
    if (!parsed.ok) {
      provenanceError = parsed.error;
      provenance = null;
    } else {
      provenance = parsed.document;
    }
  }
  const groups = groupProjectScenes(project);
  const presentationDiff = provenance
    ? presentationChanges(provenance.presentation, project.presentation)
    : [];
  const captureDependencies: ProjectAssessment['captureDependencies'] = {
    runDir,
    checked: false,
    ok: true,
    timelineDigestVerified: false,
    framesManifestDigestVerified: false,
    videoPresent: null,
    issues: [],
  };
  if (runDir !== null && provenance !== null) {
    captureDependencies.checked = true;
    const timelinePath = join(runDir, 'timeline.json');
    const framesPath = join(runDir, 'frames.json');
    if (existsSync(timelinePath)) {
      const digest = sha256(readFileSync(timelinePath));
      captureDependencies.timelineDigestVerified = digest === provenance.capture.timelineDigest;
      if (!captureDependencies.timelineDigestVerified) {
        captureDependencies.issues.push('timeline.json digest does not match provenance');
      }
    } else {
      captureDependencies.issues.push('timeline.json is missing');
    }
    if (existsSync(framesPath)) {
      const digest = sha256(readFileSync(framesPath));
      captureDependencies.framesManifestDigestVerified =
        digest === provenance.capture.framesManifestDigest;
      if (!captureDependencies.framesManifestDigestVerified) {
        captureDependencies.issues.push('frames.json digest does not match provenance');
      }
    } else {
      captureDependencies.issues.push('frames.json is missing');
    }
    if (provenance.capture.videoFile !== null) {
      const video = isSafeRelativeFile(runDir, provenance.capture.videoFile);
      captureDependencies.videoPresent = video !== null;
      if (video === null) {
        captureDependencies.issues.push(
          `referenced video ${provenance.capture.videoFile} is missing or outside the run`,
        );
      }
    }
    captureDependencies.ok =
      captureDependencies.timelineDigestVerified &&
      captureDependencies.framesManifestDigestVerified &&
      !captureDependencies.issues.some((issue) => !issue.includes('video '));
  }

  const freshDiscovery = options.freshDiscovery;
  const freshPartial =
    freshDiscovery?.diagnostics !== undefined &&
    (freshDiscovery.diagnostics.stopReason === 'timeout' ||
      freshDiscovery.diagnostics.stopReason === 'cancelled' ||
      freshDiscovery.diagnostics.stopReason === 'page-limit');
  const freshPages = freshDiscovery?.pages ?? [];
  const freshOrigin = freshDiscovery ? originOf(freshDiscovery.startUrl) : null;
  const liveError =
    options.discoveryError ??
    (freshDiscovery === undefined
      ? runDir === null && options.noLiveReason
        ? options.noLiveReason
        : 'live application was not observed'
      : null);
  const currentOrigin = originOf(project.target.url);
  const matchedProvenanceIds = new Set<string>();
  const provenanceQueues = new Map<string, SceneProvenanceRecord[]>();
  for (const scene of provenance?.scenes ?? []) {
    const queue = provenanceQueues.get(scene.name) ?? [];
    queue.push(scene);
    provenanceQueues.set(scene.name, queue);
  }

  const sceneResults: SceneAssessment[] = [];
  for (const group of groups) {
    const reasons: string[] = [];
    const dependencies: string[] = [];
    const currentStepDigest = stepDigest(group.steps);
    const currentCamera = cameraMaterial(group.steps);
    const currentCameraDigest = sha256(canonicalJson(currentCamera));
    const scenePresentationDigest = sha256(canonicalJson(project.presentation));
    const queue = provenanceQueues.get(group.name);
    const provenanceScene = queue && queue.length > 0 ? queue.shift()! : null;
    if (provenanceScene) matchedProvenanceIds.add(provenanceScene.id);
    let status: SceneValidityStatus = 'current';
    let cameraChanged = false;
    let scenePresentationChanged = presentationDiff.length > 0;

    const applyStatus = (
      currentStatus: SceneValidityStatus,
      next: SceneValidityStatus,
    ): SceneValidityStatus => {
      const rank: Record<SceneValidityStatus, number> = {
        current: 0,
        potentially_stale: 1,
        requires_review: 2,
        requires_recapture: 3,
        invalidated: 4,
        unknown: 0,
      };
      // Unknown never overrides a confirmed invalidation/recapture; it replaces current/stale.
      if (next === 'unknown') {
        return currentStatus === 'current' || currentStatus === 'potentially_stale'
          ? 'unknown'
          : currentStatus;
      }
      return rank[next] > rank[currentStatus] ? next : currentStatus;
    };

    if (provenance === null) {
      status = applyStatus(status, 'unknown');
      reasons.push(provenanceError ?? `missing ${PROVENANCE_FILE}`);
      dependencies.push('provenance: missing');
    } else if (!captureDependencies.ok) {
      status = applyStatus(status, 'invalidated');
      reasons.push(...captureDependencies.issues);
      dependencies.push(`capture:${provenance.capture.runId}`);
    } else if (provenanceScene === null) {
      status = applyStatus(status, 'requires_recapture');
      reasons.push('scene was not part of the recorded capture; no scene provenance exists');
      dependencies.push('provenance: no scene entry');
    } else {
      dependencies.push(`route:${provenanceScene.route}`);
      dependencies.push(
        `capture:${provenance.capture.runId}:frames-${provenanceScene.startFrame}-${provenanceScene.endFrame}`,
      );
      if (provenanceScene.presentationDigest !== scenePresentationDigest) {
        scenePresentationChanged = true;
      }
      cameraChanged = provenanceScene.camera.digest !== currentCameraDigest;
      if (currentOrigin !== provenance.application.origin) {
        status = applyStatus(status, 'invalidated');
        reasons.push(
          `project target origin changed from ${provenance.application.origin} to ${currentOrigin || '(invalid)'}`,
        );
      }
      if (provenanceScene.stepDigest !== currentStepDigest) {
        status = applyStatus(status, 'requires_recapture');
        reasons.push('project scene steps, targets or actions changed since this capture');
      }
      if (
        options.applicationVersion !== undefined &&
        provenance.application.version !== undefined &&
        options.applicationVersion !== provenance.application.version
      ) {
        status = applyStatus(status, 'requires_review');
        reasons.push(
          `application version changed from ${provenance.application.version} to ${options.applicationVersion}`,
        );
      }
      if (freshDiscovery === undefined || freshOrigin !== provenance.application.origin) {
        status = applyStatus(status, 'unknown');
        if (freshOrigin !== null && freshOrigin !== provenance.application.origin) {
          reasons.push(
            `live discovery observed origin ${freshOrigin} instead of ${provenance.application.origin}`,
          );
        } else {
          reasons.push(liveError ?? 'live application was not observed');
        }
      } else {
        const routePages: DiscoveredPage[] = [];
        const missingRoutes: string[] = [];
        for (const route of provenanceScene.routes) {
          const pages = freshPages.filter((page) => normalizeRoute(page.url) === route);
          if (pages.length === 0) {
            missingRoutes.push(route);
          } else {
            routePages.push(pages[0]!);
          }
        }
        if (missingRoutes.length > 0) {
          if (freshPartial) {
            status = applyStatus(status, 'unknown');
            reasons.push(
              `route ${missingRoutes.join(', ')} not observed within bounded discovery; application state unknown`,
            );
          } else {
            const targetCheck = provenanceScene.targets.map((target) =>
              matchFreshTarget(freshPages, target),
            );
            const allFound =
              targetCheck.length > 0 && targetCheck.every((entry) => entry.kind === 'found');
            if (allFound) {
              const alternate = freshPages.find((page) => {
                const matches = provenanceScene.targets.every(
                  (target) => matchFreshTarget([page], target).kind === 'found',
                );
                return matches;
              });
              status = applyStatus(status, 'requires_review');
              reasons.push(
                `route ${missingRoutes.join(', ')} is no longer present; scene controls were found at ${
                  alternate ? normalizeRoute(alternate.url) : 'another route'
                }; review the route change`,
              );
            } else {
              status = applyStatus(status, 'requires_recapture');
              reasons.push(
                `route ${missingRoutes.join(', ')} is no longer present and scene controls are not all reachable`,
              );
            }
          }
        } else {
          const matchedKeys = new Set<string>();
          const sceneTargetLabels = new Set(
            provenanceScene.targets.map((target) =>
              target.strategy === 'role' ||
              target.strategy === 'label' ||
              target.strategy === 'heading'
                ? `${target.strategy}\u0000${target.name}`
                : targetKey(target),
            ),
          );
          for (const target of provenanceScene.targets) {
            const label = targetLabel(target);
            const result = matchFreshTarget(routePages, target);
            if (result.kind === 'unverifiable') {
              status = applyStatus(status, 'requires_review');
              reasons.push(`target ${label} uses a strategy semantic discovery cannot verify`);
              continue;
            }
            if (result.kind === 'missing') {
              const candidate = renameCandidate(routePages, target, matchedKeys);
              if (candidate) {
                status = applyStatus(status, 'requires_review');
                reasons.push(
                  `target ${label} not found; possible renamed control ${candidate.role} "${candidate.name}"`,
                );
              } else {
                status = applyStatus(status, 'requires_recapture');
                reasons.push(`target ${label} is no longer present on ${provenanceScene.route}`);
              }
              continue;
            }
            if (result.element) {
              matchedKeys.add(`${result.element.role}\u0000${result.element.name}`);
              if (!result.element.targetable) {
                status = applyStatus(status, 'requires_review');
                reasons.push(`target ${label} is no longer targetable (ambiguous or disabled)`);
              } else if (result.element.hidden && !result.element.requires) {
                status = applyStatus(status, 'requires_review');
                reasons.push(`target ${label} is hidden with no prerequisite`);
              }
              if (result.element.requiresChain && result.element.requiresChain.length > 0) {
                const missingPrerequisite = result.element.requiresChain.find(
                  (prerequisite) =>
                    !sceneTargetLabels.has(`role\u0000${prerequisite.name}`) &&
                    !sceneTargetLabels.has(`label\u0000${prerequisite.name}`) &&
                    ![...provenanceScene.targets].some(
                      (entry) =>
                        (entry.strategy === 'role' || entry.strategy === 'label') &&
                        entry.name === prerequisite.name,
                    ),
                );
                if (missingPrerequisite) {
                  status = applyStatus(status, 'requires_review');
                  reasons.push(
                    `target ${label} now requires prerequisite ${missingPrerequisite.role} "${missingPrerequisite.name}" that the scene did not record`,
                  );
                }
              }
            }
          }
          if (status === 'current' || status === 'potentially_stale') {
            const primaryPage = routePages.find(
              (page) => normalizeRoute(page.url) === provenanceScene.route,
            );
            const evidenceReasons = sceneEvidenceChanged(provenanceScene, primaryPage);
            if (evidenceReasons.length > 0) {
              status = applyStatus(status, 'potentially_stale');
              reasons.push(...evidenceReasons);
            }
            if (primaryPage) dependencies.push(`fingerprint:${normalizeRoute(primaryPage.url)}`);
          }
        }
        if (freshPartial && missingRoutes.length === 0) {
          dependencies.push('discovery: bounded (page-limit/timeout)');
        }
      }
    }
    if (scenePresentationChanged) {
      dependencies.push('presentation: changed (re-render only)');
    }
    if (cameraChanged) dependencies.push('camera: changed (re-render only)');
    if (reasons.length === 0 && status === 'current') {
      reasons.push('route, targets and recorded structural evidence matched the live application');
    }
    const reusable = status === 'current';
    const recaptureRequired = status === 'requires_recapture' || status === 'invalidated';
    const reviewRequired =
      status === 'requires_review' || status === 'potentially_stale' || status === 'unknown';
    const videoMissing =
      provenance !== null &&
      provenance.capture.videoFile !== null &&
      captureDependencies.videoPresent === false;
    if (videoMissing && reusable) {
      reasons.push('recorded video is missing; a capture re-render is required');
    }
    sceneResults.push({
      id: group.id,
      name: group.name,
      provenanceSceneId: provenanceScene?.id ?? null,
      status,
      reusable,
      recaptureRequired,
      reviewRequired,
      requiresRender: reusable && (scenePresentationChanged || cameraChanged || videoMissing),
      reasons: [...new Set(reasons)],
      dependencies: [...new Set(dependencies)],
      presentationChanged: scenePresentationChanged,
      cameraChanged,
      capture:
        provenanceScene && provenance !== null
          ? {
              runId: provenance.capture.runId,
              videoFile: provenance.capture.videoFile,
              startMs: provenanceScene.startMs,
              endMs: provenanceScene.endMs,
              durationMs: provenanceScene.durationMs,
              startFrame: provenanceScene.startFrame,
              endFrame: provenanceScene.endFrame,
              frameCount: provenanceScene.frameCount,
            }
          : null,
    });
  }

  const provenanceScenesNotInProject = (provenance?.scenes ?? [])
    .filter((scene) => !matchedProvenanceIds.has(scene.id))
    .map((scene) => scene.name);
  const countStatus = (status: SceneValidityStatus): number =>
    sceneResults.filter((scene) => scene.status === status).length;
  const reusableMs = sceneResults
    .filter((scene) => scene.reusable)
    .reduce((total, scene) => total + (scene.capture?.durationMs ?? 0), 0);
  const fullRecaptureMs = sceneResults.reduce(
    (total, scene) => total + (scene.capture?.durationMs ?? 0),
    0,
  );
  const estimatedRecaptureMs = sceneResults
    .filter((scene) => !scene.reusable)
    .reduce((total, scene) => total + (scene.capture?.durationMs ?? 0), 0);
  const summary: ProjectAssessment['summary'] = {
    totalScenes: sceneResults.length,
    current: countStatus('current'),
    potentiallyStale: countStatus('potentially_stale'),
    invalidated: countStatus('invalidated'),
    requiresRecapture: countStatus('requires_recapture'),
    requiresReview: countStatus('requires_review'),
    unknown: countStatus('unknown'),
    reusableScenes: sceneResults.filter((scene) => scene.reusable).length,
    reusableMs,
    nonReusableScenes: sceneResults.filter((scene) => !scene.reusable).length,
    recaptureRequiredScenes: sceneResults.filter((scene) => scene.recaptureRequired).length,
    reviewRequiredScenes: sceneResults.filter((scene) => scene.reviewRequired).length,
    requiresRenderScenes: sceneResults.filter((scene) => scene.requiresRender).length,
    fullRecaptureMs,
    estimatedRecaptureMs,
    reuseRatio: fullRecaptureMs > 0 ? Math.round((reusableMs / fullRecaptureMs) * 1000) / 1000 : 0,
  };
  const versionMatches =
    options.applicationVersion !== undefined && provenance?.application.version !== undefined
      ? options.applicationVersion === provenance.application.version
      : null;
  return {
    schemaVersion: 1,
    generatedAt: options.generatedAt ?? new Date().toISOString(),
    project: {
      name: project.name,
      targetUrl: project.target.url,
      sceneCount: groups.length,
      stepCount: project.steps.length,
    },
    provenance: {
      found: provenance !== null,
      version: provenance?.version ?? null,
      error: provenance === null ? (provenanceError ?? `missing ${PROVENANCE_FILE}`) : null,
      runId: provenance?.capture.runId ?? null,
      createdAt: provenance?.createdAt ?? null,
      applicationIdentity: provenance?.application.identity ?? null,
      applicationVersion: provenance?.application.version ?? null,
      browserEngine: provenance?.capture.browserEngine ?? null,
      toolchain: provenance
        ? {
            coreVersion: provenance.toolchain.coreVersion,
            node: provenance.toolchain.node,
            platform: provenance.toolchain.platform,
          }
        : null,
    },
    application: {
      checked: freshDiscovery !== undefined && freshOrigin === provenance?.application.origin,
      origin: currentOrigin,
      currentVersion: options.applicationVersion ?? null,
      versionMatches,
      discovery:
        freshDiscovery?.diagnostics !== undefined
          ? {
              pages: freshDiscovery.pages.length,
              elements: freshDiscovery.pages.reduce(
                (total, page) => total + page.elements.length,
                0,
              ),
              stopReason: freshDiscovery.diagnostics.stopReason,
            }
          : null,
      error:
        freshDiscovery === undefined
          ? liveError
          : freshOrigin !== provenance?.application.origin
            ? (liveError ?? 'live discovery origin differs from provenance')
            : null,
    },
    presentationOnlyChanges: presentationDiff,
    captureDependencies,
    scenes: sceneResults,
    provenanceScenesNotInProject,
    summary,
    limits: [
      'Assessment is read-only: it never recaptures, splices, overwrites or fabricates footage.',
      'A matching semantic fingerprint does not prove visual equivalence; layout/content checks use bounded semantic evidence.',
      'A missing structural fingerprint leaves content changes unverified (potentially_stale).',
      'Volatile numbers, dates and ids are normalized out of fingerprints; changes limited to them are not detected.',
      'Selective recapture and output assembly are not performed by this assessment command.',
      'Discovery bounds can leave routes unobserved; bounded/incomplete discovery yields unknown, not current.',
    ],
  };
}
