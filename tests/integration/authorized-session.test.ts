import { plan, previewProject, validateStorageState } from '@journey/core';
import type { JourneyProject } from '@journey/protocol';
import { projectSchema } from '@journey/protocol';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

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

  it('reuses one authorized session across runs', async () => {
    const session = sessionFile();
    const first = await previewProject(project(), { headed: false, storageState: session });
    const second = await previewProject(project(), { headed: false, storageState: session });
    expect(first.events.length).toBeGreaterThan(0);
    expect(second.events.length).toBeGreaterThan(0);
  }, 120_000);

  it("expires with its cookie, and deleting the file removes Journey's copy", async () => {
    const expired = join(directory, 'expired.json');
    writeFileSync(
      expired,
      JSON.stringify({
        cookies: [
          {
            name: 'journey_auth',
            value: 'ok',
            domain: '127.0.0.1',
            path: '/',
            expires: Math.floor(Date.now() / 1000) - 60,
            httpOnly: false,
            secure: false,
            sameSite: 'Lax',
          },
        ],
        origins: [],
      }),
    );
    // The browser drops an expired cookie, so the gate stays closed.
    await expect(
      previewProject(project(), { headed: false, storageState: expired }),
    ).rejects.toThrow();

    const live = sessionFile();
    unlinkSync(live);
    expect(() => validateStorageState(live)).toThrow(/does not exist/);
  }, 120_000);

  it('cannot carry session data into a portable project file', () => {
    const smuggled = {
      ...project(),
      session: { cookies: [{ name: 'journey_auth', value: 'ok' }] },
      storageState: 'artifacts/sessions/session.json',
    };
    const serialized = JSON.stringify(projectSchema.parse(smuggled));
    expect(serialized).not.toContain('journey_auth');
    expect(serialized).not.toContain('storageState');
  });

  it('never sends session data to the AI planner', async () => {
    const bodies: string[] = [];
    const ai = createServer((request, response) => {
      let body = '';
      request.on('data', (chunk) => (body += chunk));
      request.on('end', () => {
        bodies.push(body);
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    steps: [{ id: 'step-001', action: 'navigate', url: `${origin}/dashboard` }],
                  }),
                },
              },
            ],
          }),
        );
      });
    });
    await new Promise<void>((resolve) => ai.listen(0, '127.0.0.1', resolve));
    const address = ai.address();
    if (!address || typeof address === 'string') throw new Error('no AI server address');
    try {
      await plan({
        url: `${origin}/dashboard`,
        mode: 'ai',
        ai: {
          baseUrl: `http://127.0.0.1:${address.port}/v1`,
          apiKey: 'test-key',
          model: 'test-model',
        },
        storageState: sessionFile(),
      });
      expect(bodies.length).toBeGreaterThan(0);
      for (const body of bodies) {
        // The application map may be sent; the session behind it may not.
        expect(body).not.toContain('journey_auth');
        expect(body).not.toContain('test-key');
      }
    } finally {
      await new Promise<void>((resolve, reject) =>
        ai.close((error) => (error ? reject(error) : resolve())),
      );
    }
  }, 120_000);

  it('keeps session contents out of logs and progress output', async () => {
    const logged: string[] = [];
    const spies = (['log', 'warn', 'error'] as const).map((method) =>
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        logged.push(args.map(String).join(' '));
      }),
    );
    const progress: string[] = [];
    try {
      await previewProject(project(), {
        headed: false,
        storageState: sessionFile(),
        onProgress: (message) => progress.push(message),
      });
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
    const all = [...logged, ...progress].join('\n');
    expect(all).not.toContain('journey_auth');
    expect(all).not.toContain('"cookies"');
  }, 120_000);
});
