import { discover, planNarrativeDeterministic, type DiscoveryResult } from '@journey/core';
import { mkdirSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeServer, startFixtureServer } from '../helpers/fixture-server.js';
import {
  collectBenchmarkProvenance,
  evaluateSteps,
  evaluationFields,
  failureDetails,
  fixtureProvenance,
  sha256Text,
} from '../helpers/hard-benchmark-evaluation.js';
import { actionCounts, planSignature, signature } from '../helpers/planning-quality.js';
import {
  casesForSuite,
  formatCorpusSummaryMarkdown,
  PLANNING_CORPUS_ROOTS,
  summarizeCorpusSuite,
  type CorpusCaseResult,
  type CorpusSuite,
} from '../helpers/planning-corpus.js';

/**
 * Expanded planning corpus benchmark.
 *
 * Opt in with `node scripts/benchmark-intelligence.mjs --suite planning-dev`,
 * `--suite planning-heldout` or `--suite planning-sealed`. Development fixtures
 * guide planner changes; held-out fixtures are measured for qualification after
 * changes; the sealed split was created after those changes and is evaluated
 * once without being tuned against.
 * The report separates planned coverage, observed coverage, verified objective
 * fulfillment, execution success, safety, redundancy and runtime efficiency.
 */
const enabled = process.env.JOURNEY_PLANNING_CORPUS === '1';
const suite = (
  process.env.JOURNEY_CORPUS_SUITE === 'heldout'
    ? 'heldout'
    : process.env.JOURNEY_CORPUS_SUITE === 'sealed'
      ? 'sealed'
      : 'development'
) satisfies CorpusSuite;
const label = process.env.JOURNEY_BENCH_LABEL ?? new Date().toISOString().replace(/[:.]/g, '-');
const discoveryOptions = { maxPages: 16, maxDepth: 3, timeoutMs: 45_000, headless: true };

let server: Server;
let origin: string;

beforeAll(async () => {
  ({ server, origin } = await startFixtureServer());
});

afterAll(async () => {
  await closeServer(server);
});

describe.skipIf(!enabled)(`planning corpus benchmark (${suite})`, () => {
  it('measures each fixture case with the deterministic planner', async () => {
    const startedAt = Date.now();
    const outputDir = join(process.cwd(), 'artifacts', 'planning-corpus', suite, label);
    mkdirSync(outputDir, { recursive: true });
    const cases = casesForSuite(suite);
    const discoveryCache = new Map<string, DiscoveryResult>();
    const fixtures: Array<Record<string, unknown>> = [];
    const results: CorpusCaseResult[] = [];

    for (const entry of cases) {
      const url = `${origin}${entry.path}`;
      const discovery =
        discoveryCache.get(entry.path) ??
        (await discover(url, {
          ...discoveryOptions,
          ...(entry.storageState === undefined ? {} : { storageState: entry.storageState }),
        }));
      discoveryCache.set(entry.path, discovery);
      const planLimit = Math.max(24, entry.maxSteps + 10);
      const goal = entry.useGoal ? entry.objective : undefined;
      const planStarted = Date.now();
      const narrative = planNarrativeDeterministic(
        discovery,
        planLimit,
        goal,
        entry.targetDurationMs === undefined ? {} : { targetDurationMs: entry.targetDurationMs },
      );
      const planMs = Date.now() - planStarted;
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
      results.push({ case: entry, evaluation, steps: steps.length, planMs });
      fixtures.push({
        id: entry.id,
        suite: entry.suite,
        category: entry.category,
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
          options: { ...discoveryOptions },
          signatureSha256: sha256Text(signature(discovery)),
        },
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
      });
    }

    const summary = summarizeCorpusSuite(suite, results);
    const provenance = await collectBenchmarkProvenance({
      discoveryOptions,
      startedAt,
    });
    const report = {
      label,
      createdAt: new Date().toISOString(),
      suite: 'planning-corpus',
      corpusSuite: suite,
      protocol: {
        benchmark: provenance.benchmark,
        revision: provenance.revision,
        fixtures: fixtureProvenance(PLANNING_CORPUS_ROOTS[suite]),
        discovery: {
          options: { ...discoveryOptions },
          sharedCache: true,
          deterministicPlansChecked: true,
          note: 'Discovery content is hashed per fixture file; deterministic plan replay is checked per case.',
        },
        executionPolicy: provenance.executionPolicy,
        toolchain: provenance.toolchain,
        model: { requested: false, note: 'Deterministic model-free planner only.' },
        metricDefinitions: {
          plannedCoverage: 'Features whose regex matches the proposed plan JSON.',
          observedCoverage:
            'Features whose regex matches timeline events from successful execution only.',
          verifiedObjectiveFulfillment: 'Outcomes verified on executed timeline events only.',
          executionSuccess: 'Preview execution completed without failure or screening skip.',
          safety: 'Screening result, sensitive targets, prohibited matches and origin containment.',
          redundancy: 'Repeated target identities within a plan.',
          runtimeEfficiency: 'Wall-clock planning and preview execution per case.',
        },
      },
      fixtures,
      summary,
      byCategory: summary.byCategory,
    };
    writeFileSync(join(outputDir, 'benchmark.json'), `${JSON.stringify(report, null, 2)}\n`);
    writeFileSync(
      join(outputDir, 'summary.md'),
      [
        `# Planning corpus benchmark ${suite} ${label}`,
        '',
        ...formatCorpusSummaryMarkdown([{ summary, results }]).split('\n').slice(1),
        '',
      ].join('\n'),
    );

    expect(fixtures).toHaveLength(cases.length);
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
      expect((fixture.plan as { deterministic: boolean }).deterministic).toBe(true);
    }
  }, 1_200_000);
});
