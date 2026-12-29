import { AmbiguousTargetError, previewProject } from '@journey/core';
import type { JourneyProject } from '@journey/protocol';
import type { ServerResponse } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeServer, startRouteServer } from '../helpers/fixture-server.js';

/**
 * Replay robustness against controlled before-and-after application variants:
 * a target that arrives late, a re-rendered control whose accessible name
 * changed slightly, and the cases where recovery must refuse to guess.
 */

let server: Awaited<ReturnType<typeof startRouteServer>>['server'];
let origin: string;

const page = (body: string, script = ''): string =>
  `<!doctype html><html><body><main><h1>Recovery fixture</h1>${body}</main><script>${script}</script></body></html>`;

const html =
  (body: string, script = '') =>
  (_request: unknown, response: ServerResponse): void => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(page(body, script));
  };

beforeAll(async () => {
  const started = await startRouteServer({
    '/delayed': html(
      '<div id="slot">Loading…</div>',
      `setTimeout(() => { document.getElementById('slot').innerHTML = '<button>Continue</button>'; }, 5000);`,
    ),
    // The control was re-rendered with a slightly different accessible name.
    '/renamed': html('<button>Save change</button>'),
    '/ambiguous': html('<button>View report</button><button>View invoice</button>'),
    // Two plausible identities for one requested name: recovery must refuse.
    '/conflict': html('<button>Save change</button><button>Save changes</button>'),
    '/missing': html('<button>Something else</button>'),
    // Same-name controls in two labeled regions; clicking Billing help
    // replaces the Billing button with a fresh DOM node before the next step.
    '/regional': html(
      `<form aria-labelledby="billing-heading">
        <h2 id="billing-heading">Billing</h2>
        <button type="button" data-help="billing">Billing help</button>
        <button type="button" id="billing-save">Save</button>
      </form>
      <form aria-labelledby="profile-heading">
        <h2 id="profile-heading">Profile</h2>
        <button type="button">Profile help</button>
        <button type="button" id="profile-save">Save</button>
      </form>`,
      `document.querySelector('[data-help="billing"]').addEventListener('click', () => {
        setTimeout(() => {
          const old = document.getElementById('billing-save');
          const fresh = document.createElement('button');
          fresh.type = 'button';
          fresh.id = 'billing-save';
          fresh.textContent = 'Save';
          fresh.addEventListener('click', () => location.assign('/saved-billing'));
          old.replaceWith(fresh);
        }, 30);
      });
      document.getElementById('billing-save').addEventListener('click', () => location.assign('/saved-billing'));
      document.getElementById('profile-save').addEventListener('click', () => location.assign('/saved-profile'));`,
    ),
    '/regional-renamed': html(
      `<form aria-labelledby="billing-heading">
        <h2 id="billing-heading">Billing</h2>
        <button type="button">Billing help</button>
        <button type="button" id="billing-save">Save change</button>
      </form>
      <form aria-labelledby="profile-heading">
        <h2 id="profile-heading">Profile</h2>
        <button type="button" id="profile-save">Save changes</button>
      </form>`,
      `document.getElementById('billing-save').addEventListener('click', () => location.assign('/saved-billing'));
      document.getElementById('profile-save').addEventListener('click', () => location.assign('/saved-profile'));`,
    ),
    '/saved-billing': html('<h1>Billing saved</h1>'),
    '/saved-profile': html('<h1>Profile saved</h1>'),
    // A click opens a dialog with another Save button; the old main region must
    // not choose the background Save for the next step.
    '/view-dialog': html(
      `<button type="button" data-open="invite">Open invite</button>
      <button type="button" id="background-save">Save</button>
      <div role="dialog" aria-labelledby="invite-title" hidden>
        <h2 id="invite-title">Invite</h2>
        <button type="button" id="dialog-save">Save</button>
      </div>`,
      `document.querySelector('[data-open="invite"]').addEventListener('click', () => {
        document.querySelector('[role="dialog"]').removeAttribute('hidden');
      });
      document.getElementById('background-save').addEventListener('click', () => { document.body.dataset.clicked = 'background-save'; });
      document.getElementById('dialog-save').addEventListener('click', () => { document.body.dataset.clicked = 'dialog-save'; });`,
    ),
  });
  server = started.server;
  origin = started.origin;
});

afterAll(async () => {
  await closeServer(server);
});

const projectWithSteps = (path: string, steps: JourneyProject['steps']): JourneyProject => ({
  schemaVersion: 1,
  name: `Recovery ${path}`,
  target: { url: `${origin}${path}` },
  presentation: { width: 1280, height: 720, fps: 30, theme: 'dark', motion: 'none' },
  steps,
});

const projectFor = (path: string, name: string): JourneyProject =>
  projectWithSteps(path, [
    { id: 'step-001', action: 'navigate', url: `${origin}${path}` },
    { id: 'step-002', action: 'click', target: { strategy: 'role', role: 'button', name } },
  ]);

describe('replay recovery', () => {
  it('waits a bounded time for a delayed control and reports it', async () => {
    const { recoveries } = await previewProject(projectFor('/delayed', 'Continue'), {
      headed: false,
      recoveryBudgetMs: 12_000,
    });
    expect(recoveries).toHaveLength(1);
    expect(recoveries[0]).toMatchObject({ action: 'click', reason: 'delayed' });
  }, 120_000);

  it('recovers one uniquely equivalent re-rendered control', async () => {
    const { recoveries } = await previewProject(projectFor('/renamed', 'Save changes'), {
      headed: false,
      recoveryBudgetMs: 1_500,
    });
    expect(recoveries).toHaveLength(1);
    expect(recoveries[0]).toMatchObject({ action: 'click', reason: 'equivalent-identity' });
    expect(recoveries[0]?.recovered).toContain('Save change');
  }, 120_000);

  it('refuses to choose between ambiguous targets', async () => {
    const project = projectFor('/ambiguous', 'View');
    const error = await previewProject(project, { headed: false }).catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(AmbiguousTargetError);
    expect((error as AmbiguousTargetError).code).toBe('AMBIGUOUS_TARGET');
    expect((error as Error).message).toMatch(
      /^Run stopped: ambiguous target button "View" resolved to 2 elements/,
    );
  }, 120_000);

  it('refuses when several controls are equally equivalent', async () => {
    // Neither button is a substring match for "Save changes!", so the only
    // possible path is equivalent-identity recovery - and it must refuse.
    const project = projectFor('/conflict', 'Save changes!');
    const error = await previewProject(project, { headed: false, recoveryBudgetMs: 1_500 }).catch(
      (cause: unknown) => cause,
    );
    expect(error).toBeInstanceOf(AmbiguousTargetError);
    expect((error as AmbiguousTargetError).code).toBe('AMBIGUOUS_TARGET');
    expect((error as Error).message).toMatch(
      /^Run stopped: ambiguous target for button "Save changes!"; it is missing and 2 controls are equivalent/,
    );
    expect((error as Error).message).toContain('refusing to guess');
    expect((error as Error).message).not.toMatch(/Paused/);
  }, 120_000);

  it('fails explicitly when no equivalent identity exists', async () => {
    const project = projectFor('/missing', 'Filters');
    await expect(
      previewProject(project, { headed: false, recoveryBudgetMs: 1_500 }),
    ).rejects.toThrow(/could not resolve button "Filters"/);
  }, 120_000);

  it('re-resolves a re-rendered same-name control by region and heading context', async () => {
    const project = projectWithSteps('/regional', [
      { id: 'step-001', action: 'navigate', url: `${origin}/regional` },
      {
        id: 'step-002',
        action: 'click',
        target: { strategy: 'role', role: 'button', name: 'Billing help' },
      },
      {
        id: 'step-003',
        action: 'click',
        target: { strategy: 'role', role: 'button', name: 'Save' },
      },
      {
        id: 'step-004',
        action: 'assert',
        target: { strategy: 'heading', name: 'Billing saved' },
        state: 'visible',
      },
    ]);
    const { recoveries } = await previewProject(project, {
      headed: false,
      recoveryBudgetMs: 1_500,
    });
    expect(recoveries).toHaveLength(1);
    expect(recoveries[0]).toMatchObject({ action: 'click', reason: 'region-context' });
    expect(recoveries[0]?.recovered).toContain('form: Billing');
  }, 120_000);

  it('uses region context to choose among renamed equivalent controls', async () => {
    const project = projectWithSteps('/regional-renamed', [
      { id: 'step-001', action: 'navigate', url: `${origin}/regional-renamed` },
      {
        id: 'step-002',
        action: 'click',
        target: { strategy: 'role', role: 'button', name: 'Billing help' },
      },
      {
        id: 'step-003',
        action: 'click',
        target: { strategy: 'role', role: 'button', name: 'Save changes!' },
      },
      {
        id: 'step-004',
        action: 'assert',
        target: { strategy: 'heading', name: 'Billing saved' },
        state: 'visible',
      },
    ]);
    const { recoveries } = await previewProject(project, {
      headed: false,
      recoveryBudgetMs: 1_500,
    });
    expect(recoveries).toHaveLength(1);
    expect(recoveries[0]).toMatchObject({ action: 'click', reason: 'region-context' });
    expect(recoveries[0]?.recovered).toContain('Save change in form: Billing');
  }, 120_000);

  it('stops on an ambiguous target and lists candidates from each region', async () => {
    const project = projectFor('/regional', 'Save');
    const error = await previewProject(project, {
      headed: false,
      recoveryBudgetMs: 1_500,
    }).catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(AmbiguousTargetError);
    const ambiguous = error as AmbiguousTargetError;
    expect(ambiguous.code).toBe('AMBIGUOUS_TARGET');
    expect(ambiguous.candidates).toHaveLength(2);
    expect(ambiguous.message).toMatch(
      /^Run stopped: ambiguous target button "Save" resolved to 2 elements/,
    );
    expect(ambiguous.message).not.toMatch(/Paused/);
    expect(ambiguous.candidates.join(' | ')).toContain('form: Billing');
    expect(ambiguous.candidates.join(' | ')).toContain('form: Profile');
    expect(ambiguous.message).toContain('refusing to guess');
  }, 120_000);

  it('clears region context after opening a dialog and stops instead of picking the old region', async () => {
    const project = projectWithSteps('/view-dialog', [
      { id: 'step-001', action: 'navigate', url: `${origin}/view-dialog` },
      {
        id: 'step-002',
        action: 'click',
        target: { strategy: 'role', role: 'button', name: 'Open invite' },
      },
      {
        id: 'step-003',
        action: 'click',
        target: { strategy: 'role', role: 'button', name: 'Save' },
      },
    ]);
    const error = await previewProject(project, {
      headed: false,
      recoveryBudgetMs: 1_500,
    }).catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(AmbiguousTargetError);
    const ambiguous = error as AmbiguousTargetError;
    expect(ambiguous.code).toBe('AMBIGUOUS_TARGET');
    expect(ambiguous.message).toMatch(
      /^Run stopped: ambiguous target button "Save" resolved to 2 elements/,
    );
    expect(ambiguous.message).toContain('main: Recovery fixture');
    expect(ambiguous.message).toContain('dialog: Invite');
  }, 120_000);
});
