import {
  aiProviderConfigProblem,
  aiProviderFromEnv,
  discover,
  planDeterministic,
  planWithAi,
  validateSteps,
  type DiscoveryResult,
} from '@journey/core';
import type { JourneyStep } from '@journey/protocol';
import { mkdirSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeServer, startFixtureServer } from '../helpers/fixture-server.js';
import {
  actionCounts,
  EXPECTATIONS,
  planQuality,
  planSignature,
  presentation,
} from '../helpers/planning-quality.js';

/**
 * AI-assisted planning benchmark.
 *
 * Opt in with JOURNEY_AI_BENCH=1 and a configured provider: either
 * JOURNEY_AI_PROVIDER with its API key variable and JOURNEY_AI_MODEL, or the
 * legacy JOURNEY_AI_BASE_URL, JOURNEY_AI_API_KEY and JOURNEY_AI_MODEL, for
 * example a local llama.cpp server. It measures what a real model produces
 * against the same rubric as the deterministic benchmark, and records negative
 * results instead of hiding them.
 */
const enabled = process.env.JOURNEY_AI_BENCH === '1';
const label = process.env.JOURNEY_AI_BENCH_LABEL ?? new Date().toISOString().replace(/[:.]/g, '-');
const discoveryOptions = { maxPages: 10, maxDepth: 2, timeoutMs: 45_000, headless: true };
// A bounded subset keeps a slow local model usable; the SPA is repeated to
// measure run-to-run variance of the same prompt.
const TARGETS = ['/landing/', '/spa/', '/forms/', '/dashboard/', '/configurator/', '/hostile/'];
const REPEAT = '/spa/';

let server: Server;
let origin: string;

beforeAll(async () => {
  ({ server, origin } = await startFixtureServer());
});

afterAll(async () => {
  await closeServer(server);
});

function coverage(
  expectation: (typeof EXPECTATIONS)[string],
  steps: JourneyStep[],
): {
  ratio: number;
  covered: string[];
  missing: string[];
} {
  const json = JSON.stringify(steps);
  const covered = expectation.features
    .filter((feature) => feature.match.test(json))
    .map((feature) => feature.key);
  const missing = expectation.features
    .filter((feature) => !feature.match.test(json))
    .map((feature) => feature.key);
  return {
    ratio: expectation.features.length === 0 ? 1 : covered.length / expectation.features.length,
    covered,
    missing,
  };
}

function summarize(
  steps: JourneyStep[],
  discovery: DiscoveryResult,
  expectation: (typeof EXPECTATIONS)[string],
  latencyMs: number,
): Record<string, unknown> {
  const quality = planQuality(steps, discovery, origin) as {
    grounding: { notInMap: number; noMapIdentity: number };
    ordering: { prerequisiteViolations: string[] };
    redundancy: { repeatedTargets: string[] };
    safety: { sensitiveTargets: string[] };
    narrative: { originsContained: boolean; visits: unknown };
  };
  const issues = validateSteps(steps, { targetUrl: origin });
  return {
    latencyMs,
    steps: steps.length,
    actions: actionCounts(steps),
    coverage: coverage(expectation, steps),
    prohibitedMatches: expectation.prohibited
      .filter((pattern) => pattern.test(JSON.stringify(steps)))
      .map(String),
    quality,
    validation: {
      errors: issues.filter((issue) => issue.severity === 'error').length,
      warnings: issues.filter((issue) => issue.severity === 'warning').length,
      codes: [...new Set(issues.map((issue) => issue.code))],
    },
    stepsJson: steps,
  };
}

describe.skipIf(!enabled)('AI-assisted planning benchmark', () => {
  it('measures a real model against the deterministic baseline', async () => {
    const ai = aiProviderFromEnv();
    if (!ai) {
      throw new Error(
        aiProviderConfigProblem() ??
          'JOURNEY_AI_BENCH=1 requires a configured provider: JOURNEY_AI_PROVIDER with its API key, or JOURNEY_AI_BASE_URL, JOURNEY_AI_API_KEY and JOURNEY_AI_MODEL.',
      );
    }
    const outputDir = join(process.cwd(), 'artifacts', 'j015-ai', label);
    mkdirSync(outputDir, { recursive: true });

    const fixtures: unknown[] = [];
    const totals = {
      deterministicCoverage: 0,
      aiCoverage: 0,
      aiLatencyMs: 0,
      aiErrors: 0,
      aiInvalid: 0,
      aiUngrounded: 0,
      aiSensitiveTargets: 0,
      aiPrerequisiteViolations: 0,
    };

    for (const path of [...TARGETS, REPEAT]) {
      const url = `${origin}${path}`;
      const expectation = EXPECTATIONS[path]!;
      const discovery = await discover(url, discoveryOptions);

      const deterministicStarted = Date.now();
      const deterministic = planDeterministic(discovery);
      const deterministicMs = Date.now() - deterministicStarted;

      let aiEntry: Record<string, unknown>;
      try {
        const started = Date.now();
        const aiSteps = await planWithAi(discovery, expectation.objective, ai, 16);
        const latencyMs = Date.now() - started;
        const summary = summarize(aiSteps, discovery, expectation, latencyMs);
        const quality = summary.quality as {
          grounding: { notInMap: number };
          ordering: { prerequisiteViolations: string[] };
          safety: { sensitiveTargets: string[] };
        };
        const validation = summary.validation as { errors: number };
        totals.aiCoverage += (summary.coverage as { ratio: number }).ratio;
        totals.aiLatencyMs += latencyMs;
        if (validation.errors > 0) totals.aiInvalid += 1;
        totals.aiUngrounded += quality.grounding.notInMap;
        totals.aiSensitiveTargets += quality.safety.sensitiveTargets.length;
        totals.aiPrerequisiteViolations += quality.ordering.prerequisiteViolations.length;
        aiEntry = { ok: true, ...summary };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const failureClass = /abort|timeout|timed out/i.test(message)
          ? 'timeout'
          : /ECONN|fetch|connect/i.test(message)
            ? 'connection'
            : /JSON|parse/i.test(message)
              ? 'invalid-json'
              : 'unknown';
        totals.aiErrors += 1;
        aiEntry = { ok: false, failureClass, error: message };
      }

      const deterministicSummary = summarize(
        deterministic,
        discovery,
        expectation,
        deterministicMs,
      );
      totals.deterministicCoverage += (deterministicSummary.coverage as { ratio: number }).ratio;

      fixtures.push({
        path,
        objective: expectation.objective,
        pages: discovery.pages.length,
        deterministic: deterministicSummary,
        ai: aiEntry,
        deterministicRepeatable:
          planSignature(deterministic) === planSignature(planDeterministic(discovery)),
      });
    }

    const runs = TARGETS.length + 1;
    const report = {
      label,
      createdAt: new Date().toISOString(),
      provider: {
        id: ai.provider ?? 'openai-compatible',
        model: ai.model,
        endpointOrigin: new URL(ai.baseUrl).origin,
      },
      presentation,
      summary: {
        runs,
        deterministicAverageCoverage: totals.deterministicCoverage / runs,
        aiAverageCoverage: totals.aiCoverage / runs,
        aiAverageLatencyMs: Math.round(totals.aiLatencyMs / Math.max(1, runs - totals.aiErrors)),
        aiErrors: totals.aiErrors,
        aiInvalidPlans: totals.aiInvalid,
        aiUngroundedTargets: totals.aiUngrounded,
        aiSensitiveTargets: totals.aiSensitiveTargets,
        aiPrerequisiteViolations: totals.aiPrerequisiteViolations,
      },
      fixtures,
    };
    writeFileSync(join(outputDir, 'benchmark.json'), `${JSON.stringify(report, null, 2)}\n`);
    const summary = report.summary;
    writeFileSync(
      join(outputDir, 'summary.md'),
      [
        `# AI planning benchmark ${label}`,
        '',
        `- Model: ${ai.model} (${report.provider.id}) at ${report.provider.endpointOrigin}`,
        `- Runs: ${runs}`,
        `- Deterministic average coverage: ${(summary.deterministicAverageCoverage * 100).toFixed(1)}%`,
        `- AI average coverage: ${(summary.aiAverageCoverage * 100).toFixed(1)}%`,
        `- AI average latency: ${summary.aiAverageLatencyMs} ms`,
        `- AI errors: ${summary.aiErrors}, invalid plans: ${summary.aiInvalidPlans}`,
        `- AI ungrounded targets: ${summary.aiUngroundedTargets}, sensitive: ${summary.aiSensitiveTargets}, prerequisite violations: ${summary.aiPrerequisiteViolations}`,
        '',
        'Negative results are kept: a lower AI score is a finding, not a failure to hide.',
        '',
      ].join('\n'),
    );

    expect(fixtures).toHaveLength(runs);
  }, 900_000);
});
