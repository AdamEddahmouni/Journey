import { spawnSync } from 'node:child_process';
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
import { deflateSync } from 'node:zlib';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createStudioServer } from './app.js';

const hasFfmpeg = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0;
const host = { host: '127.0.0.1:4317' };
const rawRunId = '2026-12-24T00-00-00-000-desktop-recording';

const rawSession = {
  schemaVersion: 1,
  kind: 'agent.session',
  id: 'session-m3-studio-test',
  createdAt: '2026-12-24T00:00:00.000Z',
  platform: 'windows',
  instruction: 'Click save and type a note',
  model: { provider: 'script', name: 'scripted' },
  outcome: 'completed',
  entries: [
    {
      action: {
        kind: 'pointer',
        id: 'a1',
        gesture: { type: 'click', point: { x: 130, y: 80 }, button: 'left' },
      },
      app: 'notepad.exe',
      startedAt: '2026-12-24T00:00:00.000Z',
      grounding: {
        strategy: 'ax-exact',
        role: 'Button',
        name: 'Save',
        bounds: { x: 100, y: 50, width: 60, height: 60 },
        confidence: 'high',
      },
      risk: 'reversible',
      decision: 'allow',
      result: 'executed',
      durationMs: 500,
    },
    {
      action: {
        kind: 'keys',
        id: 'a2',
        input: { type: 'text', text: '[redacted 5 chars]' },
      },
      app: 'notepad.exe',
      startedAt: '2026-12-24T00:00:01.500Z',
      risk: 'reversible',
      decision: 'allow',
      result: 'executed',
      durationMs: 400,
    },
  ],
};

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = (c & 1) === 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(data: Buffer): number {
  let c = 0xffffffff;
  for (const byte of data) c = CRC_TABLE[(c ^ byte) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typed = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typed), 0);
  return Buffer.concat([length, typed, crc]);
}

function png(red: number, green: number, blue: number): Buffer {
  const width = 320;
  const height = 200;
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * (width * 3 + 1);
    raw[row] = 0;
    for (let x = 0; x < width; x += 1) {
      const offset = row + 1 + x * 3;
      raw[offset] = red;
      raw[offset + 1] = green;
      raw[offset + 2] = blue;
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function writeRawRecording(runsDir: string): string {
  const runDir = join(runsDir, rawRunId);
  mkdirSync(join(runDir, 'frames'), { recursive: true });
  const first = png(15, 23, 42);
  const second = png(29, 78, 216);
  writeFileSync(join(runDir, 'frames', '00001.png'), first);
  writeFileSync(join(runDir, 'frames', '00002.png'), second);
  writeFileSync(join(runDir, 'session.json'), JSON.stringify(rawSession, null, 2));
  writeFileSync(
    join(runDir, 'frames.json'),
    JSON.stringify([
      { file: '00001.png', tMs: 0, width: 320, height: 200, stepId: 'a1', phase: 'before' },
      { file: '00002.png', tMs: 1_500, width: 320, height: 200, stepId: 'a2', phase: 'after' },
    ]),
  );
  writeFileSync(
    join(runDir, 'recording.json'),
    JSON.stringify({
      schemaVersion: 1,
      kind: 'agent.recording',
      sessionId: rawSession.id,
      createdAt: '2026-12-24T00:00:00.000Z',
      endedAtMs: 1_900,
      geometry: {
        bounds: { x: 100, y: 50, width: 640, height: 400 },
        frame: { width: 320, height: 200 },
        scale: 0.5,
      },
      viewport: { width: 320, height: 200 },
      frames: 2,
      framesBytes: first.length + second.length,
      maxBytes: 1_000_000,
      actions: [
        { id: 'a1', kind: 'pointer', startedAtMs: 0, endedAtMs: 500, result: 'executed' },
        { id: 'a2', kind: 'keys', startedAtMs: 1_500, endedAtMs: 1_900, result: 'executed' },
      ],
    }),
  );
  return runDir;
}

describe('Studio desktop sessions and v2 projects (M3)', () => {
  let app: FastifyInstance;
  let directory: string;
  let token: string;

  beforeAll(async () => {
    directory = mkdtempSync(join(tmpdir(), 'journey-studio-m3-'));
    writeRawRecording(join(directory, 'runs'));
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

  const auth = () => ({ ...host, 'x-journey-token': token });

  it('lists a raw recording and projects it to a v2 desktop project on open', async () => {
    const listed = await app.inject({ method: 'GET', url: '/api/sessions', headers: host });
    expect(listed.statusCode).toBe(200);
    expect(listed.json()).toMatchObject({
      sessions: [
        {
          id: rawRunId,
          sessionId: rawSession.id,
          instruction: rawSession.instruction,
          platform: 'windows',
          projected: false,
          steps: 0,
          frames: 2,
        },
      ],
    });

    const opened = await app.inject({
      method: 'POST',
      url: `/api/sessions/${rawRunId}/open`,
      headers: auth(),
      payload: {},
    });
    expect(opened.statusCode).toBe(200);
    const body = opened.json() as {
      project: {
        schemaVersion: number;
        kind: string;
        name: string;
        steps: Array<{ action: string; scene?: string; focus?: unknown }>;
        source?: { redaction?: { executedEntries: number; redactedEntries: number } };
      };
      runId: string;
    };
    expect(body.runId).not.toBe(rawRunId);
    expect(body.project).toMatchObject({
      schemaVersion: 2,
      kind: 'desktop',
      name: rawSession.instruction,
      steps: [
        {
          action: 'desktop',
          scene: 'notepad.exe',
          focus: { x: 0, y: 0, width: 0.0938, height: 0.15 },
        },
        { action: 'desktop', scene: 'notepad.exe' },
      ],
      source: { redaction: { executedEntries: 2, redactedEntries: 1 } },
    });
    const runDir = join(directory, 'runs', body.runId);
    expect(existsSync(join(runDir, 'demo.journey.json'))).toBe(true);
    expect(existsSync(join(runDir, 'frames', '00001.png'))).toBe(true);
    expect(existsSync(join(runDir, 'frames', '00002.png'))).toBe(true);
    expect(existsSync(join(runDir, 'timeline.json'))).toBe(true);
    expect(JSON.parse(readFileSync(join(runDir, 'run.json'), 'utf8'))).toMatchObject({
      source: 'desktop',
      sessionId: rawSession.id,
      status: 'captured',
    });
    expect(JSON.stringify(body.project)).not.toContain('http://');

    const after = await app.inject({ method: 'GET', url: '/api/sessions', headers: host });
    const sessions = (after.json() as { sessions: Array<Record<string, unknown>> }).sessions;
    expect(sessions.find((entry) => entry.id === rawRunId)).toMatchObject({
      projected: false,
    });
    expect(sessions.some((entry) => entry.id === body.runId && entry.projected === true)).toBe(
      true,
    );
    const projected = sessions.find((entry) => entry.id === body.runId);
    expect(projected).toMatchObject({ steps: 2, frames: 2 });
  });

  it('saves, reopens and edits a v2 desktop project', async () => {
    const opened = await app.inject({
      method: 'POST',
      url: `/api/sessions/${rawRunId}/open`,
      headers: auth(),
      payload: {},
    });
    expect(opened.statusCode).toBe(200);
    const { project } = opened.json() as { project: Record<string, unknown> };

    const saved = await app.inject({
      method: 'POST',
      url: '/api/projects',
      headers: auth(),
      payload: { project },
    });
    expect(saved.statusCode).toBe(201);
    const summary = saved.json() as { id: string; name: string };
    expect(summary.name).toBe(rawSession.instruction);

    const reopened = await app.inject({
      method: 'GET',
      url: `/api/projects/${summary.id}`,
      headers: host,
    });
    expect(reopened.statusCode).toBe(200);
    expect((reopened.json() as { project: { schemaVersion: number } }).project.schemaVersion).toBe(
      2,
    );

    const edited = {
      ...(reopened.json() as { project: Record<string, unknown> }).project,
      name: 'Edited desktop flow',
      steps: (project.steps as Array<Record<string, unknown>>).slice(0, 1).map((step) => ({
        ...step,
        holdMs: 1_200,
        description: 'edited step',
      })),
    };
    const updated = await app.inject({
      method: 'PUT',
      url: `/api/projects/${summary.id}`,
      headers: auth(),
      payload: { project: edited },
    });
    expect(updated.statusCode).toBe(200);
    const after = await app.inject({
      method: 'GET',
      url: `/api/projects/${summary.id}`,
      headers: host,
    });
    expect(after.json()).toMatchObject({
      project: {
        schemaVersion: 2,
        name: 'Edited desktop flow',
        steps: [{ description: 'edited step', holdMs: 1_200 }],
      },
    });
  });

  it.skipIf(!hasFfmpeg)(
    'exports a projected desktop run from stored frames without recording again',
    async () => {
      const opened = await app.inject({
        method: 'POST',
        url: `/api/sessions/${rawRunId}/open`,
        headers: auth(),
        payload: {},
      });
      const { runId } = opened.json() as { runId: string };
      const started = await app.inject({
        method: 'POST',
        url: `/api/runs/${runId}/export`,
        headers: auth(),
        payload: { format: 'mp4' },
      });
      expect(started.statusCode).toBe(202);
      const { jobId } = started.json() as { jobId: string };

      const deadline = Date.now() + 120_000;
      let job: { status: string; result?: { videoPath?: string }; error?: string } = {
        status: 'running',
      };
      for (;;) {
        const response = await app.inject({
          method: 'GET',
          url: `/api/jobs/${jobId}`,
          headers: host,
        });
        job = response.json() as typeof job;
        if (['completed', 'failed', 'cancelled'].includes(job.status)) break;
        if (Date.now() > deadline) throw new Error(`export job did not finish: ${job.status}`);
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      expect(job.status, job.error).toBe('completed');
      const videoPath = job.result?.videoPath;
      expect(videoPath).toBeDefined();
      expect(existsSync(videoPath!)).toBe(true);
      const manifest = JSON.parse(
        readFileSync(join(directory, 'runs', runId, 'run.json'), 'utf8'),
      ) as { status: string; video: string; source: string; output?: { width: number } };
      expect(manifest.status).toBe('completed');
      expect(manifest.source).toBe('desktop');
      expect(manifest.video).toMatch(/^export-.*\.mp4$/);
      expect(manifest.output).toMatchObject({ width: 1920 });
      // Serving the exported video is allowed only from the run directory.
      const served = await app.inject({
        method: 'GET',
        url: `/api/runs/${runId}/video`,
        headers: host,
      });
      expect(served.statusCode).toBe(200);
    },
    180_000,
  );

  it('writes saved desktop edits back into the linked run and updates timeline and frames', async () => {
    const opened = await app.inject({
      method: 'POST',
      url: `/api/sessions/${rawRunId}/open`,
      headers: auth(),
      payload: {},
    });
    expect(opened.statusCode).toBe(200);
    const { project, runId } = opened.json() as {
      project: {
        name: string;
        presentation: { width: number; height: number; fps: number };
        steps: Array<Record<string, unknown>>;
      };
      runId: string;
    };
    const edited = {
      ...project,
      name: 'Edited desktop run flow',
      presentation: { ...project.presentation, width: 640, height: 360, fps: 8 },
      steps: [{ ...project.steps[0]!, holdMs: 1_200, scene: 'Notes' }, { ...project.steps[1]! }],
    };

    const saved = await app.inject({
      method: 'POST',
      url: '/api/projects',
      headers: auth(),
      payload: { project: edited, runId },
    });
    expect(saved.statusCode).toBe(201);
    const summary = saved.json() as { id: string; name: string; runId?: string };
    expect(summary).toMatchObject({ name: 'Edited desktop run flow', runId });

    const list = await app.inject({ method: 'GET', url: '/api/projects', headers: host });
    const listed = (
      list.json() as { projects: Array<{ id: string; runId?: string }> }
    ).projects.find((entry) => entry.id === summary.id);
    expect(listed).toMatchObject({ runId });

    const reopened = await app.inject({
      method: 'GET',
      url: `/api/projects/${summary.id}`,
      headers: host,
    });
    expect(reopened.statusCode).toBe(200);
    const stored = reopened.json() as {
      runId?: string;
      project: {
        name: string;
        presentation: { width: number; height: number; fps: number };
        steps: Array<Record<string, unknown>>;
      };
    };
    expect(stored.runId).toBe(runId);
    expect(stored.project).toMatchObject({
      name: 'Edited desktop run flow',
      presentation: { width: 640, height: 360, fps: 8 },
      steps: [
        { holdMs: 1_200, scene: 'Notes', atMs: 0 },
        { holdMs: 400, atMs: 2_200 },
      ],
    });

    const runDir = join(directory, 'runs', runId);
    expect(JSON.parse(readFileSync(join(runDir, 'demo.journey.json'), 'utf8'))).toEqual(
      stored.project,
    );
    const timeline = JSON.parse(readFileSync(join(runDir, 'timeline.json'), 'utf8')) as {
      endedAtMs: number;
      events: Array<{ type: string; tMs: number }>;
    };
    expect(timeline.endedAtMs).toBe(2_900);
    expect(timeline.events).toMatchObject([
      { type: 'click', tMs: 0 },
      { type: 'type', tMs: 2_200 },
    ]);
    const frames = JSON.parse(readFileSync(join(runDir, 'frames.json'), 'utf8')) as Array<{
      file: string;
      tMs: number;
      stepId?: string;
      phase?: string;
    }>;
    expect(frames.map((frame) => [frame.file, frame.tMs])).toEqual([
      ['00001.png', 0],
      ['00002.png', 2_600],
    ]);
    expect(frames.every((frame) => frame.stepId !== undefined && frame.phase !== undefined)).toBe(
      true,
    );

    // A later update keeps the link and updates the same run.
    const updatedProject = {
      ...stored.project,
      name: 'Edited desktop run flow v2',
      steps: [stored.project.steps[0]!, { ...stored.project.steps[1]!, holdMs: 600 }],
    };
    const updated = await app.inject({
      method: 'PUT',
      url: `/api/projects/${summary.id}`,
      headers: auth(),
      payload: { project: updatedProject, runId },
    });
    expect(updated.statusCode).toBe(200);
    expect(updated.json()).toMatchObject({ runId });
    expect(JSON.parse(readFileSync(join(runDir, 'demo.journey.json'), 'utf8'))).toMatchObject({
      name: 'Edited desktop run flow v2',
    });
    const updatedFrames = JSON.parse(readFileSync(join(runDir, 'frames.json'), 'utf8')) as Array<{
      file: string;
      tMs: number;
    }>;
    expect(updatedFrames.map((frame) => [frame.file, frame.tMs])).toEqual([
      ['00001.png', 0],
      ['00002.png', 2_800],
    ]);
    expect(JSON.parse(readFileSync(join(runDir, 'timeline.json'), 'utf8'))).toMatchObject({
      endedAtMs: 3_100,
    });
  });

  it('refuses to read a session through a symlinked run folder outside the runs root', async () => {
    const outside = join(directory, 'outside-session');
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(outside, 'session.json'), JSON.stringify({ not: 'a session' }));
    writeFileSync(join(outside, 'demo.journey.json'), JSON.stringify({ outside: true }));
    symlinkSync(
      outside,
      join(directory, 'runs', 'linked-session'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    const opened = await app.inject({
      method: 'POST',
      url: '/api/sessions/linked-session/open',
      headers: auth(),
    });
    expect(opened.statusCode).toBe(404);
    expect(opened.body).not.toContain('outside');
    const listed = await app.inject({ method: 'GET', url: '/api/sessions', headers: host });
    expect(listed.body).not.toContain('linked-session');
  });

  it('refuses to link a save to a missing or browser run and writes nothing', async () => {
    const opened = await app.inject({
      method: 'POST',
      url: `/api/sessions/${rawRunId}/open`,
      headers: auth(),
      payload: {},
    });
    const { project } = opened.json() as { project: Record<string, unknown> };
    const before = (
      (await app.inject({ method: 'GET', url: '/api/projects', headers: host })).json() as {
        projects: Array<{ id: string }>;
      }
    ).projects.length;

    const missing = await app.inject({
      method: 'POST',
      url: '/api/projects',
      headers: auth(),
      payload: { project, runId: 'missing-run' },
    });
    expect(missing.statusCode).toBe(404);

    const browserDir = join(directory, 'runs', 'browser-run');
    mkdirSync(browserDir, { recursive: true });
    writeFileSync(
      join(browserDir, 'run.json'),
      JSON.stringify({
        schemaVersion: 1,
        id: 'browser-run',
        createdAt: '2026-12-24T00:00:00.000Z',
        status: 'completed',
        project: 'journey.json',
        video: null,
        durationMs: null,
        frames: 0,
        viewport: { width: 1920, height: 1080 },
        source: 'browser',
      }),
    );
    const browser = await app.inject({
      method: 'POST',
      url: '/api/projects',
      headers: auth(),
      payload: { project, runId: 'browser-run' },
    });
    expect(browser.statusCode).toBe(400);
    expect((browser.json() as { error: string }).error).toMatch(/projected desktop runs/);

    const after = (
      (await app.inject({ method: 'GET', url: '/api/projects', headers: host })).json() as {
        projects: Array<{ id: string }>;
      }
    ).projects.length;
    expect(after).toBe(before);
  });

  it.skipIf(!hasFfmpeg)(
    're-exports saved desktop edits from the updated run project',
    async () => {
      const opened = await app.inject({
        method: 'POST',
        url: `/api/sessions/${rawRunId}/open`,
        headers: auth(),
        payload: {},
      });
      const { project, runId } = opened.json() as {
        project: {
          name: string;
          presentation: { width: number; height: number; fps: number };
          steps: Array<Record<string, unknown>>;
        };
        runId: string;
      };
      const edited = {
        ...project,
        name: 'Edited desktop export flow',
        presentation: { ...project.presentation, width: 640, height: 360, fps: 8 },
        steps: [{ ...project.steps[0]!, holdMs: 1_200 }, { ...project.steps[1]! }],
      };
      const saved = await app.inject({
        method: 'POST',
        url: '/api/projects',
        headers: auth(),
        payload: { project: edited, runId },
      });
      expect(saved.statusCode).toBe(201);

      const started = await app.inject({
        method: 'POST',
        url: `/api/runs/${runId}/export`,
        headers: auth(),
        payload: { format: 'mp4' },
      });
      expect(started.statusCode).toBe(202);
      const { jobId } = started.json() as { jobId: string };

      const deadline = Date.now() + 120_000;
      let job: { status: string; result?: { videoPath?: string }; error?: string } = {
        status: 'running',
      };
      for (;;) {
        const response = await app.inject({
          method: 'GET',
          url: `/api/jobs/${jobId}`,
          headers: host,
        });
        job = response.json() as typeof job;
        if (['completed', 'failed', 'cancelled'].includes(job.status)) break;
        if (Date.now() > deadline) throw new Error(`export job did not finish: ${job.status}`);
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      expect(job.status, job.error).toBe('completed');
      const videoPath = job.result?.videoPath;
      expect(videoPath).toBeDefined();
      expect(existsSync(videoPath ?? '')).toBe(true);
      const manifest = JSON.parse(
        readFileSync(join(directory, 'runs', runId, 'run.json'), 'utf8'),
      ) as {
        video: string;
        output?: { width: number; height: number; fps: number; frames: number };
      };
      expect(manifest.video).toMatch(/^export-.*\.mp4$/);
      expect(manifest.output).toMatchObject({ width: 640, height: 360 });
      expect(manifest.output?.fps).toBe(8);
      expect(manifest.output?.frames).toBeGreaterThan(0);
    },
    180_000,
  );
});
