import { MAX_MOTION_DURATION_MS } from './schema.js';
import type { ElementTarget, JourneyStep, MotionKeyframe } from './schema.js';

/**
 * Default hold after an interaction at normal pace, in milliseconds. The Actor
 * adds it after each non-wait action (scaled by pace), and the duration
 * estimate counts it, so a plan's cost and a recording's cost agree.
 */
export function interactionHoldMs(action: JourneyStep['action'], baseHoldMs = 750): number {
  const factor =
    action === 'click'
      ? 1.15
      : action === 'select'
        ? 1.1
        : action === 'type'
          ? 0.6
          : action === 'hover'
            ? 0.5
            : action === 'focus'
              ? 0.6
              : action === 'scroll'
                ? 0.45
                : action === 'navigate'
                  ? 0.8
                  : action === 'assert'
                    ? 0.3
                    : 1;
  return Math.round(baseHoldMs * factor);
}

/**
 * Words a viewer has to read on a step: the demonstrated control's own text
 * plus typed or asserted text. Used for reading-time pacing, not for ranking.
 */
export function readingWordCount(step: JourneyStep): number {
  if (step.action === 'navigate' || step.action === 'wait') return 0;
  const target = 'target' in step ? step.target : undefined;
  const label = target === undefined ? '' : targetReadingText(target);
  const extra =
    step.action === 'type' ? step.text : step.action === 'assert' ? (step.text ?? '') : '';
  return `${label} ${extra}`.trim().split(/\s+/).filter(Boolean).length;
}

/**
 * Minimum hold needed to read a step's label and typed text. The heuristic is
 * 250 ms plus 250 ms per word, capped at the protocol's maximum hold (5 s).
 * Navigate and wait steps show no target to read, so their floor is zero. An
 * explicit `motion.durationMs` remains an intentional override.
 */
export function minimumReadingHoldMs(step: JourneyStep): number {
  const words = readingWordCount(step);
  if (words === 0) return 0;
  return Math.min(MAX_MOTION_DURATION_MS, 250 + words * 250);
}

function targetReadingText(target: ElementTarget): string {
  switch (target.strategy) {
    case 'role':
    case 'label':
    case 'heading':
      return target.name;
    case 'text':
      return target.text;
    case 'testId':
      return target.value;
    case 'css':
      return '';
  }
}

/**
 * The default hold after an interaction: the action and pace hold, but never
 * less than the minimum reading hold. Reduced motion keeps this floor too.
 */
export function effectiveHoldMs(step: JourneyStep, baseHoldMs = 750): number {
  return Math.max(interactionHoldMs(step.action, baseHoldMs), minimumReadingHoldMs(step));
}

/**
 * Browser work for one action: dispatch, settling and typing, without the
 * presentation hold. The typing term is the Actor's own 45 ms per character.
 */
function actionTimeMs(step: JourneyStep): number {
  switch (step.action) {
    case 'navigate':
      return 300;
    case 'scroll':
      return 763;
    case 'type':
      return 250 + Math.min(2_000, step.text.length * 45);
    case 'hover':
      return 325;
    case 'focus':
      return 250;
    case 'select':
      return 225;
    case 'assert':
      return 275;
    case 'click':
      return 238;
    case 'wait':
      return 0;
  }
}

/**
 * A coarse duration estimate for one step, in milliseconds: the span planning
 * budgets, timelines and Studio all measure. It is a heuristic for layout and
 * budgeting, not the recorded duration.
 *
 * The action constants are calibrated against real executed plans on Windows
 * 11 (headless Chromium, normal pace: click 1084 ms, type 1347 ms, select
 * 1028 ms, navigate 927 ms as medians) and split into browser work plus the
 * hold the Actor actually applies, including the minimum reading floor. A
 * per-step `motion.durationMs` replaces the hold, exactly as it does in the
 * Actor, so a step with an explicit hold is estimated as action time plus that
 * hold. Keyframe times remain relative to the hold.
 */
export function estimateStepDurationMs(step: JourneyStep): number {
  // A wait is its own duration; the Actor applies no additional hold.
  if (step.action === 'wait') return step.durationMs;
  const hold = step.motion?.durationMs ?? effectiveHoldMs(step);
  return actionTimeMs(step) + hold;
}

/**
 * The start time of every step and the total span, both in milliseconds. The
 * single definition of how steps lay out on a timeline.
 */
export function stepTimeline(steps: JourneyStep[]): { starts: number[]; totalMs: number } {
  const starts: number[] = [];
  let at = 0;
  for (const step of steps) {
    starts.push(at);
    at += estimateStepDurationMs(step);
  }
  return { starts, totalMs: at };
}

/**
 * Keep keyframes inside a step's span, preserving order. The engine clamps at
 * render time already; clamping at edit time keeps the stored project honest
 * (a keyframe the span can never reach is a silent no-op) and keeps the editor
 * marker where the engine will actually apply it.
 */
export function clampKeyframesToSpan(
  keyframes: MotionKeyframe[],
  spanMs: number,
): MotionKeyframe[] {
  let changed = false;
  const clamped = keyframes.map((keyframe) => {
    if (keyframe.atMs <= spanMs) return keyframe;
    changed = true;
    return { ...keyframe, atMs: spanMs };
  });
  return changed ? clamped : keyframes;
}
