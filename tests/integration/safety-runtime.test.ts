import { previewProject } from '@journey/core';
import type { JourneyProject } from '@journey/protocol';
import type { ServerResponse } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeServer, startRouteServer } from '../helpers/fixture-server.js';

/**
 * Runtime safety for `type`: a CSS-targeted step can point at a field the
 * planner never saw, so the Actor's own label check is the last line of
 * defence - the same one click and select already have.
 */

let server: Awaited<ReturnType<typeof startRouteServer>>['server'];
let origin: string;

const html =
  (body: string) =>
  (_request: unknown, response: ServerResponse): void => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(`<!doctype html><html><body><main>${body}</main></body></html>`);
  };

beforeAll(async () => {
  const started = await startRouteServer({
    '/secret': html(
      '<label for="password">Password</label><input id="password" type="password" />',
    ),
    '/notes': html('<label for="notes">Notes</label><input id="notes" type="text" />'),
  });
  server = started.server;
  origin = started.origin;
});

afterAll(async () => {
  await closeServer(server);
});

const projectFor = (path: string, selector: string): JourneyProject => ({
  schemaVersion: 1,
  name: `Runtime safety ${path}`,
  target: { url: `${origin}${path}` },
  presentation: { width: 1280, height: 720, fps: 30, theme: 'dark', motion: 'none' },
  steps: [
    { id: 'step-001', action: 'navigate', url: `${origin}${path}` },
    {
      id: 'step-002',
      action: 'type',
      target: { strategy: 'css', selector },
      text: 'demo text',
    },
  ],
});

describe('runtime type safety', () => {
  it('refuses to type into a sensitive field even through a CSS selector', async () => {
    await expect(
      previewProject(projectFor('/secret', '#password'), { headed: false }),
    ).rejects.toThrow(/sensitive field/);
  }, 120_000);

  it('types into an ordinary field through the same selector strategy', async () => {
    const { events } = await previewProject(projectFor('/notes', '#notes'), { headed: false });
    expect(events.some((event) => event.type === 'type')).toBe(true);
  }, 120_000);
});
