import { describe, expect, it } from 'vitest';
import {
  addPlannerCase,
  comparePlanners,
  createPlannerTotals,
  finishPlannerMetrics,
  formatComparisonMarkdown,
  type PlannerCaseObservation,
} from '../helpers/planner-comparison.js';

const observation = (overrides: Partial<PlannerCaseObservation> = {}): PlannerCaseObservation => ({
  planOk: true,
  executed: true,
  planMs: 10,
  invalidPlan: false,
  coverageRatio: 1,
  plannedCoverageRatio: 1,
  outcomesExpected: 2,
  outcomesFulfilled: 2,
  groundingNotInMap: 0,
  prerequisiteViolations: 0,
  repeatedTargets: 0,
  sensitiveTargets: 0,
  originsContained: true,
  stepBudgetViolation: false,
  continuityViolation: false,
  durationAccuracy: null,
  durationEstimateAccuracy: null,
  failureClass: null,
  executionSkipped: false,
  failedSteps: 0,
  ...overrides,
});

describe('planner comparison metrics', () => {
  it('aggregates model failures without hiding them', () => {
    const totals = createPlannerTotals();
    addPlannerCase(
      totals,
      observation({ planMs: 10, durationAccuracy: 0.8, durationEstimateAccuracy: 0.9 }),
    );
    addPlannerCase(
      totals,
      observation({
        planOk: false,
        executed: false,
        planMs: 30,
        invalidPlan: true,
        coverageRatio: 0,
        plannedCoverageRatio: 0,
        outcomesFulfilled: 0,
        stepBudgetViolation: true,
        continuityViolation: true,
        failureClass: 'timeout',
      }),
    );
    const metrics = finishPlannerMetrics(totals);
    expect(metrics.cases).toBe(2);
    expect(metrics.planFailures).toBe(1);
    expect(metrics.invalidPlans).toBe(1);
    expect(metrics.executionsOk).toBe(1);
    expect(metrics.averageCoverageRatio).toBe(0.5);
    expect(metrics.averagePlannedCoverageRatio).toBe(0.5);
    expect(metrics.executionSkipped).toBe(0);
    expect(metrics.failedSteps).toBe(0);
    expect(metrics.objectiveFulfillment).toEqual({ expected: 4, fulfilled: 2, ratio: 0.5 });
    expect(metrics.averagePlanMs).toBe(20);
    expect(metrics.durationAccuracy).toBe(0.8);
    expect(metrics.durationEstimateAccuracy).toBe(0.9);
    expect(metrics.failureClasses).toEqual({ timeout: 1 });
  });

  it('marks every model metric unmeasured when the model did not run', () => {
    const deterministic = deterministicFromTotals([observation()]);
    const modelRows = comparePlanners(deterministic, null);
    expect(modelRows.length).toBeGreaterThan(0);
    expect(modelRows.every((row) => row.model === null && row.delta === null)).toBe(true);
    expect(modelRows.every((row) => !row.comparable)).toBe(true);
  });

  it('shows the model as unmeasured, not zero, in the summary table', () => {
    const deterministic = deterministicFromTotals([observation()]);
    const markdown = formatComparisonMarkdown({
      status: 'not-run',
      reason: 'Set JOURNEY_AI_BENCH=1 and configure a provider.',
      deterministic,
      model: null,
      cases: [
        {
          id: 'atlas-overview',
          deterministic: { steps: 4, coverageRatio: 1, objectiveRatio: 1, executed: true },
          model: null,
        },
      ],
    });
    expect(markdown).toContain('Optional model planner: not measured');
    expect(markdown).toContain('Model not run: Set JOURNEY_AI_BENCH=1');
    expect(markdown).toContain('| average feature coverage | 1 | not measured | not measured |');
    expect(markdown).not.toContain('| average feature coverage | 1 | 0 |');
  });

  it('compares both planners and keeps a model failure visible', () => {
    const deterministic = deterministicFromTotals([observation()]);
    const model = deterministicFromTotals([
      observation({
        planOk: false,
        executed: false,
        coverageRatio: 0,
        plannedCoverageRatio: 0,
        outcomesFulfilled: 0,
        failureClass: 'invalid-json',
      }),
    ]);
    const rows = comparePlanners(deterministic, model);
    const coverage = rows.find((row) => row.metric === 'average feature coverage');
    expect(coverage).toMatchObject({
      deterministic: 1,
      model: 0,
      delta: -1,
      comparable: true,
    });
    const failures = rows.find((row) => row.metric === 'plan failures');
    expect(failures).toMatchObject({ deterministic: 0, model: 1, delta: 1 });
    const markdown = formatComparisonMarkdown({
      status: 'completed',
      modelName: 'test-model',
      endpointOrigin: 'http://127.0.0.1:8080',
      deterministic,
      model,
      cases: [
        {
          id: 'atlas-overview',
          deterministic: { steps: 4, coverageRatio: 1, objectiveRatio: 1, executed: true },
          model: {
            steps: 0,
            coverageRatio: null,
            objectiveRatio: null,
            executed: false,
            status: 'failed (invalid-json)',
          },
        },
      ],
    });
    expect(markdown).toContain('Optional model planner: test-model at http://127.0.0.1:8080');
    expect(markdown).toContain('failed (invalid-json)');
    expect(markdown).toContain('| plan failures | 0 | 1 | +1 |');
  });

  it('separates planned coverage from observed coverage and counts skipped and failed steps', () => {
    const metrics = deterministicFromTotals([
      observation({ coverageRatio: 1, plannedCoverageRatio: 1 }),
      observation({
        coverageRatio: 0,
        plannedCoverageRatio: 1,
        executed: false,
        invalidPlan: true,
        executionSkipped: true,
        failedSteps: 1,
        outcomesFulfilled: 0,
        failureClass: 'screening-blocked',
      }),
    ]);
    expect(metrics.averageCoverageRatio).toBe(0.5);
    expect(metrics.averagePlannedCoverageRatio).toBe(1);
    expect(metrics.executionSkipped).toBe(1);
    expect(metrics.failedSteps).toBe(1);
    expect(metrics.failureClasses).toEqual({ 'screening-blocked': 1 });
    const rows = comparePlanners(metrics, null);
    expect(rows.find((row) => row.metric === 'average feature coverage')).toMatchObject({
      deterministic: 0.5,
    });
    expect(rows.find((row) => row.metric === 'average planned feature coverage')).toMatchObject({
      deterministic: 1,
    });
    expect(rows.find((row) => row.metric === 'execution skipped by screening')).toMatchObject({
      deterministic: 1,
    });
    expect(rows.find((row) => row.metric === 'failed steps')).toMatchObject({ deterministic: 1 });
  });
});

function deterministicFromTotals(observations: PlannerCaseObservation[]) {
  const totals = createPlannerTotals();
  for (const entry of observations) addPlannerCase(totals, entry);
  return finishPlannerMetrics(totals);
}
