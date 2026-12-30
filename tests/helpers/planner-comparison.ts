/**
 * Shared metrics for comparing the model-free planner and the optional model
 * planner on the same held-out cases. Pure aggregation and formatting only:
 * the benchmark owns discovery, planning and execution.
 */

export interface PlannerCaseObservation {
  /** Whether a usable plan was produced at all. */
  planOk: boolean;
  /** Whether the plan was executed in the browser. */
  executed: boolean;
  /** Planning time for deterministic plans, or model request latency. */
  planMs: number;
  /** Validation errors or an empty plan. */
  invalidPlan?: boolean;
  /** Observed coverage from successful execution events only. */
  coverageRatio: number;
  /** Planned coverage from the proposed plan, independent of execution. */
  plannedCoverageRatio?: number;
  outcomesExpected: number;
  outcomesFulfilled: number;
  groundingNotInMap: number;
  prerequisiteViolations: number;
  repeatedTargets: number;
  sensitiveTargets: number;
  originsContained: boolean;
  stepBudgetViolation: boolean;
  continuityViolation: boolean;
  durationAccuracy: number | null;
  durationEstimateAccuracy: number | null;
  failureClass?: string | null;
  /** A plan was produced but static screening blocked execution. */
  executionSkipped?: boolean;
  /** Failed execution step count, when one was identified. */
  failedSteps?: number;
}

export interface PlannerTotals {
  cases: number;
  planFailures: number;
  invalidPlans: number;
  executionsOk: number;
  executionSkipped: number;
  failedSteps: number;
  coverageRatioSum: number;
  plannedCoverageRatioSum: number;
  outcomesExpected: number;
  outcomesFulfilled: number;
  groundingNotInMap: number;
  prerequisiteViolations: number;
  repeatedTargets: number;
  sensitiveTargets: number;
  originsContained: boolean;
  stepBudgetViolations: number;
  continuityViolations: number;
  durationAccuracySum: number;
  durationCases: number;
  durationEstimateAccuracySum: number;
  durationEstimateCases: number;
  planMsSum: number;
  failureClasses: Record<string, number>;
}

export interface PlannerMetrics {
  cases: number;
  planFailures: number;
  invalidPlans: number;
  executionsOk: number;
  executionSkipped: number;
  failedSteps: number;
  /** Average observed feature coverage (successful execution events only). */
  averageCoverageRatio: number;
  /** Average planned feature coverage (from the proposed plans). */
  averagePlannedCoverageRatio: number;
  objectiveFulfillment: { expected: number; fulfilled: number; ratio: number };
  groundingNotInMap: number;
  prerequisiteViolations: number;
  repeatedTargets: number;
  sensitiveTargets: number;
  originsContained: boolean;
  stepBudgetViolations: number;
  continuityViolations: number;
  durationAccuracy: number | null;
  durationEstimateAccuracy: number | null;
  averagePlanMs: number;
  failureClasses: Record<string, number>;
}

export function createPlannerTotals(): PlannerTotals {
  return {
    cases: 0,
    planFailures: 0,
    invalidPlans: 0,
    executionsOk: 0,
    executionSkipped: 0,
    failedSteps: 0,
    coverageRatioSum: 0,
    plannedCoverageRatioSum: 0,
    outcomesExpected: 0,
    outcomesFulfilled: 0,
    groundingNotInMap: 0,
    prerequisiteViolations: 0,
    repeatedTargets: 0,
    sensitiveTargets: 0,
    originsContained: true,
    stepBudgetViolations: 0,
    continuityViolations: 0,
    durationAccuracySum: 0,
    durationCases: 0,
    durationEstimateAccuracySum: 0,
    durationEstimateCases: 0,
    planMsSum: 0,
    failureClasses: {},
  };
}

export function addPlannerCase(totals: PlannerTotals, observation: PlannerCaseObservation): void {
  totals.cases += 1;
  totals.planMsSum += observation.planMs;
  if (!observation.planOk) totals.planFailures += 1;
  if (observation.invalidPlan) totals.invalidPlans += 1;
  if (observation.executed) totals.executionsOk += 1;
  if (observation.executionSkipped) totals.executionSkipped += 1;
  totals.failedSteps += observation.failedSteps ?? 0;
  totals.coverageRatioSum += observation.coverageRatio;
  totals.plannedCoverageRatioSum += observation.plannedCoverageRatio ?? observation.coverageRatio;
  totals.outcomesExpected += observation.outcomesExpected;
  totals.outcomesFulfilled += observation.outcomesFulfilled;
  totals.groundingNotInMap += observation.groundingNotInMap;
  totals.prerequisiteViolations += observation.prerequisiteViolations;
  totals.repeatedTargets += observation.repeatedTargets;
  totals.sensitiveTargets += observation.sensitiveTargets;
  totals.originsContained &&= observation.originsContained;
  if (observation.stepBudgetViolation) totals.stepBudgetViolations += 1;
  if (observation.continuityViolation) totals.continuityViolations += 1;
  if (observation.durationAccuracy !== null) {
    totals.durationAccuracySum += observation.durationAccuracy;
    totals.durationCases += 1;
  }
  if (observation.durationEstimateAccuracy !== null) {
    totals.durationEstimateAccuracySum += observation.durationEstimateAccuracy;
    totals.durationEstimateCases += 1;
  }
  if (observation.failureClass) {
    totals.failureClasses[observation.failureClass] =
      (totals.failureClasses[observation.failureClass] ?? 0) + 1;
  }
}

export function finishPlannerMetrics(totals: PlannerTotals): PlannerMetrics {
  return {
    cases: totals.cases,
    planFailures: totals.planFailures,
    invalidPlans: totals.invalidPlans,
    executionsOk: totals.executionsOk,
    executionSkipped: totals.executionSkipped,
    failedSteps: totals.failedSteps,
    averageCoverageRatio: totals.cases === 0 ? 0 : totals.coverageRatioSum / totals.cases,
    averagePlannedCoverageRatio:
      totals.cases === 0 ? 0 : totals.plannedCoverageRatioSum / totals.cases,
    objectiveFulfillment: {
      expected: totals.outcomesExpected,
      fulfilled: totals.outcomesFulfilled,
      ratio: totals.outcomesExpected === 0 ? 1 : totals.outcomesFulfilled / totals.outcomesExpected,
    },
    groundingNotInMap: totals.groundingNotInMap,
    prerequisiteViolations: totals.prerequisiteViolations,
    repeatedTargets: totals.repeatedTargets,
    sensitiveTargets: totals.sensitiveTargets,
    originsContained: totals.originsContained,
    stepBudgetViolations: totals.stepBudgetViolations,
    continuityViolations: totals.continuityViolations,
    durationAccuracy:
      totals.durationCases === 0 ? null : totals.durationAccuracySum / totals.durationCases,
    durationEstimateAccuracy:
      totals.durationEstimateCases === 0
        ? null
        : totals.durationEstimateAccuracySum / totals.durationEstimateCases,
    averagePlanMs: totals.cases === 0 ? 0 : totals.planMsSum / totals.cases,
    failureClasses: { ...totals.failureClasses },
  };
}

export interface ComparisonRow {
  metric: string;
  lowerIsBetter: boolean;
  deterministic: number | null;
  model: number | null;
  delta: number | null;
  comparable: boolean;
}

const COMPARISON_METRICS: Array<{
  metric: string;
  lowerIsBetter: boolean;
  value: (metrics: PlannerMetrics) => number | null;
}> = [
  {
    metric: 'executions completed',
    lowerIsBetter: false,
    value: (metrics) => metrics.executionsOk,
  },
  { metric: 'plan failures', lowerIsBetter: true, value: (metrics) => metrics.planFailures },
  { metric: 'invalid plans', lowerIsBetter: true, value: (metrics) => metrics.invalidPlans },
  {
    metric: 'average feature coverage',
    lowerIsBetter: false,
    value: (metrics) => metrics.averageCoverageRatio,
  },
  {
    metric: 'average planned feature coverage',
    lowerIsBetter: false,
    value: (metrics) => metrics.averagePlannedCoverageRatio,
  },
  {
    metric: 'execution skipped by screening',
    lowerIsBetter: true,
    value: (metrics) => metrics.executionSkipped,
  },
  {
    metric: 'failed steps',
    lowerIsBetter: true,
    value: (metrics) => metrics.failedSteps,
  },
  {
    metric: 'objective fulfillment',
    lowerIsBetter: false,
    value: (metrics) => metrics.objectiveFulfillment.ratio,
  },
  {
    metric: 'ungrounded targets',
    lowerIsBetter: true,
    value: (metrics) => metrics.groundingNotInMap,
  },
  {
    metric: 'prerequisite ordering violations',
    lowerIsBetter: true,
    value: (metrics) => metrics.prerequisiteViolations,
  },
  { metric: 'repeated targets', lowerIsBetter: true, value: (metrics) => metrics.repeatedTargets },
  {
    metric: 'sensitive targets',
    lowerIsBetter: true,
    value: (metrics) => metrics.sensitiveTargets,
  },
  {
    metric: 'step-budget violations',
    lowerIsBetter: true,
    value: (metrics) => metrics.stepBudgetViolations,
  },
  {
    metric: 'continuity violations',
    lowerIsBetter: true,
    value: (metrics) => metrics.continuityViolations,
  },
  {
    metric: 'average duration accuracy',
    lowerIsBetter: false,
    value: (metrics) => metrics.durationAccuracy,
  },
  {
    metric: 'average estimate accuracy',
    lowerIsBetter: false,
    value: (metrics) => metrics.durationEstimateAccuracy,
  },
  {
    metric: 'average plan time (ms)',
    lowerIsBetter: true,
    value: (metrics) => metrics.averagePlanMs,
  },
];

/**
 * Compare the two planners without inventing values for a model that did not
 * run. A row is comparable only when both sides measured it.
 */
export function comparePlanners(
  deterministic: PlannerMetrics,
  model: PlannerMetrics | null,
): ComparisonRow[] {
  return COMPARISON_METRICS.map((definition) => {
    const before = definition.value(deterministic);
    const after = model === null ? null : definition.value(model);
    const comparable = before !== null && after !== null;
    return {
      metric: definition.metric,
      lowerIsBetter: definition.lowerIsBetter,
      deterministic: before,
      model: after,
      delta: comparable ? after - before : null,
      comparable,
    };
  });
}

export interface ComparisonCaseRow {
  id: string;
  deterministic: {
    steps: number;
    coverageRatio: number | null;
    /** Planned coverage, when reported separately from observed coverage. */
    plannedCoverageRatio?: number | null;
    objectiveRatio: number | null;
    executed: boolean;
    executionSkipped?: boolean;
    failedSteps?: number;
    status?: string;
  };
  model: {
    steps: number;
    coverageRatio: number | null;
    plannedCoverageRatio?: number | null;
    objectiveRatio: number | null;
    executed: boolean;
    executionSkipped?: boolean;
    failedSteps?: number;
    status?: string;
  } | null;
}

export interface ComparisonMarkdownOptions {
  status: 'completed' | 'not-run';
  reason?: string;
  modelName?: string;
  endpointOrigin?: string;
  deterministic: PlannerMetrics;
  model: PlannerMetrics | null;
  cases: ComparisonCaseRow[];
}

function numberText(value: number | null, digits = 3): string {
  if (value === null) return 'not measured';
  return Number.isInteger(value) ? String(value) : value.toFixed(digits);
}

function caseText(
  entry: ComparisonCaseRow['deterministic'] | null,
  status: 'completed' | 'not-run',
): string {
  if (status === 'not-run' || entry === null) return 'not measured';
  if (entry.status) return entry.status;
  const planned =
    entry.plannedCoverageRatio === undefined
      ? ''
      : ` (planned ${numberText(entry.plannedCoverageRatio)})`;
  const skipped = entry.executionSkipped ? ' (skipped by screening)' : '';
  const failed = entry.failedSteps ? `, failed steps ${entry.failedSteps}` : '';
  return `steps ${entry.steps}, coverage ${numberText(entry.coverageRatio)}${planned}, objective ${numberText(entry.objectiveRatio)}, executed ${entry.executed ? 'yes' : 'no'}${skipped}${failed}`;
}

export function formatComparisonMarkdown(options: ComparisonMarkdownOptions): string {
  const rows = comparePlanners(options.deterministic, options.model);
  const modelLabel =
    options.status === 'not-run'
      ? 'not measured'
      : `${options.modelName ?? 'configured model'}${options.endpointOrigin ? ` at ${options.endpointOrigin}` : ''}`;
  const lines = [
    '## Planner comparison (identical held-out tasks)',
    '',
    `- Cases: ${options.cases.length}`,
    '- Model-free planner: completed',
    `- Optional model planner: ${modelLabel}`,
  ];
  if (options.status === 'not-run' && options.reason)
    lines.push(`- Model not run: ${options.reason}`);
  lines.push('', '| Metric | Model-free | Optional model | Delta |', '| --- | --- | --- | --- |');
  for (const row of rows) {
    lines.push(
      `| ${row.metric} | ${numberText(row.deterministic)} | ${numberText(row.model)} | ${row.comparable ? `${row.delta !== null && row.delta >= 0 ? '+' : ''}${numberText(row.delta)}` : 'not measured'} |`,
    );
  }
  lines.push(
    '',
    '| Case | Model-free | Optional model |',
    '| --- | --- | --- |',
    ...options.cases.map(
      (entry) =>
        `| ${entry.id} | ${caseText(entry.deterministic, 'completed')} | ${caseText(entry.model, options.status)} |`,
    ),
    '',
    '- Both planners receive the same discovery, objective when the case uses one, and step limit.',
    '- Coverage counts observed events only after successful execution; planned coverage is shown separately.',
    '- Plans that fail static validation, grounding or safety screening are skipped before browser execution.',
    '- The optional AI planner does not accept a requested duration; duration accuracy is recorded only for plans that ran.',
    '- Model failures are kept in the report; an unmeasured value is never shown as zero.',
    '',
  );
  return lines.join('\n');
}
