import { discover, discoveryTruncationMessage, plan, planDeterministic } from '@journey/core';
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

  it('reports separate discovery and planning timings in a real browser', async () => {
    const { server, origin } = await startFixtureServer();
    try {
      const result = await plan({
        url: `${origin}/landing/`,
        mode: 'automatic',
        explorerMaxPages: 1,
        explorerMaxDepth: 0,
        explorerTimeoutMs: 45_000,
      });
      expect(result.steps.length).toBeGreaterThan(0);
      expect(result.timings.discoveryMs).toBeGreaterThan(0);
      expect(result.timings.planningMs).toBeGreaterThanOrEqual(0);
      expect(result.timings.planTotalMs).toBeGreaterThanOrEqual(result.timings.discoveryMs);
      expect(result.timings.planTotalMs).toBeGreaterThanOrEqual(result.timings.planningMs);
    } finally {
      await closeServer(server);
    }
  }, 120_000);

  it('names the exact page limit and retry when discovery is truncated', async () => {
    const { server, origin } = await startFixtureServer();
    try {
      const discovery = await discover(`${origin}/landing/`, {
        maxPages: 1,
        maxDepth: 2,
        timeoutMs: 45_000,
        headless: true,
      });
      expect(discovery.diagnostics?.stopReason).toBe('page-limit');
      expect(discovery.diagnostics?.limits).toEqual({
        maxPages: 1,
        maxDepth: 2,
        timeoutMs: 45_000,
      });
      expect(discoveryTruncationMessage(discovery.diagnostics)).toBe(
        'Discovery stopped at the page limit (1 page); retry with --max-pages 2 to scan more.',
      );
    } finally {
      await closeServer(server);
    }
  }, 120_000);

  it('names the exact depth limit when discovery is truncated by depth', async () => {
    const { server, origin } = await startFixtureServer();
    try {
      const discovery = await discover(`${origin}/landing/`, {
        maxPages: 10,
        maxDepth: 0,
        timeoutMs: 45_000,
        headless: true,
      });
      expect(discovery.diagnostics?.stopReason).toBe('depth-limit');
      expect(discovery.diagnostics?.limits).toEqual({
        maxPages: 10,
        maxDepth: 0,
        timeoutMs: 45_000,
      });
      expect(discoveryTruncationMessage(discovery.diagnostics)).toBe(
        'Discovery stopped at the depth limit (0 levels); retry with --max-depth 1 to scan more.',
      );
    } finally {
      await closeServer(server);
    }
  }, 120_000);
});
