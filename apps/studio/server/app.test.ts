import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createStudioServer, startStudioServer } from './app.js';

const exampleProject = {
  schemaVersion: 1,
  name: 'Studio test project',
  target: { url: 'http://localhost:3000' },
  presentation: { width: 1920, height: 1080, fps: 30, theme: 'dark', motion: 'smooth' },
  steps: [{ id: 'step-001', action: 'navigate', url: 'http://localhost:3000' }],
};

const host = { host: '127.0.0.1:4317' };

describe('Studio API', () => {
  let app: FastifyInstance;
  let directory: string;

  beforeAll(async () => {
    directory = mkdtempSync(join(tmpdir(), 'journey-studio-'));
    app = await createStudioServer({
      port: 4317,
      runsDir: join(directory, 'runs'),
      projectsDir: join(directory, 'projects'),
      uiDir: join(directory, 'missing-ui'),
    });
  });

  afterAll(async () => {
    await app.close();
    rmSync(directory, { recursive: true, force: true });
  });

  it('reports health', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/health', headers: host });
    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      ai?: { configured: boolean; endpoint: string | null };
      capabilities?: { recording?: { ready: boolean }; export?: { ready: boolean } };
    };
    expect(response.json()).toMatchObject({ ok: true, service: 'journey-studio' });
    expect(body.ai).toHaveProperty('configured');
    expect(body.ai).toHaveProperty('endpoint');
    expect(body.capabilities?.recording?.ready).toBeTypeOf('boolean');
    expect(body.capabilities?.export?.ready).toBeTypeOf('boolean');
  });

  it('reports the AI endpoint origin without the key', async () => {
    vi.stubEnv('JOURNEY_AI_BASE_URL', 'https://api.example.com/v1');
    vi.stubEnv('JOURNEY_AI_API_KEY', 'secret-key');
    vi.stubEnv('JOURNEY_AI_MODEL', 'model');
    try {
      const response = await app.inject({ method: 'GET', url: '/api/health', headers: host });
      expect((response.json() as { ai: unknown }).ai).toEqual({
        configured: true,
        endpoint: 'https://api.example.com',
        local: false,
      });
      expect(response.body).not.toContain('secret-key');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('marks a loopback AI endpoint as local', async () => {
    vi.stubEnv('JOURNEY_AI_BASE_URL', 'http://127.0.0.1:11434/v1');
    vi.stubEnv('JOURNEY_AI_API_KEY', 'secret-key');
    vi.stubEnv('JOURNEY_AI_MODEL', 'model');
    try {
      const response = await app.inject({ method: 'GET', url: '/api/health', headers: host });
      expect((response.json() as { ai: unknown }).ai).toEqual({
        configured: true,
        endpoint: 'http://127.0.0.1:11434',
        local: true,
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('reviews orchestration documents without running them or echoing secrets', async () => {
    const session = await app.inject({ method: 'GET', url: '/api/session', headers: host });
    const { token } = session.json() as { token: string };
    const headers = { ...host, 'x-journey-token': token };
    const document = {
      schemaVersion: 1,
      kind: 'orchestration',
      id: 'studio-review',
      name: 'Studio review',
      createdAt: '2026-12-31T00:00:00.000Z',
      targets: [
        { id: 'shell', family: 'terminal', profileId: 'dev-shell', allowCommands: ['pnpm test'] },
        { id: 'web', family: 'browser', url: 'http://localhost:3000/' },
      ],
      steps: [
        {
          type: 'terminal',
          id: 'run',
          target: 'shell',
          action: { operation: 'command', command: 'pnpm test' },
        },
        {
          type: 'browser',
          id: 'open',
          target: 'web',
          action: { action: 'navigate', url: 'http://localhost:3000/app' },
        },
      ],
    };
    const unauthorized = await app.inject({
      method: 'POST',
      url: '/api/orchestrations/plan',
      headers: host,
      payload: { document },
    });
    expect(unauthorized.statusCode).toBe(403);

    const response = await app.inject({
      method: 'POST',
      url: '/api/orchestrations/plan',
      headers,
      payload: { document },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      review: {
        id: 'studio-review',
        failurePolicy: 'stop',
        targets: [
          { id: 'shell', family: 'terminal', allowCommands: ['pnpm test'] },
          { id: 'web', family: 'browser', origin: 'http://localhost:3000' },
        ],
        steps: [
          { id: 'run', type: 'terminal', risk: 'consequential' },
          { id: 'open', type: 'browser', risk: 'navigate' },
        ],
      },
    });
    // A review never creates a run or starts a process.
    const runs = await app.inject({ method: 'GET', url: '/api/runs', headers: host });
    expect((runs.json() as { runs: unknown[] }).runs).toEqual([]);

    const invalid = await app.inject({
      method: 'POST',
      url: '/api/orchestrations/plan',
      headers,
      payload: {
        document: {
          ...document,
          steps: [
            {
              type: 'browser',
              id: 'open',
              target: 'web',
              action: { action: 'navigate', url: 'http://evil.example/' },
            },
          ],
        },
      },
    });
    expect(invalid.statusCode).toBe(422);
    expect(invalid.json()).toMatchObject({
      error: 'Invalid orchestration document.',
      issues: [{ path: 'steps.0.action.url' }],
    });

    const canary = 'ghp_STUDIOCANARY1234567890';
    const secret = await app.inject({
      method: 'POST',
      url: '/api/orchestrations/plan',
      headers,
      payload: {
        document: {
          ...document,
          targets: [
            {
              id: 'shell',
              family: 'terminal',
              profileId: 'dev-shell',
              allowCommands: [
                'curl -H "Authorization: Bearer ' + canary + '" https://example.test',
              ],
            },
          ],
          steps: [
            { type: 'playback', id: 'intro', project: { id: 'saved-demo', schemaVersion: 1 } },
          ],
        },
      },
    });
    expect(secret.statusCode).toBe(422);
    expect(secret.json()).toMatchObject({
      error: 'Invalid orchestration document.',
      issues: [
        {
          path: 'targets.0.allowCommands',
          message: 'The terminal allowlist must not contain secret-bearing entries',
        },
      ],
    });
    expect(secret.body).not.toContain(canary);

    const malformed = await app.inject({
      method: 'POST',
      url: '/api/orchestrations/plan',
      headers,
      payload: { document: 'not an object' },
    });
    expect(malformed.statusCode).toBe(400);
  });

  it('refuses mutations without the session token', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/projects',
      headers: host,
      payload: { project: exampleProject },
    });
    expect(response.statusCode).toBe(403);
  });

  it('refuses cross-origin mutations even with a token', async () => {
    const session = await app.inject({ method: 'GET', url: '/api/session', headers: host });
    const { token } = session.json() as { token: string };
    const response = await app.inject({
      method: 'POST',
      url: '/api/projects',
      headers: { ...host, 'x-journey-token': token, origin: 'http://evil.example' },
      payload: { project: exampleProject },
    });
    expect(response.statusCode).toBe(403);
  });

  it('saves, lists, reopens and deletes a project', async () => {
    const session = await app.inject({ method: 'GET', url: '/api/session', headers: host });
    const { token } = session.json() as { token: string };
    const headers = { ...host, 'x-journey-token': token };

    const created = await app.inject({
      method: 'POST',
      url: '/api/projects',
      headers,
      payload: { project: exampleProject },
    });
    expect(created.statusCode).toBe(201);
    const saved = created.json() as { id: string; name: string };
    expect(saved.name).toBe('Studio test project');

    const listed = await app.inject({ method: 'GET', url: '/api/projects', headers: host });
    expect((listed.json() as { projects: unknown[] }).projects).toHaveLength(1);

    const reopened = await app.inject({
      method: 'GET',
      url: `/api/projects/${saved.id}`,
      headers: host,
    });
    expect(reopened.statusCode).toBe(200);
    expect((reopened.json() as { project: typeof exampleProject }).project.steps).toHaveLength(1);

    const removed = await app.inject({
      method: 'DELETE',
      url: `/api/projects/${saved.id}`,
      headers,
    });
    expect(removed.statusCode).toBe(204);
    const empty = await app.inject({ method: 'GET', url: '/api/projects', headers: host });
    expect((empty.json() as { projects: unknown[] }).projects).toHaveLength(0);
  });

  it('accepts an IPv6 loopback Origin for mutations', async () => {
    const session = await app.inject({ method: 'GET', url: '/api/session', headers: host });
    const { token } = session.json() as { token: string };
    const response = await app.inject({
      method: 'POST',
      url: '/api/projects',
      headers: { ...host, 'x-journey-token': token, origin: 'http://[::1]:4317' },
      payload: { project: exampleProject },
    });
    expect(response.statusCode).toBe(201);
  });

  it('refuses traversal in a project id', async () => {
    const session = await app.inject({ method: 'GET', url: '/api/session', headers: host });
    const { token } = session.json() as { token: string };
    const headers = { ...host, 'x-journey-token': token };
    // Encoded separators must never reach the filesystem outside the store.
    const read = await app.inject({
      method: 'GET',
      url: '/api/projects/..%2F..%2Fpackage',
      headers: host,
    });
    expect(read.statusCode).toBe(404);
    const removed = await app.inject({
      method: 'DELETE',
      url: '/api/projects/..%2F..%2Fpackage',
      headers,
    });
    expect(removed.statusCode).toBe(404);
  });

  it('rejects a schema-invalid project before starting a run', async () => {
    const session = await app.inject({ method: 'GET', url: '/api/session', headers: host });
    const { token } = session.json() as { token: string };
    const response = await app.inject({
      method: 'POST',
      url: '/api/runs',
      headers: { ...host, 'x-journey-token': token },
      payload: {
        kind: 'preview',
        project: {
          ...exampleProject,
          steps: [{ id: 'step-001', action: 'eval', script: 'process.exit()' }],
        },
      },
    });
    expect(response.statusCode).toBe(400);
    const jobs = await app.inject({ method: 'GET', url: '/api/jobs', headers: host });
    expect((jobs.json() as { jobs: unknown[] }).jobs).toHaveLength(0);
  });

  it('rejects a semantically invalid project before starting a run', async () => {
    const session = await app.inject({ method: 'GET', url: '/api/session', headers: host });
    const { token } = session.json() as { token: string };
    const response = await app.inject({
      method: 'POST',
      url: '/api/runs',
      headers: { ...host, 'x-journey-token': token },
      payload: {
        kind: 'preview',
        // Schema-valid, but the first interaction has no navigation before it.
        project: {
          ...exampleProject,
          steps: [
            {
              id: 'step-001',
              action: 'click',
              target: { strategy: 'role', role: 'button', name: 'Go' },
            },
          ],
        },
      },
    });
    expect(response.statusCode).toBe(400);
    expect((response.json() as { error: string }).error).toMatch(/navigate/i);
    const jobs = await app.inject({ method: 'GET', url: '/api/jobs', headers: host });
    expect((jobs.json() as { jobs: unknown[] }).jobs).toHaveLength(0);
  });

  it('normalizes thrown errors to the { error } envelope', async () => {
    const session = await app.inject({ method: 'GET', url: '/api/session', headers: host });
    const { token } = session.json() as { token: string };
    const response = await app.inject({
      method: 'POST',
      url: '/api/projects',
      headers: { ...host, 'x-journey-token': token, 'content-type': 'application/json' },
      payload: '{not json',
    });
    expect(response.statusCode).toBe(400);
    expect((response.json() as { error?: string }).error).toBeTypeOf('string');
  });
});

describe('Studio planning jobs', () => {
  let app: FastifyInstance;
  let directory: string;
  let token: string;
  let server: Server;
  let origin: string;

  beforeAll(async () => {
    directory = mkdtempSync(join(tmpdir(), 'journey-plan-'));
    // No ambient AI provider may leak into these tests: planning would send the
    // local app map to whatever endpoint the developer has exported.
    vi.stubEnv('JOURNEY_AI_BASE_URL', '');
    vi.stubEnv('JOURNEY_AI_API_KEY', '');
    vi.stubEnv('JOURNEY_AI_MODEL', '');
    app = await createStudioServer({
      port: 4317,
      runsDir: join(directory, 'runs'),
      projectsDir: join(directory, 'projects'),
      uiDir: join(directory, 'missing-ui'),
    });
    const session = await app.inject({ method: 'GET', url: '/api/session', headers: host });
    token = (session.json() as { token: string }).token;
    server = createServer((request, response) => {
      if (request.url === '/slow') {
        setTimeout(() => {
          response.writeHead(200, { 'content-type': 'text/html' });
          response.end('<html><body><h1>Slow</h1></body></html>');
        }, 4_000);
        return;
      }
      if (request.url === '/form') {
        response.writeHead(200, { 'content-type': 'text/html' });
        response.end(
          '<html><body><h1>Form</h1><label for="notes">Notes</label><input id="notes" type="text"></body></html>',
        );
        return;
      }
      response.writeHead(200, { 'content-type': 'text/html' });
      response.end('<html><body><h1>Plan target</h1><button>Continue</button></body></html>');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    origin = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
  });

  afterAll(async () => {
    await app.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(directory, { recursive: true, force: true });
    vi.unstubAllEnvs();
  });

  interface JobBody {
    status: string;
    error?: string;
    result?: {
      plan?: {
        project: { steps: unknown[] };
        timings?: { discoveryMs: number; planningMs: number; planTotalMs: number };
      };
    };
  }

  const waitForJob = async (id: string): Promise<JobBody> => {
    const deadline = Date.now() + 60_000;
    for (;;) {
      const response = await app.inject({ method: 'GET', url: `/api/jobs/${id}`, headers: host });
      const job = response.json() as JobBody;
      if (['completed', 'failed', 'cancelled'].includes(job.status)) return job;
      if (Date.now() > deadline) throw new Error(`job ${id} did not finish: ${job.status}`);
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  };

  it('plans through a cancellable job and returns the project', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/plan',
      headers: { ...host, 'x-journey-token': token },
      payload: { url: `${origin}/` },
    });
    expect(response.statusCode).toBe(202);
    const { jobId } = response.json() as { jobId: string };
    const job = await waitForJob(jobId);
    expect(job.status).toBe('completed');
    expect(job.result?.plan?.project.steps.length).toBeGreaterThan(0);
    const timings = job.result?.plan?.timings;
    expect(timings).toBeDefined();
    expect(timings?.discoveryMs).toBeGreaterThan(0);
    expect(timings?.planningMs).toBeGreaterThanOrEqual(0);
    expect(timings?.planTotalMs).toBeGreaterThanOrEqual(timings?.discoveryMs ?? 0);
    expect(timings?.planTotalMs).toBeGreaterThanOrEqual(timings?.planningMs ?? 0);
  }, 120_000);

  it('forwards application-map exclusions to the planner', async () => {
    const planForm = async (exclude?: string[]): Promise<JobBody> => {
      const response = await app.inject({
        method: 'POST',
        url: '/api/plan',
        headers: { ...host, 'x-journey-token': token },
        payload: { url: `${origin}/form`, ...(exclude ? { exclude } : {}) },
      });
      expect(response.statusCode).toBe(202);
      return waitForJob((response.json() as { jobId: string }).jobId);
    };
    const plain = await planForm();
    expect(JSON.stringify(plain.result?.plan?.project.steps)).toContain('Notes');
    const excluded = await planForm([
      JSON.stringify({ strategy: 'role', role: 'textbox', name: 'Notes' }),
    ]);
    expect(excluded.status).toBe('completed');
    expect(JSON.stringify(excluded.result?.plan?.project.steps)).not.toContain('Notes');
  }, 180_000);

  it('rejects an out-of-range discovery budget', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/plan',
      headers: { ...host, 'x-journey-token': token },
      payload: { url: `${origin}/`, maxPages: 0 },
    });
    expect(response.statusCode).toBe(400);
  });

  it('cancels a running plan and reports it as cancelled', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/plan',
      headers: { ...host, 'x-journey-token': token },
      payload: { url: `${origin}/slow` },
    });
    expect(response.statusCode).toBe(202);
    const { jobId } = response.json() as { jobId: string };
    // The slow page answers after 4 s: cancelling a second later lands while
    // discovery is actually navigating, not before the job starts.
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    const cancel = await app.inject({
      method: 'POST',
      url: `/api/jobs/${jobId}/cancel`,
      headers: { ...host, 'x-journey-token': token },
    });
    expect(cancel.statusCode).toBe(200);
    const job = await waitForJob(jobId);
    expect(job.status).toBe('cancelled');
  }, 120_000);

  it('aborts a running job on shutdown even with an open event stream', async () => {
    const handle = await startStudioServer({
      port: 0,
      openBrowser: false,
      runsDir: join(directory, 'shutdown-runs'),
      projectsDir: join(directory, 'shutdown-projects'),
      uiDir: join(directory, 'missing-ui'),
    });
    const session = await handle.app.inject({ method: 'GET', url: '/api/session', headers: host });
    const { token: shutdownToken } = session.json() as { token: string };
    const planned = await handle.app.inject({
      method: 'POST',
      url: '/api/plan',
      headers: { ...host, 'x-journey-token': shutdownToken },
      payload: { url: `${origin}/slow` },
    });
    const { jobId } = planned.json() as { jobId: string };
    const port = new URL(handle.url).port;
    // Hold the event stream open, exactly as the Studio UI does while a job runs.
    const stream = await fetch(`http://127.0.0.1:${port}/api/jobs/${jobId}/events`);
    expect(stream.status).toBe(200);
    const reader = stream.body!.getReader();
    const started = Date.now();
    await handle.close();
    // The open stream must not defeat the abort: shutdown ends well inside the
    // 15 s drain bound instead of waiting for the 4 s page plus a stuck socket.
    expect(Date.now() - started).toBeLessThan(12_000);
    let text = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      text += new TextDecoder().decode(value);
    }
    expect(text).toContain('"type":"done"');
    expect(text).toContain('cancelled');
  }, 60_000);
});

describe('Studio server lifecycle', () => {
  it('reports the actually bound port for an ephemeral listener', async () => {
    const handle = await startStudioServer({
      port: 0,
      openBrowser: false,
      runsDir: join(tmpdir(), 'journey-lifecycle-runs'),
      projectsDir: join(tmpdir(), 'journey-lifecycle-projects'),
      uiDir: join(tmpdir(), 'journey-lifecycle-missing-ui'),
    });
    try {
      expect(handle.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
      expect(Number(new URL(handle.url).port)).toBeGreaterThan(0);
    } finally {
      await handle.close();
    }
  });

  it('refuses to bind to a non-loopback host', async () => {
    // Studio has no network authentication; a public bind would expose it.
    await expect(
      startStudioServer({
        port: 0,
        host: '0.0.0.0',
        openBrowser: false,
        runsDir: join(tmpdir(), 'journey-lifecycle-runs'),
        projectsDir: join(tmpdir(), 'journey-lifecycle-projects'),
        uiDir: join(tmpdir(), 'journey-lifecycle-missing-ui'),
      }),
    ).rejects.toThrow(/loopback/);
  });
});

describe('Studio Origin enforcement', () => {
  let app: FastifyInstance;
  let directory: string;
  let token: string;

  beforeAll(async () => {
    directory = mkdtempSync(join(tmpdir(), 'journey-origin-'));
    app = await createStudioServer({
      port: 4317,
      runsDir: join(directory, 'runs'),
      projectsDir: join(directory, 'projects'),
      uiDir: join(directory, 'missing-ui'),
    });
    const session = await app.inject({ method: 'GET', url: '/api/session', headers: host });
    token = (session.json() as { token: string }).token;
  });

  afterAll(async () => {
    await app.close();
    rmSync(directory, { recursive: true, force: true });
  });

  const mutate = (origin?: string) =>
    app.inject({
      method: 'POST',
      url: '/api/projects',
      headers: {
        ...host,
        'x-journey-token': token,
        ...(origin === undefined ? {} : { origin }),
      },
      payload: { project: exampleProject },
    });

  it('allows a missing Origin: non-browser clients have none, and the token is the barrier', async () => {
    expect((await mutate()).statusCode).toBe(201);
  });

  it.each([
    'http://127.0.0.1:5173',
    'http://localhost:4317',
    'http://[::1]:4317',
    'https://127.0.0.1:4443',
  ])('allows the loopback Origin %s', async (origin) => {
    expect((await mutate(origin)).statusCode).toBe(201);
  });

  it.each([
    'http://evil.example',
    'http://localhost.evil.example:4317',
    'null',
    'not-a-url',
    '',
    'http://127.0.0.1:4317, http://evil.example',
    'ftp://127.0.0.1:4317',
  ])('refuses the Origin %j', async (origin) => {
    expect((await mutate(origin)).statusCode).toBe(403);
  });

  it('refuses a loopback Origin without the session token', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/projects',
      headers: { ...host, origin: 'http://127.0.0.1:4317' },
      payload: { project: exampleProject },
    });
    expect(response.statusCode).toBe(403);
  });
});

describe('Studio Host validation', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await createStudioServer({
      port: 4317,
      runsDir: join(tmpdir(), 'journey-host-runs'),
      projectsDir: join(tmpdir(), 'journey-host-projects'),
      uiDir: join(tmpdir(), 'journey-host-missing-ui'),
    });
  });

  afterAll(async () => {
    await app.close();
  });

  const request = (hostHeader: string) =>
    app.inject({ method: 'GET', url: '/api/health', headers: { host: hostHeader } });

  it.each(['localhost:4317', '127.0.0.1:4317', '[::1]:4317'])('accepts %s', async (value) => {
    expect((await request(value)).statusCode).toBe(200);
  });

  it.each([
    'localhost.evil.example:4317',
    '127.0.0.1.evil.example:4317',
    'evil.example:4317',
    'localhost:9999',
    'localhost',
    '127.0.0.1',
    'localhost:4317, evil.example:4317',
    'bad host',
    'localhost:99999',
    '',
  ])('refuses Host %j', async (value) => {
    expect((await request(value)).statusCode).toBe(403);
  });

  it('does not leak the session token to a rebinding-style host', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/session',
      headers: { host: 'localhost.evil.example:4317' },
    });
    expect(response.statusCode).toBe(403);
    expect(response.body).not.toContain('token');
  });
});
