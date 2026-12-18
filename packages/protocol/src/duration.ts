import type { JourneyStep, MotionKeyframe } from './schema.js';

/**
 * A coarse duration estimate for one step, in milliseconds: the span planning
 * budgets, timelines and Studio all measure. It is a heuristic for layout and
 * budgeting, not the recorded duration.
 *
 * The constants are calibrated against real executed plans on Windows 11
 * (headless Chromium, normal pace): click 1084 ms, type 1347 ms, select
 * 1028 ms, navigate 927 ms (medians over 18/6/2/7 events). They are rounded and
 * kept in one place so the planner, Studio and the compositor agree on what a
 * step costs; a different pace scales the real recording but not the plan.
 *
 * A per-step `motion.durationMs` override wins over the action default, so the
 * engine and the editor agree on a step's span. Keyframe times are relative to
 * this span.
 */
export function estimateStepDurationMs(step: JourneyStep): number {
  if (step.motion?.durationMs !== undefined) return step.motion.durationMs;
  switch (step.action) {
    case 'navigate':
      return 900;
    case 'wait':
      return step.durationMs;
    case 'scroll':
      return 1_100;
    case 'type':
      // Typing speed is the Actor's own 45 ms per character plus the hold.
      return 700 + Math.min(2_000, step.text.length * 45);
    case 'assert':
      return 500;
    case 'hover':
      return 700;
    case 'focus':
      return 700;
    case 'select':
      return 1_050;
    case 'click':
      return 1_100;
  }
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
