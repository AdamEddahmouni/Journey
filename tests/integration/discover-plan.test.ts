import { discover, planDeterministic } from '@journey/core';
import { describe, expect, it } from 'vitest';
import { closeServer, startFixtureServer } from '../helpers/fixture-server.js';

describe('discovery and planning in a real browser', () => {
  it('maps the fixture site and produces an executable plan', async () => {
    const { server, origin } = await startFixtureServer();
    try {
      const discovery = await discover(`${origin}/landing/`, {
        maxPages: 10,
        maxDepth: 2,
        timeoutMs: 45_000,
        headless: true,
      });

      expect(discovery.pages.length).toBeGreaterThanOrEqual(2);
      const home = discovery.pages[0];
      expect(home?.title).toContain('Acme Analytics');
      expect(home?.headings).toContain('Features');

      const steps = planDeterministic(discovery);
      expect(steps[0]).toMatchObject({ action: 'navigate' });
      expect(steps.some((step) => step.action === 'scroll')).toBe(true);
    } finally {
      await closeServer(server);
    }
  }, 120_000);
});
