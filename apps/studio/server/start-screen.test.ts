import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { HealthCapabilities, SignalDemoResponse } from '../shared/types.js';
import { createStudioServer, healthCapabilitiesFromProbe, probeHealthCapabilities } from './app.js';

const host = { host: '127.0.0.1:4317' };

const capabilities: HealthCapabilities = {
  recording: {
    ready: false,
    detail: 'Chromium is missing for this test.',
    hint: 'Install Chromium before recording.',
  },
  export: {
    ready: false,
    detail: 'FFmpeg is missing for this test.',
    hint: 'Install FFmpeg before export.',
  },
};

function writeRun(
  runsDir: string,
  id: string,
  status: 'completed' | 'captured' | 'failed',
  failureStage?: 'export',
): void {
  const runDir = join(runsDir, id);
  mkdirSync(runDir, { recursive: true });
  writeFileSync(
    join(runDir, 'run.json'),
    JSON.stringify({
      schemaVersion: 1,
      id,
      createdAt: '2026-01-01T00:00:00.000Z',
      status,
      project: 'demo.journey.json',
      video: null,
      durationMs: null,
      frames: 1,
      viewport: { width: 1280, height: 720 },
      ...(failureStage ? { failureStage } : {}),
    }),
  );
}

describe('Studio start screen API', () => {
  let app: FastifyInstance;
  let directory: string;

  beforeAll(async () => {
    directory = mkdtempSync(join(tmpdir(), 'journey-studio-start-'));
    const runsDir = join(directory, 'runs');
    writeRun(runsDir, 'complete', 'completed');
    writeRun(runsDir, 'captured-run', 'captured');
    writeRun(runsDir, 'failed-export', 'failed', 'export');
    app = await createStudioServer({
      port: 4317,
      runsDir,
      projectsDir: join(directory, 'projects'),
      uiDir: join(directory, 'missing-ui'),
      healthCapabilities: capabilities,
    });
  });

  afterAll(async () => {
    await app.close();
    rmSync(directory, { recursive: true, force: true });
  });

  it('reports local capability checks from health', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/health', headers: host });
    expect(response.statusCode).toBe(200);
    expect((response.json() as { capabilities: HealthCapabilities }).capabilities).toEqual(
      capabilities,
    );
  });

  it('serves the bundled Signal sample on loopback', async () => {
    const response = await app.inject({ method: 'GET', url: '/signal/', headers: host });
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('text/html');
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body).toContain('<title>Signal · Journey sample</title>');
    expect(response.body).toContain('Time range');
  });

  it('redirects the Signal path without a trailing slash', async () => {
    const response = await app.inject({ method: 'GET', url: '/signal', headers: host });
    expect(response.statusCode).toBe(302);
    expect(response.headers.location).toBe('/signal/');
  });

  it('loads the Signal project with URLs pointed at the Studio server', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/demo/signal', headers: host });
    expect(response.statusCode).toBe(200);
    const { project } = response.json() as SignalDemoResponse;
    expect(project.name).toBe('Signal audience');
    expect(project.target.url).toBe('http://127.0.0.1:4317/signal/');
    expect(project.steps).toHaveLength(8);
    for (const step of project.steps) {
      if (step.action === 'navigate') {
        expect(step.url).toBe('http://127.0.0.1:4317/signal/');
      }
    }
    expect(
      project.steps.some(
        (step) =>
          step.action === 'click' &&
          step.target.strategy === 'role' &&
          step.target.name === '30 days',
      ),
    ).toBe(true);
  });

  it('packages the Signal fixture with Studio and keeps it in sync with the site sample', () => {
    const studioFixture = fileURLToPath(new URL('../assets/signal/', import.meta.url));
    const siteFixture = fileURLToPath(new URL('../../../site/signal/', import.meta.url));
    for (const name of ['index.html', 'demo.journey.json']) {
      expect(readFileSync(join(studioFixture, name), 'utf8')).toBe(
        readFileSync(join(siteFixture, name), 'utf8'),
      );
    }
    const packageJson = JSON.parse(
      readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8'),
    ) as { files?: string[] };
    expect(packageJson.files).toContain('assets');
  });

  it('marks captured and export-stopped runs as recoverable', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/runs', headers: host });
    expect(response.statusCode).toBe(200);
    const runs = (response.json() as { runs: Array<{ id: string; recoverable: boolean }> }).runs;
    const byId = new Map(runs.map((run) => [run.id, run.recoverable]));
    expect(byId.get('complete')).toBe(false);
    expect(byId.get('captured-run')).toBe(true);
    expect(byId.get('failed-export')).toBe(true);
  });
});

describe('Studio health capability probing', () => {
  it('detects ffmpeg and ffprobe missing from a real PATH lookup', () => {
    const emptyPath = mkdtempSync(join(tmpdir(), 'journey-empty-path-'));
    try {
      const capabilities = probeHealthCapabilities({ PATH: emptyPath });
      expect(capabilities.export.ready).toBe(false);
      expect(capabilities.export.detail).toBe('Missing on PATH: ffmpeg and ffprobe.');
      expect(capabilities.export.hint).toContain('journey doctor');
    } finally {
      rmSync(emptyPath, { recursive: true, force: true });
    }
  });

  it('names only the missing tool and keeps recording independent of export', () => {
    const capabilities = healthCapabilitiesFromProbe({
      chromium: { ok: true, hint: 'No action needed.' },
      ffmpeg: true,
      ffprobe: false,
    });
    expect(capabilities.recording).toEqual({
      ready: true,
      detail: 'Playwright Chromium is installed.',
      hint: 'No action needed.',
    });
    expect(capabilities.export).toEqual({
      ready: false,
      detail: 'Missing on PATH: ffprobe.',
      hint: expect.stringContaining('journey doctor'),
    });
  });

  it('reports export ready only when both tools answer and keeps recording status separate', () => {
    const capabilities = healthCapabilitiesFromProbe({
      chromium: { ok: false, hint: 'Install Chromium.' },
      ffmpeg: true,
      ffprobe: true,
    });
    expect(capabilities.recording).toEqual({
      ready: false,
      detail: 'Playwright Chromium is missing or incomplete.',
      hint: 'Install Chromium.',
    });
    expect(capabilities.export).toEqual({
      ready: true,
      detail: 'FFmpeg and ffprobe are available.',
      hint: expect.stringContaining('ffmpeg.org'),
    });
  });
});
