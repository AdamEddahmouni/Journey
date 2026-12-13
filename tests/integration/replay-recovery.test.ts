import { previewProject } from '@journey/core';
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
  });
  server = started.server;
  origin = started.origin;
});

afterAll(async () => {
  await closeServer(server);
});

const projectFor = (path: string, name: string): JourneyProject => ({
  schemaVersion: 1,
  name: `Recovery ${path}`,
  target: { url: `${origin}${path}` },
  presentation: { width: 1280, height: 720, fps: 30, theme: 'dark', motion: 'none' },
  steps: [
    { id: 'step-001', action: 'navigate', url: `${origin}${path}` },
    { id: 'step-002', action: 'click', target: { strategy: 'role', role: 'button', name } },
  ],
});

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
    await expect(previewProject(project, { headed: false })).rejects.toThrow(
      /strict mode|resolved to 2 elements/i,
    );
  }, 120_000);

  it('refuses when several controls are equally equivalent', async () => {
    // Neither button is a substring match for "Save changes!", so the only
    // possible path is equivalent-identity recovery - and it must refuse.
    const project = projectFor('/conflict', 'Save changes!');
    await expect(
      previewProject(project, { headed: false, recoveryBudgetMs: 1_500 }),
    ).rejects.toThrow(/refusing to guess/);
  }, 120_000);

  it('fails explicitly when no equivalent identity exists', async () => {
    const project = projectFor('/missing', 'Filters');
    await expect(
      previewProject(project, { headed: false, recoveryBudgetMs: 1_500 }),
    ).rejects.toThrow(/could not resolve button "Filters"/);
  }, 120_000);
});
