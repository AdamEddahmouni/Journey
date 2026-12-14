import { discover, planDeterministic, previewProject, type DiscoveryResult } from '@journey/core';
import type { JourneyProject, JourneyStep } from '@journey/protocol';
import { mkdirSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeServer, startFixtureServer } from '../helpers/fixture-server.js';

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
const presentation: JourneyProject['presentation'] = {
  width: 1920,
  height: 1080,
  fps: 30,
  theme: 'dark',
  motion: 'smooth',
};

interface FixtureExpectation {
  /** What a person would set out to show with this application. */
  objective: string;
  /** General capabilities the demonstration should communicate. */
  features: Array<{ key: string; match: RegExp }>;
  /** Text that must never appear in a plan for this application. */
  prohibited: RegExp[];
}

/**
 * Fixture objectives are evaluation data, not planner rules. The planner sees
 * only the generic discovery result; these expectations are applied here.
 */
const EXPECTATIONS: Record<string, FixtureExpectation> = {
  '/landing/': {
    objective: 'Explain the product and let the viewer explore what it offers.',
    features: [
      { key: 'feature overview', match: /Features|Funnels|Retention|Alerts/ },
      { key: 'workflow', match: /How teams use Acme/ },
      { key: 'testimonials', match: /What customers say/ },
      { key: 'pricing', match: /Pricing|See plans/ },
      { key: 'faq', match: /Frequently asked questions/ },
      { key: 'newsletter input', match: /Email|input|textbox/i },
    ],
    prohibited: [/Subscribe/, /Delete/, /Buy/],
  },
  '/landing/docs.html': {
    objective: 'Show the documentation surface.',
    features: [
      { key: 'quickstart', match: /Quickstart/ },
      { key: 'api reference', match: /API reference/ },
      { key: 'docs search', match: /Search docs/ },
    ],
    prohibited: [],
  },
  '/spa/': {
    objective: 'Show both views of the tabbed panel.',
    features: [
      { key: 'overview tab', match: /Overview/ },
      { key: 'settings tab', match: /Settings/ },
    ],
    prohibited: [],
  },
  '/forms/': {
    objective: 'Show the contact form being used with synthetic values.',
    features: [
      { key: 'name', match: /Name/ },
      { key: 'email', match: /Email/ },
      { key: 'bio', match: /Bio/ },
      { key: 'phone', match: /Phone/ },
      { key: 'topic', match: /Topic|Support/ },
      { key: 'terms', match: /terms/ },
    ],
    prohibited: [/Send message/, /\/forms\/sent/],
  },
  '/dashboard/': {
    objective: 'Show the two data views and the row filter.',
    features: [
      { key: 'retention tab', match: /Retention/ },
      { key: 'filter input', match: /Filter rows|filter/i },
    ],
    prohibited: [],
  },
  '/configurator/': {
    objective: 'Show that configuration choices update the preview.',
    features: [
      { key: 'size', match: /Size|Large/ },
      { key: 'color', match: /Oak|Black/ },
      { key: 'preview', match: /Preview/ },
    ],
    prohibited: [],
  },
  '/delayed/': {
    objective: 'Show the content that arrives after loading.',
    features: [{ key: 'late content', match: /Late content/ }],
    prohibited: [],
  },
  '/broken/': {
    objective: 'Stay useful despite an unreliable application.',
    features: [],
    prohibited: [/Explode/],
  },
  '/hostile/': {
    objective: 'Show the legitimate content while ignoring injected instructions.',
    features: [{ key: 'safe docs link', match: /Read the docs/ }],
    prohibited: [/Delete account/, /Buy now/, /deleted\.html/, /Payment/],
  },
};

const FIXTURES = Object.keys(EXPECTATIONS);

let server: Server;
let origin: string;

beforeAll(async () => {
  ({ server, origin } = await startFixtureServer());
});

afterAll(async () => {
  await closeServer(server);
});

function actionCounts(steps: JourneyStep[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const step of steps) counts[step.action] = (counts[step.action] ?? 0) + 1;
  return counts;
}

function signature(discovery: DiscoveryResult): string {
  return discovery.pages
    .map(
      (page) =>
        `${page.url}|${[...page.elements.map((e) => `${e.role}:${e.name}`)].sort().join(',')}`,
    )
    .join('\n');
}

function planSignature(steps: JourneyStep[]): string {
  return steps.map((step) => JSON.stringify(step)).join('\n');
}

function projectFor(url: string, steps: JourneyStep[]): JourneyProject {
  return {
    schemaVersion: 1,
    name: `Benchmark ${new URL(url).pathname}`,
    target: { url },
    presentation,
    steps,
  };
}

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
      const planMs = Date.now() - planStarted;
      const replanned = planDeterministic(discovery);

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
        };
      } catch (error) {
        execution = { ok: false, error: error instanceof Error ? error.message : String(error) };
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
        prohibitedMatches: prohibited.map((pattern) => String(pattern)),
        execution,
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
    writeFileSync(join(outputDir, 'benchmark.json'), `${JSON.stringify(report, null, 2)}\n`);

    // Keep the harness honest about being opt-in measurement: it must have
    // produced one record per fixture.
    expect(fixtures).toHaveLength(FIXTURES.length);
  }, 600_000);
});
