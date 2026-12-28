import { discover, observeExecutedOutcome, plan } from '@journey/core';
import type { JourneyProject } from '@journey/protocol';
import { chromium, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import { closeServer, startFixtureServer } from '../helpers/fixture-server.js';
import { OUTCOME_EVAL_CASES, scoreOutcomeCase } from '../fixtures/director-outcomes/evaluate.js';

const discoveryOptions = { maxPages: 1, maxDepth: 0, timeoutMs: 45_000, headless: true };

let server: Server;
let origin: string;

beforeAll(async () => {
  ({ server, origin } = await startFixtureServer());
});

afterAll(async () => {
  await closeServer(server);
});

async function readOutcomeState(page: Page): Promise<string> {
  return (await page.locator('#outcome-state').textContent())?.trim() ?? '';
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
        });
        const executed = await observeExecutedOutcome({
          url,
          goal: evalCase.goal,
          steps: planned.steps,
          planned: planned.outcome,
        });
        const page = await browser.newPage();
        try {
          await page.goto(url, { waitUntil: 'domcontentloaded' });
          const initial = await readOutcomeState(page);
          expect(initial).toBe(evalCase.startsAchieved ? 'achieved' : 'pending');
          const achieved = evalCase.startsAchieved
            ? executed.status === 'achieved'
            : executed.status === 'achieved';
          const scored = scoreOutcomeCase(
            evalCase,
            planned.outcome,
            planned.steps,
            achieved && executed.status === 'achieved',
            executed,
          );
          results.push(scored);
          expect(planned.outcome?.disposition).toBe(evalCase.expectDisposition);
          expect(planned.outcome?.executionObserved).toBe(false);
          expect(executed.executionObserved).toBe(true);
          expect(executed.planned?.executionObserved).toBe(false);
          if (evalCase.expectAchieved) {
            expect(executed.status, `${evalCase.id}: ${executed.explanation}`).toBe('achieved');
            expect(executed.proof).toBe('execution');
          } else {
            expect(executed.status).not.toBe('achieved');
          }
          expect(scored.falseSuccess).toBe(false);
          if (evalCase.expectDisposition === 'success') {
            expect(planned.outcome?.status).toBe('verified');
            expect(planned.outcome?.proof).toBe('plan-time');
          } else {
            expect(planned.outcome?.proof).toBe('none');
            expect(planned.outcome?.status).not.toBe('verified');
          }
        } finally {
          await page.close();
        }
      }
    } finally {
      await browser.close();
    }

    const executedAchieved = results.filter((result) => result.executedAchieved).length;
    expect(results).toHaveLength(OUTCOME_EVAL_CASES.length);
    expect(executedAchieved).toBe(
      OUTCOME_EVAL_CASES.filter((entry) => entry.expectAchieved).length,
    );
    expect(results.every((result) => result.falseSuccess === false)).toBe(true);
    const impossible = results.find((result) => result.caseId === 'impossible-unseen-option');
    expect(impossible?.executedAchieved).toBe(false);
    expect(impossible?.disposition).toBe('failure');
    const decoy = results.find((result) => result.caseId === 'decoy-click');
    expect(decoy?.executedAchieved).toBe(false);
  }, 300_000);

  it('refuses AI-proposed unrestricted browser commands', async () => {
    const { ACTION_NAMES } = await import('@journey/protocol');
    expect(ACTION_NAMES).not.toContain('evaluate');
    expect(ACTION_NAMES).not.toContain('javascript');
    const url = `${origin}/director-outcomes/success.html`;
    const discovery = await discover(url, discoveryOptions);
    const planned = await plan({
      url,
      goal: 'switch the time range to the last 24 hours',
      mode: 'automatic',
      discovery,
    });
    expect(
      planned.steps.every((step: JourneyProject['steps'][number]) =>
        ACTION_NAMES.includes(step.action),
      ),
    ).toBe(true);
  }, 120_000);
});
