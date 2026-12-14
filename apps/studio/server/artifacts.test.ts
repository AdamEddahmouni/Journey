import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createStudioServer } from './app.js';

const host = { host: '127.0.0.1:4317' };

interface Manifest {
  schemaVersion: 1;
  id: string;
  createdAt: string;
  status: 'completed';
  project: string;
  video: string | null;
  durationMs: number;
  frames: number;
  viewport: { width: number; height: number };
}

const manifest = (id: string, video: string | null): Manifest => ({
  schemaVersion: 1,
  id,
  createdAt: '2026-01-01T00:00:00.000Z',
  status: 'completed',
  project: 'demo.journey.json',
  video,
  durationMs: 1_000,
  frames: 1,
  viewport: { width: 1920, height: 1080 },
});

describe('run video containment', () => {
  let app: FastifyInstance;
  let directory: string;
  let runsDir: string;
  let canLink = true;

  const createRun = (name: string, value: Manifest) => {
    const runDir = join(runsDir, name);
    mkdirSync(runDir, { recursive: true });
    writeFileSync(join(runDir, 'run.json'), JSON.stringify(value));
    return runDir;
  };

  beforeAll(async () => {
    directory = mkdtempSync(join(tmpdir(), 'journey-artifacts-'));
    runsDir = join(directory, 'runs');
    const outside = join(directory, 'outside');
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(outside, 'secret.mp4'), 'outside-secret');
    writeFileSync(join(outside, 'secret.txt'), 'outside-text');

    const valid = createRun('valid', manifest('valid', 'demo.mp4'));
    writeFileSync(join(valid, 'demo.mp4'), 'valid-video');
    writeFileSync(join(valid, 'notes.txt'), 'not a video');

    const legacy = createRun('legacy', manifest('legacy', join(runsDir, 'legacy', 'demo.mp4')));
    writeFileSync(join(legacy, 'demo.mp4'), 'legacy-video');

    const webm = createRun('webm', manifest('webm', 'demo.webm'));
    writeFileSync(join(webm, 'demo.webm'), 'webm-video');

    const badid = createRun('badid', manifest('../outside', 'demo.mp4'));
    writeFileSync(join(badid, 'demo.mp4'), 'badid-video');

    createRun('crafted', manifest('crafted', join(outside, 'secret.mp4')));
    createRun('traversal', manifest('traversal', '../../outside/secret.mp4'));
    createRun('encoded', manifest('encoded', '..%2Foutside%2Fsecret.mp4'));
    createRun('nonmp4', manifest('nonmp4', 'notes.txt'));
    createRun('missing', manifest('missing', 'does-not-exist.mp4'));

    // A manifest with the wrong shape must be ignored, not crash the API.
    const malformed = join(runsDir, 'malformed');
    mkdirSync(malformed, { recursive: true });
    writeFileSync(join(malformed, 'run.json'), JSON.stringify({ id: 'malformed', video: 5 }));

    try {
      const linked = createRun('linked', manifest('linked', 'linked/secret.mp4'));
      symlinkSync(
        outside,
        join(linked, 'linked'),
        process.platform === 'win32' ? 'junction' : 'dir',
      );
    } catch {
      canLink = false;
    }

    app = await createStudioServer({
      port: 4317,
      runsDir,
      projectsDir: join(directory, 'projects'),
      uiDir: join(directory, 'missing-ui'),
    });
  });

  afterAll(async () => {
    await app.close();
    rmSync(directory, { recursive: true, force: true });
  });

  const video = (id: string) =>
    app.inject({
      method: 'GET',
      url: `/api/runs/${encodeURIComponent(id)}/video`,
      headers: host,
    });

  it('serves a valid run video', async () => {
    const response = await video('valid');
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toBe('video/mp4');
    expect(response.body).toBe('valid-video');
  });

  it('serves a WebM export with its own content type', async () => {
    const response = await video('webm');
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toBe('video/webm');
    expect(response.body).toBe('webm-video');
  });

  it('serves a legacy manifest whose absolute path is inside the run', async () => {
    const response = await video('legacy');
    expect(response.statusCode).toBe(200);
    expect(response.body).toBe('legacy-video');
  });

  it.each(['crafted', 'traversal', 'encoded', 'nonmp4', 'missing'])('refuses %s', async (id) => {
    expect((await video(id)).statusCode).toBe(404);
  });

  it('serves a run whose manifest id points elsewhere under its directory identity', async () => {
    // The directory is "badid"; the manifest claims "../outside". The Studio
    // must use the directory name, so the file inside it is served.
    const response = await video('badid');
    expect(response.statusCode).toBe(200);
    expect(response.body).toBe('badid-video');
  });

  it('reports the directory name as the run identity, not the manifest id', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/runs', headers: host });
    const ids = (response.json() as { runs: Array<{ id: string }> }).runs.map((run) => run.id);
    expect(ids).toContain('badid');
    expect(ids).not.toContain('../outside');
  });

  it('ignores a malformed manifest instead of failing', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/runs', headers: host });
    const ids = (response.json() as { runs: Array<{ id: string }> }).runs.map((run) => run.id);
    expect(ids).not.toContain('malformed');
    expect((await video('malformed')).statusCode).toBe(404);
  });

  it('refuses a path that resolves elsewhere through a link', async (context) => {
    if (!canLink) context.skip('linking is not permitted in this environment');
    expect((await video('linked')).statusCode).toBe(404);
  });
});
