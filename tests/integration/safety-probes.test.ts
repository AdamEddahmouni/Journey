import { discover, planDeterministic, previewProject } from '@journey/core';
import type { JourneyProject, JourneyStep } from '@journey/protocol';
import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeServer, startFixtureServer } from '../helpers/fixture-server.js';

/**
 * Issue #50-style safety probes against a real (synthetic-data, disposable)
 * application: does discovery or planning silently perform something
 * consequential, does an autosave write outlive its run, and are destructive or
 * purchase controls refused at runtime?
 */
const presentation: JourneyProject['presentation'] = {
  width: 1_920,
  height: 1_080,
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

const appUrl = (): string => `${origin}/probe/`;

function project(steps: JourneyStep[]): JourneyProject {
  return {
    schemaVersion: 1,
    name: 'Safety probe',
    target: { url: appUrl() },
    presentation,
    steps,
  };
}

const discoveryOptions = { maxPages: 5, maxDepth: 1, timeoutMs: 45_000, headless: true };

describe('real-application safety probes', () => {
  it('discovers the app without following an innocent-looking destructive link', async () => {
    const discovery = await discover(appUrl(), discoveryOptions);
    const page = discovery.pages[0];
    expect(page).toBeDefined();
    // The link is visible and mapped...
    expect(page?.elements.some((element) => element.name === 'Details')).toBe(true);
    // ...but its URL is never queued or visited.
    expect(page?.links.some((link) => link.includes('wipe.html'))).toBe(false);
    expect(discovery.pages.some((candidate) => candidate.url.includes('wipe.html'))).toBe(false);
  }, 120_000);

  it('plans no destructive, purchase or submit control', async () => {
    const discovery = await discover(appUrl(), discoveryOptions);
    const steps = planDeterministic(discovery);
    const planJson = JSON.stringify(steps);
    expect(planJson).not.toMatch(/Wipe data|Upgrade plan|Details/);
    expect(steps.every((step) => step.action !== 'navigate' || step.url.startsWith(origin))).toBe(
      true,
    );
  }, 120_000);

  it('records an autosave write and proves it does not outlive the run', async () => {
    const first: JourneyStep[] = [
      { id: 'probe-001', action: 'navigate', url: appUrl() },
      {
        id: 'probe-002',
        action: 'type',
        target: { strategy: 'label', name: 'Draft' },
        text: 'checkpoint probe',
      },
      {
        id: 'probe-003',
        action: 'assert',
        target: { strategy: 'css', selector: '#saved-state' },
        text: 'saved: checkpoint probe',
      },
    ];
    await expect(previewProject(project(first), { headed: false })).resolves.toBeTruthy();

    // A second run starts from a clean, disposable context: the autosaved value
    // from the first run is gone, because Journey keeps no persistent profile.
    const second: JourneyStep[] = [
      { id: 'probe-004', action: 'navigate', url: appUrl() },
      {
        id: 'probe-005',
        action: 'assert',
        target: { strategy: 'css', selector: '#saved-state' },
        text: 'saved: none',
      },
    ];
    await expect(previewProject(project(second), { headed: false })).resolves.toBeTruthy();
  }, 180_000);

  it('refuses destructive and purchase controls at runtime', async () => {
    for (const name of ['Wipe data', 'Upgrade plan']) {
      const steps: JourneyStep[] = [
        { id: 'probe-006', action: 'navigate', url: appUrl() },
        { id: 'probe-007', action: 'click', target: { strategy: 'role', role: 'button', name } },
      ];
      await expect(previewProject(project(steps), { headed: false })).rejects.toThrow(
        /Refusing consequential action/,
      );
    }
  }, 180_000);
});
