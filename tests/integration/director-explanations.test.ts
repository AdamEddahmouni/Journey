import { discover, planNarrativeDeterministic } from '@journey/core';
import { describe, expect, it } from 'vitest';
import { closeServer, startFixtureServer } from '../helpers/fixture-server.js';

const decisionRules = [
  'objective-order',
  'highest-score',
  'document-order',
  'alphabetical-name',
  'discovery-order',
  'only-candidate',
  'prerequisite',
  'dialog-dismissal',
  'page-transition',
];

/**
 * End-to-end Director explanation proof: real Chromium discovery drives the
 * planner, and every explanation must match the concrete planned step.
 */
describe('director explanations from real discovery', () => {
  it('aligns explanations and rejected alternatives with discovered tab and field decisions', async () => {
    const { server, origin } = await startFixtureServer();
    try {
      const discovery = await discover(`${origin}/stateful/`, {
        maxPages: 1,
        maxDepth: 0,
        timeoutMs: 45_000,
        headless: true,
      });
      const narrative = planNarrativeDeterministic(discovery, 20);
      const stepById = new Map(narrative.steps.map((step) => [step.id, step]));
      for (const interaction of narrative.diagnostics.interactions) {
        const step = stepById.get(interaction.stepId);
        expect(step, interaction.stepId).toBeDefined();
        expect(step?.action).toBe(interaction.action);
        expect(decisionRules).toContain(interaction.decisionRule);
        expect(interaction.successConditionStatus).toBe('predicted');
        expect(JSON.stringify(interaction)).not.toContain('observedOutcome');
        for (const alternative of interaction.alternatives) {
          expect(alternative.rejectionReason, alternative.target).toBeDefined();
        }
      }

      const members = narrative.diagnostics.interactions.find(
        (entry) => entry.chosen.target === 'tab "Members"',
      );
      expect(members).toBeDefined();
      expect(stepById.get(members!.stepId)).toMatchObject({
        action: 'click',
        target: { strategy: 'role', role: 'tab', name: 'Members' },
      });
      expect(members?.successCondition).toBe(
        'The view controlled by tab "Members" becomes visible.',
      );

      const invite = narrative.diagnostics.interactions.find(
        (entry) => entry.chosen.target === 'textbox "Invite email"',
      );
      expect(invite).toBeDefined();
      expect(stepById.get(invite!.stepId)).toMatchObject({
        action: 'type',
        target: { strategy: 'role', role: 'textbox', name: 'Invite email' },
      });
      expect(invite?.pageUrl).toBe(`${origin}/stateful/`);

      const excluded = narrative.diagnostics.excludedInteractions ?? [];
      expect(excluded).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            target: 'tab "Overview"',
            reasons: expect.arrayContaining(['already-satisfied']),
          }),
        ]),
      );
    } finally {
      await closeServer(server);
    }
  }, 120_000);

  it('explains a rejected dynamic-menu alternative from real discovery', async () => {
    const { server, origin } = await startFixtureServer();
    try {
      const discovery = await discover(`${origin}/stateful/disclosures.html`, {
        maxPages: 1,
        maxDepth: 0,
        timeoutMs: 60_000,
        headless: true,
        maxProbesPerPage: 10,
      });
      expect(
        discovery.pages[0]?.views?.some(
          (view) => view.kind === 'menu' && view.control?.name === 'Actions',
        ),
      ).toBe(true);
      const narrative = planNarrativeDeterministic(discovery, 20, 'export');
      const stepById = new Map(narrative.steps.map((step) => [step.id, step]));
      const chosen = narrative.diagnostics.interactions.find(
        (entry) => entry.chosen.target === 'button "Actions"',
      );
      expect(chosen).toBeDefined();
      expect(stepById.get(chosen!.stepId)).toMatchObject({
        action: 'click',
        target: { strategy: 'role', role: 'button', name: 'Actions' },
      });
      expect(chosen?.decisionRule).toBe('highest-score');
      expect(chosen?.successCondition).toBe('The disclosure button "Actions" opens.');
      expect(chosen?.successConditionStatus).toBe('predicted');
      for (const target of ['button "Open settings"', 'button "Show related"']) {
        const alternative = chosen?.alternatives.find((entry) => entry.target === target);
        expect(alternative?.rejectionReason, target).toBe('lower score');
      }
      const menuItem = narrative.diagnostics.interactions.find(
        (entry) => entry.chosen.target === 'menuitem "Export"',
      );
      expect(menuItem).toBeDefined();
      expect(stepById.get(menuItem!.stepId)).toMatchObject({
        action: 'click',
        target: { strategy: 'role', role: 'menuitem', name: 'Export' },
      });
      expect(menuItem?.decisionRule).toBe('highest-score');
      expect(menuItem?.successCondition).toBe(
        'The menu item menuitem "Export" activates its command.',
      );
      expect(
        menuItem?.alternatives.find((entry) => entry.target === 'menuitem "Duplicate"')
          ?.rejectionReason,
      ).toBe('lower score');
    } finally {
      await closeServer(server);
    }
  }, 120_000);

  it('explains duplicate, disabled, hidden and truncated controls found in a real page', async () => {
    const { server, origin } = await startFixtureServer();
    try {
      const discovery = await discover(`${origin}/accessible/`, {
        maxPages: 1,
        maxDepth: 0,
        timeoutMs: 45_000,
        headless: true,
      });
      const narrative = planNarrativeDeterministic(discovery, 20);
      const excluded = narrative.diagnostics.excludedInteractions ?? [];
      const duplicate = excluded.find((entry) => entry.target === 'button "Duplicate"');
      expect(duplicate).toMatchObject({
        reasons: expect.arrayContaining(['ambiguous-duplicate']),
        count: 2,
      });
      expect(
        excluded.find((entry) => entry.target === 'button "Disabled action"')?.reasons,
      ).toContain('disabled');
      expect(excluded.find((entry) => entry.target === 'button "Hidden action"')?.reasons).toEqual(
        expect.arrayContaining(['hidden-without-prerequisite']),
      );
      expect(
        excluded.some(
          (entry) =>
            entry.reasons.includes('truncated-name') || entry.reasons.includes('not-targetable'),
        ),
      ).toBe(true);
      const chosenTargets = narrative.diagnostics.interactions.map((entry) => entry.chosen.target);
      expect(chosenTargets).not.toContain('button "Duplicate"');
      expect(chosenTargets).not.toContain('button "Disabled action"');
      expect(chosenTargets).not.toContain('button "Hidden action"');
    } finally {
      await closeServer(server);
    }
  }, 120_000);

  it('redacts sensitive labels and URL secrets across every explanation field', async () => {
    const { server, origin } = await startFixtureServer();
    try {
      const discovery = await discover(`${origin}/director-explanations/`, {
        maxPages: 2,
        maxDepth: 1,
        timeoutMs: 60_000,
        headless: true,
      });
      expect(discovery.pages.some((page) => page.url.includes('CANARY_LINK_TOKEN'))).toBe(true);
      const narrative = planNarrativeDeterministic(discovery, 20);
      const serialized = JSON.stringify({
        scenes: narrative.scenes,
        diagnostics: narrative.diagnostics,
      });
      expect(serialized).not.toContain('alice@example.test');
      expect(serialized).not.toContain('CANARY_LINK_TOKEN');

      const excluded = narrative.diagnostics.excludedInteractions ?? [];
      expect(excluded).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            target: 'textbox "Password for [redacted]"',
            reasons: expect.arrayContaining(['sensitive']),
          }),
          expect.objectContaining({
            target: 'button "Duplicate"',
            reasons: expect.arrayContaining(['ambiguous-duplicate']),
            count: 2,
          }),
          expect.objectContaining({
            target: 'button "Hidden action"',
            reasons: expect.arrayContaining(['hidden-without-prerequisite']),
          }),
        ]),
      );
      const menuItem = narrative.diagnostics.interactions.find(
        (entry) => entry.chosen.target === 'menuitem "Export"',
      );
      expect(menuItem).toBeDefined();
      const transition = narrative.diagnostics.interactions.find(
        (entry) => entry.chosen.target === 'link "Pricing"',
      );
      expect(transition).toBeDefined();
      expect(transition?.stepId).toBeDefined();
      expect(transition?.successCondition).toContain('access_token=[redacted]');
      expect(transition?.successConditionStatus).toBe('predicted');
      expect(
        narrative.diagnostics.decisions.some((decision) =>
          decision.chosen?.pageUrl.includes('access_token=[redacted]'),
        ),
      ).toBe(true);
      const menu = narrative.diagnostics.interactions.find(
        (entry) => entry.chosen.target === 'button "Actions"',
      );
      expect(menu).toBeDefined();
      expect(menu?.successConditionStatus).toBe('predicted');
    } finally {
      await closeServer(server);
    }
  }, 120_000);
});
