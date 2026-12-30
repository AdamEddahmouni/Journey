/**
 * Semantic alignment - map project steps to settled frames before comparing.
 *
 * A run's frames are damage-driven and its timeline is event based; comparing
 * frames by raw timestamp would attribute a cursor move from the next step to
 * the previous one. Alignment instead walks the project's steps in order,
 * matches each step to its timeline event, and picks the last frame before the
 * next step starts (or the end of the run) as that step's settled state.
 *
 * Frames that carry `stepId`/`phase` (projected desktop recordings) are
 * preferred: the captured `after` frame is the exact settled state.
 */

import type { CapturedFrame } from '../capture/index.js';
import { canonicalJson } from '../replay/cache.js';
import {
  applicationFrames,
  framePresentationMs,
  orderFramesForComposition,
  sourceFrameAt,
} from '../capture/frames.js';
import { sha256Hex } from './manifest.js';
import type {
  AlignedStep,
  AlignmentResult,
  BaselineStep,
  DriftProjectStep,
  DriftStepOutcome,
  DriftTimelineInput,
} from './types.js';

export interface AlignRunInput {
  steps: readonly DriftProjectStep[];
  timeline: DriftTimelineInput;
  frames: readonly CapturedFrame[];
  outcomes?: readonly DriftStepOutcome[] | undefined;
}

export interface StepIdentity {
  semanticKey: string;
  semanticIdentity: string;
  targetIdentity: string | null;
}

/**
 * Semantic identity of a project step: action plus behavior fields, excluding
 * the step id, motion, scene labels and other presentation-only metadata.
 * A renamed step keeps its identity; a changed target gets a new identity.
 */
export function stepIdentity(step: DriftProjectStep): StepIdentity {
  const record = step as Record<string, unknown>;
  const semantic: Record<string, unknown> = { action: step.action };
  for (const key of ['url', 'text', 'value', 'durationMs', 'state', 'desktop']) {
    if (record[key] !== undefined) semantic[key] = record[key];
  }
  if (record['target'] !== undefined) semantic['target'] = record['target'];
  const semanticKey = canonicalJson(semantic);
  const targetIdentity =
    record['target'] !== undefined ? sha256Hex(canonicalJson(record['target'])) : null;
  return {
    semanticKey,
    semanticIdentity: sha256Hex(semanticKey),
    targetIdentity,
  };
}

export interface BaselineStepMatch {
  baselineStep: BaselineStep;
  candidateStep: AlignedStep | null;
  renamed: boolean;
  targetChanged: boolean;
}

export interface BaselineAlignmentResult {
  matches: BaselineStepMatch[];
  addedSteps: AlignedStep[];
}

/**
 * Match baseline steps to candidate steps by identity, then by semantic
 * identity (renamed ids), then by action/order (changed target or action).
 * The final pass intentionally keeps a changed-target step aligned so its
 * target difference is explained instead of reported as missing plus added.
 */
export function alignBaselineSteps(
  baselineSteps: readonly BaselineStep[],
  candidateSteps: readonly AlignedStep[],
): BaselineAlignmentResult {
  const used = new Set<string>();
  const matched = new Map<string, { candidate: AlignedStep; via: 'id' | 'semantic' | 'order' }>();
  const candidatesById = new Map(candidateSteps.map((step) => [step.stepId, step]));

  const claim = (
    baselineStepId: string,
    candidate: AlignedStep,
    via: 'id' | 'semantic' | 'order',
  ): void => {
    matched.set(baselineStepId, { candidate, via });
    used.add(candidate.stepId);
  };

  for (const baselineStep of baselineSteps) {
    const sameId = candidatesById.get(baselineStep.stepId);
    if (sameId && !used.has(sameId.stepId)) claim(baselineStep.stepId, sameId, 'id');
  }
  for (const baselineStep of baselineSteps) {
    if (matched.has(baselineStep.stepId)) continue;
    const candidate = candidateSteps.find(
      (entry) =>
        !used.has(entry.stepId) &&
        entry.action === baselineStep.action &&
        entry.semanticIdentity === baselineStep.semanticIdentity,
    );
    if (candidate) claim(baselineStep.stepId, candidate, 'semantic');
  }
  for (const baselineStep of baselineSteps) {
    if (matched.has(baselineStep.stepId)) continue;
    const sameIndex = candidateSteps[baselineStep.index];
    const byIndex =
      sameIndex && !used.has(sameIndex.stepId) && sameIndex.action === baselineStep.action
        ? sameIndex
        : undefined;
    const candidate =
      byIndex ??
      candidateSteps.find(
        (entry) => !used.has(entry.stepId) && entry.action === baselineStep.action,
      );
    if (candidate) claim(baselineStep.stepId, candidate, 'order');
  }

  const matches: BaselineStepMatch[] = baselineSteps.map((baselineStep) => {
    const entry = matched.get(baselineStep.stepId);
    const candidateStep = entry?.candidate ?? null;
    return {
      baselineStep,
      candidateStep,
      renamed: candidateStep !== null && candidateStep.stepId !== baselineStep.stepId,
      targetChanged:
        candidateStep !== null &&
        (candidateStep.action !== baselineStep.action ||
          candidateStep.semanticIdentity !== baselineStep.semanticIdentity ||
          candidateStep.targetIdentity !== baselineStep.targetIdentity),
    };
  });
  const addedSteps = candidateSteps.filter((step) => !used.has(step.stepId));
  return { matches, addedSteps };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function targetLabel(target: unknown): string | null {
  if (!isRecord(target)) return null;
  const strategy = target['strategy'];
  if (strategy === 'role' && typeof target['role'] === 'string') {
    return `${target['role']} "${String(target['name'] ?? '')}"`;
  }
  if (strategy === 'label' || strategy === 'heading') {
    return `${strategy} "${String(target['name'] ?? '')}"`;
  }
  if (strategy === 'testId') return `test id "${String(target['value'] ?? '')}"`;
  if (strategy === 'text') return `text "${String(target['text'] ?? '')}"`;
  if (strategy === 'css') return `css "${String(target['selector'] ?? '')}"`;
  return null;
}

/** One human-readable line describing what a step does. */
export function describeStep(step: DriftProjectStep): string {
  if (step.action === 'navigate' && typeof step['url'] === 'string') {
    return `navigate ${step['url']}`;
  }
  if (step.action === 'wait' && typeof step['durationMs'] === 'number') {
    return `wait ${step['durationMs']} ms`;
  }
  if (step.action === 'desktop' && isRecord(step['desktop'])) {
    const kind = step['desktop']['kind'];
    return typeof kind === 'string' ? `desktop ${kind}` : 'desktop action';
  }
  const target = targetLabel(step['target']);
  return target === null ? step.action : `${step.action} ${target}`;
}

/** Timeline event type a step records, or null when it records none. */
function eventTypeForStep(action: string): string | null {
  switch (action) {
    case 'navigate':
    case 'scroll':
    case 'wait':
    case 'click':
    case 'hover':
    case 'type':
    case 'select':
    case 'focus':
      return action;
    default:
      return null;
  }
}

function latestFrame(frames: readonly CapturedFrame[]): CapturedFrame | null {
  let chosen: CapturedFrame | null = null;
  let chosenTime = Number.NEGATIVE_INFINITY;
  for (const frame of frames) {
    const time = framePresentationMs(frame);
    if (!Number.isFinite(time)) continue;
    if (chosen === null || time >= chosenTime) {
      chosen = frame;
      chosenTime = time;
    }
  }
  return chosen;
}

/**
 * Pick the settled frame for a step. Tagged frames win; otherwise the newest
 * frame at or before the step's settled time, never a frame from the future.
 */
function pickFrame(
  stepId: string,
  taggedByStep: ReadonlyMap<string, CapturedFrame[]>,
  ordered: readonly CapturedFrame[],
  settledAtMs: number | null,
): { frame: CapturedFrame | null; source: 'tagged' | 'timeline' | 'none' } {
  const tagged = taggedByStep.get(stepId);
  if (tagged && tagged.length > 0) {
    const after = tagged.filter((frame) => frame.phase === 'after');
    const chosen = latestFrame(after.length > 0 ? after : tagged);
    if (chosen !== null) return { frame: chosen, source: 'tagged' };
  }
  if (settledAtMs !== null) {
    const frame = sourceFrameAt(ordered, settledAtMs);
    if (frame !== undefined) return { frame, source: 'timeline' };
  }
  return { frame: null, source: 'none' };
}

/**
 * Align a run's steps to settled frames. The function is pure and
 * deterministic: the same project, timeline, frames and outcomes always give
 * the same alignment.
 */
export function alignRun(input: AlignRunInput): AlignmentResult {
  const { steps, timeline, frames } = input;
  const outcomesById = new Map<string, DriftStepOutcome>();
  for (const outcome of input.outcomes ?? []) {
    // The first outcome for a step wins; duplicates are a caller defect and
    // must not silently flip the result.
    if (!outcomesById.has(outcome.stepId)) outcomesById.set(outcome.stepId, outcome);
  }
  const stepIds = new Set(steps.map((step) => step.id));

  const ordered = orderFramesForComposition(applicationFrames(frames, timeline));
  const taggedByStep = new Map<string, CapturedFrame[]>();
  for (const frame of frames) {
    if (typeof frame.stepId !== 'string' || frame.stepId === '') continue;
    const list = taggedByStep.get(frame.stepId);
    if (list) list.push(frame);
    else taggedByStep.set(frame.stepId, [frame]);
  }

  // Match each step to its own event in timeline order. Events that do not
  // match (a click-induced navigation, for example) are skipped, not treated
  // as the next step's event.
  const events = timeline.events;
  let cursor = 0;
  const matchedTimes: Array<number | null> = [];
  for (const step of steps) {
    const expected = eventTypeForStep(step.action);
    let matched: number | null = null;
    if (expected !== null) {
      for (let index = cursor; index < events.length; index += 1) {
        const event = events[index];
        if (event !== undefined && event.type === expected && Number.isFinite(event.tMs)) {
          matched = Math.max(0, Math.round(event.tMs));
          cursor = index + 1;
          break;
        }
      }
    }
    matchedTimes.push(matched);
  }

  const endedAtMs = Number.isFinite(timeline.endedAtMs)
    ? Math.max(0, Math.round(timeline.endedAtMs))
    : 0;
  const aligned: AlignedStep[] = [];
  let previousStart: number | null = null;

  for (let index = 0; index < steps.length; index += 1) {
    const step = steps[index]!;
    const ownStart = matchedTimes[index] ?? null;
    // The step is settled just before the next step's event starts. A step
    // without its own event (assert, suppressed scroll) shares the settled
    // state of the preceding step.
    let nextEventStart: number | null = null;
    for (let later = index + 1; later < matchedTimes.length; later += 1) {
      const candidate = matchedTimes[later];
      if (
        candidate !== undefined &&
        candidate !== null &&
        (ownStart === null || candidate > ownStart)
      ) {
        nextEventStart = candidate;
        break;
      }
    }
    let settledAtMs: number;
    if (nextEventStart !== null) {
      settledAtMs = Math.max(0, nextEventStart - 1);
    } else {
      settledAtMs = Math.max(ownStart ?? 0, endedAtMs);
    }
    // Never settle before the step's own event.
    if (ownStart !== null && settledAtMs < ownStart) settledAtMs = ownStart;

    const startMs = ownStart ?? previousStart;
    if (ownStart !== null) previousStart = ownStart;

    const picked = pickFrame(step.id, taggedByStep, ordered, settledAtMs);
    const identity = stepIdentity(step);
    aligned.push({
      stepId: step.id,
      index,
      action: step.action,
      label: describeStep(step),
      semanticKey: identity.semanticKey,
      semanticIdentity: identity.semanticIdentity,
      targetIdentity: identity.targetIdentity,
      startMs,
      settledAtMs,
      frame: picked.frame,
      frameSource: picked.source,
      outcome: outcomesById.get(step.id) ?? null,
    });
  }

  return {
    steps: aligned,
    frameMissingStepIds: aligned.filter((step) => step.frame === null).map((step) => step.stepId),
    orphanOutcomeStepIds: [...outcomesById.keys()].filter((stepId) => !stepIds.has(stepId)),
  };
}
