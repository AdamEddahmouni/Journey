import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import {
  DEFAULT_PRESENTATION,
  agentSessionSchema,
  describeDesktopStep,
  desktopActionSchema,
  desktopProjectSchema,
  type ActionJournalEntry,
  type AgentSession,
  type DesktopAction,
  type DesktopFocus,
  type DesktopProject,
  type DesktopProjectStep,
  type Presentation,
  type RedactionReport,
} from '@journey/protocol';
import type { CapturedFrame } from '../capture/index.js';
import type { Timeline, TimelineEvent } from '../timeline.js';
import type { FrameGeometry } from '../desktop/surface.js';
import { desktopActionTimelineEvents } from '../desktop/timeline-map.js';
import type { RunManifest } from '../replay/index.js';

const DEFAULT_MAX_IDLE_GAP_MS = 1_200;
const DEFAULT_CURSOR_MOVE_MS = 180;
const DEFAULT_HOLD_MS = 800;
const MIN_HOLD_MS = 300;
const MAX_HOLD_MS = 5_000;
const TIMELINE_TAIL_MS = 300;
const PLAIN_FILE = /^(?!.*\.\.)[A-Za-z0-9][A-Za-z0-9._-]*$/;

export interface ProjectDesktopSessionOptions {
  /** Project name; defaults to a bounded form of the session instruction. */
  name?: string | undefined;
  /** Raw recording directory produced with `journey agent --record`. */
  recordingDir?: string | undefined;
  /** Presentation overrides; the stage defaults to 1920x1080 @ 30 fps. */
  presentation?: Partial<Presentation> | undefined;
  /** Longest idle gap kept between recorded actions, in milliseconds. */
  maxIdleGapMs?: number | undefined;
  /** Gap used before an action with no recorded time, in milliseconds. */
  cursorMoveMs?: number | undefined;
  /** Hold used when an action has no recorded duration. */
  defaultHoldMs?: number | undefined;
}

export interface DesktopProjectionResult {
  project: DesktopProject;
  timeline: Timeline;
  /** Projected frame list, with compacted timestamps. */
  frames: CapturedFrame[];
  /** Geometry used to map physical screen points into captured-frame pixels. */
  geometry?: FrameGeometry | undefined;
  /** Source recording metadata, when a recording directory was supplied. */
  sourceRecording?: RawRecordingMeta | undefined;
  warnings: string[];
}

interface RawFrame {
  file: string;
  tMs: number;
  presentedAtMs?: number;
  width: number;
  height: number;
  stepId?: string;
  phase?: 'before' | 'after';
}

interface RawRecordingAction {
  id: string;
  kind?: string;
  startedAtMs: number;
  endedAtMs?: number;
  result?: string;
}

export interface RawRecordingMeta {
  schemaVersion?: number;
  kind?: string;
  sessionId?: string | null;
  createdAt?: string;
  endedAtMs?: number;
  geometry?: FrameGeometry;
  viewport?: { width: number; height: number };
  frames?: number;
  framesBytes?: number;
  maxBytes?: number;
  actions?: RawRecordingAction[];
  error?: string;
}

function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}

function cleanNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function framesBytesOf(
  recordingDir: string | undefined,
  frames: readonly RawFrame[],
): number | undefined {
  if (recordingDir === undefined) return undefined;
  let bytes = 0;
  for (const frame of frames) {
    try {
      bytes += statSync(join(recordingDir, 'frames', frame.file)).size;
    } catch {
      // writeDesktopProjection reports missing frames; omit stale metadata here.
      return undefined;
    }
  }
  return bytes;
}

function readRecordingMeta(
  recordingDir: string | undefined,
  warnings: string[],
): RawRecordingMeta | undefined {
  if (recordingDir === undefined) return undefined;
  const metaPath = join(recordingDir, 'recording.json');
  if (!existsSync(metaPath)) {
    warnings.push(
      'Recording metadata missing (recording.json); action times fall back to the journal.',
    );
    return undefined;
  }
  try {
    const raw = JSON.parse(readFileSync(metaPath, 'utf8')) as Record<string, unknown>;
    const rawActions = Array.isArray(raw.actions) ? raw.actions : [];
    const actions: RawRecordingAction[] = [];
    for (const item of rawActions) {
      if (item === null || typeof item !== 'object') continue;
      const record = item as Record<string, unknown>;
      const id = typeof record.id === 'string' ? record.id : undefined;
      const startedAtMs = cleanNumber(record.startedAtMs);
      if (id === undefined || startedAtMs === undefined) continue;
      const endedAtMs = cleanNumber(record.endedAtMs);
      actions.push({
        id,
        ...(typeof record.kind === 'string' ? { kind: record.kind } : {}),
        startedAtMs: Math.max(0, Math.round(startedAtMs)),
        ...(endedAtMs === undefined ? {} : { endedAtMs: Math.max(0, Math.round(endedAtMs)) }),
        ...(typeof record.result === 'string' ? { result: record.result } : {}),
      });
    }
    const geometryRaw = raw.geometry as FrameGeometry | undefined;
    const geometry =
      geometryRaw !== undefined &&
      typeof geometryRaw === 'object' &&
      geometryRaw.bounds !== undefined &&
      geometryRaw.frame !== undefined &&
      typeof geometryRaw.scale === 'number'
        ? geometryRaw
        : undefined;
    const viewport =
      raw.viewport !== null &&
      typeof raw.viewport === 'object' &&
      cleanNumber((raw.viewport as Record<string, unknown>).width) !== undefined &&
      cleanNumber((raw.viewport as Record<string, unknown>).height) !== undefined
        ? {
            width: Math.round((raw.viewport as { width: number }).width),
            height: Math.round((raw.viewport as { height: number }).height),
          }
        : undefined;
    return {
      ...(cleanNumber(raw.schemaVersion) === undefined
        ? {}
        : { schemaVersion: raw.schemaVersion as number }),
      ...(typeof raw.kind === 'string' ? { kind: raw.kind } : {}),
      ...(typeof raw.sessionId === 'string' || raw.sessionId === null
        ? { sessionId: raw.sessionId as string | null }
        : {}),
      ...(typeof raw.createdAt === 'string' ? { createdAt: raw.createdAt } : {}),
      ...(cleanNumber(raw.endedAtMs) === undefined ? {} : { endedAtMs: raw.endedAtMs as number }),
      ...(geometry === undefined ? {} : { geometry }),
      ...(viewport === undefined ? {} : { viewport }),
      ...(cleanNumber(raw.frames) === undefined ? {} : { frames: raw.frames as number }),
      ...(cleanNumber(raw.framesBytes) === undefined
        ? {}
        : { framesBytes: raw.framesBytes as number }),
      ...(cleanNumber(raw.maxBytes) === undefined ? {} : { maxBytes: raw.maxBytes as number }),
      ...(actions.length === 0 ? {} : { actions }),
      ...(typeof raw.error === 'string' ? { error: raw.error } : {}),
    };
  } catch (error) {
    warnings.push(
      `Recording metadata is unreadable (${error instanceof Error ? error.message : String(error)}); action times fall back to the journal.`,
    );
    return undefined;
  }
}

function readRawFrames(recordingDir: string | undefined, warnings: string[]): RawFrame[] {
  if (recordingDir === undefined) return [];
  const framesPath = join(recordingDir, 'frames.json');
  if (!existsSync(framesPath)) {
    warnings.push('Recording has no frames.json; frames are missing.');
    return [];
  }
  try {
    const parsed = JSON.parse(readFileSync(framesPath, 'utf8')) as unknown;
    if (!Array.isArray(parsed)) throw new Error('frames.json is not an array');
    const frames: RawFrame[] = [];
    for (const item of parsed) {
      if (item === null || typeof item !== 'object') continue;
      const record = item as Record<string, unknown>;
      const file = record.file;
      const tMs = cleanNumber(record.tMs);
      if (typeof file !== 'string' || !PLAIN_FILE.test(file) || tMs === undefined || tMs < 0) {
        continue;
      }
      const width = cleanNumber(record.width);
      const height = cleanNumber(record.height);
      const phase =
        record.phase === 'before' || record.phase === 'after' ? record.phase : undefined;
      frames.push({
        file,
        tMs: Math.round(tMs),
        ...(cleanNumber(record.presentedAtMs) === undefined
          ? {}
          : { presentedAtMs: Math.round(record.presentedAtMs as number) }),
        width: width === undefined ? 0 : Math.round(width),
        height: height === undefined ? 0 : Math.round(height),
        ...(typeof record.stepId === 'string' && record.stepId.length > 0
          ? { stepId: record.stepId }
          : {}),
        ...(phase === undefined ? {} : { phase }),
      });
    }
    return frames.sort((a, b) => a.tMs - b.tMs);
  } catch (error) {
    warnings.push(
      `Recording frames.json is unreadable (${error instanceof Error ? error.message : String(error)}); frames are missing.`,
    );
    return [];
  }
}

/**
 * Build a monotone time mapping that caps every gap between consecutive
 * breakpoints at `maxGapMs`, including the opening gap from zero. All frame
 * and action times are breakpoints, so querying a raw breakpoint returns its
 * compacted time and frames stay aligned with their actions.
 */
function buildCompactor(times: number[], maxGapMs: number): (rawMs: number) => number {
  const sorted = [
    ...new Set(times.filter((time) => Number.isFinite(time)).map((time) => Math.round(time))),
  ].sort((a, b) => a - b);
  if (sorted.length === 0) return (rawMs) => Math.max(0, Math.round(rawMs));
  const extraAt: number[] = [];
  let extra = 0;
  let previous = sorted[0]!;
  for (const time of sorted) {
    const gap = time - previous;
    if (gap > maxGapMs) extra += gap - maxGapMs;
    extraAt.push(extra);
    previous = time;
  }
  return (rawMs: number): number => {
    const raw = Math.round(rawMs);
    let low = 0;
    let high = sorted.length - 1;
    let found = -1;
    while (low <= high) {
      const middle = (low + high) >> 1;
      if (sorted[middle]! <= raw) {
        found = middle;
        low = middle + 1;
      } else {
        high = middle - 1;
      }
    }
    const extraForTime = found === -1 ? 0 : extraAt[found]!;
    // Before the first breakpoint, keep the raw offset; after the last, the
    // last cumulative extra still applies so the time stays monotone.
    return Math.max(0, raw - extraForTime);
  };
}

function focusFromBounds(
  bounds: { x: number; y: number; width: number; height: number } | undefined,
  geometry: FrameGeometry | undefined,
): DesktopFocus | undefined {
  if (bounds === undefined || geometry === undefined) return undefined;
  const { frameBounds, frame } = {
    frameBounds: geometry.bounds,
    frame: geometry.frame,
  };
  const x = (bounds.x - frameBounds.x) / frameBounds.width;
  const y = (bounds.y - frameBounds.y) / frameBounds.height;
  const width = bounds.width / frameBounds.width;
  const height = bounds.height / frameBounds.height;
  const left = clamp(x, 0, 1);
  const top = clamp(y, 0, 1);
  const right = clamp(x + width, 0, 1);
  const bottom = clamp(y + height, 0, 1);
  if (right - left < 0.01 || bottom - top < 0.01) return undefined;
  // Guard against degenerate geometry values.
  if (frame.width <= 0 || frame.height <= 0) return undefined;
  return {
    x: Number(left.toFixed(4)),
    y: Number(top.toFixed(4)),
    width: Number((right - left).toFixed(4)),
    height: Number((bottom - top).toFixed(4)),
  };
}

function isRedactedEntry(entry: AgentSession['entries'][number]): boolean {
  if (!('action' in entry)) return false;
  try {
    return JSON.stringify(entry.action).includes('[redacted');
  } catch {
    return false;
  }
}

function redactionReport(session: AgentSession, executed: ActionJournalEntry[]): RedactionReport {
  const ids = session.entries
    .filter((entry) => isRedactedEntry(entry))
    .flatMap((entry) => ('action' in entry ? [entry.action.id] : []));
  return {
    totalEntries: session.entries.length,
    executedEntries: executed.length,
    redactedEntries: ids.length,
    redactedActionIds: [...new Set(ids)],
  };
}

function defaultProjectName(session: AgentSession): string {
  const instruction = session.instruction.trim();
  if (instruction.length === 0) return 'Desktop demonstration';
  const shortened = instruction.length > 80 ? `${instruction.slice(0, 77)}...` : instruction;
  return shortened.slice(0, 120);
}

function buildProjection(
  sessionInput: unknown,
  options: ProjectDesktopSessionOptions,
): DesktopProjectionResult {
  const session = agentSessionSchema.parse(sessionInput);
  const warnings: string[] = [];
  const executed = session.entries.filter(
    (entry): entry is ActionJournalEntry => 'action' in entry && entry.result === 'executed',
  );
  if (executed.length === 0) {
    throw new Error(
      'Cannot project a desktop demonstration from a session with no executed actions.',
    );
  }
  const desktopActions = new Map<string, DesktopAction>();
  for (const entry of executed) {
    const parsed = desktopActionSchema.safeParse(entry.action);
    if (!parsed.success) {
      throw new Error('Cannot project a session with non-desktop actions into a desktop project.');
    }
    desktopActions.set(entry.action.id, parsed.data);
  }

  const meta = readRecordingMeta(options.recordingDir, warnings);
  if (meta?.sessionId !== undefined && meta.sessionId !== null && meta.sessionId !== session.id) {
    throw new Error('The recording belongs to a different session than the supplied session.');
  }
  if (meta?.error !== undefined) warnings.push(`Recording reported an error: ${meta.error}`);
  const executedIds = new Set(executed.map((entry) => entry.action.id));
  const allRawFrames = readRawFrames(options.recordingDir, warnings);
  const rawFrames = allRawFrames.filter(
    (frame) => frame.stepId === undefined || executedIds.has(frame.stepId),
  );
  const skippedFrames = allRawFrames.length - rawFrames.length;
  if (skippedFrames > 0) {
    warnings.push(`Skipped ${skippedFrames} frame(s) recorded for actions that did not execute.`);
  }
  const maxIdleGapMs = Math.max(0, options.maxIdleGapMs ?? DEFAULT_MAX_IDLE_GAP_MS);
  const defaultHoldMs = clamp(
    Math.round(options.defaultHoldMs ?? DEFAULT_HOLD_MS),
    MIN_HOLD_MS,
    MAX_HOLD_MS,
  );
  const cursorMoveMs = Math.max(0, Math.round(options.cursorMoveMs ?? DEFAULT_CURSOR_MOVE_MS));

  // First establish a raw timeline for every executed action: recorded action
  // times win, then journal timestamps, then a sequential fallback.
  const actionTimes = new Map(
    executed.map((entry) => [
      entry.action.id,
      meta?.actions?.find((a) => a.id === entry.action.id),
    ]),
  );
  const journalStarts = executed
    .map((entry) => (entry.startedAt === undefined ? NaN : Date.parse(entry.startedAt)))
    .filter((value) => Number.isFinite(value));
  const journalBase = journalStarts.length > 0 ? Math.min(...journalStarts) : 0;
  let fallbackRawEnd: number | undefined;
  const rawSteps = executed.map((entry) => {
    const recorded = actionTimes.get(entry.action.id);
    let rawStart: number;
    let rawEnd: number;
    if (recorded !== undefined) {
      rawStart = recorded.startedAtMs;
      rawEnd = recorded.endedAtMs ?? rawStart + defaultHoldMs;
    } else if (entry.startedAt !== undefined && Number.isFinite(Date.parse(entry.startedAt))) {
      rawStart = Math.max(0, Date.parse(entry.startedAt) - journalBase);
      rawEnd = rawStart + (entry.durationMs ?? defaultHoldMs);
    } else {
      rawStart = fallbackRawEnd === undefined ? 0 : fallbackRawEnd + cursorMoveMs;
      rawEnd = rawStart + (entry.durationMs ?? defaultHoldMs);
    }
    if (rawEnd < rawStart) rawEnd = rawStart;
    fallbackRawEnd = rawEnd;
    return { entry, rawStart, rawEnd };
  });

  const breakpoints = [
    0,
    ...rawFrames.map((frame) => frame.tMs),
    ...rawSteps.flatMap((step) => [step.rawStart, step.rawEnd]),
  ];
  const compact = buildCompactor(breakpoints, maxIdleGapMs);

  const viewportFromFrames = rawFrames.find((frame) => frame.width > 0 && frame.height > 0);
  const viewport =
    meta?.viewport !== undefined && meta.viewport.width > 0 && meta.viewport.height > 0
      ? meta.viewport
      : meta?.geometry !== undefined
        ? { width: meta.geometry.frame.width, height: meta.geometry.frame.height }
        : viewportFromFrames !== undefined
          ? { width: viewportFromFrames.width, height: viewportFromFrames.height }
          : { width: 1_280, height: 720 };
  const geometry =
    meta?.geometry !== undefined
      ? meta.geometry
      : {
          bounds: { x: 0, y: 0, width: viewport.width, height: viewport.height },
          frame: { ...viewport },
          scale: 1,
        };
  if (
    meta?.geometry === undefined &&
    (rawFrames.length > 0 || executed.some((entry) => entry.grounding !== undefined))
  ) {
    warnings.push(
      'No capture geometry was recorded; physical coordinates were treated as frame pixels.',
    );
  }

  const steps: DesktopProjectStep[] = [];
  const events: TimelineEvent[] = [];
  let cursor: { x: number; y: number } | undefined;
  let previousScene: string | undefined;
  let previousAtMs = -1;
  for (const { entry, rawStart, rawEnd } of rawSteps) {
    const desktop = desktopActions.get(entry.action.id)!;
    const atMs = Math.max(compact(rawStart), previousAtMs + 1);
    previousAtMs = atMs;
    const compactEnd = Math.max(atMs, compact(rawEnd));
    const recordedDuration = entry.durationMs ?? rawEnd - rawStart;
    const holdMs = clamp(
      Math.round(compactEnd - atMs || recordedDuration),
      MIN_HOLD_MS,
      MAX_HOLD_MS,
    );
    const scene = entry.app ?? previousScene ?? 'Desktop';
    previousScene = scene;
    const focus = focusFromBounds(entry.grounding?.bounds, geometry);
    const stepBase: DesktopProjectStep = {
      id: entry.action.id,
      action: 'desktop',
      desktop,
      atMs,
      holdMs,
      scene,
      ...(focus === undefined ? {} : { focus }),
      ...(entry.app === undefined ? {} : { app: entry.app }),
      description: '',
    };
    stepBase.description = describeDesktopStep(stepBase).slice(0, 200);
    steps.push(stepBase);
    const stepEvents = desktopActionTimelineEvents({
      action: desktop,
      atMs,
      durationMs: holdMs,
      geometry,
      cursor,
    });
    events.push(...stepEvents);
    for (const event of stepEvents) {
      if ('x' in event) cursor = { x: event.x, y: event.y };
    }
  }

  const frames: CapturedFrame[] = rawFrames.map((frame) => {
    const tMs = compact(frame.tMs);
    return {
      file: frame.file,
      tMs,
      ...(frame.presentedAtMs === undefined ? {} : { presentedAtMs: compact(frame.presentedAtMs) }),
      width: frame.width > 0 ? frame.width : viewport.width,
      height: frame.height > 0 ? frame.height : viewport.height,
      ...(frame.stepId === undefined ? {} : { stepId: frame.stepId }),
      ...(frame.phase === undefined ? {} : { phase: frame.phase }),
    };
  });
  const lastEvent = events.reduce((max, event) => Math.max(max, event.tMs), 0);
  const lastStepEnd = steps.reduce((max, step) => Math.max(max, step.atMs + (step.holdMs ?? 0)), 0);
  const endedAtMs = Math.min(
    60 * 60 * 1_000,
    Math.max(lastEvent, lastStepEnd, frames.length > 0 ? frames[frames.length - 1]!.tMs : 0) +
      TIMELINE_TAIL_MS,
  );
  const timeline: Timeline = { viewport, endedAtMs, events };

  const projectedFramesBytes = framesBytesOf(options.recordingDir, rawFrames) ?? meta?.framesBytes;
  const recording: NonNullable<DesktopProject['source']>['recording'] = {
    frames: frames.length,
    ...(projectedFramesBytes === undefined ? {} : { framesBytes: projectedFramesBytes }),
    durationMs: endedAtMs,
    ...(meta?.geometry === undefined ? {} : { geometry: meta.geometry }),
  };
  const presentation: Presentation = {
    ...DEFAULT_PRESENTATION,
    ...options.presentation,
  };
  const firstApp = executed.find((entry) => entry.app !== undefined)?.app;
  const project = desktopProjectSchema.parse({
    schemaVersion: 2,
    kind: 'desktop',
    name: (options.name?.trim() || defaultProjectName(session)).slice(0, 120),
    target: {
      platform: session.platform,
      ...(firstApp === undefined ? {} : { app: firstApp }),
      viewport,
    },
    presentation,
    steps,
    source: {
      sessionId: session.id,
      createdAt: session.createdAt,
      instruction: session.instruction,
      model: session.model,
      ...(session.outcome === undefined ? {} : { outcome: session.outcome }),
      recording,
      redaction: redactionReport(session, executed),
    },
  });

  return {
    project,
    timeline,
    frames,
    geometry: meta?.geometry,
    ...(meta === undefined ? {} : { sourceRecording: meta }),
    warnings,
  };
}

/**
 * Project a validated agent session onto a v2 desktop project. Pure over its
 * inputs: it reads recording metadata and frames.json when supplied, but writes
 * nothing. Desktop actions are represented for playback only.
 */
export function projectSessionToDesktopProject(
  sessionInput: unknown,
  options: ProjectDesktopSessionOptions = {},
): DesktopProjectionResult {
  return buildProjection(sessionInput, options);
}

export interface WriteDesktopProjectionOptions extends ProjectDesktopSessionOptions {
  /** Runs directory that receives the new projected run directory. */
  outputDir: string;
  /** Optional path that receives a copy of the v2 project JSON. */
  projectOut?: string | undefined;
}

export interface WrittenDesktopProjection {
  runDir: string;
  projectPath: string;
  project: DesktopProject;
  session: AgentSession;
  timeline: Timeline;
  frames: CapturedFrame[];
  warnings: string[];
}

function timestampId(date: Date): string {
  return date.toISOString().replace(/[:.]/g, '-');
}

function slugify(value: string): string {
  return (
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'desktop-demo'
  );
}

function createUniqueRunDir(outputDir: string, baseId: string): string {
  mkdirSync(outputDir, { recursive: true });
  for (let attempt = 1; attempt <= 100; attempt += 1) {
    const directory = join(outputDir, attempt === 1 ? baseId : `${baseId}-${attempt}`);
    try {
      mkdirSync(directory);
      return directory;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
  throw new Error(`Could not create a unique run directory for "${baseId}".`);
}

/**
 * Write a projected desktop session as a run directory that the existing
 * replay/export pipeline can render and re-export from stored frames without
 * executing any desktop action.
 */
export function writeDesktopProjection(
  sessionInput: unknown,
  recordingDir: string | undefined,
  options: WriteDesktopProjectionOptions,
): WrittenDesktopProjection {
  const session = agentSessionSchema.parse(sessionInput);
  const projection = buildProjection(session, { ...options, recordingDir });
  if (projection.frames.length === 0) {
    throw new Error(
      'Cannot project a desktop session without recorded frames. Record the session with `journey agent --record <dir>` or pass a recording with frames.',
    );
  }
  const recordingDirResolved = recordingDir === undefined ? undefined : resolve(recordingDir);
  if (recordingDirResolved === undefined) {
    throw new Error('A recording directory is required to store frames for the projected run.');
  }
  for (const frame of projection.frames) {
    const source = join(recordingDirResolved, 'frames', frame.file);
    if (!existsSync(source)) {
      throw new Error(
        `Recording frame "${frame.file}" is missing from ${recordingDirResolved}/frames.`,
      );
    }
  }

  const createdAt = new Date().toISOString();
  const baseId = `${timestampId(new Date())}-desktop-${slugify(projection.project.name)}`;
  const runDir = createUniqueRunDir(options.outputDir, baseId);
  try {
    const framesDir = join(runDir, 'frames');
    mkdirSync(framesDir, { recursive: true });
    let framesBytes = 0;
    for (const frame of projection.frames) {
      const source = join(recordingDirResolved, 'frames', frame.file);
      const target = join(framesDir, frame.file);
      copyFileSync(source, target);
      framesBytes += statSync(target).size;
    }
    const project = projection.project;
    const projectPath = join(runDir, 'demo.journey.json');
    writeFileSync(projectPath, `${JSON.stringify(project, null, 2)}\n`);
    writeFileSync(join(runDir, 'frames.json'), `${JSON.stringify(projection.frames, null, 2)}\n`);
    writeFileSync(
      join(runDir, 'timeline.json'),
      `${JSON.stringify(projection.timeline, null, 2)}\n`,
    );
    writeFileSync(join(runDir, 'session.json'), `${JSON.stringify(session, null, 2)}\n`);
    const sourceMeta = projection.sourceRecording;
    const executedIds = new Set(project.steps.map((step) => step.id));
    let rawMeta: Record<string, unknown> | undefined;
    try {
      const parsed = JSON.parse(
        readFileSync(join(recordingDirResolved, 'recording.json'), 'utf8'),
      ) as unknown;
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
        rawMeta = parsed as Record<string, unknown>;
      }
    } catch {
      // buildProjection already warned about missing or unreadable metadata.
    }
    const rawActions = Array.isArray(rawMeta?.actions) ? rawMeta.actions : [];
    const actions = rawActions.filter((candidate) => {
      if (candidate === null || typeof candidate !== 'object') return false;
      const id = (candidate as { id?: unknown }).id;
      return typeof id === 'string' && executedIds.has(id);
    });
    const recordingMeta: Record<string, unknown> = {
      schemaVersion: sourceMeta?.schemaVersion ?? 1,
      kind: sourceMeta?.kind ?? 'agent.recording',
      sessionId: sourceMeta?.sessionId ?? session.id,
      createdAt: sourceMeta?.createdAt ?? session.createdAt,
      ...(rawMeta ?? {}),
    };
    recordingMeta.sessionId = sourceMeta?.sessionId ?? session.id;
    recordingMeta.endedAtMs = projection.timeline.endedAtMs;
    recordingMeta.geometry = sourceMeta?.geometry ?? null;
    recordingMeta.viewport = projection.timeline.viewport;
    recordingMeta.frames = projection.frames.length;
    recordingMeta.framesBytes = framesBytes;
    recordingMeta.actions = actions;
    writeFileSync(join(runDir, 'recording.json'), `${JSON.stringify(recordingMeta, null, 2)}\n`);
    const manifest: RunManifest = {
      schemaVersion: 1,
      id: basename(runDir),
      createdAt,
      status: 'captured',
      project: 'demo.journey.json',
      video: null,
      durationMs: null,
      captureDurationMs: projection.timeline.endedAtMs,
      frames: projection.frames.length,
      framesBytes,
      viewport: projection.timeline.viewport,
      source: 'desktop',
      sessionId: session.id,
      desktop: {
        platform: session.platform,
        ...(project.target.app === undefined ? {} : { app: project.target.app }),
        redaction: project.source?.redaction ?? {
          totalEntries: 0,
          executedEntries: 0,
          redactedEntries: 0,
          redactedActionIds: [],
        },
        ...(project.source?.recording.geometry === undefined
          ? {}
          : { geometry: project.source.recording.geometry }),
      },
    };
    writeFileSync(join(runDir, 'run.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    if (options.projectOut !== undefined) {
      const target = resolve(options.projectOut);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, `${JSON.stringify(project, null, 2)}\n`);
    }
    return {
      runDir,
      projectPath,
      project,
      session,
      timeline: projection.timeline,
      frames: projection.frames,
      warnings: projection.warnings,
    };
  } catch (error) {
    rmSync(runDir, { recursive: true, force: true });
    throw error;
  }
}

/** Small helper used by evidence scripts to produce a temporary recording directory. */
export function temporaryRecordingDir(prefix = 'journey-recording-'): string {
  return mkdtempSync(join(tmpdir(), prefix));
}
