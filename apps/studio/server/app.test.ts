import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createStudioServer } from './app.js';

const exampleProject = {
  schemaVersion: 1,
  name: 'Studio test project',
  target: { url: 'http://localhost:3000' },
  presentation: { width: 1920, height: 1080, fps: 30, theme: 'dark', motion: 'smooth' },
  steps: [{ id: 'step-001', action: 'navigate', url: 'http://localhost:3000' }],
};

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
    const response = await app.inject({ method: 'GET', url: '/api/health' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ ok: true, service: 'journey-studio' });
  });

  it('refuses mutations without the session token', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { project: exampleProject },
    });
    expect(response.statusCode).toBe(403);
  });

  it('refuses cross-origin mutations even with a token', async () => {
    const session = await app.inject({ method: 'GET', url: '/api/session' });
    const { token } = session.json() as { token: string };
    const response = await app.inject({
      method: 'POST',
      url: '/api/projects',
      headers: { 'x-journey-token': token, origin: 'http://evil.example' },
      payload: { project: exampleProject },
    });
    expect(response.statusCode).toBe(403);
  });

  it('saves, lists, reopens and deletes a project', async () => {
    const session = await app.inject({ method: 'GET', url: '/api/session' });
    const { token } = session.json() as { token: string };
    const headers = { 'x-journey-token': token };

    const created = await app.inject({
      method: 'POST',
      url: '/api/projects',
      headers,
      payload: { project: exampleProject },
    });
    expect(created.statusCode).toBe(201);
    const saved = created.json() as { id: string; name: string };
    expect(saved.name).toBe('Studio test project');

    const listed = await app.inject({ method: 'GET', url: '/api/projects' });
    expect((listed.json() as { projects: unknown[] }).projects).toHaveLength(1);

    const reopened = await app.inject({ method: 'GET', url: `/api/projects/${saved.id}` });
    expect(reopened.statusCode).toBe(200);
    expect((reopened.json() as { project: typeof exampleProject }).project.steps).toHaveLength(1);

    const removed = await app.inject({
      method: 'DELETE',
      url: `/api/projects/${saved.id}`,
      headers,
    });
    expect(removed.statusCode).toBe(204);
    const empty = await app.inject({ method: 'GET', url: '/api/projects' });
    expect((empty.json() as { projects: unknown[] }).projects).toHaveLength(0);
  });
});
