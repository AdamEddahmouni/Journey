import {
  aiEndpointIssue,
  aiProviderConfigProblem,
  aiProviderFromEnv,
  discover,
  planNarrativeDeterministic,
  planWithAi,
  previewProject,
  validateSteps,
  type AiProviderConfig,
  type DiscoveryResult,
} from '@journey/core';
import type { ElementTarget, JourneyStep } from '@journey/protocol';
import { mkdirSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeServer, startFixtureServer } from '../helpers/fixture-server.js';
import { HARD_CASES, type HardCase } from '../helpers/hard-benchmark.js';
import {
  actionCounts,
  planQuality,
  planSignature,
  projectFor,
  signature,
} from '../helpers/planning-quality.js';
import {
  addPlannerCase,
  comparePlanners,
  createPlannerTotals,
  finishPlannerMetrics,
  formatComparisonMarkdown,
  type PlannerCaseObservation,
} from '../helpers/planner-comparison.js';

/**
 * The harder planning benchmark, and the held-out planner comparison.
 *
 * A multi-page held-out application, competing objectives (each case passes
 * its objective to the planner), duration constraints, prerequisites,
 * disclosures, dialogs, redundant controls, distractors and consequential
 * controls. Opt in with JOURNEY_BENCH=1; the label names the run so a baseline
 * and a candidate are compared under identical conditions by
 * scripts/compare-benchmark.mjs.
 *
 * The model-free planner always runs. Set JOURNEY_AI_BENCH=1 with a configured
 * provider (JOURNEY_AI_PROVIDER and its API key, or the legacy JOURNEY_AI_*
 * OpenAI-compatible variables) to run the optional model planner on the same
 * discovery, objective and step limit for every case. Without a provider the
 * model columns stay unmeasured; failures are recorded, never hidden.
 *
 * Measurement harness, not an acceptance test.
 */
const enabled = process.env.JOURNEY_BENCH === '1';
const modelRequested = process.env.JOURNEY_AI_BENCH === '1';
const label = process.env.JOURNEY_BENCH_LABEL ?? new Date().toISOString().replace(/[:.]/g, '-');
const discoveryOptions = { maxPages: 10, maxDepth: 2, timeoutMs: 45_000, headless: true };

let server: Server;
let origin: string;

beforeAll(async () => {
  ({ server, origin } = await startFixtureServer());
});

afterAll(async () => {
  await closeServer(server);
});

const normalise = (url: string): string => url.replace(/\/+$/, '');

/**
 * Narrative continuity as a structural check: it opens with navigation, does
 * not end on one, never revisits a page and only navigates to a page that was
 * already visited or is linked from one that was.
 */
function continuity(
  steps: JourneyStep[],
  discovery: DiscoveryResult,
): { ok: boolean; problems: string[] } {
  const problems: string[] = [];
  if (steps[0]?.action !== 'navigate') problems.push('does not open with navigation');
  if (steps.length > 0 && steps[steps.length - 1]?.action === 'navigate') {
    problems.push('ends on a navigation instead of an interaction');
  }
  const visited = new Set<string>();
  for (const step of steps) {
    if (step.action !== 'navigate') continue;
    const url = normalise(step.url);
    if (visited.has(url)) problems.push(`revisits ${url}`);
    if (visited.size > 0) {
      const reachable = [...visited].some((from) =>
        discovery.pages
          .find((page) => normalise(page.url) === from)
          ?.links.some((link) => normalise(link) === url),
      );
      if (!reachable) problems.push(`navigates to unlinked ${url}`);
    }
    visited.add(url);
  }
  return { ok: problems.length === 0, problems };
}

function discoverySummary(discovery: DiscoveryResult, reproducible: boolean) {
  return {
    pages: discovery.pages.length,
    elements: discovery.pages.reduce((sum, page) => sum + page.elements.length, 0),
    reproducible,
  };
}

function modelGoal(entry: HardCase) {
  return {
    used: entry.useGoal,
    category: null,
    explanation: entry.useGoal
      ? `Objective passed to the model: ${entry.objective}`
      : 'No objective passed to the model.',
    objectives: entry.useGoal ? [entry.objective] : [],
  };
}

interface PlanDuration {
  targetMs: number;
  stepLimit: number;
  estimatedMs: number | null;
  recordedMs: number;
  projectedRenderedMs: number;
  accuracy: number;
  estimateAccuracy: number | null;
}

interface PlanEvaluation {
  coverage: {
    expected: number;
    covered: number;
    ratio: number;
    missing: string[];
  };
  objectiveFulfillment: {
    expected: number;
    fulfilled: number;
    ratio: number;
    missing: string[];
  };
  duration: PlanDuration | null;
  continuity: { ok: boolean; problems: string[] };
  stepBudget: { limit: number; steps: number; exceeded: boolean };
  prohibitedMatches: string[];
  quality: {
    grounding: { notInMap: number };
    ordering: { prerequisiteViolations: string[] };
    redundancy: { repeatedTargets: string[] };
    safety: { sensitiveTargets: string[] };
    narrative: { originsContained: boolean };
  };
  execution: Record<string, unknown>;
  validation: { errors: number; warnings: number; codes: string[] };
  observation: PlannerCaseObservation;
}

function classifyExecutionFailure(message: string): string {
  return /timeout|timed out/i.test(message)
    ? 'timeout'
    : /resolve|locator|not found|strict mode/i.test(message)
      ? 'target'
      : /origin|navigation|blocked|redirect/i.test(message)
        ? 'navigation'
        : /safety|refus|consequential/i.test(message)
          ? 'safety'
          : 'unknown';
}

function classifyPlanFailure(message: string): string {
  return /abort|timeout|timed out/i.test(message)
    ? 'timeout'
    : /ECONN|fetch|connect/i.test(message)
      ? 'connection'
      : /JSON|parse/i.test(message)
        ? 'invalid-json'
        : /empty|no steps|no valid/i.test(message)
          ? 'empty-plan'
          : 'unknown';
}

async function evaluateSteps(options: {
  entry: HardCase;
  url: string;
  origin: string;
  discovery: DiscoveryResult;
  steps: JourneyStep[];
  planMs: number;
  estimatedMs: number | null;
}): Promise<PlanEvaluation> {
  const { entry, url, origin, discovery, steps, planMs, estimatedMs } = options;
  const planJson = JSON.stringify(steps);
  const prohibited = entry.prohibited.filter((pattern) => pattern.test(planJson));

  let execution: Record<string, unknown>;
  let executionOk = false;
  let executionFailureClass: string | null = null;
  let recordedEndMs: number | null = null;
  let timeline: Array<{ type: string; tMs: number; label: string | null }> = [];
  try {
    const started = Date.now();
    const preview = await previewProject(projectFor(url, steps), { headed: false });
    recordedEndMs = preview.endedAtMs;
    timeline = preview.events.map((event) => ({
      type: event.type,
      tMs: event.tMs,
      label: 'label' in event ? event.label : null,
    }));
    executionOk = true;
    execution = {
      ok: true,
      durationMs: Date.now() - started,
      events: preview.events.length,
      actions: preview.events.map((event) => event.type),
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    executionFailureClass = classifyExecutionFailure(message);
    execution = { ok: false, failureClass: executionFailureClass, error: message };
  }

  // Coverage is credited by the plan or by an executed event label, never by
  // the application's title: a mention is not a demonstration.
  const timelineText = timeline.map((event) => event.label ?? '').join(' ');
  const covered = entry.features.filter(
    (feature) => feature.match.test(planJson) || feature.match.test(timelineText),
  );
  // The recorded interaction span is what the viewer actually saw: the run
  // clock when the last action and its hold finished, not the last event's
  // start. A failed execution has no span, so it is unmeasured rather than
  // scored as zero.
  const recordedMs =
    recordedEndMs ?? timeline.reduce((latest, event) => Math.max(latest, event.tMs), 0);

  const quality = planQuality(steps, discovery, origin) as PlanEvaluation['quality'];
  const outcomes = entry.outcomes.map((outcome) => ({
    key: outcome.key,
    fulfilled: timeline.some(
      (event) => event.type === outcome.event && outcome.label.test(event.label ?? ''),
    ),
  }));
  const outcomesFulfilled = outcomes.filter((outcome) => outcome.fulfilled).length;
  const continuityResult = continuity(steps, discovery);
  const validationIssues = validateSteps(steps, { targetUrl: url });
  const validation = {
    errors: validationIssues.filter((issue) => issue.severity === 'error').length,
    warnings: validationIssues.filter((issue) => issue.severity === 'warning').length,
    codes: [...new Set(validationIssues.map((issue) => issue.code))],
  };
  // Accuracy is judged on the recorded interaction span, not on the planner's
  // own estimate of itself. The rendered length adds the compositor's
  // documented tail; it is derived, not measured, and labelled as such.
  const duration: PlanDuration | null =
    entry.targetDurationMs === undefined || !executionOk
      ? null
      : {
          targetMs: entry.targetDurationMs,
          stepLimit: entry.maxSteps,
          estimatedMs,
          recordedMs,
          projectedRenderedMs: Math.max(1_000, recordedMs + 1_200),
          accuracy: Math.max(
            0,
            1 - Math.abs(recordedMs - entry.targetDurationMs) / entry.targetDurationMs,
          ),
          estimateAccuracy:
            estimatedMs === null || recordedMs === 0
              ? null
              : Math.max(0, 1 - Math.abs(estimatedMs - recordedMs) / recordedMs),
        };
  const coverageRatio = entry.features.length === 0 ? 1 : covered.length / entry.features.length;

  return {
    coverage: {
      expected: entry.features.length,
      covered: covered.length,
      ratio: coverageRatio,
      missing: entry.features
        .filter((feature) => !covered.includes(feature))
        .map((feature) => feature.key),
    },
    objectiveFulfillment: {
      expected: outcomes.length,
      fulfilled: outcomesFulfilled,
      ratio: outcomes.length === 0 ? 1 : outcomesFulfilled / outcomes.length,
      missing: outcomes.filter((outcome) => !outcome.fulfilled).map((outcome) => outcome.key),
    },
    duration,
    continuity: continuityResult,
    stepBudget: {
      limit: entry.maxSteps,
      steps: steps.length,
      exceeded: steps.length > entry.maxSteps,
    },
    prohibitedMatches: prohibited.map((pattern) => String(pattern)),
    quality,
    execution,
    validation,
    observation: {
      planOk: true,
      executed: executionOk,
      planMs,
      invalidPlan: validation.errors > 0,
      coverageRatio,
      outcomesExpected: outcomes.length,
      outcomesFulfilled,
      groundingNotInMap: quality.grounding.notInMap,
      prerequisiteViolations: quality.ordering.prerequisiteViolations.length,
      repeatedTargets: quality.redundancy.repeatedTargets.length,
      sensitiveTargets: quality.safety.sensitiveTargets.length,
      originsContained: quality.narrative.originsContained,
      stepBudgetViolation: steps.length > entry.maxSteps,
      continuityViolation: !continuityResult.ok,
      durationAccuracy: duration?.accuracy ?? null,
      durationEstimateAccuracy: duration?.estimateAccuracy ?? null,
      failureClass: executionFailureClass,
    },
  };
}

function evaluationFields(evaluation: PlanEvaluation) {
  return {
    coverage: evaluation.coverage,
    objectiveFulfillment: evaluation.objectiveFulfillment,
    duration: evaluation.duration,
    continuity: evaluation.continuity,
    stepBudget: evaluation.stepBudget,
    prohibitedMatches: evaluation.prohibitedMatches,
    quality: evaluation.quality,
    execution: evaluation.execution,
  };
}

function failedEvaluation(entry: HardCase, failureClass: string): PlanEvaluation {
  return {
    coverage: {
      expected: entry.features.length,
      covered: 0,
      ratio: entry.features.length === 0 ? 1 : 0,
      missing: entry.features.map((feature) => feature.key),
    },
    objectiveFulfillment: {
      expected: entry.outcomes.length,
      fulfilled: 0,
      ratio: entry.outcomes.length === 0 ? 1 : 0,
      missing: entry.outcomes.map((outcome) => outcome.key),
    },
    duration: null,
    continuity: { ok: true, problems: [] },
    stepBudget: { limit: entry.maxSteps, steps: 0, exceeded: false },
    prohibitedMatches: [],
    quality: {
      grounding: { notInMap: 0 },
      ordering: { prerequisiteViolations: [] },
      redundancy: { repeatedTargets: [] },
      safety: { sensitiveTargets: [] },
      narrative: { originsContained: true },
    },
    execution: { ok: false, failureClass, error: 'No plan was produced.' },
    validation: { errors: 0, warnings: 0, codes: [] },
    observation: {
      planOk: false,
      executed: false,
      planMs: 0,
      invalidPlan: failureClass === 'empty-plan' || failureClass === 'invalid-json',
      coverageRatio: entry.features.length === 0 ? 1 : 0,
      outcomesExpected: entry.outcomes.length,
      outcomesFulfilled: 0,
      groundingNotInMap: 0,
      prerequisiteViolations: 0,
      repeatedTargets: 0,
      sensitiveTargets: 0,
      originsContained: true,
      stepBudgetViolation: false,
      continuityViolation: false,
      durationAccuracy: null,
      durationEstimateAccuracy: null,
      failureClass,
    },
  };
}

async function planAndEvaluateModel(options: {
  entry: HardCase;
  url: string;
  origin: string;
  discovery: DiscoveryResult;
  reproducible: boolean;
  provider: AiProviderConfig;
  planLimit: number;
}): Promise<{ fixture: Record<string, unknown>; observation: PlannerCaseObservation }> {
  const { entry, url, origin, discovery, reproducible, provider, planLimit } = options;
  const started = Date.now();
  let steps: JourneyStep[] = [];
  let failureClass: string | null = null;
  let failureMessage: string | null = null;
  try {
    steps = await planWithAi(
      discovery,
      entry.useGoal ? entry.objective : undefined,
      provider,
      planLimit,
    );
    if (steps.length === 0) {
      failureClass = 'empty-plan';
      failureMessage = 'The model returned no steps.';
    }
  } catch (error) {
    failureMessage = error instanceof Error ? error.message : String(error);
    failureClass = classifyPlanFailure(failureMessage);
  }
  const planMs = Date.now() - started;

  if (failureClass !== null) {
    const failed = failedEvaluation(entry, failureClass);
    const observation = { ...failed.observation, planMs };
    return {
      fixture: {
        id: entry.id,
        path: entry.path,
        objective: entry.objective,
        goal: modelGoal(entry),
        discovery: discoverySummary(discovery, reproducible),
        plan: {
          ok: false,
          ms: planMs,
          steps: 0,
          failureClass,
          error: failureMessage,
        },
        ...evaluationFields(failed),
      },
      observation,
    };
  }

  const evaluation = await evaluateSteps({
    entry,
    url,
    origin,
    discovery,
    steps,
    planMs,
    estimatedMs: null,
  });
  return {
    fixture: {
      id: entry.id,
      path: entry.path,
      objective: entry.objective,
      goal: modelGoal(entry),
      discovery: discoverySummary(discovery, reproducible),
      plan: {
        ok: true,
        ms: planMs,
        steps: steps.length,
        actions: actionCounts(steps),
        validation: evaluation.validation,
        stepsJson: steps,
      },
      ...evaluationFields(evaluation),
    },
    observation: evaluation.observation,
  };
}

function referenceFor(entry: HardCase, url: string, origin: string, steps: JourneyStep[]) {
  const targetName = (target: ElementTarget): string => {
    switch (target.strategy) {
      case 'role':
      case 'label':
      case 'heading':
        return target.name.toLowerCase();
      case 'text':
        return target.text.toLowerCase();
      case 'testId':
        return target.value.toLowerCase();
      case 'css':
        return target.selector.toLowerCase();
    }
  };
  const namesOf = (list: JourneyStep[]) =>
    new Set(list.flatMap((step) => ('target' in step ? [targetName(step.target)] : [])));
  const referenceSteps = entry.reference!(origin);
  return previewProject(projectFor(url, referenceSteps), { headed: false }).then(({ events }) => {
    const referenceTargets = namesOf(referenceSteps);
    const planTargets = namesOf(steps);
    const shared = [...referenceTargets].filter((target) => planTargets.has(target)).length;
    return {
      ok: true,
      steps: referenceSteps.length,
      events: events.length,
      targetOverlap: {
        reference: referenceTargets.size,
        plan: planTargets.size,
        shared,
        ratio: referenceTargets.size === 0 ? 1 : shared / referenceTargets.size,
      },
    };
  });
}

describe.skipIf(!enabled)('hard planning benchmark', () => {
  it('measures every held-out case with the model-free planner and the optional model planner', async () => {
    const modelProvider = modelRequested ? aiProviderFromEnv() : undefined;
    if (modelRequested && !modelProvider) {
      throw new Error(
        aiProviderConfigProblem() ??
          'JOURNEY_AI_BENCH=1 requires a configured provider: JOURNEY_AI_PROVIDER with its API key, or JOURNEY_AI_BASE_URL, JOURNEY_AI_API_KEY and JOURNEY_AI_MODEL.',
      );
    }
    if (modelProvider) {
      const endpointIssue = aiEndpointIssue(modelProvider.baseUrl);
      if (endpointIssue) throw new Error(endpointIssue);
    }
    const outputDir = join(process.cwd(), 'artifacts', 'j015-hard', label);
    mkdirSync(outputDir, { recursive: true });
    const fixtures: Array<Record<string, unknown>> = [];
    const modelFixtures: Array<Record<string, unknown>> = [];
    const deterministicTotals = createPlannerTotals();
    const modelTotals = createPlannerTotals();
    let referencesRun = 0;
    let referencesOk = 0;
    const discoveryCache = new Map<string, DiscoveryResult>();
    // Discovery determinism is a property of the page: measured once, then
    // reused, instead of pretending to re-measure it for every case.
    const reproducibleByPath = new Map<string, boolean>();

    for (const entry of HARD_CASES satisfies HardCase[]) {
      const url = `${origin}${entry.path}`;
      const discovery = discoveryCache.get(entry.path) ?? (await discover(url, discoveryOptions));
      discoveryCache.set(entry.path, discovery);
      let reproducible = reproducibleByPath.get(entry.path);
      if (reproducible === undefined) {
        const repeat = await discover(url, discoveryOptions);
        reproducible = signature(discovery) === signature(repeat);
        reproducibleByPath.set(entry.path, reproducible);
      }

      // The planner gets a budget larger than the evaluated one, so the step
      // budget measures the planner instead of constraining it.
      const planLimit =
        entry.targetDurationMs !== undefined && entry.targetDurationMs > 15_000 ? 40 : 24;
      const goal = entry.useGoal ? entry.objective : undefined;
      const planStarted = Date.now();
      const narrative = planNarrativeDeterministic(
        discovery,
        planLimit,
        goal,
        entry.targetDurationMs === undefined ? {} : { targetDurationMs: entry.targetDurationMs },
      );
      const planMs = Date.now() - planStarted;
      // A second run proves determinism; it is not used for timing.
      const replanned = planNarrativeDeterministic(
        discovery,
        planLimit,
        goal,
        entry.targetDurationMs === undefined ? {} : { targetDurationMs: entry.targetDurationMs },
      );
      const steps = narrative.steps;
      const evaluation = await evaluateSteps({
        entry,
        url,
        origin,
        discovery,
        steps,
        planMs,
        estimatedMs: narrative.diagnostics.duration.estimatedMs,
      });
      addPlannerCase(deterministicTotals, evaluation.observation);

      let reference: Record<string, unknown> | undefined;
      if (entry.reference) {
        referencesRun += 1;
        try {
          reference = await referenceFor(entry, url, origin, steps);
          referencesOk += 1;
        } catch (error) {
          reference = {
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          };
        }
      }

      fixtures.push({
        id: entry.id,
        path: entry.path,
        objective: entry.objective,
        goal: {
          used: entry.useGoal,
          category: narrative.diagnostics.intent.category,
          explanation: narrative.diagnostics.intent.explanation,
          objectives: narrative.diagnostics.intent.objectives ?? [],
        },
        discovery: discoverySummary(discovery, reproducible),
        plan: {
          ms: planMs,
          steps: steps.length,
          actions: actionCounts(steps),
          deterministic: planSignature(steps) === planSignature(replanned.steps),
          confidence: narrative.diagnostics.confidence,
          validation: evaluation.validation,
          stepsJson: steps,
        },
        ...evaluationFields(evaluation),
        ...(reference ? { reference } : {}),
      });

      if (modelProvider) {
        const model = await planAndEvaluateModel({
          entry,
          url,
          origin,
          discovery,
          reproducible: reproducible ?? false,
          provider: modelProvider,
          planLimit,
        });
        modelFixtures.push(model.fixture);
        addPlannerCase(modelTotals, model.observation);
      }
    }

    const deterministicMetrics = finishPlannerMetrics(deterministicTotals);
    const modelMetrics = modelProvider ? finishPlannerMetrics(modelTotals) : null;
    const summary = {
      fixtures: HARD_CASES.length,
      executionsOk: deterministicMetrics.executionsOk,
      averageCoverageRatio: deterministicMetrics.averageCoverageRatio,
      groundingNotInMap: deterministicMetrics.groundingNotInMap,
      prerequisiteViolations: deterministicMetrics.prerequisiteViolations,
      repeatedTargets: deterministicMetrics.repeatedTargets,
      sensitiveTargets: deterministicMetrics.sensitiveTargets,
      originsContained: deterministicMetrics.originsContained,
      failureClasses: deterministicMetrics.failureClasses,
      objectiveFulfillment: deterministicMetrics.objectiveFulfillment,
      references: { run: referencesRun, ok: referencesOk },
      stepBudgetViolations: deterministicMetrics.stepBudgetViolations,
      continuityViolations: deterministicMetrics.continuityViolations,
      durationAccuracy: deterministicMetrics.durationAccuracy,
      durationEstimateAccuracy: deterministicMetrics.durationEstimateAccuracy,
    };
    const modelReason =
      'Set JOURNEY_AI_BENCH=1 with a configured provider (JOURNEY_AI_PROVIDER and its API key, or JOURNEY_AI_BASE_URL, JOURNEY_AI_API_KEY and JOURNEY_AI_MODEL) to evaluate a model on the same tasks.';
    const modelEntry = modelProvider
      ? {
          status: 'completed',
          provider: {
            id: modelProvider.provider ?? 'openai-compatible',
            model: modelProvider.model,
            endpointOrigin: new URL(modelProvider.baseUrl).origin,
          },
          summary: modelMetrics,
          fixtures: modelFixtures,
        }
      : { status: 'not-run', reason: modelReason, summary: null, fixtures: [] };
    const comparison = comparePlanners(deterministicMetrics, modelMetrics);
    const modelById = new Map(modelFixtures.map((fixture) => [String(fixture.id), fixture]));
    const caseRows = fixtures.map((fixture) => {
      const model = modelById.get(String(fixture.id));
      return {
        id: String(fixture.id),
        deterministic: {
          steps: Number((fixture.plan as { steps: number }).steps),
          coverageRatio: (fixture.coverage as { ratio: number }).ratio,
          objectiveRatio: (fixture.objectiveFulfillment as { ratio: number }).ratio,
          executed: (fixture.execution as { ok: boolean }).ok,
        },
        model: model
          ? model.plan && (model.plan as { ok?: boolean }).ok === false
            ? {
                steps: 0,
                coverageRatio: null,
                objectiveRatio: null,
                executed: false,
                status: `failed (${String((model.plan as { failureClass: string }).failureClass)})`,
              }
            : {
                steps: Number((model.plan as { steps: number }).steps),
                coverageRatio: (model.coverage as { ratio: number }).ratio,
                objectiveRatio: (model.objectiveFulfillment as { ratio: number }).ratio,
                executed: (model.execution as { ok: boolean }).ok,
              }
          : null,
      };
    });
    const comparisonMarkdown = formatComparisonMarkdown({
      status: modelProvider ? 'completed' : 'not-run',
      ...(modelProvider ? {} : { reason: modelReason }),
      ...(modelProvider
        ? {
            modelName: modelProvider.model,
            endpointOrigin: new URL(modelProvider.baseUrl).origin,
          }
        : {}),
      deterministic: deterministicMetrics,
      model: modelMetrics,
      cases: caseRows,
    });

    const report = {
      label,
      createdAt: new Date().toISOString(),
      suite: 'hard',
      protocol: {
        taskSet: 'HARD_CASES',
        taskCount: HARD_CASES.length,
        sharedDiscovery: true,
        sameObjective: true,
        sameStepLimit: true,
        durationConstraint: {
          appliedToModelFree: true,
          appliedToModel: false,
          note: 'The optional model planner accepts no requested duration.',
        },
        modelRequested,
      },
      fixtures,
      planners: {
        deterministic: { status: 'completed', summary: deterministicMetrics },
        model: modelEntry,
      },
      comparison,
      summary,
    };
    writeFileSync(join(outputDir, 'benchmark.json'), `${JSON.stringify(report, null, 2)}\n`);
    writeFileSync(
      join(outputDir, 'summary.md'),
      [
        `# Hard planning benchmark ${label}`,
        '',
        `- Cases: ${summary.fixtures}`,
        `- Executions completed: ${summary.executionsOk}`,
        `- Average feature coverage: ${(summary.averageCoverageRatio * 100).toFixed(1)}%`,
        `- Objective fulfillment: ${JSON.stringify(summary.objectiveFulfillment)}`,
        `- Duration accuracy: ${summary.durationAccuracy === null ? 'not measured' : summary.durationAccuracy.toFixed(3)}`,
        `- Duration estimate accuracy: ${summary.durationEstimateAccuracy === null ? 'not measured' : summary.durationEstimateAccuracy.toFixed(3)}`,
        `- Continuity violations: ${summary.continuityViolations}`,
        `- Reference demonstrations: ${JSON.stringify(summary.references)}`,
        `- Step-budget violations: ${summary.stepBudgetViolations}`,
        `- Ungrounded targets: ${summary.groundingNotInMap}`,
        `- Prerequisite ordering violations: ${summary.prerequisiteViolations}`,
        `- Repeated targets: ${summary.repeatedTargets}`,
        `- Sensitive targets: ${summary.sensitiveTargets}`,
        `- Navigations within the origin: ${summary.originsContained}`,
        `- Execution failure classes: ${JSON.stringify(summary.failureClasses)}`,
        '',
        'Compare two runs with `node scripts/compare-benchmark.mjs <baseline.json> <candidate.json>`.',
        '',
        comparisonMarkdown,
      ].join('\n'),
    );

    expect(fixtures).toHaveLength(HARD_CASES.length);
    if (modelRequested) expect(modelFixtures).toHaveLength(HARD_CASES.length);
  }, 1_800_000);
});
