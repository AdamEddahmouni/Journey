import { discover, planDeterministic } from '@journey/core';
import { describe, expect, it } from 'vitest';
import { closeServer, startFixtureServer } from '../helpers/fixture-server.js';

/**
 * Stateful discovery (V020-A): views, sections, transitions and interaction
 * prerequisites are modeled from the DOM, and planning respects them. Active
 * probing is opt-in and bounded.
 */
describe('stateful discovery', () => {
  it('maps views, sections and prerequisites without activating anything', async () => {
    const { server, origin } = await startFixtureServer();
    try {
      const discovery = await discover(`${origin}/stateful/`, {
        maxPages: 1,
        maxDepth: 0,
        timeoutMs: 45_000,
        headless: true,
      });
      const page = discovery.pages[0];
      expect(page).toBeDefined();

      // Three tab panels exist in the DOM; exactly one is active.
      expect(page?.views).toHaveLength(3);
      expect(page?.views?.filter((view) => view.active)).toHaveLength(1);

      // The Members tab declares a transition to its panel.
      const members = page?.transitions?.find((entry) => entry.control.name === 'Members');
      expect(members).toBeDefined();
      expect(members?.observed).toBe(false);
      expect(members?.revealed.length).toBeGreaterThan(0);

      // Controls inside the hidden panel carry their prerequisite and view.
      const invite = page?.elements.find((element) => element.name === 'Invite email');
      expect(invite?.requires).toEqual({ role: 'tab', name: 'Members' });
      expect(invite?.view).toBe(members?.to);

      // A collapsed disclosure is a prerequisite for the controls it hides.
      const dateFilter = page?.elements.find((element) => element.name === 'Date range');
      expect(dateFilter?.requires).toEqual({ role: 'button', name: 'More filters' });

      // Landmark sections group headings and controls.
      expect(
        page?.sections?.some(
          (section) => section.role === 'main' && section.headings.includes('Activity'),
        ),
      ).toBe(true);
    } finally {
      await closeServer(server);
    }
  }, 120_000);

  it('plans a view switch before the controls it reveals and skips unopened views', async () => {
    const { server, origin } = await startFixtureServer();
    try {
      const discovery = await discover(`${origin}/stateful/`, {
        maxPages: 1,
        maxDepth: 0,
        timeoutMs: 45_000,
        headless: true,
      });
      const plan = planDeterministic(discovery);
      const indexOf = (predicate: (step: (typeof plan)[number]) => boolean): number =>
        plan.findIndex(predicate);
      const tab = indexOf(
        (step) =>
          step.action === 'click' &&
          'target' in step &&
          step.target.strategy === 'role' &&
          step.target.name === 'Members',
      );
      const invite = indexOf(
        (step) =>
          step.action === 'type' &&
          'target' in step &&
          step.target.strategy === 'role' &&
          step.target.name === 'Invite email',
      );
      expect(tab).toBeGreaterThanOrEqual(0);
      expect(invite).toBeGreaterThan(tab);
      // The Billing view was never opened, so its controls must not be planned.
      expect(
        plan.some(
          (step) =>
            'target' in step &&
            step.target.strategy === 'role' &&
            step.target.name === 'Compare plans',
        ),
      ).toBe(false);
    } finally {
      await closeServer(server);
    }
  }, 120_000);

  it('observes a transition only when bounded probing is explicitly enabled', async () => {
    const { server, origin } = await startFixtureServer();
    try {
      const discovery = await discover(`${origin}/stateful/`, {
        maxPages: 1,
        maxDepth: 0,
        timeoutMs: 45_000,
        headless: true,
        maxProbesPerPage: 1,
      });
      const observed = discovery.pages[0]?.transitions?.filter((entry) => entry.observed) ?? [];
      expect(observed).toHaveLength(1);
    } finally {
      await closeServer(server);
    }
  }, 120_000);
});
