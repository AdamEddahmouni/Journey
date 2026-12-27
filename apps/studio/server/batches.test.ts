import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createStudioServer } from './app.js';
import {
  StudioBatchConflictError,
  StudioBatchManager,
  StudioBatchValidationError,
  type StudioBatchView,
} from './batches.js';

const host = { host: '127.0.0.1:4317' };

describe('StudioBatchManager', () => {
  let directory: string;
  let runsDir: string;
  let manager: StudioBatchManager;

  beforeAll(() => {
    directory = mkdtempSync(join(tmpdir(), 'journey-studio-batches-'));
    runsDir = join(directory, 'runs');
    for (const id of ['run-one', 'run-two']) {
      mkdirSync(join(runsDir, id), { recursive: true });
      writeFileSync(join(runsDir, id, 'run.json'), JSON.stringify({ schemaVersion: 1, id }));
    }
    manager = new StudioBatchManager({ runsDir });
  });

  afterAll(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  const output = {
    name: 'mp4-landscape-balanced',
    format: 'mp4',
    quality: 'balanced',
    width: 1920,
    height: 1080,
  };

  const settle = async (id: string): Promise<StudioBatchView> => {
    let view = manager.get(id);
    await vi.waitFor(() => {
      view = manager.get(id);
      expect(view.status).not.toBe('running');
    });
    return view;
  };

  it('rejects run ids and output specs that could escape the runs folder', () => {
    for (const runId of ['../outside', 'a/b', '/etc', '.hidden']) {
      expect(() => manager.create({ jobs: [{ runId, outputs: [output] }] })).toThrow(
        StudioBatchValidationError,
      );
    }
    expect(() =>
      manager.create({ jobs: [{ runId: 'run-one', outputs: [output] }], defaults: { extra: 1 } }),
    ).toThrow(StudioBatchValidationError);
    expect(() =>
      manager.create({
        jobs: [{ runId: 'run-one', outputs: [{ ...output, unknown: true }] }],
      }),
    ).toThrow(StudioBatchValidationError);
    expect(() =>
      manager.create({
        jobs: [
          {
            runId: 'run-one',
            outputs: [{ name: 'gif', format: 'gif', width: 1080, height: 1920 }],
          },
        ],
      }),
    ).toThrow(StudioBatchValidationError);
    expect(() =>
      manager.create({
        jobs: [
          { runId: 'run-one', outputs: [output] },
          { runId: 'run-one', outputs: [output] },
        ],
      }),
    ).toThrow(StudioBatchValidationError);
  });

  it('records export failures without escaping the batch, then resumes safely', async () => {
    const created = manager.create({
      jobs: [{ runId: 'run-one', outputs: [output] }],
      concurrency: 4,
      memoryBudgetMiB: 1,
    });
    expect(created.status).toBe('running');
    expect(created.spec.outputDir).toMatch(/^\.batch-exports\/batch-/);
    const settled = await settle(created.id);
    expect(settled.status).toBe('failed');
    expect(settled.manifest?.jobs[0]?.outputs[0]?.status).toBe('failed');
    expect(settled.manifest?.jobs[0]?.outputs[0]?.failureKind).toBe('missing-run');
    // The injected budget is respected: effective concurrency stays bounded.
    expect(settled.manifest?.scheduling?.effectiveConcurrency).toBe(1);
    expect(settled.manifest?.scheduling?.memoryLimited).toBe(true);
    expect(() => manager.outputFile(created.id, 'run-one', output.name)).toThrow();

    const resumed = manager.resume(created.id);
    expect(resumed.status).toBe('running');
    expect(() => manager.cancel('batch-missing')).toThrow();
    const again = await settle(created.id);
    expect(again.status).toBe('failed');
    expect(() => manager.cancel(created.id)).toThrow(StudioBatchConflictError);
  });

  it('restricts artifacts to completed manifest outputs inside the batch directory', async () => {
    const created = manager.create({ jobs: [{ runId: 'run-one', outputs: [output] }] });
    const settled = await settle(created.id);
    // A failed output is never served, even if a file exists at that path.
    expect(() => manager.outputFile(created.id, 'run-one', output.name)).toThrow();
    expect(() => manager.outputFile(settled.id, '../escape', output.name)).toThrow();
    expect(() => manager.outputFile(settled.id, 'run-one', '../manifest.json')).toThrow();
  });

  it('lists persisted batches after a restart and marks interrupted runs', async () => {
    const created = manager.create({ jobs: [{ runId: 'run-one', outputs: [output] }] });
    await settle(created.id);
    // Simulate a previous process that died while its manifest said running.
    const batchDir = join(runsDir, '.batch-exports', created.id);
    const manifest = JSON.parse(
      (await import('node:fs')).readFileSync(join(batchDir, 'manifest.json'), 'utf8'),
    ) as { status: string };
    manifest.status = 'running';
    writeFileSync(join(batchDir, 'manifest.json'), JSON.stringify(manifest));
    const reloaded = new StudioBatchManager({ runsDir });
    const view = reloaded.get(created.id);
    expect(view.status).toBe('interrupted');
    expect(reloaded.list().some((entry) => entry.id === created.id)).toBe(true);
  });

  it('guards batch routes with the session token and confines ids', async () => {
    const app = await createStudioServer({
      port: 4317,
      runsDir,
      projectsDir: join(directory, 'projects'),
      uiDir: join(directory, 'missing-ui'),
    });
    try {
      const session = await app.inject({ method: 'GET', url: '/api/session', headers: host });
      const { token } = session.json() as { token: string };
      const headers = { ...host, 'x-journey-token': token };
      const denied = await app.inject({
        method: 'POST',
        url: '/api/batches',
        headers: host,
        payload: { jobs: [{ runId: 'run-one', outputs: [output] }] },
      });
      expect(denied.statusCode).toBe(403);
      const escaped = await app.inject({
        method: 'POST',
        url: '/api/batches',
        headers,
        payload: { jobs: [{ runId: '../outside', outputs: [output] }] },
      });
      expect(escaped.statusCode).toBe(400);
      const listed = await app.inject({ method: 'GET', url: '/api/batches', headers: host });
      expect(listed.statusCode).toBe(200);
      expect(Array.isArray((listed.json() as { batches: unknown[] }).batches)).toBe(true);
      const missing = await app.inject({
        method: 'GET',
        url: '/api/batches/not-a-batch',
        headers: host,
      });
      expect(missing.statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });

  it('ignores batch roots and folders that resolve outside the runs directory', () => {
    const outside = mkdtempSync(join(tmpdir(), 'journey-studio-batch-outside-'));
    try {
      const escapeRuns = join(outside, 'runs');
      const realBatches = join(outside, 'real-batches');
      const fakeBatch = join(realBatches, 'batch-escape');
      mkdirSync(escapeRuns, { recursive: true });
      mkdirSync(fakeBatch, { recursive: true });
      writeFileSync(
        join(fakeBatch, 'spec.json'),
        JSON.stringify({
          schemaVersion: 1,
          outputDir: '.batch-exports/batch-escape',
          jobs: [{ id: 'run-one', runDir: 'run-one', outputs: [output] }],
        }),
      );
      writeFileSync(
        join(fakeBatch, 'manifest.json'),
        JSON.stringify({ status: 'completed', jobs: [], totalOutputs: 0 }),
      );
      symlinkSync(
        realBatches,
        join(escapeRuns, '.batch-exports'),
        process.platform === 'win32' ? 'junction' : 'dir',
      );
      const escaped = new StudioBatchManager({ runsDir: escapeRuns });
      expect(escaped.list()).toEqual([]);
      expect(() => escaped.get('batch-escape')).toThrow();
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });
});
