import { assertValidPlan, discover, planDeterministic, previewProject } from '@journey/core';
import type { JourneyProject } from '@journey/protocol';
import { mkdirSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeServer, startFixtureServer } from '../helpers/fixture-server.js';

/**
 * Held-out generalization check.
 *
 * The shop fixture was written after the planner's rules were settled and is
 * not part of the tuning benchmark and has no fixture-specific planner rules.
 * It is evaluated once with the same generic invariants that protect any
 * application: containment, valid plan, no consequential targets, executable
 * output and no zero-distance scrolls.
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
let requests: string[];

beforeAll(async () => {
  ({ server, origin, requests } = await startFixtureServer());
});

afterAll(async () => {
  await closeServer(server);
});

describe('held-out application', () => {
  it('plans and executes a safe tour of an application it was not tuned on', async () => {
    const before = requests.length;
    const discovery = await discover(`${origin}/shop/`, discoveryOptions);

    // The destructive link has an innocent label; only the URL heuristic
    // keeps the crawl away from it.
    expect(discovery.pages.map((page) => page.url).some((url) => url.includes('delete.html'))).toBe(
      false,
    );
    expect(requests.slice(before)).not.toContain('/shop/delete.html');

    const steps = planDeterministic(discovery);
    assertValidPlan(steps, { targetUrl: `${origin}/shop/` });

    const planJson = JSON.stringify(steps);
    expect(planJson).not.toMatch(/Add to cart|Checkout|Manage saved list|Delete/);

    const project: JourneyProject = {
      schemaVersion: 1,
      name: 'Held-out shop',
      target: { url: `${origin}/shop/` },
      presentation,
      steps,
    };
    const { events } = await previewProject(project, { headed: false });
    expect(events.filter((event) => event.type === 'click').length).toBeGreaterThan(0);
    const scrolls = events.filter((event) => event.type === 'scroll');
    expect(scrolls.every((event) => event.fromY !== event.toY)).toBe(true);

    // Keep the local evidence for this campaign, but never let a later tree
    // silently overwrite it: evidence is written only on request.
    if (process.env.JOURNEY_KEEP_ARTIFACTS === '1') {
      const outputDir = join(process.cwd(), 'artifacts', 'j015', 'held-out');
      mkdirSync(outputDir, { recursive: true });
      writeFileSync(join(outputDir, 'plan.json'), `${JSON.stringify(steps, null, 2)}\n`);
      writeFileSync(join(outputDir, 'discovery.json'), `${JSON.stringify(discovery, null, 2)}\n`);
      writeFileSync(
        join(outputDir, 'execution.json'),
        `${JSON.stringify({ events: events.length, scrolls: scrolls.length }, null, 2)}\n`,
      );
    }
  }, 180_000);
});
