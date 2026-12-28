import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createStudioServer } from './app.js';

const hasFfmpeg =
  spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0 &&
  spawnSync('ffprobe', ['-version'], { stdio: 'ignore' }).status === 0;
const host = { host: '127.0.0.1:4317' };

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

/** A solid-colour 320x200 PNG, so the test needs no image library. */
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

const probeReport = {
  engine: 'chromium',
  version: '161.0.8219.4',
  userAgent: 'Mozilla/5.0 (test agent)',
  cdpUrl: null,
  probeVersion: 2,
  probedAt: '2026-12-26T10:00:00.000Z',
  source: 'live',
  checks: [
    { name: 'navigation', ok: true, status: 'passed', attempts: 1 },
    { name: 'accessibility-role', ok: true, status: 'passed', attempts: 1 },
    { name: 'interaction', ok: true, status: 'passed', attempts: 1 },
    { name: 'route-containment', ok: true, status: 'passed', attempts: 1 },
    { name: 'screencast', ok: true, status: 'passed', attempts: 1 },
    { name: 'storage-state', ok: true, status: 'passed', attempts: 1 },
  ],
  supported: true,
  outcome: 'supported',
  cacheable: true,
};

const runId = '2026-12-26T10-00-00-000-draft-preview';

function writeRun(
  runsDir: string,
  id: string = runId,
  manifestOverrides: Record<string, unknown> = {},
): void {
  const runDir = join(runsDir, id);
  mkdirSync(join(runDir, 'frames'), { recursive: true });
  const first = png(15, 23, 42);
  const second = png(29, 78, 216);
  writeFileSync(join(runDir, 'frames', '00001.png'), first);
  writeFileSync(join(runDir, 'frames', '00002.png'), second);
  writeFileSync(
    join(runDir, 'frames.json'),
    JSON.stringify([
      { file: '00001.png', tMs: 0, presentedAtMs: 0, width: 320, height: 200 },
      { file: '00002.png', tMs: 100, presentedAtMs: 100, width: 320, height: 200 },
    ]),
  );
  writeFileSync(
    join(runDir, 'timeline.json'),
    JSON.stringify({ viewport: { width: 640, height: 360 }, endedAtMs: 100, events: [] }),
  );
  writeFileSync(
    join(runDir, 'demo.journey.json'),
    JSON.stringify({
      schemaVersion: 1,
      name: 'Draft preview test',
      target: { url: 'http://localhost:3000' },
      presentation: {
        width: 640,
        height: 360,
        fps: 10,
        theme: 'dark',
        motion: 'smooth',
      },
      steps: [{ id: 'step-001', action: 'navigate', url: 'http://localhost:3000' }],
    }),
  );
  writeFileSync(
    join(runDir, 'run.json'),
    JSON.stringify({
      schemaVersion: 1,
      id,
      createdAt: '2026-12-26T10:00:00.000Z',
      status: 'captured',
      project: 'demo.journey.json',
      video: null,
      durationMs: null,
      frames: 2,
      viewport: { width: 640, height: 360 },
      captureDurationMs: 100,
      framesBytes: first.length + second.length,
      browserEngine: 'chromium',
      browserEngineRequested: 'chromium',
      browserEngineReason: 'Chromium is the default engine',
      browserEngineProbe: probeReport,
      ...manifestOverrides,
    }),
  );
}

interface JobResponse {
  status: string;
  error?: string;
  result?: {
    runId?: string;
    videoPath?: string;
    durationMs?: number;
    output?: { width: number; height: number; fps: number; frames: number };
    quality?: string;
    format?: string;
    cacheHit?: boolean;
    preview?: boolean;
    previewOfRunId?: string;
    previewUrl?: string;
    canonicalManifestUnchanged?: boolean;
    compose?: {
      outputFrames: number;
      passes: number;
      framesRendered: number;
      framesReused: number;
      decodeMs: number;
      drawMs: number;
      renderMs: number;
      writeMs: number;
      workers: number;
    };
    warnings?: string[];
  };
}

describe('Studio run diagnostics and draft previews', () => {
  let app: FastifyInstance;
  let directory: string;
  let token: string;

  beforeAll(async () => {
    directory = mkdtempSync(join(tmpdir(), 'journey-studio-diagnostics-'));
    writeRun(join(directory, 'runs'));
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

  const waitForJob = async (jobId: string): Promise<JobResponse> => {
    const deadline = Date.now() + 60_000;
    for (;;) {
      const response = await app.inject({
        method: 'GET',
        url: `/api/jobs/${jobId}`,
        headers: host,
      });
      const job = response.json() as JobResponse;
      if (job.status !== 'running') return job;
      if (Date.now() > deadline) throw new Error(`export job did not finish: ${job.status}`);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  };

  it('lists engine/probe indicators and serves run detail diagnostics', async () => {
    const list = await app.inject({ method: 'GET', url: '/api/runs', headers: host });
    expect(list.statusCode).toBe(200);
    expect(list.json()).toMatchObject({
      runs: [
        {
          id: runId,
          browserEngine: 'chromium',
          browserEngineProbeSupported: true,
          browserEngineProbeOutcome: 'supported',
        },
      ],
    });
    const detail = await app.inject({ method: 'GET', url: `/api/runs/${runId}`, headers: host });
    expect(detail.statusCode).toBe(200);
    const body = detail.json() as {
      captureDurationMs: number;
      browserEngineProbe: { outcome: string; checks: unknown[] };
    };
    expect(body.captureDurationMs).toBe(100);
    expect(body.browserEngineProbe.outcome).toBe('supported');
    expect(body.browserEngineProbe.checks).toHaveLength(6);
    // The probe's user agent is not copied into the Studio diagnostics shape.
    expect(detail.body).not.toContain('Mozilla');
  });

  it('rejects invalid export quality or stage before starting a job', async () => {
    const badQuality = await app.inject({
      method: 'POST',
      url: `/api/runs/${runId}/export`,
      headers: auth(),
      payload: { quality: 'ultra' },
    });
    expect(badQuality.statusCode).toBe(400);
    const badStage = await app.inject({
      method: 'POST',
      url: `/api/runs/${runId}/export`,
      headers: auth(),
      payload: { stage: { width: 10, height: 10 } },
    });
    expect(badStage.statusCode).toBe(400);
    const jobs = await app.inject({ method: 'GET', url: '/api/jobs', headers: host });
    expect((jobs.json() as { jobs: unknown[] }).jobs).toHaveLength(0);
  });

  it.skipIf(!hasFfmpeg)(
    'exports a draft preview from stored frames and reports composition and cache facts',
    async () => {
      const manifestPath = join(directory, 'runs', runId, 'run.json');
      const manifestBefore = readFileSync(manifestPath, 'utf8');
      const started = await app.inject({
        method: 'POST',
        url: `/api/runs/${runId}/export`,
        headers: auth(),
        payload: {
          quality: 'draft',
          format: 'mp4',
          theme: 'dark',
          pace: 'normal',
          preview: true,
        },
      });
      expect(started.statusCode).toBe(202);
      const { jobId } = started.json() as { jobId: string };
      const job = await waitForJob(jobId);
      expect(job.status, job.error).toBe('completed');
      const result = job.result!;
      expect(result.runId).toBe(runId);
      expect(result.quality).toBe('draft');
      expect(result.format).toBe('mp4');
      expect(result.cacheHit).toBe(false);
      expect(result.preview).toBe(true);
      expect(result.previewOfRunId).toBe(runId);
      expect(result.canonicalManifestUnchanged).toBe(true);
      expect(result.videoPath).toBeDefined();
      expect(result.videoPath!).toContain('previews');
      expect(existsSync(result.videoPath!)).toBe(true);
      expect(result.durationMs).toBe(1_300);
      expect(result.output).toEqual({ width: 640, height: 360, fps: 10, frames: 13 });
      expect(result.compose).toBeDefined();
      expect(result.compose!.outputFrames).toBe(13);
      expect(result.compose!.passes).toBe(1);
      expect(result.compose!.workers).toBe(1);
      expect(result.compose!.framesRendered + result.compose!.framesReused).toBe(13);
      expect(result.compose!.framesRendered).toBeGreaterThanOrEqual(1);
      expect(result.compose!.renderMs).toBeGreaterThanOrEqual(0);
      expect(result.compose!.writeMs).toBeGreaterThan(0);
      expect(result.warnings).toContain(
        'Draft quality is for preview only. Export at balanced or high quality for the final video.',
      );
      // Canonical metadata stays untouched and the preview is served by its URL.
      expect(readFileSync(manifestPath, 'utf8')).toBe(manifestBefore);
      const canonical = await app.inject({
        method: 'GET',
        url: `/api/runs/${runId}/video`,
        headers: host,
      });
      expect(canonical.statusCode).toBe(404);
      expect(result.previewUrl).toBeTruthy();
      const served = await app.inject({
        method: 'GET',
        url: result.previewUrl!,
        headers: host,
      });
      expect(served.statusCode).toBe(200);
      expect(served.rawPayload.length).toBeGreaterThan(0);

      // The same request is served from the content-addressed export cache:
      // no frames are composed, a new preview file is written, and the result says so.
      const again = await app.inject({
        method: 'POST',
        url: `/api/runs/${runId}/export`,
        headers: auth(),
        payload: { quality: 'draft', format: 'mp4', theme: 'dark', pace: 'normal' },
      });
      const secondJob = await waitForJob((again.json() as { jobId: string }).jobId);
      expect(secondJob.status, secondJob.error).toBe('completed');
      expect(secondJob.result!.cacheHit).toBe(true);
      expect(secondJob.result!.compose).toBeUndefined();
      expect(secondJob.result!.preview).toBe(true);
      expect(secondJob.result!.videoPath).not.toBe(result.videoPath);
      expect(readFileSync(manifestPath, 'utf8')).toBe(manifestBefore);
      expect(secondJob.result!.output).toEqual({
        width: 640,
        height: 360,
        fps: 10,
        frames: 13,
      });
      expect(existsSync(secondJob.result!.videoPath!)).toBe(true);
    },
    120_000,
  );

  it.skipIf(!hasFfmpeg)(
    'previews a stage-size change from stored frames without re-recording',
    async () => {
      const manifestPath = join(directory, 'runs', runId, 'run.json');
      const manifestBefore = readFileSync(manifestPath, 'utf8');
      const started = await app.inject({
        method: 'POST',
        url: `/api/runs/${runId}/export`,
        headers: auth(),
        payload: {
          quality: 'draft',
          format: 'mp4',
          theme: 'dark',
          pace: 'normal',
          stage: { width: 1_080, height: 1_080 },
        },
      });
      expect(started.statusCode).toBe(202);
      const job = await waitForJob((started.json() as { jobId: string }).jobId);
      expect(job.status, job.error).toBe('completed');
      expect(job.result!.cacheHit).toBe(false);
      expect(job.result!.preview).toBe(true);
      expect(job.result!.output).toMatchObject({ width: 1_080, height: 1_080 });
      expect(job.result!.compose).toBeDefined();
      expect(readFileSync(manifestPath, 'utf8')).toBe(manifestBefore);
    },
    120_000,
  );

  it.skipIf(!hasFfmpeg)(
    'keeps a valid final export and manifest unchanged after preview, failure and cancellation',
    async () => {
      const finalId = '2026-12-26T10-00-00-000-final-export';
      writeRun(join(directory, 'runs'), finalId, {
        status: 'completed',
        video: 'export-final.mp4',
        durationMs: 1_234,
        output: { width: 640, height: 360, fps: 10, frames: 13 },
      });
      const finalDir = join(directory, 'runs', finalId);
      const canonicalVideo = Buffer.from('canonical-final-video-bytes');
      writeFileSync(join(finalDir, 'export-final.mp4'), canonicalVideo);
      const manifestPath = join(finalDir, 'run.json');
      const manifestBefore = readFileSync(manifestPath, 'utf8');

      // Successful preview leaves both the manifest and the final file intact.
      const preview = await app.inject({
        method: 'POST',
        url: `/api/runs/${finalId}/export`,
        headers: auth(),
        payload: { quality: 'draft', format: 'mp4', preview: true },
      });
      const previewJob = await waitForJob((preview.json() as { jobId: string }).jobId);
      expect(previewJob.status, previewJob.error).toBe('completed');
      expect(previewJob.result!.preview).toBe(true);
      expect(previewJob.result!.videoPath).not.toBe(join(finalDir, 'export-final.mp4'));
      expect(readFileSync(manifestPath, 'utf8')).toBe(manifestBefore);
      expect(readFileSync(join(finalDir, 'export-final.mp4'))).toEqual(canonicalVideo);
      const canonical = await app.inject({
        method: 'GET',
        url: `/api/runs/${finalId}/video`,
        headers: host,
      });
      expect(canonical.statusCode).toBe(200);
      expect(canonical.rawPayload).toEqual(canonicalVideo);

      // A failed preview (missing frame) leaves the manifest and final file intact.
      const failedId = '2026-12-26T10-00-00-000-failed-preview';
      writeRun(join(directory, 'runs'), failedId, {
        status: 'completed',
        video: 'export-final.mp4',
      });
      const failedDir = join(directory, 'runs', failedId);
      writeFileSync(join(failedDir, 'export-final.mp4'), canonicalVideo);
      const failedManifestPath = join(failedDir, 'run.json');
      const failedManifestBefore = readFileSync(failedManifestPath, 'utf8');
      rmSync(join(failedDir, 'frames', '00002.png'));
      const failedStart = await app.inject({
        method: 'POST',
        url: `/api/runs/${failedId}/export`,
        headers: auth(),
        payload: { quality: 'draft', format: 'mp4', preview: true },
      });
      const failedJob = await waitForJob((failedStart.json() as { jobId: string }).jobId);
      expect(failedJob.status).toBe('failed');
      expect(readFileSync(failedManifestPath, 'utf8')).toBe(failedManifestBefore);
      expect(readFileSync(join(failedDir, 'export-final.mp4'))).toEqual(canonicalVideo);

      // Cancellation through the job endpoint leaves the manifest intact.
      const cancelId = '2026-12-26T10-00-00-000-cancel-preview';
      writeRun(join(directory, 'runs'), cancelId);
      const cancelDir = join(directory, 'runs', cancelId);
      const cancelManifestBefore = readFileSync(join(cancelDir, 'run.json'), 'utf8');
      writeFileSync(
        join(cancelDir, 'timeline.json'),
        JSON.stringify({ viewport: { width: 640, height: 360 }, endedAtMs: 30_000, events: [] }),
      );
      const cancelStart = await app.inject({
        method: 'POST',
        url: `/api/runs/${cancelId}/export`,
        headers: auth(),
        payload: { quality: 'draft', format: 'mp4', preview: true },
      });
      const cancelJobId = (cancelStart.json() as { jobId: string }).jobId;
      const cancelled = await app.inject({
        method: 'POST',
        url: `/api/jobs/${cancelJobId}/cancel`,
        headers: auth(),
      });
      expect(cancelled.statusCode).toBe(200);
      const cancelJob = await waitForJob(cancelJobId);
      expect(cancelJob.status).toBe('cancelled');
      expect(readFileSync(join(cancelDir, 'run.json'), 'utf8')).toBe(cancelManifestBefore);
      const previewsDir = join(cancelDir, 'previews');
      if (existsSync(previewsDir)) {
        expect(readdirSync(previewsDir)).toEqual([]);
      }
    },
    120_000,
  );

  it.skipIf(!hasFfmpeg)(
    'supersedes older preview requests for the same run and cleans their work',
    async () => {
      const rapidId = '2026-12-26T10-00-00-000-rapid-preview';
      writeRun(join(directory, 'runs'), rapidId);
      const rapidDir = join(directory, 'runs', rapidId);
      const manifestBefore = readFileSync(join(rapidDir, 'run.json'), 'utf8');
      writeFileSync(
        join(rapidDir, 'timeline.json'),
        JSON.stringify({ viewport: { width: 640, height: 360 }, endedAtMs: 30_000, events: [] }),
      );
      const start = async () => {
        const response = await app.inject({
          method: 'POST',
          url: `/api/runs/${rapidId}/export`,
          headers: auth(),
          payload: { quality: 'draft', format: 'mp4', preview: true },
        });
        expect(response.statusCode).toBe(202);
        return (response.json() as { jobId: string }).jobId;
      };
      const firstId = await start();
      const secondId = await start();
      expect(secondId).not.toBe(firstId);
      // The newer preview supersedes the active one instead of running beside it.
      const firstJob = await waitForJob(firstId);
      expect(firstJob.status).toBe('cancelled');
      // The waiting preview can be cancelled by id like any other job.
      const cancelled = await app.inject({
        method: 'POST',
        url: `/api/jobs/${secondId}/cancel`,
        headers: auth(),
      });
      expect(cancelled.statusCode).toBe(200);
      const secondJob = await waitForJob(secondId);
      expect(secondJob.status).toBe('cancelled');
      expect(readFileSync(join(rapidDir, 'run.json'), 'utf8')).toBe(manifestBefore);
      const previewsDir = join(rapidDir, 'previews');
      if (existsSync(previewsDir)) expect(readdirSync(previewsDir)).toEqual([]);
    },
    120_000,
  );

  it('handles a malformed capability-probe timestamp without hiding the run or crashing', async () => {
    const badId = '2026-12-26T10-00-00-000-bad-probe-time';
    writeRun(join(directory, 'runs'), badId, {
      browserEngineProbe: { ...probeReport, probedAt: 'not-a-timestamp' },
    });
    const list = await app.inject({ method: 'GET', url: '/api/runs', headers: host });
    expect(list.statusCode).toBe(200);
    const runs = (list.json() as { runs: Array<{ id: string }> }).runs;
    expect(runs.some((run) => run.id === badId)).toBe(true);
    const detail = await app.inject({ method: 'GET', url: `/api/runs/${badId}`, headers: host });
    expect(detail.statusCode).toBe(200);
    expect((detail.json() as { id: string }).id).toBe(badId);
  });
});
