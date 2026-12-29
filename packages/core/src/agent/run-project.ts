/**
 * Persist an edited desktop project back into its projected run.
 *
 * A projected run is the unit Studio re-exports: it holds frames, a timeline
 * and the v2 project. Saving edits only to a separate Studio project would
 * leave Export rendering the stale project. This helper validates the edit,
 * re-schedules the steps in their edited order, rebuilds the timeline events
 * and re-times the stored frames so the existing export pipeline renders the
 * saved project without touching the desktop.
 */
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  desktopProjectSchema,
  estimateDesktopStepDurationMs,
  type DesktopProject,
  type DesktopProjectStep,
} from '@journey/protocol';
import type { CapturedFrame } from '../capture/index.js';
import type { FrameGeometry } from '../desktop/surface.js';
import { desktopActionTimelineEvents } from '../desktop/timeline-map.js';
import { elapsedMs } from '../timings.js';
import type { Timeline, TimelineEvent } from '../timeline.js';

const TIMELINE_TAIL_MS = 300;
const MAX_TIMELINE_MS = 60 * 60 * 1_000;
const MAX_HOLD_MS = 30_000;
const PLAIN_FILE = /^(?!.*\.\.)[A-Za-z0-9][A-Za-z0-9._-]*$/;

export interface UpdatedDesktopRun {
  project: DesktopProject;
  timeline: Timeline;
  frames: CapturedFrame[];
  projectPath: string;
  /**
   * Local wall-clock time to validate and rebuild the project, timeline and
   * frames before artifacts are written, in whole milliseconds.
   */
  rebuildMs: number;
}

function holdMsOf(step: DesktopProjectStep): number {
  const value = step.holdMs ?? estimateDesktopStepDurationMs(step);
  return Math.min(MAX_HOLD_MS, Math.max(0, Math.round(value)));
}

function readRunFrames(
  path: string,
  viewport: DesktopProject['target']['viewport'],
): CapturedFrame[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    throw new Error('The run frames.json is unreadable.');
  }
  if (!Array.isArray(parsed)) throw new Error('The run frames.json is not a list.');
  const frames: CapturedFrame[] = [];
  for (const item of parsed) {
    if (item === null || typeof item !== 'object') {
      throw new Error('The run frames.json has an invalid entry.');
    }
    const record = item as Record<string, unknown>;
    const file = record.file;
    const tMs = record.tMs;
    if (
      typeof file !== 'string' ||
      !PLAIN_FILE.test(file) ||
      typeof tMs !== 'number' ||
      !Number.isFinite(tMs) ||
      tMs < 0
    ) {
      throw new Error('The run frames.json has an invalid frame.');
    }
    const phase = record.phase === 'before' || record.phase === 'after' ? record.phase : undefined;
    frames.push({
      file,
      tMs: Math.round(tMs),
      width:
        typeof record.width === 'number' && record.width > 0
          ? Math.round(record.width)
          : viewport.width,
      height:
        typeof record.height === 'number' && record.height > 0
          ? Math.round(record.height)
          : viewport.height,
      ...(typeof record.stepId === 'string' && record.stepId.length > 0
        ? { stepId: record.stepId }
        : {}),
      ...(phase === undefined ? {} : { phase }),
    });
  }
  return frames;
}

/**
 * Match each stored frame to the old step it was captured around. Newer
 * projected runs carry stepId/phase; older runs fall back to the step's
 * recorded window and frame order.
 */
function assignFrames(
  frames: CapturedFrame[],
  oldSteps: DesktopProjectStep[],
): Map<string, { stepId: string; phase: 'before' | 'after' }> {
  const assigned = new Map<string, { stepId: string; phase: 'before' | 'after' }>();
  const unresolved: CapturedFrame[] = [];
  for (const frame of frames) {
    if (frame.stepId !== undefined && frame.phase !== undefined) {
      assigned.set(frame.file, { stepId: frame.stepId, phase: frame.phase });
    } else {
      unresolved.push(frame);
    }
  }
  if (unresolved.length === 0) return assigned;
  unresolved.sort((a, b) => a.tMs - b.tMs);
  let index = 0;
  for (const step of oldSteps) {
    const hold = holdMsOf(step);
    const start = step.atMs;
    const end = start + hold;
    const matches: CapturedFrame[] = [];
    while (index < unresolved.length) {
      const frame = unresolved[index]!;
      if (frame.tMs > end) break;
      index += 1;
      if (frame.tMs < start) continue;
      matches.push(frame);
      if (matches.length === 2) break;
    }
    if (matches.length === 0) continue;
    if (matches.length === 1) {
      const frame = matches[0]!;
      const phase = frame.tMs - start <= end - frame.tMs ? 'before' : 'after';
      assigned.set(frame.file, { stepId: step.id, phase });
    } else {
      assigned.set(matches[0]!.file, { stepId: step.id, phase: 'before' });
      assigned.set(matches[1]!.file, { stepId: step.id, phase: 'after' });
    }
  }
  return assigned;
}

function readJsonFile(path: string, label: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    throw new Error(`The run ${label} is unreadable.`);
  }
}

function atomicWriteAll(files: Array<{ path: string; content: string }>): void {
  // Stage every file first so a write failure leaves the run untouched.
  const staged = files.map(({ path, content }) => {
    const temporary = `${path}.${process.pid}.tmp`;
    writeFileSync(temporary, content);
    return { path, temporary };
  });
  try {
    for (const { path, temporary } of staged) renameSync(temporary, path);
  } catch (error) {
    for (const { temporary } of staged) {
      try {
        rmSync(temporary, { force: true });
      } catch {
        // The original error is the useful one.
      }
    }
    throw error;
  }
}

/**
 * Validate an edited desktop project, write it into the projected desktop run
 * and rebuild the run's timeline and frame timing from the edited steps.
 * Frame image files are never changed; frames of removed steps stay on disk
 * but leave the render list. Throws before any write when the run is not a
 * projected desktop run, the project does not match its session or existing
 * steps, or no stored frames remain for export.
 */
export function applyDesktopProjectToRun(
  runDirInput: string,
  projectInput: unknown,
): UpdatedDesktopRun {
  const rebuildStartedAt = performance.now();
  const runDir = resolve(runDirInput);
  const manifestPath = join(runDir, 'run.json');
  const projectPath = join(runDir, 'demo.journey.json');
  const timelinePath = join(runDir, 'timeline.json');
  const framesPath = join(runDir, 'frames.json');
  for (const [label, path] of [
    ['run.json', manifestPath],
    ['demo.journey.json', projectPath],
    ['timeline.json', timelinePath],
    ['frames.json', framesPath],
  ] as const) {
    if (!existsSync(path)) throw new Error(`The run is missing ${label}.`);
  }
  const manifest = readJsonFile(manifestPath, 'manifest');
  if (
    manifest === null ||
    typeof manifest !== 'object' ||
    (manifest as { source?: unknown }).source !== 'desktop' ||
    (manifest as { project?: unknown }).project !== 'demo.journey.json'
  ) {
    throw new Error('Only projected desktop runs accept edited desktop projects.');
  }
  const project = desktopProjectSchema.parse(projectInput);
  const oldProject = desktopProjectSchema.parse(readJsonFile(projectPath, 'project'));
  const oldSession = oldProject.source?.sessionId;
  const newSession = project.source?.sessionId;
  if (oldSession === undefined || newSession === undefined) {
    throw new Error('The project is missing the session identity of this run.');
  }
  if (oldSession !== newSession) {
    throw new Error('The project belongs to a different session than this run.');
  }
  const runSession = (manifest as { sessionId?: unknown }).sessionId;
  if (typeof runSession === 'string' && runSession !== oldSession) {
    throw new Error('The run manifest belongs to a different session.');
  }
  const oldStepIds = new Set(oldProject.steps.map((step) => step.id));
  const newStepIds = new Set<string>();
  for (const step of project.steps) {
    if (newStepIds.has(step.id)) {
      throw new Error(`The project has duplicate step id "${step.id}".`);
    }
    newStepIds.add(step.id);
    if (!oldStepIds.has(step.id)) {
      throw new Error('A saved run edit can only edit, reorder or remove existing run steps.');
    }
  }

  // Keep the recorded intro offset and the per-position gaps between steps, so
  // an unchanged save reproduces the stored timing. Editing a hold, order or
  // step count re-schedules every later step from the edited steps.
  const gaps: number[] = [];
  for (let index = 0; index < oldProject.steps.length; index += 1) {
    if (index === 0) {
      gaps.push(Math.max(0, oldProject.steps[0]!.atMs));
      continue;
    }
    const previous = oldProject.steps[index - 1]!;
    gaps.push(Math.max(0, oldProject.steps[index]!.atMs - (previous.atMs + holdMsOf(previous))));
  }
  let cursor = 0;
  const scheduled = project.steps.map((step, index) => {
    cursor += gaps[index] ?? 0;
    const holdMs = holdMsOf(step);
    const atMs = Math.min(MAX_TIMELINE_MS, Math.round(cursor));
    cursor = atMs + holdMs;
    return { ...step, atMs, holdMs };
  });
  const updatedProject = desktopProjectSchema.parse({ ...project, steps: scheduled });

  const geometry: FrameGeometry = updatedProject.source?.recording.geometry ?? {
    bounds: {
      x: 0,
      y: 0,
      width: updatedProject.target.viewport.width,
      height: updatedProject.target.viewport.height,
    },
    frame: { ...updatedProject.target.viewport },
    scale: 1,
  };
  const events: TimelineEvent[] = [];
  let pointer: { x: number; y: number } | undefined;
  for (const step of updatedProject.steps) {
    const stepEvents = desktopActionTimelineEvents({
      action: step.desktop,
      atMs: step.atMs,
      durationMs: holdMsOf(step),
      geometry,
      cursor: pointer,
    });
    events.push(...stepEvents);
    for (const event of stepEvents) {
      if ('x' in event && typeof event.x === 'number' && typeof event.y === 'number') {
        pointer = { x: event.x, y: event.y };
      }
    }
  }

  const framesIn = readRunFrames(framesPath, updatedProject.target.viewport);
  for (const frame of framesIn) {
    if (frame.stepId !== undefined && !oldStepIds.has(frame.stepId)) {
      throw new Error(`A stored frame references unknown step "${frame.stepId}".`);
    }
  }
  const assignments = assignFrames(framesIn, oldProject.steps);
  const stepById = new Map(updatedProject.steps.map((step) => [step.id, step]));
  const timedFrames: Array<{ tMs: number; order: number; frame: CapturedFrame }> = [];
  for (const [order, frame] of framesIn.entries()) {
    const assignment = assignments.get(frame.file);
    if (assignment === undefined) continue;
    const step = stepById.get(assignment.stepId);
    if (step === undefined) continue;
    const tMs = Math.min(
      MAX_TIMELINE_MS,
      assignment.phase === 'before' ? step.atMs : step.atMs + holdMsOf(step),
    );
    timedFrames.push({
      tMs,
      order,
      frame: {
        file: frame.file,
        tMs,
        width: frame.width,
        height: frame.height,
        stepId: assignment.stepId,
        phase: assignment.phase,
      },
    });
  }
  timedFrames.sort((a, b) => a.tMs - b.tMs || a.order - b.order);
  const frames = timedFrames.map((entry) => entry.frame);
  if (frames.length === 0) {
    throw new Error('The saved project has no stored frames to export.');
  }

  const lastEvent = events.reduce((max, event) => Math.max(max, event.tMs), 0);
  const lastStepEnd = updatedProject.steps.reduce(
    (max, step) => Math.max(max, step.atMs + holdMsOf(step)),
    0,
  );
  const lastFrame = frames.reduce((max, frame) => Math.max(max, frame.tMs), 0);
  const endedAtMs = Math.min(
    MAX_TIMELINE_MS,
    Math.max(lastEvent, lastStepEnd, lastFrame) + TIMELINE_TAIL_MS,
  );
  const timeline: Timeline = { viewport: { ...updatedProject.target.viewport }, endedAtMs, events };
  const rebuildMs = elapsedMs(rebuildStartedAt);
  const previousTimings = (manifest as { timings?: Record<string, unknown> }).timings;
  const updatedManifest = {
    ...(manifest as Record<string, unknown>),
    timings: { ...(previousTimings ?? {}), rebuildMs },
  };

  atomicWriteAll([
    { path: projectPath, content: `${JSON.stringify(updatedProject, null, 2)}\n` },
    { path: timelinePath, content: `${JSON.stringify(timeline, null, 2)}\n` },
    { path: framesPath, content: `${JSON.stringify(frames, null, 2)}\n` },
    { path: manifestPath, content: `${JSON.stringify(updatedManifest, null, 2)}\n` },
  ]);
  return { project: updatedProject, timeline, frames, projectPath, rebuildMs };
}
