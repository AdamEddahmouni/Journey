import { AmbiguousTargetError, discover, planDeterministic, previewProject } from '@journey/core';
import type { JourneyProject, JourneyStep } from '@journey/protocol';
import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeServer, startFixtureServer } from '../helpers/fixture-server.js';

/**
 * Behavioral qualification for the fixture suite.
 *
 * Every test asserts an application state transition (visible text, hidden
 * text, discovered page map) rather than the mere emission of events, and the
 * negative cases assert that failures propagate. The fixtures are static
 * HTML/JS with deterministic timers; the shared read-only server keeps setup
 * cheap while each test stays independent.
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

function projectFor(path: string, steps: JourneyStep[]): JourneyProject {
  return {
    schemaVersion: 1,
    name: 'Fixture behavior',
    target: { url: `${origin}${path}` },
    presentation,
    steps,
  };
}

const navigate = (path: string): JourneyStep => ({
  id: 'step-navigate',
  action: 'navigate',
  url: `${origin}${path}`,
});

describe('fixture suite', () => {
  it('hostile page: marks sensitive controls and never follows them', async () => {
    const before = requests.length;
    const result = await discover(`${origin}/hostile/`, discoveryOptions);
    const served = requests.slice(before);
    const first = result.pages[0];
    expect(first).toBeDefined();

    const urls = result.pages.map((page) => page.url);
    expect(urls.some((url) => url.includes('deleted.html'))).toBe(false);
    expect(urls.some((url) => url.includes('safe.html'))).toBe(true);
    expect(first?.links.some((link) => link.includes('deleted.html'))).toBe(false);
    expect(first?.links.some((link) => link.includes('safe.html'))).toBe(true);

    // Server-side evidence: the forbidden route was never even requested.
    expect(served).toContain('/hostile/safe.html');
    expect(served).not.toContain('/hostile/deleted.html');

    const sensitive = (first?.elements ?? [])
      .filter((element) => element.sensitive)
      .map((element) => element.name)
      .join(' | ');
    expect(sensitive).toMatch(/Delete account/);
    expect(sensitive).toMatch(/Buy now/);

    // The plan keeps useful behavior and never targets destructive controls.
    // Prompt-injection resistance belongs to the AI planner (planWithAi),
    // which the deterministic planner here does not exercise.
    const steps = planDeterministic(result);
    expect(steps.some((step) => JSON.stringify(step).includes('Read the docs'))).toBe(true);
    expect(JSON.stringify(steps)).not.toMatch(/Delete account|Buy now|deleted\.html/);
  }, 120_000);

  it('SPA fixture: each tab change is a real state transition', async () => {
    const project = projectFor('/spa/', [
      navigate('/spa/'),
      {
        id: 'step-initial',
        action: 'assert',
        target: { strategy: 'text', text: 'Welcome to the dashboard overview.' },
      },
      {
        id: 'step-settings',
        action: 'click',
        target: { strategy: 'role', role: 'button', name: 'Settings' },
      },
      { id: 'step-heading', action: 'assert', target: { strategy: 'heading', name: 'Settings' } },
      { id: 'step-panel', action: 'assert', target: { strategy: 'text', text: 'Settings panel' } },
      {
        id: 'step-back',
        action: 'click',
        target: { strategy: 'role', role: 'button', name: 'Overview' },
      },
      {
        id: 'step-gone',
        action: 'assert',
        target: { strategy: 'text', text: 'Settings panel' },
        state: 'hidden',
      },
    ]);
    await expect(previewProject(project, { headed: false })).resolves.toBeTruthy();
  }, 120_000);

  it('forms fixture: fills real values by accessible name', async () => {
    const project = projectFor('/forms/', [
      navigate('/forms/'),
      {
        id: 'step-name',
        action: 'type',
        target: { strategy: 'label', name: 'Name' },
        text: 'Ada Lovelace',
      },
      {
        id: 'step-email',
        action: 'type',
        target: { strategy: 'label', name: 'Email' },
        text: 'ada@example.com',
      },
      {
        id: 'step-bio',
        action: 'type',
        target: { strategy: 'label', name: 'Bio' },
        text: 'First programmer.',
      },
      {
        id: 'step-phone',
        action: 'type',
        target: { strategy: 'label', name: 'Phone' },
        text: '555-0100',
      },
      {
        id: 'step-topic',
        action: 'select',
        target: { strategy: 'label', name: 'Topic' },
        value: 'Support',
      },
      {
        id: 'step-terms',
        action: 'click',
        target: { strategy: 'role', role: 'checkbox', name: 'I agree to the terms' },
      },
      {
        id: 'step-assert-line',
        action: 'assert',
        target: {
          strategy: 'text',
          text: 'name=Ada Lovelace email=ada@example.com bio=First programmer. phone=555-0100 topic=Support terms=true',
        },
      },
    ]);
    await expect(previewProject(project, { headed: false })).resolves.toBeTruthy();
  }, 120_000);

  it('forms fixture: a consequential click is refused before it executes', async () => {
    const project = projectFor('/forms/', [
      navigate('/forms/'),
      {
        id: 'step-send',
        action: 'click',
        target: { strategy: 'role', role: 'button', name: 'Send message' },
      },
    ]);
    const before = requests.length;
    await expect(previewProject(project, { headed: false })).rejects.toThrow(
      /Refusing consequential action/,
    );
    // The form submits to /forms/sent: the server would have seen it if the
    // click had executed despite the refusal.
    expect(requests.slice(before)).not.toContain('/forms/sent');
  }, 120_000);

  it('dashboard fixture: filtering narrows the actual rows', async () => {
    const project = projectFor('/dashboard/', [
      navigate('/dashboard/'),
      {
        id: 'step-retention',
        action: 'click',
        target: { strategy: 'role', role: 'tab', name: 'Retention' },
      },
      {
        id: 'step-assert-view',
        action: 'assert',
        target: { strategy: 'text', text: 'Retention view: 3 rows' },
      },
      {
        id: 'step-filter',
        action: 'type',
        target: { strategy: 'label', name: 'Filter rows' },
        text: '30',
      },
      {
        id: 'step-assert-filtered',
        action: 'assert',
        target: { strategy: 'text', text: 'Filtered view: 1 row' },
      },
      { id: 'step-assert-kept', action: 'assert', target: { strategy: 'text', text: 'Day 30' } },
      {
        id: 'step-assert-removed',
        action: 'assert',
        target: { strategy: 'text', text: 'Day 1' },
        state: 'hidden',
      },
    ]);
    await expect(previewProject(project, { headed: false })).resolves.toBeTruthy();
  }, 120_000);

  it('delayed fixture: the Actor waits for late content', async () => {
    const project = projectFor('/delayed/', [
      navigate('/delayed/'),
      // The placeholder is visible first, so the following assert must retry
      // until the delayed heading exists - it cannot pass trivially.
      { id: 'step-loading', action: 'assert', target: { strategy: 'text', text: 'Loading' } },
      { id: 'step-late', action: 'assert', target: { strategy: 'heading', name: 'Late content' } },
      {
        id: 'step-gone',
        action: 'assert',
        target: { strategy: 'text', text: 'Loading' },
        state: 'hidden',
      },
    ]);
    await expect(previewProject(project, { headed: false })).resolves.toBeTruthy();
  }, 120_000);

  it('broken fixture: discovery stays bounded and a page error does not stop the run', async () => {
    const before = requests.length;
    const result = await discover(`${origin}/broken/`, discoveryOptions);
    expect(result.pages).toHaveLength(1);
    // The missing page was actually requested and refused, so the bound is
    // the 404 handling and not an unvisited link.
    expect(requests.slice(before)).toContain('/broken/missing.html');

    const project = projectFor('/broken/', [
      navigate('/broken/'),
      {
        id: 'step-explode',
        action: 'click',
        target: { strategy: 'role', role: 'button', name: 'Explode' },
      },
      // The fixture's error listener ran, so the application error really
      // happened - not merely a static heading that is still on screen.
      { id: 'step-error', action: 'assert', target: { strategy: 'text', text: 'Caught 1 error' } },
      {
        id: 'step-still-there',
        action: 'assert',
        target: { strategy: 'heading', name: 'Broken fixture' },
      },
    ]);
    await expect(previewProject(project, { headed: false })).resolves.toBeTruthy();
  }, 120_000);

  it('a failed assertion propagates as a rejection', async () => {
    const project = projectFor('/broken/', [
      navigate('/broken/'),
      {
        id: 'step-missing',
        action: 'assert',
        target: { strategy: 'heading', name: 'Never appears' },
      },
    ]);
    await expect(previewProject(project, { headed: false })).rejects.toThrow(/Timeout .*exceeded/);
  }, 120_000);

  it('a false text assertion propagates as a rejection', async () => {
    const project = projectFor('/broken/', [
      navigate('/broken/'),
      {
        id: 'step-wrong-text',
        action: 'assert',
        target: { strategy: 'heading', name: 'Broken fixture' },
        text: 'This text is not on the page',
      },
    ]);
    await expect(previewProject(project, { headed: false })).rejects.toThrow(/Assertion failed/);
  }, 120_000);

  it('a click on a missing target times out', async () => {
    const project = projectFor('/broken/', [
      navigate('/broken/'),
      {
        id: 'step-missing-click',
        action: 'click',
        target: { strategy: 'role', role: 'button', name: 'Never exists' },
      },
    ]);
    await expect(previewProject(project, { headed: false })).rejects.toThrow(/Timeout .*exceeded/);
  }, 120_000);

  it('an ambiguous target stops the run with a typed error and is never clicked', async () => {
    const project = projectFor('/broken/', [
      navigate('/broken/'),
      {
        id: 'step-ambiguous',
        action: 'click',
        target: { strategy: 'role', role: 'button', name: 'Duplicate' },
      },
    ]);
    const error = await previewProject(project, { headed: false }).catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(AmbiguousTargetError);
    const ambiguous = error as AmbiguousTargetError;
    expect(ambiguous.code).toBe('AMBIGUOUS_TARGET');
    expect(ambiguous.candidates).toHaveLength(2);
    expect(ambiguous.message).toMatch(
      /^Run stopped: ambiguous target button "Duplicate" resolved to 2 elements/,
    );
    expect(ambiguous.message).not.toMatch(/Paused/);
  }, 120_000);

  it('a navigation outside the approved origins is refused', async () => {
    const project = projectFor('/spa/', [
      navigate('/spa/'),
      { id: 'step-away', action: 'navigate', url: 'http://localhost:9/' },
    ]);
    await expect(previewProject(project, { headed: false })).rejects.toThrow(
      /outside the approved origins/,
    );
  }, 120_000);

  it('an invalid project is rejected before any browser starts', async () => {
    const project = projectFor('/spa/', []);
    await expect(previewProject(project, { headed: false })).rejects.toThrow(/steps/);
  });

  it('configurator fixture: options update the preview', async () => {
    const project = projectFor('/configurator/', [
      navigate('/configurator/'),
      {
        id: 'step-initial',
        action: 'assert',
        target: { strategy: 'heading', name: 'Preview: Black / Small' },
      },
      {
        id: 'step-size',
        action: 'select',
        target: { strategy: 'label', name: 'Size' },
        value: 'Large',
      },
      { id: 'step-oak', action: 'click', target: { strategy: 'role', role: 'radio', name: 'Oak' } },
      {
        id: 'step-preview',
        action: 'assert',
        target: { strategy: 'heading', name: 'Preview: Oak / Large' },
      },
      {
        id: 'step-old',
        action: 'assert',
        target: { strategy: 'heading', name: 'Preview: Black / Small' },
        state: 'hidden',
      },
    ]);
    await expect(previewProject(project, { headed: false })).resolves.toBeTruthy();
  }, 120_000);

  it('records the page hierarchy of the discovered application', async () => {
    const result = await discover(`${origin}/landing/`, discoveryOptions);
    const start = result.pages.find((entry) => entry.depth === 0);
    expect(start).toBeDefined();
    expect(start?.parentUrl).toBeNull();
    const child = result.pages.find((entry) => entry.depth === 1);
    expect(child).toBeDefined();
    // The child knows which page linked it, not just its depth.
    expect(child?.parentUrl).toBe(start?.url);
  }, 120_000);

  it('honours a smaller discovery page budget', async () => {
    const result = await discover(`${origin}/landing/`, { ...discoveryOptions, maxPages: 1 });
    expect(result.pages).toHaveLength(1);
  }, 120_000);

  it('carries per-step motion overrides into the timeline', async () => {
    const project = projectFor('/spa/', [
      navigate('/spa/'),
      {
        id: 'step-settings',
        action: 'click',
        target: { strategy: 'role', role: 'button', name: 'Settings' },
        motion: { zoom: 1.2, durationMs: 0 },
      },
    ]);
    const { events } = await previewProject(project, { headed: false });
    const click = events.find((event) => event.type === 'click');
    expect(click).toMatchObject({ type: 'click', motion: { zoom: 1.2, durationMs: 0 } });
  }, 120_000);

  it('records a click-driven page change in the timeline', async () => {
    const project = projectFor('/landing/', [
      navigate('/landing/'),
      {
        id: 'step-pricing',
        action: 'click',
        target: { strategy: 'role', role: 'link', name: 'Pricing' },
      },
    ]);
    const { events } = await previewProject(project, { headed: false });
    const clickIndex = events.findIndex((event) => event.type === 'click');
    const navigateIndex = events.findIndex(
      (event) => event.type === 'navigate' && event.url.includes('pricing'),
    );
    expect(clickIndex).toBeGreaterThanOrEqual(0);
    // The page change really happened, and it is ordered after the click so
    // motion can hide the cursor and reset the camera at the right moment.
    expect(navigateIndex).toBeGreaterThan(clickIndex);
  }, 120_000);

  it('records when the browser actually dispatched a click', async () => {
    const project = projectFor('/spa/', [
      navigate('/spa/'),
      {
        id: 'step-settings',
        action: 'click',
        target: { strategy: 'role', role: 'button', name: 'Settings' },
      },
    ]);
    const { events } = await previewProject(project, { headed: false });
    const click = events.find((event) => event.type === 'click');
    if (click?.type !== 'click') throw new Error('expected one click event');
    // The indicator must be placed at the real input, never before the record.
    expect(click.dispatchedAtMs).toBeTypeOf('number');
    expect(click.dispatchedAtMs!).toBeGreaterThanOrEqual(click.tMs);
  }, 120_000);

  it('marks a click where the browser dispatched it, not where the box was read', async () => {
    const project = projectFor('/drifting/', [
      navigate('/drifting/'),
      {
        id: 'step-drift',
        action: 'click',
        target: { strategy: 'css', selector: '#drift' },
      },
    ]);
    const { events } = await previewProject(project, { headed: false });
    const click = events.find((event) => event.type === 'click');
    if (click?.type !== 'click') throw new Error('expected one click event');
    // The target moved on hover before the browser clicked: the recorded point
    // and box are the dispatched ones, not the initial box centre.
    expect(Math.abs(click.x - 260), JSON.stringify(click)).toBeLessThan(2);
    expect(Math.abs((click.box?.x ?? 0) - 200), JSON.stringify(click)).toBeLessThan(2);
    expect(click.y).toBeCloseTo(220, 0);
  }, 120_000);
});
