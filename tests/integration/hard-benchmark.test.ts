import {
  aiEndpointIssue,
  aiProviderFromEnv,
  discover,
  planNarrativeDeterministic,
  planWithAi,
  previewProject,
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
  BENCHMARK_EXECUTION_POLICY,
  classifyPlanFailure,
  collectBenchmarkProvenance,
  evaluateSteps,
  evaluationFields,
  failedEvaluation,
  failureDetails,
  sha256Text,
} from '../helpers/hard-benchmark-evaluation.js';
import { actionCounts, planSignature, projectFor, signature } from '../helpers/planning-quality.js';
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
 * Every plan passes static validation, grounding and safety screening before
 * any browser preview starts. Planned coverage is reported separately from
 * observed coverage, and failed or skipped attempts stay in the report.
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

function discoverySummary(
  discovery: DiscoveryResult,
  reproducible: boolean,
  options: typeof discoveryOptions,
) {
  return {
    pages: discovery.pages.length,
    elements: discovery.pages.reduce((sum, page) => sum + page.elements.length, 0),
    reproducible,
    options: { ...options },
    signatureSha256: sha256Text(signature(discovery)),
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

async function planAndEvaluateModel(options: {
  entry: HardCase;
  url: string;
  origin: string;
  discovery: DiscoveryResult;
  reproducible: boolean;
  provider: AiProviderConfig;
  planLimit: number;
  discoveryOptions: typeof discoveryOptions;
}): Promise<{ fixture: Record<string, unknown>; observation: PlannerCaseObservation }> {
  const {
    entry,
    url,
    origin,
    discovery,
    reproducible,
    provider,
    planLimit,
    discoveryOptions: optionsUsed,
  } = options;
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
    const failed = failedEvaluation(entry, failureClass, planMs);
    return {
      fixture: {
        id: entry.id,
        path: entry.path,
        objective: entry.objective,
        goal: modelGoal(entry),
        discovery: discoverySummary(discovery, reproducible, optionsUsed),
        plan: {
          ok: false,
          ms: planMs,
          steps: 0,
          plannerLimit: planLimit,
          failureClass,
          error: failureMessage,
        },
        failure: {
          stage: 'plan',
          classification: failureClass,
          message: failureMessage,
          blockers: [],
          failedStep: null,
          failedSteps: 0,
        },
        ...evaluationFields(failed),
        runtime: { planMs, executionMs: 0, totalMs: planMs },
      },
      observation: failed.observation,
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
    planLimit,
  });
  return {
    fixture: {
      id: entry.id,
      path: entry.path,
      objective: entry.objective,
      goal: modelGoal(entry),
      discovery: discoverySummary(discovery, reproducible, optionsUsed),
      plan: {
        ok: true,
        ms: planMs,
        steps: steps.length,
        plannerLimit: planLimit,
        actions: actionCounts(steps),
        validation: evaluation.validation,
        stepsJson: steps,
      },
      ...evaluationFields(evaluation),
      failure: failureDetails(evaluation),
      runtime: {
        planMs,
        executionMs: evaluation.runtime.executionMs,
        totalMs: planMs + evaluation.runtime.executionMs,
      },
    },
    observation: evaluation.observation,
  };
}

async function referenceFor(entry: HardCase, url: string, origin: string, steps: JourneyStep[]) {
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
  const { events } = await previewProject(projectFor(url, referenceSteps), {
    headed: false,
    allowConsequentialActions: false,
    noSideEffects: true,
  });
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
}

describe.skipIf(!enabled)('hard planning benchmark', () => {
  it('measures every held-out case with the model-free planner and the optional model planner', async () => {
    const startedAt = Date.now();
    const modelProvider = modelRequested ? aiProviderFromEnv() : undefined;
    if (modelRequested && !modelProvider) {
      throw new Error(
        'JOURNEY_AI_BENCH=1 requires JOURNEY_AI_BASE_URL, JOURNEY_AI_API_KEY and JOURNEY_AI_MODEL.',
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
        planLimit,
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
        discovery: discoverySummary(discovery, reproducible, discoveryOptions),
        plan: {
          ms: planMs,
          steps: steps.length,
          plannerLimit: planLimit,
          actions: actionCounts(steps),
          deterministic: planSignature(steps) === planSignature(replanned.steps),
          confidence: narrative.diagnostics.confidence,
          validation: evaluation.validation,
          stepsJson: steps,
        },
        ...evaluationFields(evaluation),
        failure: failureDetails(evaluation),
        runtime: {
          planMs,
          executionMs: evaluation.runtime.executionMs,
          totalMs: planMs + evaluation.runtime.executionMs,
        },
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
          discoveryOptions,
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
      executionSkipped: deterministicMetrics.executionSkipped,
      failedSteps: deterministicMetrics.failedSteps,
      averageCoverageRatio: deterministicMetrics.averageCoverageRatio,
      averageObservedCoverageRatio: deterministicMetrics.averageCoverageRatio,
      averagePlannedCoverageRatio: deterministicMetrics.averagePlannedCoverageRatio,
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
      'Set JOURNEY_AI_BENCH=1 with JOURNEY_AI_BASE_URL, JOURNEY_AI_API_KEY and JOURNEY_AI_MODEL to evaluate a model on the same tasks.';
    const provenance = await collectBenchmarkProvenance({
      discoveryOptions,
      modelProvider,
      startedAt,
    });
    const modelEntry = modelProvider
      ? {
          status: 'completed',
          provider: provenance.model,
          summary: modelMetrics,
          fixtures: modelFixtures,
        }
      : { status: 'not-run', reason: modelReason, summary: null, fixtures: [] };
    const comparison = comparePlanners(deterministicMetrics, modelMetrics);
    const modelById = new Map(modelFixtures.map((fixture) => [String(fixture.id), fixture]));
    const caseRows = fixtures.map((fixture) => {
      const deterministicExecution = fixture.execution as {
        ok?: boolean;
        skipped?: boolean;
        failedSteps?: number;
      };
      const deterministicCoverage = fixture.coverage as { ratio?: number };
      const deterministicPlanned = fixture.plannedCoverage as { ratio?: number };
      const deterministicObjective = fixture.objectiveFulfillment as { ratio?: number };
      const model = modelById.get(String(fixture.id));
      return {
        id: String(fixture.id),
        deterministic: {
          steps: Number((fixture.plan as { steps: number }).steps),
          coverageRatio: deterministicCoverage.ratio ?? null,
          plannedCoverageRatio: deterministicPlanned.ratio ?? null,
          objectiveRatio: deterministicObjective.ratio ?? null,
          executed: deterministicExecution.ok === true,
          executionSkipped: deterministicExecution.skipped === true,
          failedSteps: deterministicExecution.failedSteps ?? 0,
        },
        model: model
          ? model.plan && (model.plan as { ok?: boolean }).ok === false
            ? {
                steps: 0,
                coverageRatio: null,
                plannedCoverageRatio: null,
                objectiveRatio: null,
                executed: false,
                executionSkipped: false,
                failedSteps: 0,
                status: `failed (${String((model.plan as { failureClass: string }).failureClass)})`,
              }
            : {
                steps: Number((model.plan as { steps: number }).steps),
                coverageRatio: (model.coverage as { ratio: number }).ratio,
                plannedCoverageRatio: (model.plannedCoverage as { ratio: number }).ratio,
                objectiveRatio: (model.objectiveFulfillment as { ratio: number }).ratio,
                executed: (model.execution as { ok: boolean }).ok === true,
                executionSkipped: (model.execution as { skipped?: boolean }).skipped === true,
                failedSteps: (model.execution as { failedSteps?: number }).failedSteps ?? 0,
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
        ...provenance,
        taskSet: 'HARD_CASES',
        taskCount: HARD_CASES.length,
        objectives: HARD_CASES.map((entry) => ({
          id: entry.id,
          objective: entry.objective,
          passedToPlanner: entry.useGoal,
          targetDurationMs: entry.targetDurationMs ?? null,
          maxSteps: entry.maxSteps,
        })),
        sharedDiscovery: true,
        sameObjective: true,
        sameStepLimit: true,
        stepBudget: {
          evaluatedPerCase: true,
          plannerLimitRule: '40 steps when targetDurationMs > 15000, otherwise 24',
        },
        durationConstraint: {
          appliedToModelFree: true,
          appliedToModel: false,
          note: 'The optional model planner accepts no requested duration.',
        },
        executionPolicy: BENCHMARK_EXECUTION_POLICY,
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
        `- Execution skipped by screening: ${summary.executionSkipped}`,
        `- Failed steps: ${summary.failedSteps}`,
        `- Average observed feature coverage: ${(summary.averageCoverageRatio * 100).toFixed(1)}%`,
        `- Average planned feature coverage: ${(summary.averagePlannedCoverageRatio * 100).toFixed(1)}%`,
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
    for (const fixture of fixtures) {
      expect((fixture.screening as { evaluated: boolean }).evaluated).toBe(true);
      const execution = fixture.execution as { ok: boolean; skipped?: boolean };
      if (execution.skipped) {
        expect((fixture.screening as { allowed: boolean }).allowed).toBe(false);
        expect((fixture.failure as { stage: string }).stage).toBe('screening');
      }
      if (!execution.ok) {
        expect((fixture.observedCoverage as { ratio: number }).ratio).toBe(0);
        expect(fixture.failure).not.toBeNull();
      }
    }
  }, 1_800_000);
});
