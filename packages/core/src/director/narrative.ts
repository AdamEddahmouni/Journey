/**
 * Deterministic narrative planning.
 *
 * Rule-based plan that tours the application like a person preparing a demo:
 * open it, show the content and controls worth showing in document order,
 * switch one view, then move to one related page and show its best feature.
 * Scenes, decisions, confidence and goal diagnostics are derived while
 * planning, never guessed afterwards.
 */

import {
  MAX_MOTION_DURATION_MS,
  effectiveHoldMs,
  estimateStepDurationMs,
  readingWordCount,
  stepSchema,
  type JourneyStep,
} from '@journey/protocol';
import type { DiscoveredElement, DiscoveryResult } from '../explorer/index.js';
import { DEFAULT_MAX_STEPS, MULTI_PAGE_LIMIT } from './constants.js';
import { interpretGoal, urlKey } from './goal-intent.js';
import { describeGoalProgress, describePrerequisiteChains } from './goal-progress.js';
import type {
  NarrativeDiagnostics,
  NarrativePlan,
  NarrativeScene,
  PlanContext,
} from './narrative-types.js';
import { controlExcluded, excludedIdentities } from './selection.js';
import { tourPage } from './tour.js';

/**
 * Rule-based plan that tours the application like a person preparing a demo:
 * open it, show the content and the controls worth showing in document order,
 * switch one view, then move to one related page and show its best feature.
 *
 * No minimum length is enforced. A page with nothing meaningful to show ends
 * after its opening navigation.
 */
export function planDeterministic(
  discovery: DiscoveryResult,
  maxSteps = DEFAULT_MAX_STEPS,
  goal?: string,
): JourneyStep[] {
  return planNarrativeDeterministic(discovery, maxSteps, goal).steps;
}

/** Options that shape a deterministic narrative. */
export interface NarrativePlanOptions {
  /**
   * Roughly how long the demonstration should run, in milliseconds. It scales
   * the per-page section and field budgets between half and twice their
   * defaults; the step budget still binds. Omit for the default tour.
   */
  targetDurationMs?: number | undefined;
  /** Serialized targets (`JSON.stringify`) the planner must not demonstrate. */
  exclude?: readonly string[] | undefined;
}

/**
 * Deterministic planning with its narrative attached: the same steps
 * `planDeterministic` returns, plus the pages the demonstration moved through
 * and why. The narrative is derived while planning, never guessed afterwards.
 */
export function planNarrativeDeterministic(
  discovery: DiscoveryResult,
  maxSteps = DEFAULT_MAX_STEPS,
  goal?: string,
  options: NarrativePlanOptions = {},
): NarrativePlan {
  const context: PlanContext = {
    steps: [],
    maxSteps,
    goal,
    intent: interpretGoal(goal, discovery),
    discovery,
    visited: new Set(),
    shown: new Set(),
    excluded: excludedIdentities(options.exclude),
    estimatedMs: 0,
    sceneMarks: [],
    decisions: [],
    actions: [],
  };
  let counter = 0;
  const push = (
    step: Record<string, unknown>,
    source?: { pageUrl: string; element: DiscoveredElement },
  ): boolean => {
    if (context.steps.length >= context.maxSteps) return false;
    const parsed = stepSchema.safeParse({
      ...step,
      id: `step-${String(counter + 1).padStart(3, '0')}`,
    });
    // A discovered element can carry a role or value the protocol does not
    // accept; skip that step instead of aborting the whole demonstration.
    if (!parsed.success) return false;
    counter += 1;
    context.steps.push(parsed.data);
    context.estimatedMs += estimateStepDurationMs(parsed.data);
    const target = 'target' in parsed.data ? parsed.data.target : undefined;
    if (target?.strategy === 'role') context.shown.add(`${target.role}\u0000${target.name}`);
    if (source && target) {
      context.actions.push({
        pageUrl: source.pageUrl,
        element: source.element,
        stepId: parsed.data.id,
      });
    }
    return true;
  };

  const first = discovery.pages[0];
  if (!first) {
    push({ action: 'navigate', url: discovery.startUrl });
    return {
      steps: context.steps,
      scenes: [],
      notes: ['Nothing was discovered: the plan only opens the start URL.'],
      diagnostics: {
        intent: context.intent,
        budget: { maxSteps, used: context.steps.length, pageLimit: MULTI_PAGE_LIMIT },
        duration: {
          estimatedMs: context.steps.reduce((sum, step) => sum + estimateStepDurationMs(step), 0),
          targetMs: options.targetDurationMs ?? null,
        },
        pagesVisited: [],
        decisions: [],
        stoppedBecause: 'no-more-pages',
        confidence: {
          level: 'low',
          score: 0.1,
          reasons: ['nothing was discovered'],
        },
      },
    };
  }

  // A specific goal opens the page that matches it; an overview opens the
  // entry point. The plan still starts with an ordinary navigation.
  const focused =
    context.intent.category === 'overview' || context.intent.category === 'unsupported'
      ? undefined
      : discovery.pages.find((page) => page.url === context.intent.pages[0]);
  const opening = focused ?? first;

  context.visited.add(opening.url);
  push({ action: 'navigate', url: opening.url });

  // Let client-rendered content arrive before showing it.
  if (opening.dynamic && opening.settleMs >= 500) {
    push({ action: 'wait', durationMs: Math.min(3_000, Math.round(opening.settleMs + 200)) });
  }

  // A requested duration scales how much of each page is toured; the step
  // budget still binds, so a long target cannot run away.
  const durationScale =
    options.targetDurationMs === undefined
      ? 1
      : Math.min(2, Math.max(0.5, options.targetDurationMs / 12_000));
  tourPage(context, opening, push, {
    allowNavigation: true,
    sectionBudget: Math.max(1, Math.round(4 * durationScale)),
    fieldBudget: Math.max(1, Math.round(6 * durationScale)),
    targetDurationMs: options.targetDurationMs,
  });

  // Bounded narrative optimization: content the application does not have
  // cannot be invented, but the viewer can be given time to read what is
  // there. Holds are only extended, never added as new actions, and only up
  // to the requested duration.
  if (options.targetDurationMs !== undefined) {
    extendReadingHolds(context, options.targetDurationMs);
  }

  // Turn the page marks into scenes: a scene owns the steps from its own start
  // to the start of the next page, so the click that changes page stays with
  // the page it was made on. A page reached but never shown is not a scene.
  const scenes: NarrativeScene[] = context.sceneMarks
    .map((mark, index) => {
      const end = context.sceneMarks[index + 1]?.startIndex ?? context.steps.length;
      return {
        role: index === 0 ? 'opening' : 'progression',
        pageUrl: mark.pageUrl,
        title: mark.title,
        reason: mark.reason,
        stepIds: context.steps.slice(mark.startIndex, end).map((step) => step.id),
      } satisfies NarrativeScene;
    })
    .filter((scene, index) => index === 0 || scene.stepIds.length > 0);
  // The last scene closes the demonstration; a single-page tour is all opening.
  if (scenes.length > 1) scenes[scenes.length - 1]!.role = 'conclusion';

  const notes: string[] = [];
  if (scenes.length > 1) {
    notes.push(
      `Narrative: ${scenes
        .map((scene) => `${new URL(scene.pageUrl).pathname || '/'} (${scene.stepIds.length})`)
        .join(' -> ')}`,
    );
  }
  const stoppedBecause: NarrativeDiagnostics['stoppedBecause'] =
    context.steps.length >= context.maxSteps
      ? 'budget'
      : context.visited.size >= MULTI_PAGE_LIMIT && hasUnvisitedLink(context)
        ? 'page-limit'
        : hasUnvisitedLink(context) && context.steps.length + 1 >= context.maxSteps
          ? 'budget'
          : 'complete';
  if (stoppedBecause === 'budget') {
    notes.push(`The step budget (${context.maxSteps}) ended the demonstration.`);
  } else if (stoppedBecause === 'page-limit') {
    notes.push(`The page limit (${MULTI_PAGE_LIMIT}) ended the demonstration.`);
  }

  // Confidence is a documented heuristic over what the planner actually knew,
  // not a probability: a matching objective, more than one page and a natural
  // end raise it; an unmatched objective, a binding budget or an empty tour
  // lower it.
  const confidenceReasons: string[] = [];
  let confidenceScore = 0.5;
  if (context.intent.category === 'unsupported') {
    confidenceScore -= 0.3;
    confidenceReasons.push('the objective matched nothing in the application');
  } else if (context.intent.category === 'feature' || context.intent.category === 'workflow') {
    confidenceScore += 0.2;
    confidenceReasons.push('the objective matched exposed controls');
  } else if (context.intent.category === 'section') {
    confidenceScore += 0.1;
    confidenceReasons.push('the objective matched a section or page');
  }
  if (context.visited.size > 1) {
    confidenceScore += 0.1;
    confidenceReasons.push(`${context.visited.size} pages visited`);
  }
  if (stoppedBecause === 'complete') {
    confidenceScore += 0.1;
    confidenceReasons.push('the narrative ended naturally');
  } else if (stoppedBecause === 'budget') {
    confidenceScore -= 0.15;
    confidenceReasons.push('the step budget bound the narrative');
  }
  if (context.steps.length <= 1) {
    confidenceScore -= 0.2;
    confidenceReasons.push('only the opening could be planned');
  }
  confidenceScore = Math.round(Math.min(1, Math.max(0, confidenceScore)) * 100) / 100;
  const confidenceLevel: 'low' | 'medium' | 'high' =
    confidenceScore < 0.4 ? 'low' : confidenceScore < 0.7 ? 'medium' : 'high';
  notes.push(
    `Confidence: ${confidenceLevel} (${confidenceScore}) - ${confidenceReasons.join('; ')}`,
  );

  const prerequisiteChains = describePrerequisiteChains(context.actions);
  const goals = describeGoalProgress({
    controls: context.intent.controls,
    pages: context.discovery.pages,
    actions: context.actions,
    isExcluded: (key) => controlExcluded(context, key),
    chains: prerequisiteChains,
  });

  return {
    steps: context.steps,
    scenes,
    notes,
    diagnostics: {
      intent: context.intent,
      budget: {
        maxSteps: context.maxSteps,
        used: context.steps.length,
        pageLimit: MULTI_PAGE_LIMIT,
      },
      duration: {
        estimatedMs: context.steps.reduce((sum, step) => sum + estimateStepDurationMs(step), 0),
        targetMs: options.targetDurationMs ?? null,
      },
      pagesVisited: [...context.visited],
      decisions: context.decisions,
      ...(goals.length > 0 ? { goals } : {}),
      ...(prerequisiteChains.length > 0 ? { prerequisiteChains } : {}),
      stoppedBecause,
      confidence: {
        level: confidenceLevel,
        score: confidenceScore,
        reasons: confidenceReasons,
      },
    },
  };
}

/**
 * Spend the unclaimed part of a requested duration on reading holds: the
 * steps that carry text get a longer hold, proportionate to how much there is
 * to read and bounded per step. No action is added and no target is invented,
 * so a 30 s request on a 12 s application becomes a calmer 30 s tour rather
 * than thirteen seconds of frozen padding.
 */
function extendReadingHolds(context: PlanContext, targetMs: number): void {
  const MAX_EXTRA_HOLD_MS = 2_500;
  let remaining = targetMs - context.estimatedMs;
  if (remaining <= 0) return;
  const candidates = context.steps
    .map((step) => ({ step, words: readingWordCount(step) }))
    .filter(({ step, words }) => words > 0 && step.action !== 'navigate' && step.action !== 'wait');
  const totalWords = candidates.reduce((sum, candidate) => sum + candidate.words, 0);
  if (totalWords === 0) return;
  const distributable = Math.min(remaining, totalWords * MAX_EXTRA_HOLD_MS);
  for (const { step, words } of candidates) {
    if (remaining <= 0) break;
    const share = Math.min(
      MAX_EXTRA_HOLD_MS,
      Math.floor((distributable * words) / totalWords),
      remaining,
    );
    if (share < 50) continue;
    // The hold the Actor will apply, not the whole step span: adding to the
    // span would double-count the action time. Never lower an existing hold
    // below its reading floor, and credit only the hold actually added.
    const currentHold = step.motion?.durationMs ?? effectiveHoldMs(step);
    const added = Math.min(share, Math.max(0, MAX_MOTION_DURATION_MS - currentHold));
    if (added < 50) continue;
    step.motion = {
      ...step.motion,
      durationMs: currentHold + added,
    };
    context.estimatedMs += added;
    remaining -= added;
  }
}

/** Whether any discovered page is still reachable from a visited one. */
function hasUnvisitedLink(context: PlanContext): boolean {
  const byUrl = new Map(
    context.discovery.pages.map((candidate) => [urlKey(candidate.url), candidate]),
  );
  return context.discovery.pages.some(
    (page) =>
      context.visited.has(page.url) &&
      page.elements.some((element) =>
        element.targetable &&
        !element.sensitive &&
        element.requires === undefined &&
        element.href !== null &&
        byUrl.has(urlKey(element.href))
          ? !context.visited.has(byUrl.get(urlKey(element.href))!.url)
          : false,
      ),
  );
}
