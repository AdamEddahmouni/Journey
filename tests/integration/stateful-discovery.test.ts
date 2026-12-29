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

      // Three tab panels exist in the DOM plus the collapsed filter
      // disclosure; exactly one tab panel is active.
      expect(page?.views?.filter((view) => view.kind === 'tabpanel')).toHaveLength(3);
      const filters = page?.views?.find((view) => view.kind === 'disclosure');
      expect(filters?.control).toEqual({ role: 'button', name: 'More filters' });
      expect(page?.views?.filter((view) => view.active)).toHaveLength(1);
      expect(discovery.diagnostics?.pagesVisited).toBe(1);
      // Depth 0 stops before the same-origin links on this page are followed.
      expect(discovery.diagnostics?.stopReason).toBe('depth-limit');
      expect(discovery.diagnostics?.limits).toEqual({
        maxPages: 1,
        maxDepth: 0,
        timeoutMs: 45_000,
      });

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
      expect(dateFilter?.requiresChain).toEqual([{ role: 'button', name: 'More filters' }]);

      // Landmark sections group headings and controls.
      expect(
        page?.sections?.some(
          (section) => section.role === 'main' && section.headings.includes('Activity'),
        ),
      ).toBe(true);

      // Semantic feature groups expose the same structure to the planner.
      expect(
        page?.featureGroups?.some((group) => group.kind === 'view' && group.name === 'Members'),
      ).toBe(true);
      expect(page?.featureGroups?.some((group) => group.kind === 'section')).toBe(true);
    } finally {
      await closeServer(server);
    }
  }, 120_000);

  it('maps nested disclosures, menus and dialogs, with prerequisite chains and probe evidence', async () => {
    const { server, origin } = await startFixtureServer();
    try {
      const discovery = await discover(`${origin}/stateful/disclosures.html`, {
        maxPages: 1,
        maxDepth: 0,
        timeoutMs: 60_000,
        headless: true,
        maxProbesPerPage: 10,
      });
      const page = discovery.pages[0];
      expect(page).toBeDefined();

      // Menus and dialogs are views with their own kind and control.
      expect(
        page?.views?.some((view) => view.kind === 'menu' && view.control?.name === 'Actions'),
      ).toBe(true);
      expect(
        page?.views?.some(
          (view) => view.kind === 'dialog' && view.control?.name === 'Open settings',
        ),
      ).toBe(true);

      // Nested native disclosures: the inner action needs both summaries,
      // outermost first, and requires is the nearest one.
      const inner = page?.elements.find((element) => element.name === 'Inner action');
      expect(inner?.requiresChain?.map((control) => control.name)).toEqual([
        'Outer section',
        'Inner section',
      ]);
      expect(inner?.requires).toEqual(inner?.requiresChain?.at(-1));

      // A control inside an unopened dialog is gated on the dialog's control.
      const nickname = page?.elements.find((element) => element.name === 'Nickname');
      expect(nickname?.requires).toEqual({ role: 'button', name: 'Open settings' });

      // Probing is evidence, not an assumption: the dialog was observed and
      // the reload restored the page, and a revealed link was recorded.
      const dialog = page?.transitions?.find(
        (transition) => transition.control.name === 'Open settings',
      );
      expect(dialog?.observed).toBe(true);
      expect(dialog?.evidence?.changed).toBe(true);
      expect(dialog?.evidence?.restored).toBe(true);
      const links = page?.transitions?.find(
        (transition) => transition.control.name === 'Show related',
      );
      expect(
        links?.evidence?.revealedLinks?.some((href) => href.endsWith('/stateful/reports.html')),
      ).toBe(true);
      expect(discovery.diagnostics?.probes?.failedRestore).toBe(0);
    } finally {
      await closeServer(server);
    }
  }, 180_000);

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
      // The probe records what it saw and proves the reload restored the page.
      expect(observed[0]?.evidence?.changed).toBe(true);
      expect(observed[0]?.evidence?.restored).toBe(true);
      expect(discovery.diagnostics?.probes).toEqual({
        attempted: 1,
        observed: 1,
        restored: 1,
        failedRestore: 0,
      });
    } finally {
      await closeServer(server);
    }
  }, 120_000);
});
