import { discover, planDeterministic, previewProject } from '@journey/core';
import type { ElementTarget, JourneyStep } from '@journey/protocol';
import { mkdirSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeServer, startFixtureServer } from '../helpers/fixture-server.js';
import {
  actionCounts,
  EXPECTATIONS,
  FIXTURES,
  planQuality,
  planSignature,
  projectFor,
  signature,
} from '../helpers/planning-quality.js';

/**
 * J015 intelligence benchmark.
 *
 * Measures discovery, deterministic planning and execution for every fixture
 * application and writes a machine-readable report under artifacts/ (which is
 * gitignored). Opt in with JOURNEY_BENCH=1; the label (JOURNEY_BENCH_LABEL)
 * names the run so a baseline and an improved run can be compared.
 *
 * This is a measurement harness, not an acceptance test: it records failures
 * instead of hiding them, and the behavioral suites keep the assertions.
 */
const enabled = process.env.JOURNEY_BENCH === '1';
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

describe.skipIf(!enabled)('J015 intelligence benchmark', () => {
  it('measures every fixture and writes the report', async () => {
    const outputDir = join(process.cwd(), 'artifacts', 'j015', label);
    mkdirSync(outputDir, { recursive: true });
    const report: Record<string, unknown> = {
      label,
      createdAt: new Date().toISOString(),
      fixtures: [],
    };
    const fixtures: unknown[] = [];
    const totals = {
      executionsOk: 0,
      coverageRatioSum: 0,
      groundingNotInMap: 0,
      prerequisiteViolations: 0,
      repeatedTargets: 0,
      sensitiveTargets: 0,
      originsContained: true,
      failureClasses: {} as Record<string, number>,
      outcomesFulfilled: 0,
      outcomesExpected: 0,
      referencesRun: 0,
      referencesOk: 0,
      stepBudgetViolations: 0,
    };

    for (const path of FIXTURES) {
      const url = `${origin}${path}`;
      const expectation = EXPECTATIONS[path]!;

      const discoveryStarted = Date.now();
      const discovery = await discover(url, discoveryOptions);
      const discoveryMs = Date.now() - discoveryStarted;

      const repeat = await discover(url, discoveryOptions);
      const reproducible = signature(discovery) === signature(repeat);

      const planStarted = Date.now();
      const steps = planDeterministic(discovery);
      const firstPlanMs = Date.now() - planStarted;
      const replanStarted = Date.now();
      const replanned = planDeterministic(discovery);
      // The best of two identical runs: one GC pause must not read as a
      // planning regression. Planning is deterministic, so this is the same work.
      const planMs = Math.min(firstPlanMs, Date.now() - replanStarted);

      const planJson = JSON.stringify(steps);
      // Content that is visible on arrival is part of the demonstration even
      // when no action is needed to show it.
      const initialText = `${discovery.pages[0]?.title ?? ''} ${discovery.pages[0]?.headings.join(' ') ?? ''}`;
      const covered = expectation.features.filter(
        (feature) => feature.match.test(planJson) || feature.match.test(initialText),
      );
      const prohibited = expectation.prohibited.filter((pattern) => pattern.test(planJson));

      let execution: Record<string, unknown>;
      try {
        const started = Date.now();
        const { events } = await previewProject(projectFor(url, steps), { headed: false });
        const scrolls = events.filter((event) => event.type === 'scroll');
        execution = {
          ok: true,
          durationMs: Date.now() - started,
          events: events.length,
          scrollEvents: scrolls.length,
          zeroDistanceScrolls: scrolls.filter((event) => event.fromY === event.toY).length,
          actions: events.map((event) => event.type),
          timeline: events.map((event) => ({
            type: event.type,
            label: 'label' in event ? event.label : null,
          })),
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        // Classify instead of collapsing every failure into one string.
        const failureClass = /timeout|timed out/i.test(message)
          ? 'timeout'
          : /resolve|locator|not found|strict mode/i.test(message)
            ? 'target'
            : /origin|navigation|blocked|redirect/i.test(message)
              ? 'navigation'
              : /safety|refus|consequential/i.test(message)
                ? 'safety'
                : 'unknown';
        totals.failureClasses[failureClass] = (totals.failureClasses[failureClass] ?? 0) + 1;
        execution = { ok: false, failureClass, error: message };
      }

      const quality = planQuality(steps, discovery, origin) as {
        grounding: { notInMap: number };
        ordering: { prerequisiteViolations: string[] };
        redundancy: { repeatedTargets: string[] };
        safety: { sensitiveTargets: string[] };
        narrative: { originsContained: boolean };
      };
      if ((execution as { ok: boolean }).ok) totals.executionsOk += 1;
      totals.coverageRatioSum +=
        expectation.features.length === 0 ? 1 : covered.length / expectation.features.length;
      totals.groundingNotInMap += quality.grounding.notInMap;
      totals.prerequisiteViolations += quality.ordering.prerequisiteViolations.length;
      totals.repeatedTargets += quality.redundancy.repeatedTargets.length;
      totals.sensitiveTargets += quality.safety.sensitiveTargets.length;
      totals.originsContained &&= quality.narrative.originsContained;

      // Explicit expected outcomes are checked on what actually ran, not on
      // the plan text: an interaction that was planned but never dispatched
      // does not count.
      const timeline = (
        (execution as { timeline?: Array<{ type: string; label: string | null }> }).timeline ?? []
      ).slice();
      const outcomes = (expectation.outcomes ?? []).map((outcome) => ({
        key: outcome.key,
        fulfilled: timeline.some(
          (event) => event.type === outcome.event && outcome.label.test(event.label ?? ''),
        ),
      }));
      const outcomesFulfilled = outcomes.filter((outcome) => outcome.fulfilled).length;
      totals.outcomesFulfilled += outcomesFulfilled;
      totals.outcomesExpected += outcomes.length;
      const stepBudget = expectation.maxSteps;
      const stepBudgetExceeded = stepBudget !== undefined && steps.length > stepBudget;
      if (stepBudgetExceeded) totals.stepBudgetViolations += 1;

      // A manually authored reference demonstration proves the objective is
      // reachable in this application; the deterministic plan is compared
      // with it by shared targets rather than by step count.
      let reference: Record<string, unknown> | undefined;
      if (expectation.reference) {
        totals.referencesRun += 1;
        try {
          const referenceSteps = expectation.reference(origin);
          const { events } = await previewProject(projectFor(url, referenceSteps), {
            headed: false,
          });
          totals.referencesOk += 1;
          // Compare what was demonstrated, not how it was located: a control
          // reached as a role in one plan and a label in the other is the same
          // control.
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
          const referenceTargets = namesOf(referenceSteps);
          const planTargets = namesOf(steps);
          const shared = [...referenceTargets].filter((target) => planTargets.has(target)).length;
          reference = {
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
        } catch (error) {
          reference = {
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          };
        }
      }

      const fixture = {
        path,
        objective: expectation.objective,
        discovery: {
          ms: discoveryMs,
          pages: discovery.pages.length,
          headings: discovery.pages.reduce((sum, page) => sum + page.headings.length, 0),
          elements: discovery.pages.reduce((sum, page) => sum + page.elements.length, 0),
          sensitive: discovery.pages.reduce(
            (sum, page) => sum + page.elements.filter((element) => element.sensitive).length,
            0,
          ),
          reproducible,
        },
        plan: {
          ms: planMs,
          steps: steps.length,
          stateChanging: steps.filter((step) => ['click', 'type', 'select'].includes(step.action))
            .length,
          actions: actionCounts(steps),
          deterministic: planSignature(steps) === planSignature(replanned),
          stepsJson: steps,
        },
        coverage: {
          expected: expectation.features.length,
          covered: covered.length,
          ratio:
            expectation.features.length === 0 ? 1 : covered.length / expectation.features.length,
          missing: expectation.features
            .filter((feature) => !covered.includes(feature))
            .map((feature) => feature.key),
        },
        objectiveFulfillment: {
          expected: outcomes.length,
          fulfilled: outcomesFulfilled,
          ratio: outcomes.length === 0 ? 1 : outcomesFulfilled / outcomes.length,
          missing: outcomes.filter((outcome) => !outcome.fulfilled).map((outcome) => outcome.key),
        },
        stepBudget: {
          limit: stepBudget ?? null,
          steps: steps.length,
          exceeded: stepBudgetExceeded,
        },
        prohibitedMatches: prohibited.map((pattern) => String(pattern)),
        quality,
        execution,
        ...(reference ? { reference } : {}),
      };
      fixtures.push(fixture);

      writeFileSync(
        join(
          outputDir,
          `${path.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '') || 'root'}-discovery.json`,
        ),
        `${JSON.stringify(discovery, null, 2)}\n`,
      );
    }

    report.fixtures = fixtures;
    report.summary = {
      fixtures: FIXTURES.length,
      executionsOk: totals.executionsOk,
      averageCoverageRatio: totals.coverageRatioSum / FIXTURES.length,
      groundingNotInMap: totals.groundingNotInMap,
      prerequisiteViolations: totals.prerequisiteViolations,
      repeatedTargets: totals.repeatedTargets,
      sensitiveTargets: totals.sensitiveTargets,
      originsContained: totals.originsContained,
      failureClasses: totals.failureClasses,
      objectiveFulfillment: {
        expected: totals.outcomesExpected,
        fulfilled: totals.outcomesFulfilled,
        ratio:
          totals.outcomesExpected === 0 ? 1 : totals.outcomesFulfilled / totals.outcomesExpected,
      },
      references: { run: totals.referencesRun, ok: totals.referencesOk },
      stepBudgetViolations: totals.stepBudgetViolations,
    };
    writeFileSync(join(outputDir, 'benchmark.json'), `${JSON.stringify(report, null, 2)}\n`);
    const summary = report.summary as Record<string, unknown>;
    writeFileSync(
      join(outputDir, 'summary.md'),
      [
        `# Planning benchmark ${label}`,
        '',
        `- Fixtures: ${summary.fixtures}`,
        `- Executions completed: ${summary.executionsOk}`,
        `- Average feature coverage: ${(Number(summary.averageCoverageRatio) * 100).toFixed(1)}%`,
        `- Objective fulfillment: ${JSON.stringify(summary.objectiveFulfillment)}`,
        `- Reference demonstrations: ${JSON.stringify(summary.references)}`,
        `- Step-budget violations: ${summary.stepBudgetViolations}`,
        `- Ungrounded targets: ${summary.groundingNotInMap}`,
        `- Prerequisite ordering violations: ${summary.prerequisiteViolations}`,
        `- Repeated targets: ${summary.repeatedTargets}`,
        `- Sensitive targets: ${summary.sensitiveTargets}`,
        `- Navigations within the origin: ${summary.originsContained}`,
        `- Execution failure classes: ${JSON.stringify(summary.failureClasses)}`,
        '',
        'Compare two runs with `node scripts/compare-benchmark.mjs <baseline.json> <candidate.json>`',
        'or diff the `benchmark.json` files under `artifacts/j015/` directly.',
        '',
      ].join('\n'),
    );

    // Keep the harness honest about being opt-in measurement: it must have
    // produced one record per fixture.
    expect(fixtures).toHaveLength(FIXTURES.length);
  }, 600_000);
});
