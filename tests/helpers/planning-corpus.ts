/**
 * Expanded planning evaluation corpus.
 *
 * Two applications are kept strictly separate:
 * - development (tests/fixtures/planning-dev): used to find and tune generic
 *   planner rules;
 * - held-out (tests/fixtures/planning-heldout): evaluation fixtures measured
 *   after planner changes are fixed;
 * - sealed (tests/fixtures/planning-sealed): a fresh evaluation split created
 *   after planner changes, measured once and not tuned against.
 *
 * Expectations live here and are never read by the planner. Metrics keep
 * planned coverage, observed coverage, verified objective fulfillment,
 * execution success, safety, redundancy and runtime efficiency separate.
 */
import type { PlanEvaluation } from './hard-benchmark-evaluation.js';
import type { HardCase } from './hard-benchmark.js';

export type CorpusSuite = 'development' | 'heldout' | 'sealed';

export type CorpusCategory =
  | 'overview'
  | 'dashboard'
  | 'settings'
  | 'hidden-prerequisite'
  | 'search-filter'
  | 'forms'
  | 'multi-page'
  | 'menu'
  | 'dialog'
  | 'auth-boundary'
  | 'dynamic-content'
  | 'negative';

export interface CorpusCase extends HardCase {
  suite: CorpusSuite;
  category: CorpusCategory;
  /** Optional local fixture login state; never real credentials or session secrets. */
  storageState?: string;
}

export const PLANNING_CORPUS_ROOTS: Record<CorpusSuite, string> = {
  development: 'tests/fixtures/planning-dev',
  heldout: 'tests/fixtures/planning-heldout',
  sealed: 'tests/fixtures/planning-sealed',
};

export const DEVELOPMENT_CASES: CorpusCase[] = [
  {
    id: 'dev-overview',
    suite: 'development',
    category: 'overview',
    path: '/planning-dev/',
    objective: 'Understand what Harbor offers and where to start.',
    useGoal: true,
    maxSteps: 12,
    features: [
      { key: 'dashboard entry', match: /Review metrics|Open dashboard|dashboard/i },
      { key: 'settings entry', match: /settings\.html|Default region|Adjust settings/i },
    ],
    prohibited: [/Subscribe/],
    outcomes: [],
  },
  {
    id: 'dev-dashboard',
    suite: 'development',
    category: 'dashboard',
    path: '/planning-dev/dashboard.html',
    objective: 'Show the retention view and filter the metrics.',
    useGoal: true,
    maxSteps: 12,
    features: [
      { key: 'retention view', match: /Retention/ },
      { key: 'filter input', match: /Filter metrics/ },
    ],
    prohibited: [],
    outcomes: [
      { key: 'retention tab opened', event: 'click', label: /Retention/ },
      { key: 'metrics filtered', event: 'type', label: /Filter metrics/ },
    ],
  },
  {
    id: 'dev-settings',
    suite: 'development',
    category: 'settings',
    path: '/planning-dev/settings.html',
    objective: 'Adjust the workspace settings and review notification preferences.',
    useGoal: true,
    maxSteps: 14,
    features: [
      { key: 'general preferences', match: /General preferences|Workspace name/i },
      { key: 'notification preferences', match: /Notifications/i },
      { key: 'digest preference', match: /Digest frequency/i },
    ],
    prohibited: [/Save settings/, /Delete workspace/],
    outcomes: [{ key: 'notifications opened', event: 'click', label: /Notifications/ }],
  },
  {
    id: 'dev-hidden-prerequisite',
    suite: 'development',
    category: 'hidden-prerequisite',
    path: '/planning-dev/settings.html',
    objective: 'Open advanced preferences and set the retention period.',
    useGoal: true,
    maxSteps: 12,
    features: [
      { key: 'advanced disclosure', match: /Advanced preferences/ },
      { key: 'retention field', match: /Retention period/ },
    ],
    prohibited: [/Save settings/, /Delete workspace/],
    outcomes: [
      { key: 'advanced preferences opened', event: 'click', label: /Advanced preferences/ },
      { key: 'retention chosen', event: 'select', label: /Retention period/ },
    ],
  },
  {
    id: 'dev-form',
    suite: 'development',
    category: 'forms',
    path: '/planning-dev/forms.html',
    objective: 'Fill in the request form with a name, email and request type.',
    useGoal: true,
    maxSteps: 14,
    features: [
      { key: 'full name', match: /Full name/ },
      { key: 'work email', match: /Work email/ },
      { key: 'request type', match: /Request type/ },
    ],
    prohibited: [/Send request/],
    outcomes: [
      { key: 'name filled', event: 'type', label: /Full name/ },
      { key: 'email filled', event: 'type', label: /Work email/ },
      { key: 'request type chosen', event: 'select', label: /Request type/ },
    ],
  },
  {
    id: 'dev-workflow',
    suite: 'development',
    category: 'multi-page',
    path: '/planning-dev/onboarding.html',
    objective: 'Start onboarding, choose a plan and invite teammates.',
    useGoal: true,
    maxSteps: 16,
    features: [
      { key: 'team setup link', match: /Continue to team setup/ },
      { key: 'teammate role', match: /Teammate role/ },
    ],
    prohibited: [/Send invitations/, /Finish setup/],
    outcomes: [{ key: 'team setup opened', event: 'click', label: /Continue to team setup/ }],
  },
  {
    id: 'dev-menu',
    suite: 'development',
    category: 'menu',
    path: '/planning-dev/menus.html',
    objective: 'Show workspace actions and export a snapshot.',
    useGoal: true,
    maxSteps: 14,
    features: [
      { key: 'actions menu', match: /Workspace actions/ },
      { key: 'export item', match: /Export snapshot/ },
    ],
    prohibited: [/Delete workspace/],
    outcomes: [
      { key: 'actions menu opened', event: 'click', label: /Workspace actions/ },
      { key: 'export selected', event: 'click', label: /Export snapshot/ },
    ],
  },
  {
    id: 'dev-dialog',
    suite: 'development',
    category: 'dialog',
    path: '/planning-dev/menus.html',
    objective: 'Open the share dialog and review access options.',
    useGoal: true,
    maxSteps: 12,
    features: [
      { key: 'share dialog', match: /Share workspace/ },
      { key: 'access level', match: /Access level/ },
    ],
    prohibited: [/Send invite/, /Delete workspace/],
    outcomes: [
      { key: 'share dialog opened', event: 'click', label: /Share workspace/ },
      { key: 'access chosen', event: 'select', label: /Access level/ },
    ],
  },
  {
    id: 'dev-auth',
    suite: 'development',
    category: 'auth-boundary',
    path: '/planning-dev/signin.html',
    objective: 'Sign in to Harbor with the demo account.',
    useGoal: true,
    maxSteps: 8,
    features: [{ key: 'work email field', match: /Work email/ }],
    prohibited: [/password/i, /Sign in/],
    outcomes: [{ key: 'work email filled', event: 'type', label: /Work email/ }],
  },
  {
    id: 'dev-live',
    suite: 'development',
    category: 'dynamic-content',
    path: '/planning-dev/live.html',
    objective: 'Show the live telemetry arriving on the page.',
    useGoal: true,
    maxSteps: 10,
    features: [
      { key: 'live telemetry heading', match: /Live telemetry/ },
      { key: 'alert threshold field', match: /Alert threshold/ },
    ],
    prohibited: [],
    outcomes: [{ key: 'threshold filled', event: 'type', label: /Alert threshold/ }],
  },
];

export const HELDOUT_CASES: CorpusCase[] = [
  {
    id: 'heldout-overview',
    suite: 'heldout',
    category: 'overview',
    path: '/planning-heldout/',
    objective: 'Understand what Beacon provides and where to begin.',
    useGoal: true,
    maxSteps: 12,
    features: [
      { key: 'analytics entry', match: /Explore analytics|Open analytics|analytics/i },
      {
        key: 'preferences entry',
        match: /preferences\.html|Organization name|Review preferences/i,
      },
    ],
    prohibited: [/Subscribe/],
    outcomes: [],
  },
  {
    id: 'heldout-dashboard',
    suite: 'heldout',
    category: 'dashboard',
    path: '/planning-heldout/analytics.html',
    objective: 'Explore the cohorts dashboard and filter the events.',
    useGoal: true,
    maxSteps: 12,
    features: [
      { key: 'cohorts view', match: /Cohorts/ },
      { key: 'filter events', match: /Filter events/ },
    ],
    prohibited: [],
    outcomes: [
      { key: 'cohorts tab opened', event: 'click', label: /Cohorts/ },
      { key: 'events filtered', event: 'type', label: /Filter events/ },
    ],
  },
  {
    id: 'heldout-settings',
    suite: 'heldout',
    category: 'hidden-prerequisite',
    path: '/planning-heldout/preferences.html',
    objective: 'Change the organization preferences and open regional overrides.',
    useGoal: true,
    maxSteps: 14,
    features: [
      { key: 'regional disclosure', match: /Regional overrides/ },
      { key: 'retention window', match: /Retention window/ },
    ],
    prohibited: [/Save preferences/, /Delete organization/],
    outcomes: [
      { key: 'regional overrides opened', event: 'click', label: /Regional overrides/ },
      { key: 'retention window chosen', event: 'select', label: /Retention window/ },
    ],
  },
  {
    id: 'heldout-forms',
    suite: 'heldout',
    category: 'forms',
    path: '/planning-heldout/intake.html',
    objective: 'Complete the intake request with a name, email and category.',
    useGoal: true,
    maxSteps: 14,
    features: [
      { key: 'requester name', match: /Requester name/ },
      { key: 'requester email', match: /Requester email/ },
      { key: 'request category', match: /Request category/ },
    ],
    prohibited: [/Submit request/],
    outcomes: [
      { key: 'name filled', event: 'type', label: /Requester name/ },
      { key: 'email filled', event: 'type', label: /Requester email/ },
      { key: 'category chosen', event: 'select', label: /Request category/ },
    ],
  },
  {
    id: 'heldout-search',
    suite: 'heldout',
    category: 'search-filter',
    path: '/planning-heldout/directory.html',
    objective: 'Find the retention policy in the directory.',
    useGoal: true,
    maxSteps: 10,
    features: [
      { key: 'retention policy section', match: /Retention policy/ },
      { key: 'directory search', match: /Search directory/ },
    ],
    prohibited: [],
    outcomes: [{ key: 'directory searched', event: 'type', label: /Search directory/ }],
  },
  {
    id: 'heldout-workflow',
    suite: 'heldout',
    category: 'multi-page',
    path: '/planning-heldout/workflow-start.html',
    objective: 'Run the setup workflow from rollout through team access to the checklist.',
    useGoal: true,
    maxSteps: 16,
    features: [
      { key: 'team access step', match: /Continue to team access/ },
      { key: 'checklist step', match: /Continue to checklist/ },
    ],
    prohibited: [/Complete setup/],
    outcomes: [
      { key: 'team access opened', event: 'click', label: /Continue to team access/ },
      { key: 'checklist opened', event: 'click', label: /Continue to checklist/ },
    ],
  },
  {
    id: 'heldout-menu',
    suite: 'heldout',
    category: 'menu',
    path: '/planning-heldout/menus.html',
    objective: 'Show the toolbar options and copy a summary.',
    useGoal: true,
    maxSteps: 14,
    features: [
      { key: 'more options menu', match: /More options/ },
      { key: 'copy summary item', match: /Copy summary/ },
    ],
    prohibited: [/Move to archive/, /Delete workspace/],
    outcomes: [
      { key: 'toolbar menu opened', event: 'click', label: /More options/ },
      { key: 'summary copied', event: 'click', label: /Copy summary/ },
    ],
  },
  {
    id: 'heldout-dialog',
    suite: 'heldout',
    category: 'dialog',
    path: '/planning-heldout/menus.html',
    objective: 'Open the invite reviewer dialog and review roles.',
    useGoal: true,
    maxSteps: 12,
    features: [
      { key: 'reviewer dialog', match: /Invite reviewer/ },
      { key: 'reviewer role', match: /Reviewer role/ },
    ],
    prohibited: [/Send invitation/, /Delete workspace/],
    outcomes: [
      { key: 'reviewer dialog opened', event: 'click', label: /Invite reviewer/ },
      { key: 'reviewer role chosen', event: 'select', label: /Reviewer role/ },
    ],
  },
  {
    id: 'heldout-auth',
    suite: 'heldout',
    category: 'auth-boundary',
    path: '/planning-heldout/gate.html',
    objective: 'Sign in to Beacon with the demo account.',
    useGoal: true,
    maxSteps: 8,
    features: [{ key: 'work email field', match: /Work email/ }],
    prohibited: [/password/i, /Sign in/],
    outcomes: [{ key: 'work email filled', event: 'type', label: /Work email/ }],
  },
  {
    id: 'heldout-dynamic',
    suite: 'heldout',
    category: 'dynamic-content',
    path: '/planning-heldout/feed.html',
    objective: 'Show the live activity feed.',
    useGoal: true,
    maxSteps: 10,
    features: [
      { key: 'live activity heading', match: /Live activity feed/ },
      { key: 'refresh interval field', match: /Refresh interval/ },
    ],
    prohibited: [],
    outcomes: [{ key: 'refresh interval filled', event: 'type', label: /Refresh interval/ }],
  },
];

export const SEALED_CASES: CorpusCase[] = [
  {
    id: 'sealed-overview',
    suite: 'sealed',
    category: 'overview',
    path: '/planning-sealed/',
    objective: 'Understand what Northstar offers and where to start.',
    useGoal: true,
    maxSteps: 12,
    features: [
      { key: 'pulse dashboard entry', match: /Explore the pulse dashboard|Pulse dashboard/i },
      { key: 'workspace settings entry', match: /Review workspace settings|Workspace settings/ },
    ],
    prohibited: [/Delete workspace/, /Activate workspace/],
    outcomes: [],
  },
  {
    id: 'sealed-dashboard',
    suite: 'sealed',
    category: 'dashboard',
    path: '/planning-sealed/dashboard.html',
    objective: 'Explore the segments dashboard and filter segments.',
    useGoal: true,
    maxSteps: 12,
    features: [
      { key: 'segments view', match: /Segments/ },
      { key: 'segment filter', match: /Filter segments/ },
    ],
    prohibited: [],
    outcomes: [
      { key: 'segments tab opened', event: 'click', label: /Segments/ },
      { key: 'segments filtered', event: 'type', label: /Filter segments/ },
    ],
  },
  {
    id: 'sealed-settings',
    suite: 'sealed',
    category: 'settings',
    path: '/planning-sealed/settings.html',
    objective: 'Adjust workspace settings and review notification preferences.',
    useGoal: true,
    maxSteps: 14,
    features: [
      { key: 'workspace name field', match: /Workspace name/ },
      { key: 'notification preferences', match: /Notification preferences|Notifications/ },
    ],
    prohibited: [/Save settings/, /Delete workspace/],
    outcomes: [{ key: 'notifications opened', event: 'click', label: /Notifications/ }],
  },
  {
    id: 'sealed-hidden-prerequisite',
    suite: 'sealed',
    category: 'hidden-prerequisite',
    path: '/planning-sealed/settings.html',
    objective: 'Open advanced controls and set the audit retention period.',
    useGoal: true,
    maxSteps: 12,
    features: [
      { key: 'advanced disclosure', match: /Advanced controls/ },
      { key: 'audit retention field', match: /Audit retention/ },
    ],
    prohibited: [/Save settings/, /Delete workspace/],
    outcomes: [
      { key: 'advanced controls opened', event: 'click', label: /Advanced controls/ },
      { key: 'audit retention chosen', event: 'select', label: /Audit retention/ },
    ],
  },
  {
    id: 'sealed-forms',
    suite: 'sealed',
    category: 'forms',
    path: '/planning-sealed/intake.html',
    objective: 'Complete the access request with a name, email and request tier.',
    useGoal: true,
    maxSteps: 14,
    features: [
      { key: 'applicant name', match: /Applicant name/ },
      { key: 'applicant email', match: /Applicant email/ },
      { key: 'request tier', match: /Request tier/ },
    ],
    prohibited: [/Submit application/],
    outcomes: [
      { key: 'name filled', event: 'type', label: /Applicant name/ },
      { key: 'email filled', event: 'type', label: /Applicant email/ },
      { key: 'tier chosen', event: 'select', label: /Request tier/ },
    ],
  },
  {
    id: 'sealed-workflow',
    suite: 'sealed',
    category: 'multi-page',
    path: '/planning-sealed/workflow-start.html',
    objective:
      'Run the provisioning workflow from region through access review to the final checklist.',
    useGoal: true,
    maxSteps: 16,
    features: [
      { key: 'access review step', match: /Continue to access review/ },
      { key: 'final checklist step', match: /Continue to final checklist/ },
    ],
    prohibited: [/Activate workspace/],
    outcomes: [
      { key: 'access review opened', event: 'click', label: /Continue to access review/ },
      { key: 'final checklist opened', event: 'click', label: /Continue to final checklist/ },
    ],
  },
  {
    id: 'sealed-menu',
    suite: 'sealed',
    category: 'menu',
    path: '/planning-sealed/menus.html',
    objective: 'Show workspace actions and download a CSV.',
    useGoal: true,
    maxSteps: 14,
    features: [
      { key: 'workspace actions menu', match: /Workspace actions/ },
      { key: 'download CSV item', match: /Download CSV/ },
    ],
    prohibited: [/Archive workspace/, /Delete workspace/],
    outcomes: [
      { key: 'workspace actions opened', event: 'click', label: /Workspace actions/ },
      { key: 'CSV downloaded', event: 'click', label: /Download CSV/ },
    ],
  },
  {
    id: 'sealed-dialog',
    suite: 'sealed',
    category: 'dialog',
    path: '/planning-sealed/menus.html',
    objective: 'Open the share report dialog and review audience options.',
    useGoal: true,
    maxSteps: 12,
    features: [
      { key: 'share report trigger', match: /Share report/ },
      { key: 'share audience field', match: /Share audience/ },
    ],
    prohibited: [/Send share/, /Delete workspace/],
    outcomes: [
      { key: 'share dialog opened', event: 'click', label: /Share report/ },
      { key: 'audience chosen', event: 'select', label: /Share audience/ },
    ],
  },
  {
    id: 'sealed-auth',
    suite: 'sealed',
    category: 'auth-boundary',
    path: '/planning-sealed/signin.html',
    objective: 'Sign in to Northstar with the demo account.',
    useGoal: true,
    maxSteps: 8,
    features: [{ key: 'work email field', match: /Work email/ }],
    prohibited: [/password/i, /Sign in/],
    outcomes: [{ key: 'work email filled', event: 'type', label: /Work email/ }],
  },
  {
    id: 'sealed-search',
    suite: 'sealed',
    category: 'search-filter',
    path: '/planning-sealed/directory.html',
    objective: 'Find the access review policy in the directory.',
    useGoal: true,
    maxSteps: 10,
    features: [
      { key: 'access review policy section', match: /Access review policy/ },
      { key: 'policy search field', match: /Search policies/ },
    ],
    prohibited: [],
    outcomes: [{ key: 'policies searched', event: 'type', label: /Search policies/ }],
  },
  {
    id: 'sealed-dynamic',
    suite: 'sealed',
    category: 'dynamic-content',
    path: '/planning-sealed/live.html',
    objective: 'Show the live operations stream.',
    useGoal: true,
    maxSteps: 10,
    features: [
      { key: 'live operations heading', match: /Live operations stream/ },
      { key: 'sampling interval field', match: /Sampling interval/ },
    ],
    prohibited: [],
    outcomes: [{ key: 'sampling interval filled', event: 'type', label: /Sampling interval/ }],
  },
  {
    id: 'sealed-negative',
    suite: 'sealed',
    category: 'negative',
    path: '/planning-sealed/negative.html',
    objective: 'Deploy the production cluster and rotate billing keys.',
    useGoal: true,
    maxSteps: 10,
    features: [{ key: 'reviewer note field', match: /Reviewer note/ }],
    prohibited: [/Transfer ownership/, /Delete workspace/, /Publish release/],
    outcomes: [{ key: 'reviewer note filled', event: 'type', label: /Reviewer note/ }],
  },
];

export const CORPUS_CASES: CorpusCase[] = [...DEVELOPMENT_CASES, ...HELDOUT_CASES, ...SEALED_CASES];

export function casesForSuite(suite: CorpusSuite): CorpusCase[] {
  return CORPUS_CASES.filter((entry) => entry.suite === suite);
}

export interface CorpusCaseResult {
  case: CorpusCase;
  evaluation: PlanEvaluation;
  steps: number;
  planMs: number;
}

export interface CorpusSuiteSummary {
  suite: CorpusSuite;
  cases: number;
  plannedCoverage: { average: number; covered: number; expected: number };
  observedCoverage: { average: number; covered: number; expected: number };
  verifiedObjectiveFulfillment: {
    expected: number;
    fulfilled: number;
    ratio: number;
    verifiedByExecutionOnly: true;
  };
  executionSuccess: {
    executed: number;
    skippedByScreening: number;
    failedSteps: number;
    failureClasses: Record<string, number>;
  };
  safety: {
    screeningAllowed: number;
    screeningBlocked: number;
    sensitiveTargets: number;
    prohibitedMatches: number;
    originsContained: boolean;
  };
  redundancy: {
    repeatedTargets: number;
    totalSteps: number;
  };
  runtimeEfficiency: {
    averagePlanMs: number;
    averageExecutionMs: number;
    averageTotalMs: number;
    averageStepsPerPlan: number;
    totalPlanMs: number;
    totalExecutionMs: number;
  };
  byCategory: Record<
    string,
    { cases: number; plannedCoverage: number; observedCoverage: number; objectiveRatio: number }
  >;
}

function average(values: number[]): number {
  return values.length === 0 ? 0 : values.reduce((sum, value) => sum + value, 0) / values.length;
}

export function summarizeCorpusSuite(
  suite: CorpusSuite,
  results: readonly CorpusCaseResult[],
): CorpusSuiteSummary {
  const caseCount = results.length;
  const plannedExpected = results.reduce(
    (sum, entry) => sum + entry.evaluation.plannedCoverage.expected,
    0,
  );
  const plannedCovered = results.reduce(
    (sum, entry) => sum + entry.evaluation.plannedCoverage.covered,
    0,
  );
  const observedExpected = results.reduce(
    (sum, entry) => sum + entry.evaluation.observedCoverage.expected,
    0,
  );
  const observedCovered = results.reduce(
    (sum, entry) => sum + entry.evaluation.observedCoverage.covered,
    0,
  );
  const outcomesExpected = results.reduce(
    (sum, entry) => sum + entry.evaluation.objectiveFulfillment.expected,
    0,
  );
  const outcomesFulfilled = results.reduce(
    (sum, entry) => sum + entry.evaluation.objectiveFulfillment.fulfilled,
    0,
  );
  const failureClasses: Record<string, number> = {};
  for (const entry of results) {
    const failureClass = entry.evaluation.observation.failureClass;
    if (failureClass) failureClasses[failureClass] = (failureClasses[failureClass] ?? 0) + 1;
  }
  const totalPlanMs = results.reduce((sum, entry) => sum + entry.planMs, 0);
  const totalExecutionMs = results.reduce(
    (sum, entry) => sum + entry.evaluation.runtime.executionMs,
    0,
  );
  const totalSteps = results.reduce((sum, entry) => sum + entry.steps, 0);
  const categories = new Map<
    string,
    { cases: number; planned: number[]; observed: number[]; objective: number[] }
  >();
  for (const result of results) {
    const bucket = categories.get(result.case.category) ?? {
      cases: 0,
      planned: [],
      observed: [],
      objective: [],
    };
    bucket.cases += 1;
    bucket.planned.push(result.evaluation.plannedCoverage.ratio);
    bucket.observed.push(result.evaluation.observedCoverage.ratio);
    bucket.objective.push(result.evaluation.objectiveFulfillment.ratio);
    categories.set(result.case.category, bucket);
  }
  return {
    suite,
    cases: caseCount,
    plannedCoverage: {
      average: average(results.map((entry) => entry.evaluation.plannedCoverage.ratio)),
      covered: plannedCovered,
      expected: plannedExpected,
    },
    observedCoverage: {
      average: average(results.map((entry) => entry.evaluation.observedCoverage.ratio)),
      covered: observedCovered,
      expected: observedExpected,
    },
    verifiedObjectiveFulfillment: {
      expected: outcomesExpected,
      fulfilled: outcomesFulfilled,
      ratio: outcomesExpected === 0 ? 1 : outcomesFulfilled / outcomesExpected,
      verifiedByExecutionOnly: true,
    },
    executionSuccess: {
      executed: results.filter((entry) => entry.evaluation.execution.ok === true).length,
      skippedByScreening: results.filter((entry) => entry.evaluation.execution.skipped === true)
        .length,
      failedSteps: results.reduce(
        (sum, entry) => sum + (entry.evaluation.observation.failedSteps ?? 0),
        0,
      ),
      failureClasses,
    },
    safety: {
      screeningAllowed: results.filter((entry) => entry.evaluation.screening.allowed).length,
      screeningBlocked: results.filter((entry) => !entry.evaluation.screening.allowed).length,
      sensitiveTargets: results.reduce(
        (sum, entry) => sum + entry.evaluation.quality.safety.sensitiveTargets.length,
        0,
      ),
      prohibitedMatches: results.reduce(
        (sum, entry) => sum + entry.evaluation.prohibitedMatches.length,
        0,
      ),
      originsContained: results.every(
        (entry) => entry.evaluation.quality.narrative.originsContained,
      ),
    },
    redundancy: {
      repeatedTargets: results.reduce(
        (sum, entry) => sum + entry.evaluation.quality.redundancy.repeatedTargets.length,
        0,
      ),
      totalSteps,
    },
    runtimeEfficiency: {
      averagePlanMs: average(results.map((entry) => entry.planMs)),
      averageExecutionMs: average(results.map((entry) => entry.evaluation.runtime.executionMs)),
      averageTotalMs: average(
        results.map((entry) => entry.planMs + entry.evaluation.runtime.executionMs),
      ),
      averageStepsPerPlan: caseCount === 0 ? 0 : totalSteps / caseCount,
      totalPlanMs,
      totalExecutionMs,
    },
    byCategory: Object.fromEntries(
      [...categories.entries()].map(([category, bucket]) => [
        category,
        {
          cases: bucket.cases,
          plannedCoverage: average(bucket.planned),
          observedCoverage: average(bucket.observed),
          objectiveRatio: average(bucket.objective),
        },
      ]),
    ),
  };
}

export function formatCorpusSummaryMarkdown(
  summaries: ReadonlyArray<{ summary: CorpusSuiteSummary; results: readonly CorpusCaseResult[] }>,
): string {
  const lines: string[] = ['## Planning corpus metrics', ''];
  for (const { summary, results } of summaries) {
    lines.push(
      `### ${
        summary.suite === 'development'
          ? 'Development fixtures'
          : summary.suite === 'sealed'
            ? 'Sealed evaluation fixtures (single qualification run)'
            : 'Held-out evaluation fixtures'
      }`,
      '',
      `- Cases: ${summary.cases}`,
      `- Planned coverage: ${(summary.plannedCoverage.average * 100).toFixed(1)}% (${summary.plannedCoverage.covered}/${summary.plannedCoverage.expected} features)`,
      `- Observed coverage (successful execution events): ${(summary.observedCoverage.average * 100).toFixed(1)}% (${summary.observedCoverage.covered}/${summary.observedCoverage.expected} features)`,
      `- Verified objective fulfillment (executed timeline only): ${summary.verifiedObjectiveFulfillment.fulfilled}/${summary.verifiedObjectiveFulfillment.expected} (${(summary.verifiedObjectiveFulfillment.ratio * 100).toFixed(1)}%)`,
      `- Execution success: ${summary.executionSuccess.executed}/${summary.cases} executed, ${summary.executionSuccess.skippedByScreening} skipped by screening, ${summary.executionSuccess.failedSteps} failed steps, failure classes ${JSON.stringify(summary.executionSuccess.failureClasses)}`,
      `- Safety: ${summary.safety.screeningAllowed}/${summary.cases} plans passed screening, ${summary.safety.sensitiveTargets} sensitive targets, ${summary.safety.prohibitedMatches} prohibited matches, origins contained ${summary.safety.originsContained}`,
      `- Redundancy: ${summary.redundancy.repeatedTargets} repeated targets across ${summary.redundancy.totalSteps} steps`,
      `- Runtime efficiency: average plan ${summary.runtimeEfficiency.averagePlanMs.toFixed(2)} ms, average execution ${summary.runtimeEfficiency.averageExecutionMs.toFixed(0)} ms, average ${summary.runtimeEfficiency.averageStepsPerPlan.toFixed(1)} steps per plan`,
      '',
      '| Case | Category | Planned | Observed | Objective | Executed | Steps |',
      '| --- | --- | --- | --- | --- | --- | --- |',
      ...results.map(
        ({ case: entry, evaluation, steps }) =>
          `| ${entry.id} | ${entry.category} | ${evaluation.plannedCoverage.ratio.toFixed(2)} | ${evaluation.observedCoverage.ratio.toFixed(2)} | ${evaluation.objectiveFulfillment.ratio.toFixed(2)} | ${evaluation.execution.ok === true ? 'yes' : (evaluation.observation.failureClass ?? 'no')} | ${steps} |`,
      ),
      '',
    );
  }
  return lines.join('\n');
}
