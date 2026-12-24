import { discover, planDeterministic, previewProject } from '@journey/core';
import type { JourneyProject } from '@journey/protocol';
import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeServer, startFixtureServer } from '../helpers/fixture-server.js';

/**
 * A plan is built against one discovery snapshot, but its own earlier steps
 * can change the state later targets were discovered in (issue #63: a sort
 * select reordered and paginated a catalogue, then a scroll targeted a product
 * heading that no longer existed). The catalogue fixture really removes the
 * list items a sort or filter no longer shows.
 */

const discoveryOptions = { maxPages: 10, maxDepth: 2, timeoutMs: 45_000, headless: true };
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

function projectFor(path: string, steps: JourneyProject['steps']): JourneyProject {
  return {
    schemaVersion: 1,
    name: 'Plan state change',
    target: { url: `${origin}${path}` },
    presentation,
    steps,
  };
}

describe('state-changing controls', () => {
  it('plans the list targets before the control that removes them, and the plan completes', async () => {
    const discovery = await discover(`${origin}/catalogue/`, discoveryOptions);
    const steps = planDeterministic(discovery);

    const selectIndex = steps.findIndex(
      (step) =>
        step.action === 'select' &&
        step.target.strategy === 'role' &&
        step.target.name === 'Sort by',
    );
    expect(selectIndex).toBeGreaterThanOrEqual(0);

    // Every scroll planned from the default-state snapshot runs while that
    // snapshot is still current.
    const scrollIndexes = steps.flatMap((step, index) => (step.action === 'scroll' ? [index] : []));
    expect(scrollIndexes.length).toBeGreaterThan(0);
    for (const index of scrollIndexes) expect(index).toBeLessThan(selectIndex);

    // After the state change the snapshot is no longer trusted: no further
    // scroll or field target is planned on the old page.
    expect(steps.slice(selectIndex).some((step) => step.action === 'scroll')).toBe(false);

    const { events } = await previewProject(projectFor('/catalogue/', steps), {
      headed: false,
      recoveryBudgetMs: 2_000,
    });
    expect(events.some((event) => event.type === 'select')).toBe(true);
    expect(events.some((event) => event.type === 'scroll')).toBe(true);
  }, 180_000);

  it('stops with a specific reason naming the step that changed the page', async () => {
    const steps: JourneyProject['steps'] = [
      { id: 'step-001', action: 'navigate', url: `${origin}/catalogue/` },
      {
        id: 'step-002',
        action: 'select',
        target: { strategy: 'role', role: 'combobox', name: 'Sort by' },
        value: 'price',
      },
      {
        id: 'step-003',
        action: 'scroll',
        target: { strategy: 'heading', name: 'Pocket notebook' },
      },
    ];
    const failure = await previewProject(projectFor('/catalogue/', steps), {
      headed: false,
      recoveryBudgetMs: 1_500,
    }).then(
      () => null,
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(Error);
    const message = (failure as Error).message;
    expect(message).toMatch(/could not resolve heading "Pocket notebook"/);
    // The reason names the earlier state change instead of a generic "the
    // application may have changed".
    expect(message).toMatch(/step-002/);
    expect(message).toMatch(/Sort by/);
    expect(message).toMatch(/changed after/);
  }, 120_000);
});
