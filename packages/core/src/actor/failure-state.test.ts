import type { JourneyStep } from '@journey/protocol';
import type { Locator, Page } from 'playwright';
import { describe, expect, it } from 'vitest';
import { createSafetyPolicy } from '../safety/index.js';
import { Actor, AmbiguousTargetError } from './index.js';

/**
 * The Actor reports which step failed and whether that step may already have
 * dispatched input. Recovery uses those two facts to refuse a retry that could
 * repeat an unknown action. These tests drive the real Actor against a minimal
 * fake page so the dispatch boundary is pinned without a browser.
 */
const policy = createSafetyPolicy('http://localhost:3000');

const clickStep: JourneyStep = {
  id: 'step-002',
  action: 'click',
  target: { strategy: 'role', role: 'button', name: 'Save' },
};

function fakePage(options: {
  count?: number;
  candidates?: Array<{ name: string; region: string | null; context: string | null }>;
  clickError?: Error;
}): Page {
  const candidateList = options.candidates ?? [];
  const locator = {
    count: async () => options.count ?? 1,
    evaluateAll: async () => candidateList,
    first: () => locator,
    innerText: async () => 'Save',
    getAttribute: async () => null,
    ariaSnapshot: async () => '',
    evaluate: async () => ({
      disabled: false,
      notRendered: false,
      visuallyHidden: false,
      ariaHidden: false,
      hiddenReason: '',
    }),
    scrollIntoViewIfNeeded: async () => {},
    boundingBox: async () => ({ x: 0, y: 0, width: 20, height: 20 }),
    click: async () => {
      if (options.clickError) throw options.clickError;
    },
  } as unknown as Locator;
  return {
    getByRole: () => locator,
    evaluate: async () => undefined,
    url: () => 'http://localhost:3000/',
    waitForTimeout: async () => {},
  } as unknown as Page;
}

const actorFor = (page: Page): Actor =>
  new Actor(page, {
    now: () => 0,
    policy,
    recoveryBudgetMs: 0,
    postInteractionHoldMs: 0,
  });

describe('Actor failure state', () => {
  it('marks a click that throws after dispatch as uncertain', async () => {
    const actor = actorFor(fakePage({ clickError: new Error('click failed after dispatch') }));
    const failure = await actor.run([clickStep]).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(Error);
    expect(actor.failureStep).toEqual({ index: 0, step: clickStep });
    expect(actor.hasUncertainDispatch).toBe(true);
  });

  it('does not mark a target that never resolved as uncertain', async () => {
    const actor = actorFor(fakePage({ count: 0 }));
    const failure = await actor.run([clickStep]).catch((error: unknown) => error);
    expect((failure as Error).message).toMatch(/could not resolve button "Save"/);
    expect(actor.failureStep).toEqual({ index: 0, step: clickStep });
    expect(actor.hasUncertainDispatch).toBe(false);
  });

  it('stops on an ambiguous target without marking a dispatch', async () => {
    const actor = actorFor(
      fakePage({
        count: 2,
        candidates: [
          { name: 'Save', region: 'form: Billing', context: null },
          { name: 'Save', region: 'form: Profile', context: null },
        ],
      }),
    );
    const failure = await actor.run([clickStep]).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(AmbiguousTargetError);
    expect(actor.failureStep).toEqual({ index: 0, step: clickStep });
    expect(actor.hasUncertainDispatch).toBe(false);
  });
});
