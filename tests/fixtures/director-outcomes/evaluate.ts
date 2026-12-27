/**
 * Scores Director plans against fixture outcomes. Completed clicks are not
 * treated as achievement: a case counts only when the application state
 * changes and the plan disposition agrees.
 */
import type { JourneyStep } from '@journey/protocol';
import type { PlanOutcome } from '../../../packages/core/src/director/index.js';

export interface OutcomeEvalCase {
  id: string;
  fixture: string;
  goal: string;
  expectDisposition: PlanOutcome['disposition'];
  /** True when a correct run must leave the fixture in the achieved state. */
  expectAchieved: boolean;
}

export const OUTCOME_EVAL_CASES: OutcomeEvalCase[] = [
  {
    id: 'visible-success',
    fixture: 'success.html',
    goal: 'Review the operations dashboard health and switch the time range to the last 24 hours',
    expectDisposition: 'success',
    expectAchieved: true,
  },
  {
    id: 'collapsed-menu-success',
    fixture: 'collapsed-menu.html',
    goal: 'Review the operations dashboard health and switch the time range to the last 24 hours',
    expectDisposition: 'success',
    expectAchieved: true,
  },
  {
    id: 'impossible-unseen-option',
    fixture: 'impossible.html',
    goal: 'Review the operations dashboard health and switch the time range to the last 24 hours',
    expectDisposition: 'failure',
    expectAchieved: false,
  },
  {
    id: 'ambiguous-vague-range',
    fixture: 'ambiguous.html',
    goal: 'switch the time range to a better one',
    expectDisposition: 'review',
    expectAchieved: false,
  },
];

export interface OutcomeEvalResult {
  caseId: string;
  disposition: PlanOutcome['disposition'] | undefined;
  status: PlanOutcome['status'] | undefined;
  proof: PlanOutcome['proof'] | undefined;
  executionObserved: boolean | undefined;
  plannedClicks: number;
  achieved: boolean;
  falseSuccess: boolean;
}

export function scoreOutcomeCase(
  evalCase: OutcomeEvalCase,
  outcome: PlanOutcome | undefined,
  steps: readonly JourneyStep[],
  achieved: boolean,
): OutcomeEvalResult {
  const plannedClicks = steps.filter((step) => step.action === 'click').length;
  const claimedSuccess = outcome?.disposition === 'success';
  return {
    caseId: evalCase.id,
    disposition: outcome?.disposition,
    status: outcome?.status,
    proof: outcome?.proof,
    executionObserved: outcome?.executionObserved,
    plannedClicks,
    achieved,
    falseSuccess: claimedSuccess && !achieved,
  };
}
