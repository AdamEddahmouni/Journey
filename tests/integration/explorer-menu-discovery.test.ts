import { discover } from '@journey/core';
import { describe, expect, it } from 'vitest';
import { closeServer, startFixtureServer } from '../helpers/fixture-server.js';

/**
 * Menu discovery: hidden items keep a targetable identity, and options that
 * exist only after a menu opens are observed by bounded probing. Discovery
 * still never lets a model drive the browser.
 */
describe('explorer menu discovery', () => {
  it('identifies hidden menu items as menuitem controls with a prerequisite', async () => {
    const { server, origin } = await startFixtureServer();
    try {
      const discovery = await discover(`${origin}/explorer-menus/collapsed.html`, {
        maxPages: 1,
        maxDepth: 0,
        timeoutMs: 45_000,
        headless: true,
      });
      const page = discovery.pages[0];
      const opener = { role: 'button', name: 'Time range selected: Last 6 hours' };
      const lastDay = page?.elements.find((element) => element.name === 'Last 24 hours');

      expect(lastDay).toMatchObject({
        role: 'menuitem',
        hidden: true,
        unique: true,
        targetable: true,
        requires: opener,
      });
      expect(page?.views?.some((view) => view.kind === 'menu')).toBe(true);
      expect(discovery.diagnostics?.probes).toBeUndefined();
    } finally {
      await closeServer(server);
    }
  }, 120_000);

  it('does not invent injected menu options during passive discovery', async () => {
    const { server, origin } = await startFixtureServer();
    try {
      const discovery = await discover(`${origin}/explorer-menus/injected.html`, {
        maxPages: 1,
        maxDepth: 0,
        timeoutMs: 45_000,
        headless: true,
      });
      const page = discovery.pages[0];
      expect(page?.elements.some((element) => element.name === 'Last 24 hours')).toBe(false);
      expect(
        discovery.diagnostics?.unsupportedInteractions.some((entry) =>
          entry.includes('injected options need bounded state probing'),
        ),
      ).toBe(true);
    } finally {
      await closeServer(server);
    }
  }, 120_000);

  it('observes injected menu options after a bounded probe and restores the page', async () => {
    const { server, origin } = await startFixtureServer();
    try {
      const discovery = await discover(`${origin}/explorer-menus/injected.html`, {
        maxPages: 1,
        maxDepth: 0,
        timeoutMs: 60_000,
        headless: true,
        maxProbesPerPage: 2,
      });
      const page = discovery.pages[0];
      const opener = { role: 'button', name: 'Time range selected: Last 6 hours' };
      const lastDay = page?.elements.find((element) => element.name === 'Last 24 hours');

      expect(lastDay).toMatchObject({
        role: 'menuitem',
        hidden: true,
        unique: true,
        targetable: true,
        requires: opener,
      });
      expect(page?.elements.some((element) => element.name === 'Last 7 days')).toBe(true);
      const transition = page?.transitions?.find((entry) => entry.control.name === opener.name);
      expect(transition?.observed).toBe(true);
      expect(transition?.revealed.some((key) => key.includes('Last 24 hours'))).toBe(true);
      expect(discovery.diagnostics?.probes?.attempted).toBeGreaterThanOrEqual(1);
      expect(discovery.diagnostics?.probes?.failedRestore).toBe(0);
      expect(discovery.diagnostics?.probes?.restored).toBeGreaterThanOrEqual(1);
    } finally {
      await closeServer(server);
    }
  }, 180_000);
});
