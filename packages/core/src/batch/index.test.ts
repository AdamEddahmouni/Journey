import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadBatchConfig, MAX_BATCH_CONCURRENCY, runBatch, type BatchItem } from './index.js';

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'journey-batch-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function item(id: string): BatchItem {
  return { id, projectPath: `/tmp/${id}.journey.json`, outputDir: '/tmp/runs' };
}

describe('batch config', () => {
  it('resolves drift baseline and source run paths against the config directory', () => {
    const root = tempDir();
    const configPath = join(root, 'batch.json');
    writeFileSync(
      configPath,
      JSON.stringify({
        schemaVersion: 1,
        projects: [
          {
            id: 'demo',
            project: 'projects/demo.journey.json',
            baseline: 'baselines/demo',
            sourceRun: 'runs/2026-12-30-demo',
          },
        ],
      }),
    );
    const loaded = loadBatchConfig(configPath);
    expect(loaded.items[0]).toMatchObject({
      id: 'demo',
      baselineDir: join(root, 'baselines/demo'),
      sourceRunDir: join(root, 'runs/2026-12-30-demo'),
    });
  });

  it('resolves relative project and runs paths against the config directory', () => {
    const root = tempDir();
    const nested = join(root, 'configs');
    mkdirSync(nested, { recursive: true });
    const configPath = join(nested, 'batch.json');
    writeFileSync(
      configPath,
      JSON.stringify({
        schemaVersion: 1,
        concurrency: 2,
        out: 'runs',
        watchPaths: ['../app/index.html', 'styles'],
        projects: [
          { project: '../projects/onboarding.journey.json' },
          { id: 'checkout', project: '/abs/checkout.journey.json', out: '/abs/out' },
        ],
      }),
    );
    const loaded = loadBatchConfig(configPath);
    expect(loaded.concurrency).toBe(2);
    expect(loaded.items).toEqual([
      {
        id: 'project-1',
        projectPath: join(root, 'projects/onboarding.journey.json'),
        outputDir: join(nested, 'runs'),
      },
      {
        id: 'checkout',
        projectPath: '/abs/checkout.journey.json',
        outputDir: '/abs/out',
      },
    ]);
    expect(loaded.watchPaths).toEqual([join(root, 'app/index.html'), join(nested, 'styles')]);
  });

  it('defaults concurrency to 1 and the runs directory to artifacts/runs', () => {
    const root = tempDir();
    const configPath = join(root, 'batch.json');
    writeFileSync(
      configPath,
      JSON.stringify({ schemaVersion: 1, projects: [{ project: 'demo.journey.json' }] }),
    );
    const loaded = loadBatchConfig(configPath);
    expect(loaded.concurrency).toBe(1);
    expect(loaded.items[0]).toEqual({
      id: 'project-1',
      projectPath: join(root, 'demo.journey.json'),
      outputDir: join(root, 'artifacts/runs'),
    });
    expect(loaded.watchPaths).toEqual([]);
  });

  it('reports invalid JSON, schema errors and duplicate ids', () => {
    const root = tempDir();
    const invalidJson = join(root, 'invalid.json');
    writeFileSync(invalidJson, '{');
    expect(() => loadBatchConfig(invalidJson)).toThrow(/not valid JSON/);

    const duplicate = join(root, 'duplicate.json');
    writeFileSync(
      duplicate,
      JSON.stringify({
        schemaVersion: 1,
        projects: [
          { id: 'same', project: 'a.json' },
          { id: 'same', project: 'b.json' },
        ],
      }),
    );
    expect(() => loadBatchConfig(duplicate)).toThrow(/Duplicate batch item id "same"/);

    const defaultCollision = join(root, 'default-collision.json');
    writeFileSync(
      defaultCollision,
      JSON.stringify({
        schemaVersion: 1,
        projects: [{ id: 'project-2', project: 'a.json' }, { project: 'b.json' }],
      }),
    );
    expect(() => loadBatchConfig(defaultCollision)).toThrow(
      /projects\.1\.id: Duplicate batch item id "project-2"/,
    );

    const badConcurrency = join(root, 'bad-concurrency.json');
    writeFileSync(
      badConcurrency,
      JSON.stringify({
        schemaVersion: 1,
        concurrency: MAX_BATCH_CONCURRENCY + 1,
        projects: [{ project: 'a.json' }],
      }),
    );
    expect(() => loadBatchConfig(badConcurrency)).toThrow(/invalid/);
  });
});

describe('runBatch', () => {
  it('bounds concurrency, preserves input order and emits lifecycle events', async () => {
    const items = Array.from({ length: 6 }, (_, index) => item(`p${index}`));
    let active = 0;
    let maxActive = 0;
    const events: string[] = [];
    const report = await runBatch(
      items,
      async (entry) => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        await new Promise((resolve) => setTimeout(resolve, 15));
        active -= 1;
        return `done:${entry.id}`;
      },
      {
        concurrency: 2,
        onEvent: (event) => {
          if (event.type !== 'done') events.push(`${event.type}:${event.id ?? event.index}`);
        },
      },
    );
    expect(maxActive).toBe(2);
    expect(report.concurrency).toBe(2);
    expect(report).toMatchObject({ total: 6, completed: 6, failed: 0, skipped: 0 });
    expect(report.items.map((entry) => entry.index)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(report.items.map((entry) => entry.value)).toEqual(
      items.map((entry) => `done:${entry.id}`),
    );
    expect(events.filter((line) => line.startsWith('start:'))).toHaveLength(6);
    expect(events.filter((line) => line.startsWith('complete:'))).toHaveLength(6);
  });

  it('continues after a failure and records the error message', async () => {
    const failures: string[] = [];
    const report = await runBatch(
      [item('a'), item('b'), item('c')],
      async (entry) => {
        if (entry.id === 'b') throw new Error('browser crashed');
        return entry.id;
      },
      {
        concurrency: 1,
        onEvent: (event) => {
          if (event.type === 'fail') failures.push(`${event.id}:${event.error}`);
        },
      },
    );
    expect(report.items.map((entry) => entry.status)).toEqual(['completed', 'failed', 'completed']);
    expect(report.items[1]?.error).toBe('browser crashed');
    expect(report).toMatchObject({ completed: 2, failed: 1, skipped: 0 });
    expect(failures).toEqual(['b:browser crashed']);
  });

  it('skips unstarted items and marks an abort-rejected worker as skipped', async () => {
    const controller = new AbortController();
    let calls = 0;
    let releaseFirst: (() => void) | undefined;
    let secondStarted: (() => void) | undefined;
    const secondStartedPromise = new Promise<void>((resolve) => {
      secondStarted = resolve;
    });
    const run = runBatch(
      [item('a'), item('b'), item('c')],
      async (entry, context) => {
        calls += 1;
        if (entry.id === 'a') {
          await new Promise<void>((resolve) => {
            releaseFirst = resolve;
          });
          return 'A';
        }
        secondStarted?.();
        return await new Promise<string>((_, reject) => {
          if (context.signal.aborted) {
            reject(new Error('worker aborted'));
            return;
          }
          context.signal.addEventListener('abort', () => reject(new Error('worker aborted')), {
            once: true,
          });
        });
      },
      { concurrency: 1, signal: controller.signal },
    );
    await vi.waitFor(() => expect(calls).toBe(1));
    releaseFirst?.();
    await secondStartedPromise;
    controller.abort();
    const report = await run;
    expect(calls).toBe(2);
    expect(report.items.map((entry) => entry.status)).toEqual(['completed', 'skipped', 'skipped']);
    expect(report.items[0]?.value).toBe('A');
    expect(report.items[1]?.error).toBe('worker aborted');
    expect(report.items[2]?.error).toBe('Cancelled before start.');
    expect(report).toMatchObject({ completed: 1, failed: 0, skipped: 2 });
  });

  it('skips every item when already aborted without calling the worker', async () => {
    const controller = new AbortController();
    controller.abort();
    let calls = 0;
    const report = await runBatch(
      [item('a'), item('b')],
      async () => {
        calls += 1;
        return 'never';
      },
      { concurrency: 2, signal: controller.signal },
    );
    expect(calls).toBe(0);
    expect(report.items.map((entry) => entry.status)).toEqual(['skipped', 'skipped']);
    expect(report.skipped).toBe(2);
  });

  it('redacts secrets in failed item errors and failure events', async () => {
    const events: string[] = [];
    const report = await runBatch(
      [item('a')],
      async () => {
        throw new Error(
          'navigation failed at https://alice:CANARY_BATCH_PASSWORD@example.test/?access_token=CANARY_BATCH_TOKEN with Bearer CANARY_BATCH_BEARER',
        );
      },
      {
        concurrency: 1,
        onEvent: (event) => {
          if (event.type === 'fail') events.push(event.error);
        },
      },
    );
    const failed = report.items[0];
    expect(failed?.status).toBe('failed');
    expect(failed?.error).toContain('https://example.test/?access_token=redacted');
    expect(failed?.error).not.toContain('CANARY_BATCH');
    expect(events[0]).toContain('[redacted]');
    expect(events[0]).not.toContain('CANARY_BATCH');
  });

  it('rejects invalid concurrency values', async () => {
    for (const concurrency of [0, -1, 1.5, MAX_BATCH_CONCURRENCY + 1]) {
      await expect(runBatch([item('a')], async () => 'x', { concurrency })).rejects.toThrow(
        /Batch concurrency must be an integer/,
      );
    }
  });
});
