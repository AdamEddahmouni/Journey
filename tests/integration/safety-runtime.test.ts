import { previewProject } from '@journey/core';
import type { JourneyProject, JourneyStep } from '@journey/protocol';
import type { ServerResponse } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeServer, startRouteServer } from '../helpers/fixture-server.js';

/**
 * Runtime safety: a CSS-targeted step can point at a control the planner never
 * saw, so the Actor's own label check is the last line of defence - for type,
 * click and select alike. The accessible name, not just visible text, has to
 * count: a form field is usually named by its <label for> association.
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
    '/innocuous-secret': html(
      '<label for="field-a">Password</label><input id="field-a" type="password" />',
    ),
    '/destructive': html('<button id="field-b">Delete account</button>'),
    '/notes': html('<label for="notes">Notes</label><input id="notes" type="text" />'),
  });
  server = started.server;
  origin = started.origin;
});

afterAll(async () => {
  await closeServer(server);
});

const projectFor = (path: string, step: JourneyStep): JourneyProject => ({
  schemaVersion: 1,
  name: `Runtime safety ${path}`,
  target: { url: `${origin}${path}` },
  presentation: { width: 1280, height: 720, fps: 30, theme: 'dark', motion: 'none' },
  steps: [
    { id: 'step-001', action: 'navigate', url: `${origin}${path}` },
    { ...step, id: 'step-002' },
  ],
});

const typeInto = (path: string, selector: string): JourneyProject =>
  projectFor(path, {
    id: 'step-002',
    action: 'type',
    target: { strategy: 'css', selector },
    text: 'demo text',
  });

const clickOn = (path: string, selector: string): JourneyProject =>
  projectFor(path, {
    id: 'step-002',
    action: 'click',
    target: { strategy: 'css', selector },
  });

describe('runtime action safety', () => {
  it('refuses a selector that names a sensitive field', async () => {
    await expect(
      previewProject(typeInto('/secret', '#password'), { headed: false }),
    ).rejects.toThrow(/sensitive field/);
  }, 120_000);

  it('refuses a sensitive field whose CSS selector looks ordinary', async () => {
    // The selector gives no hint: only the resolved accessible name does.
    await expect(
      previewProject(typeInto('/innocuous-secret', '#field-a'), { headed: false }),
    ).rejects.toThrow(/sensitive field/);
  }, 120_000);

  it('refuses a destructive control reached through an ordinary CSS selector', async () => {
    await expect(
      previewProject(clickOn('/destructive', '#field-b'), { headed: false }),
    ).rejects.toThrow(/Refusing consequential action/);
  }, 120_000);

  it('types into an ordinary field through the same selector strategy', async () => {
    const { events } = await previewProject(typeInto('/notes', '#notes'), { headed: false });
    expect(events.some((event) => event.type === 'type')).toBe(true);
  }, 120_000);
});
