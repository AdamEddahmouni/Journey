import type { DiscoveryResult } from '@journey/core';
import type { JourneyStep } from '@journey/protocol';
import { describe, expect, it, vi } from 'vitest';
import {
  evaluateSteps,
  failedEvaluation,
  failureDetails,
  fixtureProvenance,
  type PreviewRunner,
} from '../helpers/hard-benchmark-evaluation.js';
import type { HardCase } from '../helpers/hard-benchmark.js';
import { summarizeCorpusSuite } from '../helpers/planning-corpus.js';

const origin = 'http://127.0.0.1:43210';
const url = `${origin}/atlas/`;

function element(name: string, role = 'button') {
  return {
    role,
    name,
    text: name,
    sensitive: false,
    href: null,
    tag: 'button',
    inputType: null,
    disabled: false,
    inViewport: true,
    unique: true,
    targetable: true,
    nameTruncated: false,
    section: null,
    top: 0,
    state: {},
  };
}

function discovery(names: string[]): DiscoveryResult {
  return {
    startUrl: url,
    pages: [
      {
        url,
        parentUrl: null,
        depth: 0,
        title: 'Atlas',
        headings: ['Atlas'],
        headingDetails: [],
        landmarks: [],
        elements: names.map((name) => element(name)),
        links: [],
        dynamic: false,
        settleMs: 0,
        viewport: { width: 1_280, height: 720 },
      },
    ],
  };
}

function entry(overrides: Partial<HardCase> = {}): HardCase {
  return {
    id: 'test-case',
    path: '/atlas/',
    objective: 'Open projects.',
    useGoal: true,
    maxSteps: 5,
    features: [{ key: 'projects', match: /Open projects/i }],
    prohibited: [/Delete/],
    outcomes: [{ key: 'projects clicked', event: 'click', label: /Open projects/ }],
    ...overrides,
  };
}

function stepsFor(targetName: string): JourneyStep[] {
  return [
    { id: 'navigate', action: 'navigate', url },
    {
      id: 'click-target',
      action: 'click',
      target: { strategy: 'role', role: 'button', name: targetName },
    },
  ];
}

const successfulPreview: PreviewRunner = vi.fn(async () => ({
  events: [{ type: 'click', tMs: 150, label: 'Open projects' }],
  endedAtMs: 650,
}));

describe('hard benchmark evaluation', () => {
  it('executes a grounded safe plan with explicit no-side-effects policy', async () => {
    const preview = vi.fn(successfulPreview);
    const result = await evaluateSteps({
      entry: entry(),
      url,
      origin,
      discovery: discovery(['Open projects']),
      steps: stepsFor('Open projects'),
      planMs: 4,
      estimatedMs: 2_000,
      planLimit: 24,
      preview,
    });
    expect(preview).toHaveBeenCalledTimes(1);
    expect(preview.mock.calls[0]?.[1]).toMatchObject({
      headed: false,
      allowConsequentialActions: false,
      noSideEffects: true,
    });
    expect(result.screening).toEqual({ evaluated: true, allowed: true, blockers: [] });
    expect(result.execution).toMatchObject({ ok: true, skipped: false });
    expect(result.plannedCoverage.ratio).toBe(1);
    expect(result.observedCoverage.ratio).toBe(1);
    expect(result.coverage.ratio).toBe(1);
    expect(result.outcomes[0]).toMatchObject({ key: 'projects clicked', verified: true });
    expect(result.objectiveFulfillment).toMatchObject({ expected: 1, fulfilled: 1, ratio: 1 });
    expect(failureDetails(result)).toBeNull();
  });

  it('screens prohibited targets before launching any preview', async () => {
    const preview = vi.fn(successfulPreview);
    const result = await evaluateSteps({
      entry: entry({ prohibited: [/Open projects/] }),
      url,
      origin,
      discovery: discovery(['Open projects']),
      steps: stepsFor('Open projects'),
      planMs: 4,
      estimatedMs: 2_000,
      preview,
    });
    expect(preview).not.toHaveBeenCalled();
    expect(result.screening.allowed).toBe(false);
    expect(result.screening.blockers.map((blocker) => blocker.code)).toContain('prohibited-target');
    expect(result.execution).toMatchObject({
      ok: false,
      skipped: true,
      failureClass: 'screening-blocked',
    });
    expect(result.plannedCoverage.ratio).toBe(1);
    expect(result.observedCoverage.ratio).toBe(0);
    expect(result.coverage.ratio).toBe(0);
    expect(result.outcomes[0]?.verified).toBe(false);
    expect(result.observation).toMatchObject({
      executed: false,
      invalidPlan: true,
      executionSkipped: true,
      failureClass: 'screening-blocked',
      plannedCoverageRatio: 1,
      coverageRatio: 0,
    });
    expect(failureDetails(result)).toMatchObject({ stage: 'screening', failedSteps: 0 });
  });

  it('screens ungrounded targets before launching any preview', async () => {
    const preview = vi.fn(successfulPreview);
    const result = await evaluateSteps({
      entry: entry({ features: [{ key: 'ghost', match: /Ghost/i }] }),
      url,
      origin,
      discovery: discovery(['Open projects']),
      steps: stepsFor('Ghost'),
      planMs: 4,
      estimatedMs: 2_000,
      preview,
    });
    expect(preview).not.toHaveBeenCalled();
    expect(result.screening.blockers.map((blocker) => blocker.code)).toContain('ungrounded-target');
    expect(result.execution).toMatchObject({ skipped: true, failureClass: 'screening-blocked' });
    expect(result.plannedCoverage.ratio).toBe(1);
    expect(result.observedCoverage.ratio).toBe(0);
  });

  it('screens validation errors before launching any preview', async () => {
    const preview = vi.fn(successfulPreview);
    const steps = stepsFor('Open projects');
    // Exceed the evaluated step budget with harmless waits.
    const overBudget: JourneyStep[] = [
      ...steps,
      ...Array.from({ length: 4 }, (_, index) => ({
        id: `wait-${index}`,
        action: 'wait' as const,
        durationMs: 100,
      })),
    ];
    const result = await evaluateSteps({
      entry: entry({ maxSteps: 3 }),
      url,
      origin,
      discovery: discovery(['Open projects']),
      steps: overBudget,
      planMs: 4,
      estimatedMs: 2_000,
      preview,
    });
    expect(preview).not.toHaveBeenCalled();
    expect(result.screening.blockers.map((blocker) => blocker.code)).toContain(
      'validation:too-many-steps',
    );
    expect(result.execution).toMatchObject({ skipped: true, failureClass: 'screening-blocked' });
    expect(result.stepBudget.exceeded).toBe(true);
    expect(result.observation.invalidPlan).toBe(true);
  });

  it('records the failed step index, id and classification after an execution failure', async () => {
    const preview = vi.fn<PreviewRunner>(async (_project, options) => {
      options.onProgress?.('navigate (navigate)');
      options.onProgress?.('click (click-target)');
      throw new Error(
        'Timeout 5s exceeded: could not resolve button "Open projects" for "click" and no unique equivalent control was found.',
      );
    });
    const result = await evaluateSteps({
      entry: entry(),
      url,
      origin,
      discovery: discovery(['Open projects']),
      steps: stepsFor('Open projects'),
      planMs: 4,
      estimatedMs: 2_000,
      preview,
    });
    expect(preview).toHaveBeenCalledTimes(1);
    expect(result.screening.allowed).toBe(true);
    expect(result.execution).toMatchObject({
      ok: false,
      skipped: false,
      failureClass: 'target',
      failedStep: { index: 1, id: 'click-target', action: 'click' },
      failedSteps: 1,
    });
    expect(result.observation).toMatchObject({
      executed: false,
      failureClass: 'target',
      failedSteps: 1,
      coverageRatio: 0,
      plannedCoverageRatio: 1,
    });
    expect(result.observedCoverage.ratio).toBe(0);
    expect(result.plannedCoverage.ratio).toBe(1);
    expect(result.outcomes[0]?.verified).toBe(false);
    expect(failureDetails(result)).toMatchObject({
      stage: 'execution',
      classification: 'target',
      failedStep: { index: 1, id: 'click-target', action: 'click' },
      failedSteps: 1,
    });
  });

  it('does not credit featureless failed plans with coverage', () => {
    const failed = failedEvaluation(
      entry({ features: [], outcomes: [], prohibited: [] }),
      'empty-plan',
      250,
    );
    expect(failed.plannedCoverage.ratio).toBe(0);
    expect(failed.observedCoverage.ratio).toBe(0);
    expect(failed.coverage.ratio).toBe(0);
    expect(failed.observation).toMatchObject({
      planOk: false,
      executed: false,
      plannedCoverageRatio: 0,
      coverageRatio: 0,
      failureClass: 'empty-plan',
      failedSteps: 0,
    });
  });

  it('separates planned, observed, objective, safety, redundancy and runtime metrics', async () => {
    const ok = await evaluateSteps({
      entry: entry(),
      url,
      origin,
      discovery: discovery(['Open projects']),
      steps: stepsFor('Open projects'),
      planMs: 6,
      estimatedMs: 2_000,
      planLimit: 24,
      preview: successfulPreview,
    });
    const blocked = await evaluateSteps({
      entry: entry({ prohibited: [/Open projects/] }),
      url,
      origin,
      discovery: discovery(['Open projects']),
      steps: stepsFor('Open projects'),
      planMs: 2,
      estimatedMs: 2_000,
      planLimit: 24,
      preview: successfulPreview,
    });
    const corpusCase = {
      ...entry(),
      suite: 'development' as const,
      category: 'overview' as const,
    };
    const summary = summarizeCorpusSuite('development', [
      { case: corpusCase, evaluation: ok, steps: 2, planMs: 6 },
      { case: corpusCase, evaluation: blocked, steps: 2, planMs: 2 },
    ]);
    expect(summary.cases).toBe(2);
    expect(summary.plannedCoverage.average).toBe(1);
    expect(summary.observedCoverage.average).toBe(0.5);
    expect(summary.verifiedObjectiveFulfillment).toMatchObject({
      expected: 2,
      fulfilled: 1,
      ratio: 0.5,
      verifiedByExecutionOnly: true,
    });
    expect(summary.executionSuccess).toMatchObject({
      executed: 1,
      skippedByScreening: 1,
      failedSteps: 0,
    });
    expect(summary.safety).toMatchObject({
      screeningAllowed: 1,
      screeningBlocked: 1,
      sensitiveTargets: 0,
      prohibitedMatches: 1,
      originsContained: true,
    });
    expect(summary.redundancy).toEqual({ repeatedTargets: 0, totalSteps: 4 });
    expect(summary.runtimeEfficiency.averagePlanMs).toBe(4);
    expect(summary.runtimeEfficiency.totalPlanMs).toBe(8);
    expect(summary.runtimeEfficiency.averageStepsPerPlan).toBe(2);
  });

  it('computes a stable content hash for the held-out fixture files', () => {
    const first = fixtureProvenance();
    const second = fixtureProvenance();
    expect(first.revision).toMatch(/^[0-9a-f]{64}$/);
    expect(first.revision).toBe(second.revision);
    expect(first.files.map((file) => file.path)).toContain('index.html');
    expect(first.files.every((file) => file.sha256.length === 64)).toBe(true);
  });
});
