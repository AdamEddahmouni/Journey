import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Presentation } from '@journey/protocol';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  ClipCleanupResponse,
  ExportStateResponse,
  PreviewFrameResponse,
  PreviewFramesResponse,
  RunClipsResponse,
  RunFramesResponse,
} from '../shared/types.js';
import { createStudioServer } from './app.js';

const host = { host: '127.0.0.1:4317' };

/** A valid 1x1 PNG used as a source frame; the compositor stretches it. */
const pixelPng = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAABHNCSVQICAgIfAhkiAAAAAFzUkdCAK7OHOkAAAANSURBVAiZY/jPwPAfAAUAAf+rzjaJAAAAAElFTkSuQmCC',
  'base64',
);

const basePresentation: Presentation = {
  width: 640,
  height: 360,
  fps: 10,
  theme: 'dark',
  motion: 'smooth',
};

interface FixtureRun {
  id: string;
  presentation?: Presentation;
  events?: unknown[];
  frames?: Array<{ file: string; tMs: number }>;
  endedAtMs?: number;
  timeline?: boolean;
}

describe('run composed preview frame', () => {
  let app: FastifyInstance;
  let directory: string;
  let runsDir: string;
  let token: string;

  const createRun = (spec: FixtureRun): string => {
    const runDir = join(runsDir, spec.id);
    mkdirSync(join(runDir, 'frames'), { recursive: true });
    const frames = spec.frames ?? [{ file: '001.png', tMs: 100 }];
    for (const frame of frames) {
      writeFileSync(join(runDir, 'frames', frame.file), pixelPng);
    }
    writeFileSync(join(runDir, 'frames.json'), JSON.stringify(frames));
    if (spec.timeline !== false) {
      writeFileSync(
        join(runDir, 'timeline.json'),
        JSON.stringify({
          viewport: { width: 640, height: 360 },
          endedAtMs: spec.endedAtMs ?? 1_200,
          events: spec.events ?? [],
        }),
      );
    }
    writeFileSync(
      join(runDir, 'demo.journey.json'),
      JSON.stringify({
        schemaVersion: 1,
        name: 'Preview fixture',
        target: { url: 'http://app.test/' },
        presentation: spec.presentation ?? basePresentation,
        steps: [{ id: 'step-001', action: 'navigate', url: 'http://app.test/' }],
      }),
    );
    writeFileSync(
      join(runDir, 'run.json'),
      JSON.stringify({
        schemaVersion: 1,
        id: spec.id,
        createdAt: '2026-12-30T00:00:00.000Z',
        status: 'completed',
        project: 'demo.journey.json',
        video: null,
        durationMs: 2_000,
        frames: frames.length,
        viewport: { width: 640, height: 360 },
      }),
    );
    return runDir;
  };

  beforeAll(async () => {
    directory = mkdtempSync(join(tmpdir(), 'journey-studio-preview-'));
    runsDir = join(directory, 'runs');
    createRun({
      id: 'editable',
      events: [
        { type: 'navigate', tMs: 100, url: 'http://app.test/', scene: 'Intro' },
        { type: 'wait', tMs: 800, durationMs: 400, scene: 'Details' },
      ],
      endedAtMs: 1_200,
      frames: [
        { file: '001.png', tMs: 100 },
        { file: '002.png', tMs: 800 },
      ],
    });
    createRun({
      id: 'pacing',
      events: [
        { type: 'navigate', tMs: 0, url: 'http://app.test/', scene: 'Intro' },
        {
          type: 'click',
          tMs: 400,
          x: 80,
          y: 80,
          box: { x: 60, y: 60, width: 40, height: 40 },
          label: 'First',
          scene: 'Intro',
        },
        {
          type: 'click',
          tMs: 1_400,
          x: 560,
          y: 300,
          box: { x: 540, y: 280, width: 40, height: 40 },
          label: 'Second',
          scene: 'Intro',
        },
      ],
      endedAtMs: 1_800,
    });
    createRun({
      id: 'stored',
      frames: [{ file: '001.png', tMs: 100 }],
      presentation: {
        ...basePresentation,
        elements: [
          {
            id: 'stored-cap',
            kind: 'caption',
            text: 'Stored caption',
            fromMs: 300,
            durationMs: 600,
          },
        ],
      },
    });
    createRun({
      id: 'no-artifacts',
      frames: [{ file: '001.png', tMs: 100 }],
      timeline: false,
    });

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

  const preview = (id: string, payload: unknown, withToken = true) =>
    app.inject({
      method: 'POST',
      url: `/api/runs/${encodeURIComponent(id)}/preview-frame`,
      headers: {
        ...host,
        'content-type': 'application/json',
        ...(withToken ? { 'x-journey-token': token } : {}),
      },
      payload: payload as never,
    });

  const post = (path: string, payload: unknown) =>
    app.inject({
      method: 'POST',
      url: path,
      headers: { ...host, 'content-type': 'application/json', 'x-journey-token': token },
      payload: payload as never,
    });

  const job = async (jobId: string) => {
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      const response = await app.inject({
        method: 'GET',
        url: `/api/jobs/${encodeURIComponent(jobId)}`,
        headers: host,
      });
      const summary = response.json() as {
        status: string;
        error: string | null;
        result: { clipFile?: string; durationMs?: number } | null;
      };
      if (summary.status !== 'running') return summary;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error('Job did not finish in time.');
  };

  it('returns a composed JPEG with transition, caption and frame metadata', async () => {
    const response = await preview('editable', {
      tMs: 1_000,
      presentation: {
        ...basePresentation,
        sceneTransition: { kind: 'fade', durationMs: 400 },
        elements: [
          { id: 'cap', kind: 'caption', text: 'Preview caption', fromMs: 700, durationMs: 800 },
        ],
      },
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    const frame = response.json() as PreviewFrameResponse;
    expect(frame.image.startsWith('data:image/jpeg;base64,')).toBe(true);
    const bytes = Buffer.from(frame.image.split(',')[1] ?? '', 'base64');
    expect(bytes[0]).toBe(0xff);
    expect(bytes[1]).toBe(0xd8);
    expect(frame.width).toBe(640);
    expect(frame.height).toBe(360);
    expect(frame.stage).toEqual({ width: 640, height: 360 });
    expect(frame.durationMs).toBe(2_400);
    expect(frame.tMs).toBe(1_000);
    expect(frame.transition).toEqual({ kind: 'fade', progress: 0.5 });
    expect(frame.elements).toEqual([{ id: 'cap', kind: 'caption', text: 'Preview caption' }]);

    const cut = await preview('editable', {
      tMs: 1_000,
      presentation: {
        ...basePresentation,
        elements: [
          { id: 'cap', kind: 'caption', text: 'Preview caption', fromMs: 700, durationMs: 800 },
        ],
      },
    });
    expect(cut.statusCode).toBe(200);
    const cutFrame = cut.json() as PreviewFrameResponse;
    expect(cutFrame.transition).toBeNull();
    expect(cutFrame.image).not.toBe(frame.image);
  });

  it('reflects camera framing and cursor pacing overrides in the preview', async () => {
    const at = async (tMs: number, pacing: Presentation['pacing']) => {
      const response = await preview('pacing', {
        tMs,
        presentation: { ...basePresentation, pacing },
      });
      expect(response.statusCode).toBe(200);
      return response.json() as PreviewFrameResponse;
    };
    const subject = await at(400, { camera: 'subject' });
    const adaptive = await at(400, { camera: 'adaptive' });
    const wide = await at(400, { camera: 'wide' });
    expect(subject.camera.zoom).toBeCloseTo(1.8, 5);
    expect(adaptive.camera.zoom).toBeCloseTo(1.5, 5);
    expect(wide.camera.zoom).toBeCloseTo(1.3, 5);
    expect(subject.image).not.toBe(wide.image);

    const snappy = await at(950, { cursor: 'snappy' });
    const deliberate = await at(950, { cursor: 'deliberate' });
    expect(snappy.cursor.x).toBeLessThan(deliberate.cursor.x);
  });

  it('scales large stages to a bounded preview and reports the full stage', async () => {
    const response = await preview('editable', {
      tMs: 300,
      presentation: { ...basePresentation, width: 1_920, height: 1_080 },
    });
    expect(response.statusCode).toBe(200);
    const frame = response.json() as PreviewFrameResponse;
    expect(frame.stage).toEqual({ width: 1_920, height: 1_080 });
    expect(frame.width).toBe(960);
    expect(frame.height).toBe(540);
  });

  it('uses the stored presentation when no override is supplied', async () => {
    const stored = await preview('stored', { tMs: 500 });
    expect(stored.statusCode).toBe(200);
    expect((stored.json() as PreviewFrameResponse).elements).toEqual([
      { id: 'stored-cap', kind: 'caption', text: 'Stored caption' },
    ]);
    const override = await preview('stored', {
      tMs: 500,
      presentation: basePresentation,
    });
    expect((override.json() as PreviewFrameResponse).elements).toEqual([]);
  });

  it('rejects invalid bodies, missing runs, missing artifacts and missing tokens', async () => {
    const invalidPresentation = await preview('editable', {
      tMs: 300,
      presentation: { ...basePresentation, sceneTransition: { kind: 'spin' } },
    });
    expect(invalidPresentation.statusCode).toBe(400);
    expect((invalidPresentation.json() as { error: string }).error).toBe('Invalid request body.');
    expect((await preview('editable', { tMs: -5 })).statusCode).toBe(400);
    expect((await preview('editable', { tMs: 3_600_000_001 })).statusCode).toBe(400);
    expect((await preview('absent', { tMs: 300 })).statusCode).toBe(404);
    expect((await preview('editable', { tMs: 300 }, false)).statusCode).toBe(403);
    const missing = await preview('no-artifacts', { tMs: 300 });
    expect(missing.statusCode).toBe(422);
    expect((missing.json() as { error: string }).error).toContain('no recorded timeline or frames');
  });

  it('shares the export composition duration with the frame list', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/runs/editable/frames',
      headers: host,
    });
    expect(response.statusCode).toBe(200);
    const frames = response.json() as RunFramesResponse;
    // Run clock: endedAtMs 1,200 plus the 1,200 ms final hold the compositor uses.
    expect(frames.durationMs).toBe(2_000);
    expect(frames.compositionDurationMs).toBe(2_400);
    // Scene spans end on the composition clock, so the last scene can be
    // clipped and mapped without a gap before the final hold.
    expect(frames.scenes).toEqual([
      { scene: 'Intro', startMs: 0, endMs: 800 },
      { scene: 'Details', startMs: 800, endMs: 2_400 },
    ]);
  });

  it('renders a bounded prefetch batch with caption checks', async () => {
    const presentation: Presentation = {
      ...basePresentation,
      elements: [
        { id: 'cap', kind: 'caption', text: 'Batch caption', fromMs: 700, durationMs: 1_400 },
      ],
    };
    const response = await post('/api/runs/editable/preview-frames', {
      timesMs: [600, 1_000],
      presentation,
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    const payload = response.json() as PreviewFramesResponse;
    expect(payload.frames.map((frame) => frame.tMs)).toEqual([600, 1_000]);
    expect(payload.frames[0]!.captions).toEqual([]);
    expect(payload.frames[1]!.captions).toEqual([
      {
        id: 'cap',
        text: 'Batch caption',
        renderedText: 'Batch caption',
        fits: true,
        insideTitleSafe: true,
      },
    ]);
    expect(payload.frames[1]!.image.startsWith('data:image/jpeg;base64,')).toBe(true);
    const single = await preview('editable', { tMs: 1_000, presentation });
    const singleFrame = single.json() as PreviewFrameResponse;
    expect(singleFrame.image).toBe(payload.frames[1]!.image);
    expect(singleFrame.captions).toEqual(payload.frames[1]!.captions);

    expect(
      (
        await post('/api/runs/editable/preview-frames', {
          timesMs: [],
          presentation,
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await post('/api/runs/editable/preview-frames', {
          timesMs: Array.from({ length: 25 }, (_, index) => index * 10),
          presentation,
        })
      ).statusCode,
    ).toBe(400);
    expect((await post('/api/runs/absent/preview-frames', { timesMs: [10] })).statusCode).toBe(404);
  });

  it('reports unexported edits and exports the current scene or transition as a clip', async () => {
    const before = await post('/api/runs/editable/export-state', {
      presentation: basePresentation,
      format: 'mp4',
    });
    expect(before.statusCode).toBe(200);
    expect((before.json() as ExportStateResponse).lastExport).toBeNull();

    const fullExport = await post('/api/runs/editable/export', {
      presentation: basePresentation,
      format: 'mp4',
    });
    expect(fullExport.statusCode).toBe(202);
    const fullJob = await job((fullExport.json() as { jobId: string }).jobId);
    expect(fullJob.status).toBe('completed');

    const same = await post('/api/runs/editable/export-state', {
      presentation: basePresentation,
      format: 'mp4',
    });
    const sameState = same.json() as ExportStateResponse;
    expect(sameState.matches).toBe(true);
    expect(sameState.changes).toEqual([]);
    expect(sameState.lastExport).toMatchObject({
      format: 'mp4',
      theme: 'dark',
      pace: 'normal',
      fps: 10,
      width: 640,
      height: 360,
    });

    const changed = await post('/api/runs/editable/export-state', {
      presentation: {
        ...basePresentation,
        sceneTransition: { kind: 'fade', durationMs: 300 },
        elements: [{ id: 'cap', kind: 'caption', text: 'New caption', fromMs: 0, durationMs: 500 }],
      },
      format: 'webm',
    });
    const changedState = changed.json() as ExportStateResponse;
    expect(changedState.matches).toBe(false);
    expect(changedState.changes).toEqual(
      expect.arrayContaining(['format', 'transition', 'captions']),
    );

    const clip = await post('/api/runs/editable/export-clip', {
      presentation: basePresentation,
      format: 'mp4',
      startMs: 700,
      endMs: 1_300,
    });
    expect(clip.statusCode).toBe(202);
    // Cleanup and retention wait while an export job is writing a clip.
    expect((await post('/api/runs/editable/clips/cleanup', {})).statusCode).toBe(409);
    expect(
      (await post('/api/runs/editable/clips/retention', { mode: 'newest', keep: 5 })).statusCode,
    ).toBe(409);
    const clipJob = await job((clip.json() as { jobId: string }).jobId);
    expect(clipJob.status).toBe('completed');
    expect(clipJob.error).toBeNull();
    expect(clipJob.result?.durationMs).toBe(600);
    const clipFile = clipJob.result?.clipFile ?? '';
    expect(clipFile).toMatch(/^clip-[A-Za-z0-9._-]+\.mp4$/);

    const manifest = JSON.parse(readFileSync(join(runsDir, 'editable', 'run.json'), 'utf8')) as {
      video: string | null;
      lastExport?: { format: string };
    };
    expect(manifest.video).toMatch(/^export-.*\.mp4$/);
    expect(manifest.lastExport?.format).toBe('mp4');

    const clipResponse = await app.inject({
      method: 'GET',
      url: `/api/runs/editable/clips/${encodeURIComponent(clipFile)}`,
      headers: host,
    });
    expect(clipResponse.statusCode).toBe(200);
    expect(clipResponse.headers['content-type']).toBe('video/mp4');
    expect(clipResponse.rawPayload.length).toBeGreaterThan(0);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/runs/editable/clips/missing.mp4',
          headers: host,
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/runs/editable/clips/..%2F..%2Fsecret.mp4',
          headers: host,
        })
      ).statusCode,
    ).toBe(404);

    expect(
      (
        await post('/api/runs/editable/export-clip', {
          presentation: basePresentation,
          startMs: 1_000,
          endMs: 1_050,
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await post('/api/runs/editable/export-clip', {
          presentation: basePresentation,
          startMs: 0,
          endMs: 61_000,
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (await post('/api/runs/absent/export-clip', { startMs: 0, endMs: 500 })).statusCode,
    ).toBe(404);
  }, 60_000);

  const manifestWithLastExport = (id: string, video: string) => ({
    schemaVersion: 1,
    id,
    createdAt: '2026-12-30T00:00:00.000Z',
    status: 'completed',
    project: 'demo.journey.json',
    video,
    durationMs: 2_000,
    frames: 1,
    viewport: { width: 640, height: 360 },
    lastExport: {
      exportedAt: '2026-12-30T00:00:00.000Z',
      format: 'mp4',
      theme: 'dark',
      pace: 'normal',
      fps: 10,
      motion: 'smooth',
      width: 640,
      height: 360,
      signatures: {
        format: 'mp4',
        theme: 'dark',
        pace: 'normal',
        size: '640x360',
        fps: '10',
        motion: 'smooth',
        appearance: '{}',
        transition: 'cut',
        captions: '[]',
        brand: 'null',
        pacing: '{}',
      },
      signature: 'test-signature',
    },
  });

  it('lists and cleans up exported clips without touching the main video or manifest', async () => {
    const id = 'clip-cleanup';
    const runDir = createRun({ id, frames: [{ file: '001.png', tMs: 100 }] });
    const mainVideo = Buffer.from('main-video-bytes');
    const oldOne = Buffer.from('old clip one');
    const oldTwo = Buffer.from('old clip two');
    writeFileSync(join(runDir, 'clip-main.mp4'), mainVideo);
    writeFileSync(join(runDir, 'clip-2026-01-01T00-00-00-000Z.mp4'), oldOne);
    writeFileSync(join(runDir, 'clip-2026-01-02T00-00-00-000Z.webm'), oldTwo);
    writeFileSync(join(runDir, 'export-2026-01-03T00-00-00-000Z.mp4'), 'older full export');
    writeFileSync(join(runDir, 'clip-notes.txt'), 'not a clip');
    mkdirSync(join(runDir, 'clip-folder.mp4'));
    symlinkSync(join(runDir, 'clip-main.mp4'), join(runDir, 'clip-link.mp4'), 'file');
    const manifest = manifestWithLastExport(id, 'clip-main.mp4');
    const manifestText = `${JSON.stringify(manifest, null, 2)}\n`;
    writeFileSync(join(runDir, 'run.json'), manifestText);

    const listed = await app.inject({
      method: 'GET',
      url: `/api/runs/${id}/clips`,
      headers: host,
    });
    expect(listed.statusCode).toBe(200);
    expect(listed.headers['cache-control']).toBe('no-store');
    const payload = listed.json() as RunClipsResponse;
    // Only clip-named regular files are clips: the clip-named main video, a
    // link, a folder, another export and unrelated files are not listed.
    expect(payload.clips.map((clip) => clip.file)).toEqual([
      'clip-2026-01-02T00-00-00-000Z.webm',
      'clip-2026-01-01T00-00-00-000Z.mp4',
    ]);
    expect(payload.clips[0]).toMatchObject({ bytes: oldTwo.length });
    expect(payload.totalBytes).toBe(oldOne.length + oldTwo.length);
    expect(
      (await app.inject({ method: 'GET', url: '/api/runs/absent/clips', headers: host }))
        .statusCode,
    ).toBe(404);

    const noToken = await app.inject({
      method: 'POST',
      url: `/api/runs/${id}/clips/cleanup`,
      headers: { ...host, 'content-type': 'application/json' },
      payload: {},
    });
    expect(noToken.statusCode).toBe(403);

    const cleaned = await post(`/api/runs/${id}/clips/cleanup`, {});
    expect(cleaned.statusCode).toBe(200);
    expect(cleaned.headers['cache-control']).toBe('no-store');
    const result = cleaned.json() as ClipCleanupResponse;
    expect(result).toEqual({
      removed: 2,
      bytes: oldOne.length + oldTwo.length,
      failed: 0,
      removedFiles: ['clip-2026-01-02T00-00-00-000Z.webm', 'clip-2026-01-01T00-00-00-000Z.mp4'],
    });
    expect(existsSync(join(runDir, 'clip-2026-01-01T00-00-00-000Z.mp4'))).toBe(false);
    expect(existsSync(join(runDir, 'clip-2026-01-02T00-00-00-000Z.webm'))).toBe(false);
    // The main video (even with a clip-style name), links, other exports,
    // unrelated files and the manifest with its last-export record stay.
    expect(existsSync(join(runDir, 'clip-main.mp4'))).toBe(true);
    expect(readFileSync(join(runDir, 'clip-main.mp4'))).toEqual(mainVideo);
    expect(existsSync(join(runDir, 'clip-link.mp4'))).toBe(true);
    expect(existsSync(join(runDir, 'export-2026-01-03T00-00-00-000Z.mp4'))).toBe(true);
    expect(existsSync(join(runDir, 'clip-notes.txt'))).toBe(true);
    expect(existsSync(join(runDir, 'clip-folder.mp4'))).toBe(true);
    expect(readFileSync(join(runDir, 'run.json'), 'utf8')).toBe(manifestText);
    const mainResponse = await app.inject({
      method: 'GET',
      url: `/api/runs/${id}/video`,
      headers: host,
    });
    expect(mainResponse.statusCode).toBe(200);
    expect(mainResponse.rawPayload).toEqual(mainVideo);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: `/api/runs/${id}/clips/clip-2026-01-01T00-00-00-000Z.mp4`,
          headers: host,
        })
      ).statusCode,
    ).toBe(404);
    const empty = await app.inject({
      method: 'GET',
      url: `/api/runs/${id}/clips`,
      headers: host,
    });
    expect((empty.json() as RunClipsResponse).clips).toEqual([]);
    const again = await post(`/api/runs/${id}/clips/cleanup`, {});
    expect(again.statusCode).toBe(200);
    expect(again.json() as ClipCleanupResponse).toEqual({
      removed: 0,
      bytes: 0,
      failed: 0,
      removedFiles: [],
    });
    expect((await post('/api/runs/absent/clips/cleanup', {})).statusCode).toBe(404);
  });

  it('applies newest-count and day-based clip retention with the same safety rules', async () => {
    const id = 'clip-retention';
    const runDir = createRun({ id, frames: [{ file: '001.png', tMs: 100 }] });
    const now = Date.now();
    const timestamp = (at: number): string =>
      new Date(at).toISOString().replace(/[:.]/g, '-').slice(0, 23);
    const newest = Buffer.from('newest clip');
    const recent = Buffer.from('recent clip');
    const old = Buffer.from('old clip');
    const manual = Buffer.from('manual clip');
    const mainVideo = Buffer.from('main video');
    const newestName = `clip-${timestamp(now - 60 * 60 * 1_000)}.mp4`;
    const recentName = `clip-${timestamp(now - 2 * 24 * 60 * 60 * 1_000)}.webm`;
    const oldName = `clip-${timestamp(now - 10 * 24 * 60 * 60 * 1_000)}.gif`;
    writeFileSync(join(runDir, newestName), newest);
    writeFileSync(join(runDir, recentName), recent);
    writeFileSync(join(runDir, oldName), old);
    writeFileSync(join(runDir, 'clip-manual.mp4'), manual);
    writeFileSync(join(runDir, 'clip-main.mp4'), mainVideo);
    writeFileSync(join(runDir, 'export-2026-01-03T00-00-00-000Z.mp4'), 'other export');
    writeFileSync(join(runDir, 'clip-notes.txt'), 'not a clip');
    symlinkSync(join(runDir, 'clip-main.mp4'), join(runDir, 'clip-link.mp4'), 'file');
    const manifest = manifestWithLastExport(id, 'clip-main.mp4');
    const manifestText = `${JSON.stringify(manifest, null, 2)}\n`;
    writeFileSync(join(runDir, 'run.json'), manifestText);

    const noToken = await app.inject({
      method: 'POST',
      url: `/api/runs/${id}/clips/retention`,
      headers: { ...host, 'content-type': 'application/json' },
      payload: { mode: 'newest', keep: 1 },
    });
    expect(noToken.statusCode).toBe(403);

    for (const invalid of [
      { mode: 'off' },
      { mode: 'newest', keep: 0 },
      { mode: 'newest', keep: 1.5 },
      { mode: 'newest', keep: 101 },
      { mode: 'days', days: 0 },
      { mode: 'days', days: 366 },
      {},
    ]) {
      expect((await post(`/api/runs/${id}/clips/retention`, invalid)).statusCode).toBe(400);
    }
    expect(
      (await post('/api/runs/absent/clips/retention', { mode: 'newest', keep: 1 })).statusCode,
    ).toBe(404);

    const byDays = await post(`/api/runs/${id}/clips/retention`, { mode: 'days', days: 3 });
    expect(byDays.statusCode).toBe(200);
    expect(byDays.headers['cache-control']).toBe('no-store');
    expect(byDays.json() as ClipCleanupResponse).toEqual({
      removed: 1,
      bytes: old.length,
      failed: 0,
      removedFiles: [oldName],
    });
    expect(existsSync(join(runDir, oldName))).toBe(false);
    expect(existsSync(join(runDir, recentName))).toBe(true);
    expect(existsSync(join(runDir, newestName))).toBe(true);
    expect(existsSync(join(runDir, 'clip-manual.mp4'))).toBe(true);

    const byNewest = await post(`/api/runs/${id}/clips/retention`, { mode: 'newest', keep: 1 });
    expect(byNewest.json() as ClipCleanupResponse).toEqual({
      removed: 1,
      bytes: recent.length,
      failed: 0,
      removedFiles: [recentName],
    });
    expect(existsSync(join(runDir, recentName))).toBe(false);
    expect(existsSync(join(runDir, newestName))).toBe(true);
    expect(existsSync(join(runDir, 'clip-manual.mp4'))).toBe(true);
    const again = await post(`/api/runs/${id}/clips/retention`, { mode: 'newest', keep: 1 });
    expect(again.json() as ClipCleanupResponse).toEqual({
      removed: 0,
      bytes: 0,
      failed: 0,
      removedFiles: [],
    });

    // The main video, links, other files and the manifest with lastExport stay.
    expect(readFileSync(join(runDir, 'clip-main.mp4'))).toEqual(mainVideo);
    expect(existsSync(join(runDir, 'clip-link.mp4'))).toBe(true);
    expect(existsSync(join(runDir, 'export-2026-01-03T00-00-00-000Z.mp4'))).toBe(true);
    expect(existsSync(join(runDir, 'clip-notes.txt'))).toBe(true);
    expect(readFileSync(join(runDir, 'run.json'), 'utf8')).toBe(manifestText);
  });
});
