/**
 * Metrics for the fixed cinematic evaluation corpus. Pure functions over
 * planner results and motion plans; nothing here reads fixture-specific data.
 */
import type { JourneyStep } from '@journey/protocol';
import { interactionHoldMs } from '@journey/protocol';
import {
  interpretGoal,
  planNarrativeDeterministic,
  scoreCandidate,
} from '../../../packages/core/src/director/index.js';
import {
  cameraAt,
  clickRipples,
  DEFAULT_MOTION_PROFILE,
  planCamera,
  planCursor,
} from '../../../packages/core/src/motion/index.js';
import type { Box, TimelineEvent, ViewportSize } from '../../../packages/core/src/timeline.js';
import {
  MOTION_CASES,
  PLAN_CASES,
  RANKING_CHECKS,
  type CinematicMotionCase,
  type CinematicPlanCase,
} from './corpus.js';

/** Words a viewer reads on a step: target label plus anything typed. */
export function readingWords(step: JourneyStep): number {
  const target = 'target' in step ? step.target : undefined;
  const name =
    target === undefined
      ? ''
      : target.strategy === 'role' || target.strategy === 'label' || target.strategy === 'heading'
        ? target.name
        : target.strategy === 'text'
          ? target.text
          : '';
  const typed = step.action === 'type' ? step.text : '';
  return `${name} ${typed}`.trim().split(/\s+/).filter(Boolean).length;
}

function stepLabel(step: JourneyStep): string {
  const target = 'target' in step ? step.target : undefined;
  if (!target) return '';
  if (target.strategy === 'role') return `${target.role}:${target.name}`;
  if (target.strategy === 'label' || target.strategy === 'heading') return target.name;
  if (target.strategy === 'text') return target.text;
  return target.strategy;
}

export function stepHoldMs(step: JourneyStep): number {
  if (step.action === 'wait') return 0;
  return step.motion?.durationMs ?? interactionHoldMs(step.action);
}

export interface PlanMetrics {
  caseId: string;
  goal: string | null;
  stepCount: number;
  actionCounts: Record<string, number>;
  estimatedMs: number;
  steps: Array<{ action: string; label: string }>;
  targetDurationMs: number | null;
  durationRatio: number | null;
  sceneCount: number;
  scenesWithActions: number;
  duplicateActionExtras: number;
  duplicateLabels: Array<{ label: string; count: number }>;
  repeatedNavigationLabels: Array<{ label: string; count: number }>;
  objectiveControls: number;
  objectiveCovered: number;
  objectiveCoverage: number | null;
  longLabelSteps: number;
  longLabelAdequate: number;
  readingAdequateRate: number | null;
  meanLongLabelHoldMsPerWord: number | null;
  readingMsPerWord: number | null;
  readsBeforeActionableOrder: boolean | null;
  notes: string[];
}

function countDuplicates(steps: JourneyStep[], predicate: (step: JourneyStep) => boolean) {
  const counts = new Map<string, number>();
  for (const step of steps) {
    if (!predicate(step)) continue;
    const label = stepLabel(step).trim().toLowerCase();
    if (!label) continue;
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return [...counts.entries()]
    .filter(([, count]) => count > 1)
    .map(([label, count]) => ({ label, count }));
}

export function evaluatePlan(testCase: CinematicPlanCase): PlanMetrics {
  const narrative = planNarrativeDeterministic(
    testCase.discovery,
    testCase.maxSteps,
    testCase.goal,
    {
      ...(testCase.targetDurationMs === undefined
        ? {}
        : { targetDurationMs: testCase.targetDurationMs }),
    },
  );
  const steps = narrative.steps;
  const actionCounts: Record<string, number> = {};
  for (const step of steps) actionCounts[step.action] = (actionCounts[step.action] ?? 0) + 1;
  const duplicateLabels = countDuplicates(
    steps,
    (step) => step.action === 'click' || step.action === 'type' || step.action === 'select',
  );
  const repeatedNavigationLabels = countDuplicates(steps, (step) => step.action === 'click');
  const duplicateActionExtras = duplicateLabels.reduce((sum, entry) => sum + entry.count - 1, 0);

  const intent = interpretGoal(testCase.goal, testCase.discovery);
  const plannedTargets = new Set<string>();
  for (const step of steps) {
    if (!('target' in step)) continue;
    const target = step.target;
    if (target.strategy === 'role') plannedTargets.add(`${target.role}\u0000${target.name}`);
    else if (target.strategy === 'label' || target.strategy === 'heading')
      plannedTargets.add(target.name);
    else if (target.strategy === 'text') plannedTargets.add(target.text);
  }
  const objectiveCovered = intent.controls.filter((key) => {
    if (plannedTargets.has(key)) return true;
    const [, name = ''] = key.split('\u0000');
    return plannedTargets.has(name);
  }).length;
  const objectiveCoverage =
    intent.controls.length > 0 ? objectiveCovered / intent.controls.length : null;

  let longLabelSteps = 0;
  let longLabelAdequate = 0;
  let longLabelWords = 0;
  let longLabelHold = 0;
  let totalWords = 0;
  let totalHold = 0;
  for (const step of steps) {
    if (step.action === 'navigate' || step.action === 'wait' || step.action === 'assert') continue;
    const words = readingWords(step);
    const hold = stepHoldMs(step);
    if (words === 0) continue;
    totalWords += words;
    totalHold += hold;
    if (words >= 4) {
      longLabelSteps += 1;
      longLabelWords += words;
      longLabelHold += hold;
      // A conservative reading pace: 110 ms per visible word.
      if (hold >= words * 110) longLabelAdequate += 1;
    }
  }
  const estimatedMs = narrative.diagnostics.duration.estimatedMs;

  let readsBeforeActionableOrder: boolean | null = null;
  if (testCase.id === 'dashboard-workflow') {
    // Objective order: owner email before report name.
    const targets = steps
      .filter((step) => 'target' in step && step.target.strategy === 'role')
      .map((step) => ('target' in step && step.target.strategy === 'role' ? step.target.name : ''));
    const owner = targets.indexOf('Owner email');
    const reportName = targets.indexOf('Report name');
    readsBeforeActionableOrder = owner >= 0 && reportName >= 0 && owner < reportName;
  }

  return {
    caseId: testCase.id,
    goal: testCase.goal ?? null,
    stepCount: steps.length,
    actionCounts,
    estimatedMs,
    steps: steps.map((step) => ({ action: step.action, label: stepLabel(step) })),
    targetDurationMs: testCase.targetDurationMs ?? null,
    durationRatio:
      testCase.targetDurationMs === undefined ? null : estimatedMs / testCase.targetDurationMs,
    sceneCount: narrative.scenes.length,
    scenesWithActions: narrative.scenes.filter((scene) => scene.stepIds.length > 0).length,
    duplicateActionExtras,
    duplicateLabels,
    repeatedNavigationLabels,
    objectiveControls: intent.controls.length,
    objectiveCovered,
    objectiveCoverage,
    longLabelSteps,
    longLabelAdequate,
    readingAdequateRate: longLabelSteps === 0 ? null : longLabelAdequate / longLabelSteps,
    meanLongLabelHoldMsPerWord:
      longLabelWords === 0 ? null : Math.round(longLabelHold / longLabelWords),
    readingMsPerWord: totalWords === 0 ? null : Math.round(totalHold / totalWords),
    readsBeforeActionableOrder,
    notes: narrative.notes,
  };
}

export interface RankingMetrics {
  checkId: string;
  passed: boolean;
  candidateScore: number;
  rivalScore: number;
  candidateReasons: string[];
}

export function evaluateRanking(): RankingMetrics[] {
  return RANKING_CHECKS.map((check) => {
    const candidate = scoreCandidate(check.candidate, check.context ?? {});
    const rival = scoreCandidate(check.rival, check.context ?? {});
    return {
      checkId: check.id,
      passed:
        check.prefer === 'candidate'
          ? candidate.score > rival.score
          : rival.score > candidate.score,
      candidateScore: candidate.score,
      rivalScore: rival.score,
      candidateReasons: candidate.reasons,
    };
  });
}

export interface MotionMetrics {
  caseId: string;
  viewport: ViewportSize;
  keyframeCount: number;
  changedTransitions: number;
  meanTransitionMs: number | null;
  maxTransitionMs: number;
  minHoldMs: number | null;
  meanHoldMs: number | null;
  maxPanPxPerFrame: number;
  meanPanPxPerFrame: number;
  maxZoomDeltaPerFrame: number;
  jitterReversals: number;
  containmentViolations: number;
  subtitleTargets: number;
  clicks: number;
  hasCursorPlan: boolean;
  longLabelHolds: Array<{ words: number; holdMs: number }>;
}

function inside(
  box: Box,
  viewport: ViewportSize,
  camera: { zoom: number; cx: number; cy: number },
) {
  const halfWidth = viewport.width / (2 * camera.zoom);
  const halfHeight = viewport.height / (2 * camera.zoom);
  const epsilon = 0.5;
  return (
    box.x >= camera.cx - halfWidth - epsilon &&
    box.y >= camera.cy - halfHeight - epsilon &&
    box.x + box.width <= camera.cx + halfWidth + epsilon &&
    box.y + box.height <= camera.cy + halfHeight + epsilon
  );
}

function sameState(
  a: { zoom: number; cx: number; cy: number },
  b: { zoom: number; cx: number; cy: number },
): boolean {
  return (
    Math.abs(a.zoom - b.zoom) < 0.002 && Math.abs(a.cx - b.cx) < 0.5 && Math.abs(a.cy - b.cy) < 0.5
  );
}

export function evaluateMotion(testCase: CinematicMotionCase): MotionMetrics {
  const keyframes = planCamera(testCase.events, testCase.viewport, DEFAULT_MOTION_PROFILE);
  const cursorPlan = planCursor(testCase.events, testCase.viewport, DEFAULT_MOTION_PROFILE);
  const ripples = clickRipples(testCase.events);
  // Pair each target event with its actual label for readability measurement.
  const eventsWithLabels = testCase.events.filter(
    (
      event,
    ): event is Extract<TimelineEvent, { type: 'click' | 'hover' | 'type' | 'select' | 'focus' }> =>
      'label' in event,
  );

  let changedTransitions = 0;
  let totalTransitionMs = 0;
  let maxTransitionMs = 0;
  for (let index = 1; index < keyframes.length; index += 1) {
    const previous = keyframes[index - 1]!;
    const current = keyframes[index]!;
    if (sameState(previous, current)) continue;
    changedTransitions += 1;
    const span = current.atMs - previous.atMs;
    totalTransitionMs += span;
    maxTransitionMs = Math.max(maxTransitionMs, span);
  }

  const arrivals: number[] = [];
  for (let index = 1; index < keyframes.length; index += 1) {
    if (!sameState(keyframes[index - 1]!, keyframes[index]!)) arrivals.push(index);
  }
  const holds: number[] = [];
  for (const arrival of arrivals) {
    const arrived = keyframes[arrival]!;
    for (let index = arrival + 1; index < keyframes.length; index += 1) {
      const current = keyframes[index]!;
      if (!sameState(arrived, current)) break;
      holds.push(current.atMs - arrived.atMs);
    }
  }

  const frameMs = 1_000 / 30;
  let maxPan = 0;
  let totalPan = 0;
  let panSamples = 0;
  let maxZoomDelta = 0;
  let reversals = 0;
  let previousPosition: { x: number; y: number } | null = null;
  let previousDelta: { x: number; y: number } | null = null;
  for (let tMs = 0; tMs <= testCase.endMs; tMs += frameMs) {
    const camera = cameraAt(keyframes, tMs);
    if (previousPosition) {
      const dx = camera.cx - previousPosition.x;
      const dy = camera.cy - previousPosition.y;
      const pan = Math.hypot(dx, dy);
      maxPan = Math.max(maxPan, pan);
      totalPan += pan;
      panSamples += 1;
      const previousZoom = cameraAt(keyframes, tMs - frameMs).zoom;
      maxZoomDelta = Math.max(maxZoomDelta, Math.abs(camera.zoom - previousZoom));
      if (previousDelta) {
        const dot = dx * previousDelta.x + dy * previousDelta.y;
        if (
          dot < 0 &&
          Math.hypot(dx, dy) > 0.75 &&
          Math.hypot(previousDelta.x, previousDelta.y) > 0.75
        ) {
          reversals += 1;
        }
      }
      previousDelta = { x: dx, y: dy };
    }
    previousPosition = { x: camera.cx, y: camera.cy };
  }

  let containmentViolations = 0;
  for (const event of eventsWithLabels) {
    if (!event.box) continue;
    if (!inside(event.box, testCase.viewport, cameraAt(keyframes, event.tMs))) {
      containmentViolations += 1;
    }
  }

  let subtitleTargets = 0;
  const longLabelHolds: Array<{ words: number; holdMs: number }> = [];
  for (const event of eventsWithLabels) {
    const words = event.label ? event.label.trim().split(/\s+/).filter(Boolean).length : 0;
    if (words >= 4) subtitleTargets += 1;
    if (!event.label || words < 4) continue;
    // The hold this shot gets after it settles: find the keyframe where the
    // camera reached the state seen at the event, then the next keyframe that
    // starts leaving it.
    const settledState = cameraAt(keyframes, event.tMs - DEFAULT_MOTION_PROFILE.cameraSettleMs);
    let arrivalIndex = -1;
    for (let index = 0; index < keyframes.length; index += 1) {
      const frame = keyframes[index]!;
      if (frame.atMs <= event.tMs && sameState(frame, settledState)) arrivalIndex = index;
    }
    let holdMs = 0;
    if (arrivalIndex >= 0) {
      const arrived = keyframes[arrivalIndex]!;
      for (let index = arrivalIndex + 1; index < keyframes.length; index += 1) {
        const frame = keyframes[index]!;
        if (!sameState(frame, arrived)) break;
        holdMs = frame.atMs - arrived.atMs;
      }
    }
    longLabelHolds.push({ words, holdMs: Math.round(holdMs) });
  }

  return {
    caseId: testCase.id,
    viewport: testCase.viewport,
    keyframeCount: keyframes.length,
    changedTransitions,
    meanTransitionMs:
      changedTransitions === 0 ? null : Math.round(totalTransitionMs / changedTransitions),
    maxTransitionMs,
    minHoldMs: holds.length === 0 ? null : Math.round(Math.min(...holds)),
    meanHoldMs:
      holds.length === 0
        ? null
        : Math.round(holds.reduce((sum, hold) => sum + hold, 0) / holds.length),
    maxPanPxPerFrame: Math.round(maxPan * 100) / 100,
    meanPanPxPerFrame: Math.round((totalPan / Math.max(1, panSamples)) * 100) / 100,
    maxZoomDeltaPerFrame: Math.round(maxZoomDelta * 1000) / 1000,
    jitterReversals: reversals,
    containmentViolations,
    subtitleTargets,
    clicks: ripples.length,
    hasCursorPlan: cursorPlan.moves.length > 0,
    longLabelHolds,
  };
}

export interface CinematicEvaluation {
  schemaVersion: 1;
  label: string;
  generatedAt: string;
  corpus: { planCases: number; motionCases: number; rankingChecks: number };
  plans: PlanMetrics[];
  ranking: RankingMetrics[];
  motion: MotionMetrics[];
  summary: {
    planSteps: number;
    planEstimatedMs: number;
    planDuplicateActionExtras: number;
    planRepeatedNavigationExtras: number;
    planObjectiveCoverage: number | null;
    planReadingAdequateRate: number | null;
    planMeanLongLabelMsPerWord: number | null;
    planObjectiveOrderCases: number;
    planObjectiveOrderPassed: number;
    planDurationRatioMean: number | null;
    rankingChecksPassed: number;
    rankingChecksTotal: number;
    motionMaxPanPxPerFrame: number;
    motionMeanTransitionMs: number | null;
    motionMaxTransitionMs: number;
    motionMinHoldMs: number | null;
    motionMeanHoldMs: number | null;
    motionLongLabelHoldMs: number | null;
    motionJitterReversals: number;
    motionContainmentViolations: number;
  };
}

function mean(values: number[]): number | null {
  if (values.length === 0) return null;
  return Math.round((values.reduce((sum, value) => sum + value, 0) / values.length) * 1000) / 1000;
}

export function evaluateCinematics(label: string): CinematicEvaluation {
  const plans = PLAN_CASES.map(evaluatePlan);
  const ranking = evaluateRanking();
  const motion = MOTION_CASES.map(evaluateMotion);
  const coverages = plans
    .map((plan) => plan.objectiveCoverage)
    .filter((value): value is number => value !== null);
  const adequacy = plans
    .map((plan) => plan.readingAdequateRate)
    .filter((value): value is number => value !== null);
  const msPerWord = plans
    .map((plan) => plan.meanLongLabelHoldMsPerWord)
    .filter((value): value is number => value !== null);
  const ratios = plans
    .map((plan) => plan.durationRatio)
    .filter((value): value is number => value !== null);
  const transitions = motion
    .map((entry) => entry.meanTransitionMs)
    .filter((value): value is number => value !== null);
  const holds = motion
    .map((entry) => entry.meanHoldMs)
    .filter((value): value is number => value !== null);
  const minHolds = motion
    .map((entry) => entry.minHoldMs)
    .filter((value): value is number => value !== null);

  return {
    schemaVersion: 1,
    label,
    generatedAt: new Date().toISOString(),
    corpus: {
      planCases: PLAN_CASES.length,
      motionCases: MOTION_CASES.length,
      rankingChecks: RANKING_CHECKS.length,
    },
    plans,
    ranking,
    motion,
    summary: {
      planSteps: plans.reduce((sum, plan) => sum + plan.stepCount, 0),
      planEstimatedMs: plans.reduce((sum, plan) => sum + plan.estimatedMs, 0),
      planDuplicateActionExtras: plans.reduce((sum, plan) => sum + plan.duplicateActionExtras, 0),
      planRepeatedNavigationExtras: plans.reduce(
        (sum, plan) => sum + plan.repeatedNavigationLabels.reduce((s, e) => s + e.count - 1, 0),
        0,
      ),
      planObjectiveCoverage: mean(coverages),
      planReadingAdequateRate: mean(adequacy),
      planMeanLongLabelMsPerWord: mean(msPerWord),
      planObjectiveOrderCases: plans.filter((plan) => plan.readsBeforeActionableOrder !== null)
        .length,
      planObjectiveOrderPassed: plans.filter((plan) => plan.readsBeforeActionableOrder === true)
        .length,
      planDurationRatioMean: mean(ratios),
      rankingChecksPassed: ranking.filter((check) => check.passed).length,
      rankingChecksTotal: ranking.length,
      motionMaxPanPxPerFrame: Math.max(...motion.map((entry) => entry.maxPanPxPerFrame)),
      motionMeanTransitionMs: mean(transitions),
      motionMaxTransitionMs: Math.max(...motion.map((entry) => entry.maxTransitionMs)),
      motionMinHoldMs: minHolds.length === 0 ? null : Math.min(...minHolds),
      motionMeanHoldMs: mean(holds),
      motionLongLabelHoldMs: mean(
        motion.flatMap((entry) => entry.longLabelHolds.map((hold) => hold.holdMs)),
      ),
      motionJitterReversals: motion.reduce((sum, entry) => sum + entry.jitterReversals, 0),
      motionContainmentViolations: motion.reduce(
        (sum, entry) => sum + entry.containmentViolations,
        0,
      ),
    },
  };
}
