import { previewProject, validateStorageState } from '@journey/core';
import type { JourneyProject } from '@journey/protocol';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * Authorized sessions: a storage-state file opens a logged-in application,
 * and it stays a local secret - never project data, never logged.
 */

let server: Server;
let origin: string;
let directory: string;

beforeAll(async () => {
  directory = mkdtempSync(join(tmpdir(), 'journey-session-'));
  server = createServer((request, response) => {
    const authed = request.headers.cookie?.includes('journey_auth=ok') ?? false;
    if (request.url === '/dashboard') {
      response.writeHead(authed ? 200 : 401, { 'content-type': 'text/html' });
      response.end(
        authed
          ? '<main><h1>Private dashboard</h1><p>Only for signed-in users.</p></main>'
          : '<main><h1>Sign in required</h1></main>',
      );
      return;
    }
    response.writeHead(200, { 'content-type': 'text/html' });
    response.end('<main><h1>Sign in</h1><a href="/dashboard">Continue</a></main>');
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
  rmSync(directory, { recursive: true, force: true });
});

const project = (): JourneyProject => ({
  schemaVersion: 1,
  name: 'Authorized session',
  target: { url: `${origin}/dashboard` },
  presentation: { width: 1280, height: 720, fps: 30, theme: 'dark', motion: 'smooth' },
  steps: [
    { id: 'step-001', action: 'navigate', url: `${origin}/dashboard` },
    {
      id: 'step-002',
      action: 'assert',
      target: { strategy: 'heading', name: 'Private dashboard' },
      state: 'visible',
    },
  ],
});

function sessionFile(): string {
  const path = join(directory, 'session.json');
  writeFileSync(
    path,
    JSON.stringify({
      cookies: [
        {
          name: 'journey_auth',
          value: 'ok',
          domain: '127.0.0.1',
          path: '/',
          expires: -1,
          httpOnly: false,
          secure: false,
          sameSite: 'Lax',
        },
      ],
      origins: [],
    }),
  );
  return path;
}

describe('authorized sessions', () => {
  it('reaches a signed-in page only when the session is supplied', async () => {
    // Without the session the assertion cannot hold: the app shows the gate.
    await expect(previewProject(project(), { headed: false })).rejects.toThrow();
    // With the authorized state the same project runs unchanged.
    const { events } = await previewProject(project(), {
      headed: false,
      storageState: sessionFile(),
    });
    expect(events.some((event) => event.type === 'navigate')).toBe(true);
  }, 120_000);

  it('rejects a missing file or a JSON file that is not a storage state', () => {
    expect(() => validateStorageState(join(directory, 'missing.json'))).toThrow(/does not exist/);
    const unrelated = join(directory, 'unrelated.json');
    writeFileSync(unrelated, JSON.stringify({ token: 'secret' }));
    expect(() => validateStorageState(unrelated)).toThrow(/not a Playwright storage state/);
    // The error must not echo the file's contents.
    try {
      validateStorageState(unrelated);
    } catch (error) {
      expect(String(error)).not.toContain('secret');
    }
  });
});
