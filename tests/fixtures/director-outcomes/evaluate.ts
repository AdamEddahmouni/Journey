/**
 * Scores Director plans against fixture outcomes. Completed clicks are not
 * treated as achievement: a case counts only when the application state
 * changes and independent execution observation agrees.
 */
import type { JourneyStep } from '@journey/protocol';
import type { ExecutedOutcome, PlanOutcome } from '../../../packages/core/src/director/index.js';

export interface OutcomeEvalCase {
  id: string;
  fixture: string;
  goal: string;
  expectDisposition: PlanOutcome['disposition'];
  /** True when a correct run must leave the fixture in the achieved state. */
  expectAchieved: boolean;
  /** When true, discovery may use bounded probing. */
  probe?: boolean;
  /** Already-satisfied fixtures start achieved. */
  startsAchieved?: boolean;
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
    probe: true,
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
  {
    id: 'already-satisfied',
    fixture: 'already-satisfied.html',
    goal: 'Review the operations dashboard health and switch the time range to the last 24 hours',
    expectDisposition: 'success',
    expectAchieved: true,
    startsAchieved: true,
  },
  {
    id: 'enable-toggle',
    fixture: 'enable-toggle.html',
    goal: 'Enable compact mode',
    expectDisposition: 'success',
    expectAchieved: true,
  },
  {
    id: 'disable-toggle',
    fixture: 'disable-toggle.html',
    goal: 'Disable compact mode',
    expectDisposition: 'success',
    expectAchieved: true,
  },
  {
    id: 'identity-collision',
    fixture: 'identity-collision.html',
    goal: 'Select Last 24 hours',
    expectDisposition: 'review',
    expectAchieved: false,
  },
  {
    id: 'decoy-click',
    fixture: 'decoy-click.html',
    goal: 'Review the operations dashboard health and switch the time range to the last 24 hours',
    expectDisposition: 'success',
    expectAchieved: false,
  },
  {
    id: 'injected-probe-success',
    fixture: 'injected-probe.html',
    goal: 'Review the operations dashboard health and switch the time range to the last 24 hours',
    expectDisposition: 'success',
    expectAchieved: true,
    probe: true,
  },
];

export interface OutcomeEvalResult {
  caseId: string;
  disposition: PlanOutcome['disposition'] | undefined;
  status: PlanOutcome['status'] | undefined;
  proof: PlanOutcome['proof'] | undefined;
  executionObserved: boolean | undefined;
  executedStatus: ExecutedOutcome['status'] | undefined;
  plannedClicks: number;
  achieved: boolean;
  executedAchieved: boolean;
  falseSuccess: boolean;
}

export function scoreOutcomeCase(
  evalCase: OutcomeEvalCase,
  outcome: PlanOutcome | undefined,
  steps: readonly JourneyStep[],
  achieved: boolean,
  executed: ExecutedOutcome | undefined,
): OutcomeEvalResult {
  const plannedClicks = steps.filter((step) => step.action === 'click').length;
  const executedAchieved = executed?.status === 'achieved';
  const claimedExecutedSuccess = executedAchieved;
  return {
    caseId: evalCase.id,
    disposition: outcome?.disposition,
    status: outcome?.status,
    proof: outcome?.proof,
    executionObserved: outcome?.executionObserved,
    executedStatus: executed?.status,
    plannedClicks,
    achieved,
    executedAchieved,
    falseSuccess: claimedExecutedSuccess && !achieved,
  };
}
