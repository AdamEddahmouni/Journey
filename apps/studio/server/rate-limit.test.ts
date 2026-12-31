import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { createStudioServer } from './app.js';

const host = { host: '127.0.0.1:4317' };

describe('Studio request rate limiting', () => {
  let app: FastifyInstance | undefined;
  let directory: string | undefined;

  async function server(rateLimit: { max: number; timeWindow: number }): Promise<FastifyInstance> {
    directory = mkdtempSync(join(tmpdir(), 'journey-studio-rate-'));
    app = await createStudioServer({
      port: 4317,
      runsDir: join(directory, 'runs'),
      projectsDir: join(directory, 'projects'),
      uiDir: join(directory, 'missing-ui'),
      rateLimit,
    });
    return app;
  }

  afterEach(async () => {
    if (app) await app.close();
    if (directory) rmSync(directory, { recursive: true, force: true });
    app = undefined;
    directory = undefined;
  });

  it('allows normal traffic and rejects a burst with 429 in the API error envelope', async () => {
    const instance = await server({ max: 3, timeWindow: 60_000 });
    for (let i = 0; i < 3; i += 1) {
      const response = await instance.inject({ method: 'GET', url: '/api/health', headers: host });
      expect(response.statusCode).toBe(200);
      expect(response.headers['x-ratelimit-limit']).toBe('3');
    }
    const limited = await instance.inject({ method: 'GET', url: '/api/health', headers: host });
    expect(limited.statusCode).toBe(429);
    expect(limited.json()).toEqual({ error: expect.stringContaining('Rate limit exceeded') });
    expect(limited.headers['retry-after']).toBeDefined();
  });

  it('does not consume budget for requests refused by the Host guard', async () => {
    const instance = await server({ max: 1, timeWindow: 60_000 });
    for (let i = 0; i < 3; i += 1) {
      const refused = await instance.inject({
        method: 'GET',
        url: '/api/health',
        headers: { host: 'localhost.evil.example:4317' },
      });
      expect(refused.statusCode).toBe(403);
    }
    const allowed = await instance.inject({ method: 'GET', url: '/api/health', headers: host });
    expect(allowed.statusCode).toBe(200);
  });

  it('declares an explicit limit on filesystem routes and enforces it', async () => {
    const instance = await server({ max: 2, timeWindow: 60_000 });
    const session = await instance.inject({ method: 'GET', url: '/api/session', headers: host });
    const token = (session.json() as { token: string }).token;
    const routes = [
      { method: 'GET' as const, url: '/api/runs/valid/video', headers: host },
      { method: 'GET' as const, url: '/api/runs/valid/project', headers: host },
      {
        method: 'POST' as const,
        url: '/api/runs/valid/retry',
        headers: { ...host, 'x-journey-token': token },
        payload: {},
      },
      { method: 'GET' as const, url: '/api/runs/valid/clips', headers: host },
      {
        method: 'POST' as const,
        url: '/api/runs/valid/clips/cleanup',
        headers: { ...host, 'x-journey-token': token },
        payload: {},
      },
      {
        method: 'POST' as const,
        url: '/api/runs/valid/clips/retention',
        headers: { ...host, 'x-journey-token': token },
        payload: { mode: 'newest', keep: 1 },
      },
      {
        method: 'GET' as const,
        url: '/api/batches/batch-test-0001/outputs/run-a/output-1',
        headers: host,
      },
    ];
    for (const route of routes) {
      const first = await instance.inject(route);
      expect(first.headers['x-ratelimit-limit'], route.url).toBe('2');
      const second = await instance.inject(route);
      expect(second.headers['x-ratelimit-limit'], route.url).toBe('2');
      const limited = await instance.inject(route);
      expect(limited.statusCode, route.url).toBe(429);
      expect(limited.json()).toEqual({ error: expect.stringContaining('Rate limit exceeded') });
    }
  });

  it('uses a tighter default limit for batch routes than the global default', async () => {
    directory = mkdtempSync(join(tmpdir(), 'journey-studio-rate-'));
    app = await createStudioServer({
      port: 4317,
      runsDir: join(directory, 'runs'),
      projectsDir: join(directory, 'projects'),
      uiDir: join(directory, 'missing-ui'),
    });
    const listed = await app.inject({ method: 'GET', url: '/api/batches', headers: host });
    expect(listed.statusCode).toBe(200);
    expect(listed.headers['x-ratelimit-limit']).toBe('120');
    const output = await app.inject({
      method: 'GET',
      url: '/api/batches/batch-test-0001/outputs/run-a/output-1',
      headers: host,
    });
    expect(output.statusCode).toBe(404);
    expect(output.headers['x-ratelimit-limit']).toBe('120');
  });
});
