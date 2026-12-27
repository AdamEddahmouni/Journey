import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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

const project = {
  schemaVersion: 1,
  name: 'Presentation lab test',
  target: { url: 'http://localhost:3000' },
  presentation: {
    width: 640,
    height: 360,
    fps: 10,
    theme: 'dark',
    motion: 'smooth',
  },
  steps: [
    { id: 'step-001', action: 'navigate', url: 'http://localhost:3000' },
    {
      id: 'step-002',
      action: 'click',
      scene: 'Opening',
      target: { strategy: 'text', text: 'Watch overview' },
    },
  ],
};

function writeRun(runsDir: string, id: string, options: { evidence?: boolean } = {}): string {
  const runDir = join(runsDir, id);
  mkdirSync(join(runDir, 'frames'), { recursive: true });
  const frame = png(15, 23, 42);
  writeFileSync(join(runDir, 'frames', '00001.png'), frame);
  writeFileSync(join(runDir, 'demo.journey.json'), JSON.stringify(project));
  if (options.evidence !== false) {
    writeFileSync(
      join(runDir, 'frames.json'),
      JSON.stringify([{ file: '00001.png', tMs: 0, presentedAtMs: 0 }]),
    );
    writeFileSync(
      join(runDir, 'timeline.json'),
      JSON.stringify({
        viewport: { width: 1920, height: 1080 },
        endedAtMs: 4000,
        events: [
          {
            type: 'click',
            tMs: 1000,
            x: 960,
            y: 540,
            box: { x: 900, y: 510, width: 120, height: 60 },
            label: 'Watch overview',
          },
        ],
      }),
    );
  }
  writeFileSync(
    join(runDir, 'run.json'),
    JSON.stringify({
      schemaVersion: 1,
      id,
      createdAt: '2026-12-27T01:00:00.000Z',
      status: 'captured',
      project: 'demo.journey.json',
      video: null,
      durationMs: null,
      frames: 1,
      viewport: { width: 640, height: 360 },
      captureDurationMs: 100,
      framesBytes: frame.length,
      browserEngine: 'chromium',
    }),
  );
  return runDir;
}

interface DiagnosticsBody {
  runId: string;
  variantId: string | null;
  variant: { id: string; exportOptions: { stage: { width: number; height: number } } } | null;
  report: {
    evaluationStatus: 'complete' | 'partial';
    evaluatedChecks: string[];
    notEvaluated: Array<{ check: string; reason: string }>;
    data: { timeline: boolean; frames: boolean };
    diagnostics: Array<{ id: string; severity: string; message: string }>;
  };
  evidenceNotes: string[];
}

interface JobBody {
  status: string;
  error?: string;
  result?: {
    runId?: string;
    videoPath?: string;
    preview?: boolean;
    presentationVariant?: string;
    quality?: string;
    format?: string;
    output?: { width: number; height: number; fps: number; frames: number };
  };
}

const completeId = '2026-12-27T01-00-00-000-lab-complete';
const partialId = '2026-12-27T01-00-00-000-lab-partial';
const malformedId = '2026-12-27T01-00-00-000-lab-malformed';
const noProjectId = '2026-12-27T01-00-00-000-lab-no-project';

describe('Studio presentation lab', () => {
  let app: FastifyInstance;
  let directory: string;
  let token: string;

  beforeAll(async () => {
    directory = mkdtempSync(join(tmpdir(), 'journey-studio-lab-'));
    const runsDir = join(directory, 'runs');
    writeRun(runsDir, completeId);
    writeRun(runsDir, partialId, { evidence: false });
    const malformedDir = writeRun(runsDir, malformedId);
    writeFileSync(join(malformedDir, 'timeline.json'), '{ not json');
    const noProjectDir = writeRun(runsDir, noProjectId);
    rmSync(join(noProjectDir, 'demo.journey.json'));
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

  const auth = () => ({ ...host, 'x-journey-token': token });

  const waitForJob = async (jobId: string): Promise<JobBody> => {
    const deadline = Date.now() + 120_000;
    for (;;) {
      const response = await app.inject({
        method: 'GET',
        url: `/api/jobs/${jobId}`,
        headers: host,
      });
      const job = response.json() as JobBody;
      if (job.status !== 'running') return job;
      if (Date.now() > deadline) throw new Error(`export job did not finish: ${job.status}`);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  };

  it('serves built-in variants resolved against the run presentation', async () => {
    const response = await app.inject({
      method: 'GET',
      url: `/api/presentation-variants?runId=${completeId}`,
      headers: host,
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      variants: Array<{
        id: string;
        label: string;
        exportOptions: { stage: { width: number; height: number }; quality: string };
        limitations: Array<{ control: string; status: string }>;
      }>;
    };
    expect(body.variants.map((entry) => entry.id)).toEqual([
      'clean-technical',
      'cinematic-showcase',
      'release-fast',
      'documentation-tutorial',
      'minimal-capture',
      'portrait-social',
    ]);
    const portrait = body.variants.find((entry) => entry.id === 'portrait-social');
    expect(portrait?.exportOptions.stage).toEqual({ width: 1080, height: 1920 });
    // Unsupported controls are exposed as limitations, not as working features.
    expect(portrait?.limitations.map((entry) => entry.control)).toEqual(
      expect.arrayContaining(['cursor-trail', 'transition', 'framing']),
    );
    const missing = await app.inject({
      method: 'GET',
      url: '/api/presentation-variants?runId=nope',
      headers: host,
    });
    expect(missing.statusCode).toBe(404);
    const hostile = await app.inject({
      method: 'GET',
      url: '/api/presentation-variants?runId=..%2F..%2Fetc',
      headers: host,
    });
    expect(hostile.statusCode).toBe(400);
  });

  it('reports complete diagnostics with timeline and frame evidence', async () => {
    const response = await app.inject({
      method: 'GET',
      url: `/api/runs/${completeId}/diagnostics`,
      headers: host,
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as DiagnosticsBody;
    expect(body.runId).toBe(completeId);
    expect(body.variantId).toBeNull();
    expect(body.report.evaluationStatus).toBe('complete');
    expect(body.report.data.timeline).toBe(true);
    expect(body.report.data.frames).toBe(true);
    expect(body.report.evaluatedChecks).toContain('timeline-events');
    expect(body.report.notEvaluated).toEqual([]);
    expect(body.evidenceNotes).toEqual([]);
  });

  it('resolves a variant for diagnostics and marks missing evidence as partial', async () => {
    const variant = await app.inject({
      method: 'GET',
      url: `/api/runs/${completeId}/diagnostics?variant=portrait-social`,
      headers: host,
    });
    expect(variant.statusCode).toBe(200);
    const variantBody = variant.json() as DiagnosticsBody;
    expect(variantBody.variantId).toBe('portrait-social');
    expect(variantBody.variant?.exportOptions.stage).toEqual({ width: 1080, height: 1920 });
    expect(variantBody.report.evaluationStatus).toBe('complete');

    const partial = await app.inject({
      method: 'GET',
      url: `/api/runs/${partialId}/diagnostics`,
      headers: host,
    });
    expect(partial.statusCode).toBe(200);
    const partialBody = partial.json() as DiagnosticsBody;
    expect(partialBody.report.evaluationStatus).toBe('partial');
    expect(partialBody.report.data.timeline).toBe(false);
    expect(partialBody.report.data.frames).toBe(false);
    expect(partialBody.report.notEvaluated.length).toBeGreaterThan(0);
    expect(partialBody.report.evaluatedChecks).not.toContain('timeline-events');

    const malformed = await app.inject({
      method: 'GET',
      url: `/api/runs/${malformedId}/diagnostics`,
      headers: host,
    });
    expect(malformed.statusCode).toBe(200);
    const malformedBody = malformed.json() as DiagnosticsBody;
    expect(malformedBody.report.evaluationStatus).toBe('partial');
    expect(malformedBody.report.data.timeline).toBe(false);
    expect(malformedBody.evidenceNotes.join(' ')).toMatch(/timeline\.json could not be read/);
  });

  it('rejects bad variants, missing runs and runs without a stored project', async () => {
    const badVariant = await app.inject({
      method: 'GET',
      url: `/api/runs/${completeId}/diagnostics?variant=does-not-exist`,
      headers: host,
    });
    expect(badVariant.statusCode).toBe(400);
    expect((badVariant.json() as { error: string }).error).toMatch(/variant/i);

    const missing = await app.inject({
      method: 'GET',
      url: '/api/runs/missing-run/diagnostics',
      headers: host,
    });
    expect(missing.statusCode).toBe(404);

    const noProject = await app.inject({
      method: 'GET',
      url: `/api/runs/${noProjectId}/diagnostics`,
      headers: host,
    });
    expect(noProject.statusCode).toBe(409);
    expect((noProject.json() as { error: string }).error).toMatch(/no stored project/i);

    const denied = await app.inject({
      method: 'POST',
      url: `/api/runs/${completeId}/export`,
      headers: { ...host },
      payload: { variant: 'clean-technical' },
    });
    expect(denied.statusCode).toBe(403);
  });

  it('rejects an unknown export variant before starting a job', async () => {
    const response = await app.inject({
      method: 'POST',
      url: `/api/runs/${completeId}/export`,
      headers: auth(),
      payload: { variant: 'not-a-variant' },
    });
    expect(response.statusCode).toBe(400);
    expect((response.json() as { error: string }).error).toMatch(/variant/i);
  });

  it.skipIf(!hasFfmpeg)(
    'applies variant defaults on export, keeps draft variants as previews, and lets explicit fields win',
    async () => {
      // release-fast defaults to draft quality: Studio keeps draft exports as previews.
      const previewRun = await app.inject({
        method: 'POST',
        url: `/api/runs/${completeId}/export`,
        headers: auth(),
        payload: { variant: 'release-fast' },
      });
      expect(previewRun.statusCode).toBe(202);
      const previewJob = await waitForJob((previewRun.json() as { jobId: string }).jobId);
      expect(previewJob.status).toBe('completed');
      expect(previewJob.result?.presentationVariant).toBe('release-fast');
      expect(previewJob.result?.quality).toBe('draft');
      expect(previewJob.result?.format).toBe('mp4');
      expect(previewJob.result?.preview).toBe(true);
      expect(previewJob.result?.videoPath).toContain('previews');
      const manifestAfterPreview = JSON.parse(
        readFileSync(join(directory, 'runs', completeId, 'run.json'), 'utf8'),
      ) as { video: string | null };
      expect(manifestAfterPreview.video).toBeNull();

      // Explicit quality and format override the variant defaults; high quality
      // allows a canonical export at the variant stage.
      const canonical = await app.inject({
        method: 'POST',
        url: `/api/runs/${completeId}/export`,
        headers: auth(),
        payload: { variant: 'release-fast', quality: 'high', format: 'webm' },
      });
      expect(canonical.statusCode).toBe(202);
      const canonicalJob = await waitForJob((canonical.json() as { jobId: string }).jobId);
      expect(canonicalJob.status).toBe('completed');
      expect(canonicalJob.result?.presentationVariant).toBe('release-fast');
      expect(canonicalJob.result?.quality).toBe('high');
      expect(canonicalJob.result?.format).toBe('webm');
      expect(canonicalJob.result?.preview).toBeUndefined();
      expect(canonicalJob.result?.output).toMatchObject({ width: 1920, height: 1080 });
      expect(existsSync(canonicalJob.result?.videoPath ?? '')).toBe(true);
      const manifestAfterExport = JSON.parse(
        readFileSync(join(directory, 'runs', completeId, 'run.json'), 'utf8'),
      ) as { video: string | null; output: { width: number; height: number } };
      expect(manifestAfterExport.video).toBeTruthy();
      expect(manifestAfterExport.output).toMatchObject({ width: 1920, height: 1080 });

      // A preview of the portrait variant uses the resolved 1080x1920 stage.
      const portrait = await app.inject({
        method: 'POST',
        url: `/api/runs/${completeId}/export`,
        headers: auth(),
        payload: { variant: 'portrait-social', preview: true },
      });
      expect(portrait.statusCode).toBe(202);
      const portraitJob = await waitForJob((portrait.json() as { jobId: string }).jobId);
      expect(portraitJob.status).toBe('completed');
      expect(portraitJob.result?.preview).toBe(true);
      expect(portraitJob.result?.presentationVariant).toBe('portrait-social');
      expect(portraitJob.result?.output).toMatchObject({ width: 1080, height: 1920 });
    },
    180_000,
  );
});
