import { discover, observeExecutedOutcome, plan } from '@journey/core';
import { chromium, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import { closeServer, startFixtureServer } from '../helpers/fixture-server.js';
import {
  OUTCOME_EVAL_CASES,
  type OutcomeEvalCase,
  scoreOutcomeCase,
} from '../fixtures/director-outcomes/evaluate.js';

const discoveryOptions = { maxPages: 1, maxDepth: 0, timeoutMs: 45_000, headless: true };

let server: Server;
let origin: string;

beforeAll(async () => {
  ({ server, origin } = await startFixtureServer());
});

afterAll(async () => {
  await closeServer(server);
});

/** Fixture-specific UI actions that prove achievement without replaying the plan. */
async function applyIndependentFixtureOutcome(
  page: Page,
  evalCase: OutcomeEvalCase,
): Promise<void> {
  if (evalCase.id === 'decoy-click') {
    await page.getByRole('button', { name: /preview/i }).click();
    return;
  }
  const toggleGoal = /\b(enable|disable)\b/i.exec(evalCase.goal);
  if (toggleGoal) {
    await page.getByRole('switch', { name: /compact mode/i }).click();
    return;
  }
  if (!/last 24 hours/i.test(evalCase.goal) || evalCase.startsAchieved) return;
  const opener = page.getByRole('button', { name: /time range selected/i });
  if ((await opener.count()) > 0) {
    await opener.click();
    await page.getByRole('menuitem', { name: 'Last 24 hours', exact: true }).click();
    return;
  }
  const options = page.getByRole('button', { name: 'Last 24 hours', exact: true });
  if ((await options.count()) > 0) {
    await options.first().click();
  }
}

async function fixtureGroundTruthAchieved(page: Page, goal: string): Promise<boolean> {
  const toggleGoal = /\b(enable|disable)\b/i.exec(goal);
  if (toggleGoal) {
    const on = toggleGoal[1]!.toLowerCase() === 'enable';
    const sw = page.getByRole('switch', { name: /compact mode/i });
    if ((await sw.count()) === 1) {
      const checked = await sw.getAttribute('aria-checked');
      return (checked === 'true') === on;
    }
  }
  const statusTexts = await page.getByRole('status').allTextContents();
  return statusTexts.some((text) => /last 24 hours/i.test(text));
}

describe('Director outcome fixture evaluation', () => {
  it('measures planned versus independently executed outcomes', async () => {
    const browser = await chromium.launch({ headless: true });
    const results = [];
    try {
      for (const evalCase of OUTCOME_EVAL_CASES) {
        const url = `${origin}/director-outcomes/${evalCase.fixture}`;
        const discovery = await discover(url, {
          ...discoveryOptions,
          ...(evalCase.probe ? { maxProbesPerPage: 2 } : {}),
        });
        const planned = await plan({
          url,
          goal: evalCase.goal,
          mode: 'automatic',
          discovery,
          ...(evalCase.probe ? { probeStates: true } : {}),
        });
        const executed =
          planned.outcome?.disposition === 'success'
            ? await observeExecutedOutcome({
                url,
                goal: evalCase.goal,
                steps: planned.steps,
                planned: planned.outcome,
              })
            : {
                status: 'blocked' as const,
                proof: 'none' as const,
                executionObserved: false,
                planned: planned.outcome,
                requirements: [],
                explanation: 'Skipped execution because the plan did not succeed.',
              };

        const page = await browser.newPage();
        let groundTruth = false;
        try {
          await page.goto(url, { waitUntil: 'domcontentloaded' });
          if (evalCase.startsAchieved || evalCase.expectAchieved) {
            await applyIndependentFixtureOutcome(page, evalCase);
            groundTruth = await fixtureGroundTruthAchieved(page, evalCase.goal);
          } else if (evalCase.id === 'decoy-click') {
            await applyIndependentFixtureOutcome(page, evalCase);
            groundTruth = await fixtureGroundTruthAchieved(page, evalCase.goal);
          }
          const scored = scoreOutcomeCase(
            evalCase,
            planned.outcome,
            planned.steps,
            groundTruth,
            executed,
          );
          results.push(scored);
          expect(planned.outcome?.disposition, evalCase.id).toBe(evalCase.expectDisposition);
          expect(planned.outcome?.executionObserved).toBe(false);
          if (evalCase.expectAchieved && planned.outcome?.disposition === 'success') {
            if (!executed.executionObserved) {
              throw new Error(
                `${evalCase.id}: expected execution observation; got ${executed.status}: ${executed.explanation}`,
              );
            }
            expect(executed.status, `${evalCase.id}: ${executed.explanation}`).toBe('achieved');
            expect(groundTruth).toBe(true);
          } else if (evalCase.expectAchieved) {
            expect(groundTruth).toBe(false);
          } else if (executed.executionObserved) {
            expect(executed.status).not.toBe('achieved');
          }
          expect(scored.falseSuccess).toBe(false);
        } finally {
          await page.close();
        }
      }
    } finally {
      await browser.close();
    }

    expect(results).toHaveLength(OUTCOME_EVAL_CASES.length);
    expect(results.every((result) => result.falseSuccess === false)).toBe(true);
  }, 300_000);

  it('never emits non-protocol step actions in automatic planning', async () => {
    const { ACTION_NAMES } = await import('@journey/protocol');
    const url = `${origin}/director-outcomes/success.html`;
    const discovery = await discover(url, discoveryOptions);
    const planned = await plan({
      url,
      goal: 'switch the time range to the last 24 hours',
      mode: 'automatic',
      discovery,
    });
    expect(planned.steps.every((step) => ACTION_NAMES.includes(step.action))).toBe(true);
  }, 120_000);
});
