import { previewProject } from '@journey/core';
import type { JourneyProject } from '@journey/protocol';
import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * Replay robustness against controlled before-and-after application variants:
 * a target that arrives late, a re-rendered control whose accessible name
 * changed slightly, and the cases where recovery must refuse to guess.
 */

let server: Server;
let origin: string;

const page = (body: string, script = ''): string =>
  `<!doctype html><html><body><main><h1>Recovery fixture</h1>${body}</main><script>${script}</script></body></html>`;

beforeAll(async () => {
  server = createServer((request, response) => {
    const path = (request.url ?? '/').split('?')[0];
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    if (path === '/delayed') {
      response.end(
        page(
          '<div id="slot">Loading…</div>',
          `setTimeout(() => { document.getElementById('slot').innerHTML = '<button>Continue</button>'; }, 2500);`,
        ),
      );
      return;
    }
    if (path === '/renamed') {
      // The control was re-rendered with a slightly different accessible name.
      response.end(page('<button>Save change</button>'));
      return;
    }
    if (path === '/ambiguous') {
      response.end(page('<button>View report</button><button>View invoice</button>'));
      return;
    }
    response.end(page('<button>Something else</button>'));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no server address');
  origin = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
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

  it('fails explicitly when no equivalent identity exists', async () => {
    const project = projectFor('/missing', 'Filters');
    await expect(
      previewProject(project, { headed: false, recoveryBudgetMs: 1_500 }),
    ).rejects.toThrow(/Could not resolve button "Filters"/);
  }, 120_000);
});
