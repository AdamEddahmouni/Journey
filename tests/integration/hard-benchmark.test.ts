import {
  discover,
  planNarrativeDeterministic,
  previewProject,
  type DiscoveryResult,
  type NarrativePlan,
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

/**
 * The harder planning benchmark.
 *
 * A multi-page held-out application, competing objectives (each case passes
 * its objective to the planner), duration constraints, prerequisites,
 * disclosures, dialogs, redundant controls, distractors and consequential
 * controls. Opt in with JOURNEY_BENCH=1; the label names the run so a baseline
 * and a candidate are compared under identical conditions by
 * scripts/compare-benchmark.mjs.
 *
 * Measurement harness, not an acceptance test: failures are recorded.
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

describe.skipIf(!enabled)('hard planning benchmark', () => {
  it('measures every case and writes the report', async () => {
    const outputDir = join(process.cwd(), 'artifacts', 'j015-hard', label);
    mkdirSync(outputDir, { recursive: true });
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
      continuityViolations: 0,
      durationAccuracySum: 0,
      durationEstimateAccuracySum: 0,
      durationCases: 0,
    };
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
      const planStarted = Date.now();
      const narrative: NarrativePlan = planNarrativeDeterministic(
        discovery,
        planLimit,
        entry.useGoal ? entry.objective : undefined,
        entry.targetDurationMs === undefined ? {} : { targetDurationMs: entry.targetDurationMs },
      );
      const planMs = Date.now() - planStarted;
      // A second run proves determinism; it is not used for timing.
      const replanned = planNarrativeDeterministic(
        discovery,
        planLimit,
        entry.useGoal ? entry.objective : undefined,
        entry.targetDurationMs === undefined ? {} : { targetDurationMs: entry.targetDurationMs },
      );
      const steps = narrative.steps;

      const planJson = JSON.stringify(steps);
      const prohibited = entry.prohibited.filter((pattern) => pattern.test(planJson));

      let execution: Record<string, unknown>;
      let executionOk = false;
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

      // Coverage is credited by the plan or by an executed event label, never
      // by the application's title: a mention is not a demonstration.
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

      const quality = planQuality(steps, discovery, origin) as {
        grounding: { notInMap: number };
        ordering: { prerequisiteViolations: string[] };
        redundancy: { repeatedTargets: string[] };
        safety: { sensitiveTargets: string[] };
        narrative: { originsContained: boolean };
      };
      const outcomes = entry.outcomes.map((outcome) => ({
        key: outcome.key,
        fulfilled: timeline.some(
          (event) => event.type === outcome.event && outcome.label.test(event.label ?? ''),
        ),
      }));
      const outcomesFulfilled = outcomes.filter((outcome) => outcome.fulfilled).length;
      const continuityResult = continuity(steps, discovery);
      // Accuracy is judged on the recorded interaction span, not on the
      // planner's own estimate of itself. The rendered length adds the
      // compositor's documented tail; it is derived, not measured, and labelled
      // as such.
      const duration =
        entry.targetDurationMs === undefined || !executionOk
          ? null
          : {
              targetMs: entry.targetDurationMs,
              stepLimit: entry.maxSteps,
              estimatedMs: narrative.diagnostics.duration.estimatedMs,
              recordedMs,
              projectedRenderedMs: Math.max(1_000, recordedMs + 1_200),
              accuracy: Math.max(
                0,
                1 - Math.abs(recordedMs - entry.targetDurationMs) / entry.targetDurationMs,
              ),
              estimateAccuracy:
                recordedMs === 0
                  ? 0
                  : Math.max(
                      0,
                      1 -
                        Math.abs(narrative.diagnostics.duration.estimatedMs - recordedMs) /
                          recordedMs,
                    ),
            };

      if ((execution as { ok: boolean }).ok) totals.executionsOk += 1;
      totals.coverageRatioSum +=
        entry.features.length === 0 ? 1 : covered.length / entry.features.length;
      totals.groundingNotInMap += quality.grounding.notInMap;
      totals.prerequisiteViolations += quality.ordering.prerequisiteViolations.length;
      totals.repeatedTargets += quality.redundancy.repeatedTargets.length;
      totals.sensitiveTargets += quality.safety.sensitiveTargets.length;
      totals.originsContained &&= quality.narrative.originsContained;
      totals.outcomesFulfilled += outcomesFulfilled;
      totals.outcomesExpected += outcomes.length;
      totals.stepBudgetViolations += steps.length > entry.maxSteps ? 1 : 0;
      if (!continuityResult.ok) totals.continuityViolations += 1;
      if (duration) {
        totals.durationAccuracySum += duration.accuracy;
        totals.durationEstimateAccuracySum += duration.estimateAccuracy;
        totals.durationCases += 1;
      }

      let reference: Record<string, unknown> | undefined;
      if (entry.reference) {
        totals.referencesRun += 1;
        try {
          const referenceSteps = entry.reference(origin);
          const { events } = await previewProject(projectFor(url, referenceSteps), {
            headed: false,
          });
          totals.referencesOk += 1;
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
          reference = { ok: false, error: error instanceof Error ? error.message : String(error) };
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
        discovery: {
          pages: discovery.pages.length,
          elements: discovery.pages.reduce((sum, page) => sum + page.elements.length, 0),
          reproducible,
        },
        plan: {
          ms: planMs,
          steps: steps.length,
          actions: actionCounts(steps),
          deterministic: planSignature(steps) === planSignature(replanned.steps),
          confidence: narrative.diagnostics.confidence,
          stepsJson: steps,
        },
        coverage: {
          expected: entry.features.length,
          covered: covered.length,
          ratio: entry.features.length === 0 ? 1 : covered.length / entry.features.length,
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
        ...(reference ? { reference } : {}),
      });
    }

    const report = {
      label,
      createdAt: new Date().toISOString(),
      suite: 'hard',
      fixtures,
      summary: {
        fixtures: HARD_CASES.length,
        executionsOk: totals.executionsOk,
        averageCoverageRatio: totals.coverageRatioSum / HARD_CASES.length,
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
        continuityViolations: totals.continuityViolations,
        durationAccuracy:
          totals.durationCases === 0 ? null : totals.durationAccuracySum / totals.durationCases,
        durationEstimateAccuracy:
          totals.durationCases === 0
            ? null
            : totals.durationEstimateAccuracySum / totals.durationCases,
      },
    };
    writeFileSync(join(outputDir, 'benchmark.json'), `${JSON.stringify(report, null, 2)}\n`);
    const summary = report.summary;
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
      ].join('\n'),
    );

    expect(fixtures).toHaveLength(HARD_CASES.length);
  }, 900_000);
});
