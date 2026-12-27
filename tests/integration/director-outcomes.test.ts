import { discover, plan, previewProject } from '@journey/core';
import type { JourneyProject } from '@journey/protocol';
import { chromium, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import { closeServer, startFixtureServer } from '../helpers/fixture-server.js';
import { OUTCOME_EVAL_CASES, scoreOutcomeCase } from '../fixtures/director-outcomes/evaluate.js';

const discoveryOptions = { maxPages: 1, maxDepth: 0, timeoutMs: 45_000, headless: true };
const presentation: JourneyProject['presentation'] = {
  width: 1920,
  height: 1080,
  fps: 30,
  theme: 'dark',
  motion: 'smooth',
};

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

async function executePlan(page: Page, steps: JourneyProject['steps']): Promise<void> {
  for (const step of steps) {
    if (step.action === 'navigate') {
      await page.goto(step.url, { waitUntil: 'domcontentloaded' });
      continue;
    }
    if (step.action === 'wait') {
      await page.waitForTimeout(step.durationMs);
      continue;
    }
    if (!('target' in step)) continue;
    const target = step.target;
    const locator =
      target.strategy === 'role'
        ? page.getByRole(target.role as Parameters<Page['getByRole']>[0], {
            name: target.name,
            exact: true,
          })
        : target.strategy === 'text'
          ? page.getByText(target.text, { exact: true })
          : target.strategy === 'label'
            ? page.getByLabel(target.name, { exact: true })
            : target.strategy === 'heading'
              ? page.getByRole('heading', { name: target.name, exact: true })
              : null;
    if (!locator) continue;
    if (step.action === 'click') await locator.click();
    else if (step.action === 'assert' && step.state === 'visible') {
      await locator.waitFor({ state: 'visible' });
    } else if (step.action === 'select') {
      await locator.selectOption(step.value);
    }
  }
}

describe('Director outcome fixture evaluation', () => {
  it('measures achieved outcomes for successful, impossible and ambiguous objectives', async () => {
    const browser = await chromium.launch({ headless: true });
    const results = [];
    try {
      for (const evalCase of OUTCOME_EVAL_CASES) {
        const url = `${origin}/director-outcomes/${evalCase.fixture}`;
        const discovery = await discover(url, discoveryOptions);
        const planned = await plan({
          url,
          goal: evalCase.goal,
          mode: 'automatic',
          discovery,
        });
        const page = await browser.newPage();
        try {
          await page.goto(url, { waitUntil: 'domcontentloaded' });
          expect(await readOutcomeState(page)).toBe('pending');
          await executePlan(page, planned.steps);
          const achieved = (await readOutcomeState(page)) === 'achieved';
          const scored = scoreOutcomeCase(evalCase, planned.outcome, planned.steps, achieved);
          results.push(scored);
          expect(planned.outcome?.disposition).toBe(evalCase.expectDisposition);
          expect(planned.outcome?.executionObserved).toBe(false);
          expect(achieved).toBe(evalCase.expectAchieved);
          expect(scored.falseSuccess).toBe(false);
          if (evalCase.expectDisposition === 'success') {
            expect(planned.outcome?.status).toBe('verified');
            expect(planned.outcome?.proof).toBe('plan-time');
            await previewProject(
              {
                schemaVersion: 1,
                name: evalCase.id,
                target: { url },
                presentation,
                steps: planned.steps,
              },
              { headed: false, recoveryBudgetMs: 3_000 },
            );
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

    const achievedCount = results.filter((result) => result.achieved).length;
    const successClaims = results.filter((result) => result.disposition === 'success').length;
    expect(results).toHaveLength(4);
    expect(achievedCount).toBe(2);
    expect(successClaims).toBe(2);
    expect(results.every((result) => result.falseSuccess === false)).toBe(true);
    // Impossible and ambiguous cases may click a related control; that is not
    // counted as achievement.
    const impossible = results.find((result) => result.caseId === 'impossible-unseen-option');
    expect(impossible?.achieved).toBe(false);
    expect(impossible?.disposition).toBe('failure');
  }, 180_000);
});
