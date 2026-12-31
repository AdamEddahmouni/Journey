import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RunFramesResponse } from '../shared/types.js';
import { createStudioServer } from './app.js';

const host = { host: '127.0.0.1:4317' };

interface Manifest {
  schemaVersion: 1;
  id: string;
  createdAt: string;
  status: 'completed';
  project: string;
  video: string | null;
  durationMs: number | null;
  frames: number;
  viewport: { width: number; height: number };
}

const manifest = (id: string, durationMs: number | null = 1_200): Manifest => ({
  schemaVersion: 1,
  id,
  createdAt: '2026-01-01T00:00:00.000Z',
  status: 'completed',
  project: 'demo.journey.json',
  video: null,
  durationMs,
  frames: 2,
  viewport: { width: 1920, height: 1080 },
});

describe('run frame previews', () => {
  let app: FastifyInstance;
  let directory: string;
  let runsDir: string;
  let token: string;
  let canLink = true;

  const createRun = (name: string, value: Manifest): string => {
    const runDir = join(runsDir, name);
    mkdirSync(runDir, { recursive: true });
    writeFileSync(join(runDir, 'run.json'), JSON.stringify(value));
    return runDir;
  };

  beforeAll(async () => {
    directory = mkdtempSync(join(tmpdir(), 'journey-frames-'));
    runsDir = join(directory, 'runs');
    const outside = join(directory, 'outside');
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(outside, 'secret.jpg'), 'outside-secret');

    const valid = createRun('valid', manifest('valid', 1_200));
    mkdirSync(join(valid, 'frames'));
    writeFileSync(join(valid, 'frames', '00001.jpg'), 'jpeg-bytes');
    writeFileSync(join(valid, 'frames', '00002.png'), 'png-bytes');
    writeFileSync(join(valid, 'frames', 'notes.txt'), 'not an image');
    writeFileSync(
      join(valid, 'frames.json'),
      JSON.stringify([
        { file: '00002.png', tMs: 500 },
        { file: '00001.jpg', tMs: 100, presentedAtMs: 95 },
        { file: '../outside/secret.jpg', tMs: 50 },
        { file: '00003.webp', tMs: -5 },
        { file: '00004.webp', tMs: 9_999_999_999 },
        { file: '00005.webp', tMs: 'later' },
        null,
      ]),
    );

    const fallbackDuration = createRun('fallback-duration', manifest('fallback-duration', null));
    mkdirSync(join(fallbackDuration, 'frames'));
    writeFileSync(join(fallbackDuration, 'frames', '00001.jpg'), 'jpeg-bytes');
    writeFileSync(
      join(fallbackDuration, 'frames.json'),
      JSON.stringify([{ file: '00001.jpg', tMs: 1_450 }]),
    );

    createRun('missing-frames', manifest('missing-frames', 800));

    const malformed = createRun('malformed-frames', manifest('malformed-frames', 600));
    writeFileSync(join(malformed, 'frames.json'), '{not-json');

    try {
      const linkedFile = createRun('linked-file', manifest('linked-file'));
      mkdirSync(join(linkedFile, 'frames'));
      symlinkSync(join(outside, 'secret.jpg'), join(linkedFile, 'frames', 'linked.jpg'));
      const linkedDir = createRun('linked-frames', manifest('linked-frames'));
      symlinkSync(
        outside,
        join(linkedDir, 'frames'),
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
    const session = await app.inject({ method: 'GET', url: '/api/session', headers: host });
    token = (session.json() as { token: string }).token;
  });

  afterAll(async () => {
    await app.close();
    rmSync(directory, { recursive: true, force: true });
  });

  const listFrames = (id: string) =>
    app.inject({
      method: 'GET',
      url: `/api/runs/${encodeURIComponent(id)}/frames`,
      headers: host,
    });

  const frame = (id: string, file: string) =>
    app.inject({
      method: 'GET',
      url: `/api/runs/${encodeURIComponent(id)}/frames/${encodeURIComponent(file)}`,
      headers: host,
    });

  it('lists sorted frames with presentation times and skips unsafe entries', async () => {
    const response = await listFrames('valid');
    expect(response.statusCode).toBe(200);
    expect(response.json() as RunFramesResponse).toEqual({
      durationMs: 1_200,
      frames: [
        { file: '00001.jpg', tMs: 95 },
        { file: '00002.png', tMs: 500 },
      ],
    });
  });

  it('uses the last frame time when the manifest has no duration', async () => {
    expect((await listFrames('fallback-duration')).json() as RunFramesResponse).toEqual({
      durationMs: 1_450,
      frames: [{ file: '00001.jpg', tMs: 1_450 }],
    });
  });

  it('returns an empty list for missing or malformed frame manifests', async () => {
    expect((await listFrames('missing-frames')).json() as RunFramesResponse).toEqual({
      durationMs: 800,
      frames: [],
    });
    expect((await listFrames('malformed-frames')).json() as RunFramesResponse).toEqual({
      durationMs: 600,
      frames: [],
    });
  });

  it('derives recorded scene spans from labelled timeline events', async () => {
    const runDir = createRun('with-scenes', manifest('with-scenes', 3_000));
    mkdirSync(join(runDir, 'frames'));
    writeFileSync(join(runDir, 'frames', '00001.jpg'), 'jpeg');
    writeFileSync(join(runDir, 'frames.json'), JSON.stringify([{ file: '00001.jpg', tMs: 100 }]));
    writeFileSync(
      join(runDir, 'timeline.json'),
      JSON.stringify({
        events: [
          { type: 'navigate', tMs: 302, scene: 'Overview' },
          { type: 'focus', tMs: 900, scene: 'Overview' },
          { type: 'click', tMs: 1_900, scene: 'Pricing' },
          { type: 'scroll', tMs: 2_500, scene: 'FAQ' },
          { type: 'wait', tMs: 9_999, scene: 'FAQ' },
          null,
          { type: 'bad', tMs: 'later' },
        ],
      }),
    );
    expect((await listFrames('with-scenes')).json() as RunFramesResponse).toEqual({
      durationMs: 3_000,
      frames: [{ file: '00001.jpg', tMs: 100 }],
      scenes: [
        { scene: 'Overview', startMs: 0, endMs: 1_900 },
        { scene: 'Pricing', startMs: 1_900, endMs: 2_500 },
        { scene: 'FAQ', startMs: 2_500, endMs: 3_000 },
      ],
    });
  });

  it('derives scene spans when the manifest duration is null', async () => {
    const runDir = createRun('null-duration-scenes', manifest('null-duration-scenes', null));
    mkdirSync(join(runDir, 'frames'));
    writeFileSync(join(runDir, 'frames', '00001.jpg'), 'jpeg');
    writeFileSync(join(runDir, 'frames.json'), JSON.stringify([{ file: '00001.jpg', tMs: 1_450 }]));
    writeFileSync(
      join(runDir, 'timeline.json'),
      JSON.stringify({
        events: [
          { type: 'navigate', tMs: 300, scene: 'Overview' },
          { type: 'focus', tMs: 900, scene: 'Pricing' },
          { type: 'scroll', tMs: 1_200, scene: 'FAQ' },
        ],
      }),
    );
    expect((await listFrames('null-duration-scenes')).json() as RunFramesResponse).toEqual({
      durationMs: 1_450,
      frames: [{ file: '00001.jpg', tMs: 1_450 }],
      scenes: [
        { scene: 'Overview', startMs: 0, endMs: 900 },
        { scene: 'Pricing', startMs: 900, endMs: 1_200 },
        { scene: 'FAQ', startMs: 1_200, endMs: 1_450 },
      ],
    });
  });

  it('returns 404 when the run does not exist', async () => {
    expect((await listFrames('absent')).statusCode).toBe(404);
    expect((await frame('absent', '00001.jpg')).statusCode).toBe(404);
  });

  it('serves recorded frame images with their content type', async () => {
    const jpeg = await frame('valid', '00001.jpg');
    expect(jpeg.statusCode).toBe(200);
    expect(jpeg.headers['content-type']).toBe('image/jpeg');
    expect(jpeg.rawPayload.toString()).toBe('jpeg-bytes');

    const png = await frame('valid', '00002.png');
    expect(png.statusCode).toBe(200);
    expect(png.headers['content-type']).toBe('image/png');
    expect(png.rawPayload.toString()).toBe('png-bytes');
  });

  it('refuses unsafe names, non-images and traversal', async () => {
    expect((await frame('valid', '../outside/secret.jpg')).statusCode).toBe(404);
    expect((await frame('valid', '..%2Foutside%2Fsecret.jpg')).statusCode).toBe(404);
    expect((await frame('valid', 'notes.txt')).statusCode).toBe(404);
    expect((await frame('valid', 'missing.jpg')).statusCode).toBe(404);
  });

  it('refuses a frame that resolves through a symlink', async (context) => {
    if (!canLink) context.skip('linking is not permitted in this environment');
    const response = await frame('linked-file', 'linked.jpg');
    expect(response.statusCode).toBe(404);
    expect((await listFrames('linked-frames')).json() as RunFramesResponse).toEqual({
      durationMs: 1_200,
      frames: [],
    });
  });

  it('rejects an invalid presentation override before launching an export', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/runs/valid/export',
      headers: { ...host, 'x-journey-token': token, 'content-type': 'application/json' },
      payload: {
        presentation: {
          width: 1_920,
          height: 1_080,
          fps: 30,
          theme: 'dark',
          motion: 'smooth',
          sceneTransition: { kind: 'spin' },
        },
      },
    });
    expect(response.statusCode).toBe(400);
    expect((response.json() as { error: string }).error).toBe('Invalid request body.');
  });
});
