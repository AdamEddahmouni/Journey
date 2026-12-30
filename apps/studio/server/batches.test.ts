import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { createStudioServer } from './app.js';
import {
  StudioBatchConflictError,
  StudioBatchManager,
  StudioBatchNotFoundError,
  StudioBatchValidationError,
  type BatchExporter,
} from './batches.js';

const host = { host: '127.0.0.1:4317' };

const fakeExporter: BatchExporter = async (runDir, options) => {
  const outputPath = options.outputPath!;
  mkdirSync(dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, `video:${basename(runDir)}:${basename(outputPath)}`);
  return outputPath;
};

function makeRun(runsDir: string, id: string): string {
  const runDir = join(runsDir, id);
  mkdirSync(runDir, { recursive: true });
  writeFileSync(join(runDir, 'run.json'), JSON.stringify({ schemaVersion: 1, id }));
  return runDir;
}

async function waitForSettled(manager: StudioBatchManager, id: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (manager.get(id).status !== 'running') return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Batch ${id} did not settle.`);
}

interface SeedOptions {
  id: string;
  runId: string;
  outputName: string;
  format: 'mp4' | 'webm' | 'gif';
  content: string;
}

/** Write a completed batch folder directly, as a previous process would. */
function seedBatch(runsDir: string, options: SeedOptions): string {
  const { id, runId, outputName, format, content } = options;
  const batchDir = join(runsDir, '.batch-exports', id);
  const relativePath = `outputs/${runId}/${outputName}.${format}`;
  mkdirSync(join(batchDir, 'outputs', runId), { recursive: true });
  writeFileSync(join(batchDir, ...relativePath.split('/')), content);
  writeFileSync(
    join(batchDir, 'spec.json'),
    JSON.stringify({
      schemaVersion: 1,
      id,
      createdAt: '2026-01-01T00:00:00.000Z',
      concurrency: 1,
      jobs: [{ runId, outputs: [{ name: outputName, format }] }],
    }),
  );
  writeFileSync(
    join(batchDir, 'manifest.json'),
    JSON.stringify({
      schemaVersion: 1,
      id,
      createdAt: '2026-01-01T00:00:00.000Z',
      finishedAt: '2026-01-01T00:00:01.000Z',
      status: 'completed',
      concurrency: 1,
      jobs: [
        {
          runId,
          outputs: [
            {
              name: outputName,
              format,
              status: 'completed',
              outputPath: relativePath,
              bytes: content.length,
            },
          ],
        },
      ],
    }),
  );
  return batchDir;
}

function tamperManifest(
  batchDir: string,
  change: (manifest: {
    jobs: Array<{ runId: string; outputs: Array<Record<string, unknown>> }>;
  }) => void,
): void {
  const path = join(batchDir, 'manifest.json');
  const manifest = JSON.parse(readFileSync(path, 'utf8')) as {
    jobs: Array<{ runId: string; outputs: Array<Record<string, unknown>> }>;
  };
  change(manifest);
  writeFileSync(path, JSON.stringify(manifest));
}

describe('Studio batch exporter', () => {
  const cleanups: string[] = [];
  let canLink = true;

  const tempDir = (): string => {
    const directory = mkdtempSync(join(tmpdir(), 'journey-batches-'));
    cleanups.push(directory);
    return directory;
  };

  afterEach(() => {
    while (cleanups.length > 0) {
      rmSync(cleanups.pop()!, { recursive: true, force: true });
    }
  });

  it('exports outputs into the batch folder and serves them through the manifest', async () => {
    const directory = tempDir();
    const runsDir = join(directory, 'runs');
    makeRun(runsDir, 'run-a');
    const manager = new StudioBatchManager({ runsDir, exporter: fakeExporter });
    const batch = manager.create({
      jobs: [
        {
          runId: 'run-a',
          outputs: [{ name: 'clip', format: 'webm', theme: 'light', pace: 'fast', fps: 24 }, {}],
        },
      ],
    });
    expect(batch.id).toMatch(/^batch-[a-z0-9-]+$/);
    await waitForSettled(manager, batch.id);
    const settled = manager.get(batch.id);
    expect(settled.status).toBe('completed');
    expect(settled.jobs[0]!.outputs.map((output) => output.outputPath)).toEqual([
      'outputs/run-a/clip.webm',
      'outputs/run-a/output-2.mp4',
    ]);
    expect(settled.jobs[0]!.outputs[0]!.url).toBe(`/api/batches/${batch.id}/outputs/run-a/clip`);
    const file = manager.outputFile(batch.id, 'run-a', 'clip');
    expect(file).toBe(join(runsDir, '.batch-exports', batch.id, 'outputs', 'run-a', 'clip.webm'));
    expect(readFileSync(file, 'utf8')).toBe('video:run-a:clip.webm');
    const manifest = JSON.parse(
      readFileSync(join(runsDir, '.batch-exports', batch.id, 'manifest.json'), 'utf8'),
    ) as { status: string };
    expect(manifest.status).toBe('completed');
  });

  it('rejects invalid batch requests and run ids that escape the runs folder', async () => {
    const directory = tempDir();
    const runsDir = join(directory, 'runs');
    makeRun(runsDir, 'run-a');
    const outside = join(directory, 'outside-run');
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(outside, 'run.json'), '{}');
    const manager = new StudioBatchManager({ runsDir, exporter: fakeExporter });

    const invalid: unknown[] = [
      undefined,
      {},
      { jobs: [] },
      { jobs: [{ runId: 'run-a' }], unexpected: true },
      { jobs: [{ runId: '../outside-run' }] },
      { jobs: [{ runId: 'run-a/../run-a' }] },
      { jobs: [{ runId: '/etc' }] },
      { jobs: [{ runId: '..' }] },
      { jobs: [{ runId: 'missing-run' }] },
      { jobs: [{ runId: 'run-a' }, { runId: 'run-a' }] },
      { jobs: [{ runId: 'run-a', outputs: [] }] },
      {
        jobs: [
          { runId: 'run-a', outputs: Array.from({ length: 9 }, (_, i) => ({ name: `out-${i}` })) },
        ],
      },
      { jobs: [{ runId: 'run-a', outputs: [{ name: '../escape' }] }] },
      { jobs: [{ runId: 'run-a', outputs: [{ name: 'Upper' }] }] },
      { jobs: [{ runId: 'run-a', outputs: [{ name: 'same' }, { name: 'same' }] }] },
      { jobs: [{ runId: 'run-a', outputs: [{ format: 'avi' }] }] },
      { jobs: [{ runId: 'run-a', outputs: [{ fps: 0 }] }] },
      { jobs: [{ runId: 'run-a' }], concurrency: 0 },
      { jobs: [{ runId: 'run-a' }], concurrency: 17 },
      { jobs: Array.from({ length: 17 }, () => ({ runId: 'run-a' })) },
    ];
    for (const request of invalid) {
      expect(() => manager.create(request), JSON.stringify(request)).toThrow(
        StudioBatchValidationError,
      );
    }
    expect(manager.list()).toEqual([]);
  });

  it('rejects a symlinked or junctioned run folder that leaves the runs root', () => {
    const directory = tempDir();
    const runsDir = join(directory, 'runs');
    mkdirSync(runsDir, { recursive: true });
    makeRun(runsDir, 'real-run');
    const outside = join(directory, 'outside-run');
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(outside, 'run.json'), '{}');
    try {
      symlinkSync(
        outside,
        join(runsDir, 'linked-run'),
        process.platform === 'win32' ? 'junction' : 'dir',
      );
    } catch {
      canLink = false;
      return;
    }
    const manager = new StudioBatchManager({ runsDir, exporter: fakeExporter });
    expect(() => manager.create({ jobs: [{ runId: 'linked-run' }] })).toThrow(
      StudioBatchValidationError,
    );
  });

  it('serves valid outputs after a reload and marks a running batch as interrupted', async () => {
    const directory = tempDir();
    const runsDir = join(directory, 'runs');
    makeRun(runsDir, 'run-a');
    const first = new StudioBatchManager({ runsDir, exporter: fakeExporter });
    const batch = first.create({ jobs: [{ runId: 'run-a' }] });
    await waitForSettled(first, batch.id);
    const batchDir = join(runsDir, '.batch-exports', batch.id);
    // A batch that was running when the process stopped: output is complete,
    // but the batch itself has no finished time.
    const manifestPath = join(batchDir, 'manifest.json');
    const raw = JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<string, unknown>;
    raw.status = 'running';
    delete raw.finishedAt;
    writeFileSync(manifestPath, JSON.stringify(raw));

    const reloaded = new StudioBatchManager({ runsDir, exporter: fakeExporter });
    expect(reloaded.get(batch.id).status).toBe('interrupted');
    expect(reloaded.outputFile(batch.id, 'run-a', 'output-1')).toBe(
      join(batchDir, 'outputs', 'run-a', 'output-1.mp4'),
    );
    expect(reloaded.list()).toHaveLength(1);
  });

  it('ignores batch folders with corrupted or mismatched metadata', async () => {
    const directory = tempDir();
    const runsDir = join(directory, 'runs');
    makeRun(runsDir, 'run-a');
    const manager = new StudioBatchManager({ runsDir, exporter: fakeExporter });
    const batch = manager.create({ jobs: [{ runId: 'run-a' }] });
    await waitForSettled(manager, batch.id);
    const batchDir = join(runsDir, '.batch-exports', batch.id);
    writeFileSync(join(batchDir, 'manifest.json'), '{"schemaVersion":1,"id":"other"}');
    // A manifest whose outputs do not match spec.json is not loaded either.
    const mismatchDir = seedBatch(runsDir, {
      id: 'batch-mismatch-0002',
      runId: 'run-a',
      outputName: 'output-1',
      format: 'mp4',
      content: 'mismatch-video',
    });
    tamperManifest(mismatchDir, (manifest) => {
      manifest.jobs[0]!.outputs[0]!.name = 'renamed';
      manifest.jobs[0]!.outputs[0]!.outputPath = 'outputs/run-a/renamed.mp4';
    });
    // A symlinked batch folder is skipped, and a folder with a traversal name is not loaded.
    const outsideBatch = join(directory, 'outside-batch');
    mkdirSync(join(outsideBatch, 'outputs', 'run-a'), { recursive: true });
    writeFileSync(join(outsideBatch, 'outputs', 'run-a', 'output-1.mp4'), 'outside');
    mkdirSync(join(runsDir, '.batch-exports', 'batch-evil-0001'), { recursive: true });
    try {
      symlinkSync(
        outsideBatch,
        join(runsDir, '.batch-exports', 'batch-linked-0001'),
        process.platform === 'win32' ? 'junction' : 'dir',
      );
    } catch {
      canLink = false;
    }
    const reloaded = new StudioBatchManager({ runsDir, exporter: fakeExporter });
    expect(reloaded.list()).toEqual([]);
    expect(() => reloaded.get(batch.id)).toThrow(StudioBatchNotFoundError);
    expect(() => reloaded.get('batch-mismatch-0002')).toThrow(StudioBatchNotFoundError);
    expect(() => reloaded.outputFile('batch-mismatch-0002', 'run-a', 'renamed')).toThrow(
      StudioBatchNotFoundError,
    );
  });

  it('rejects a batch root symlink or junction that leaves the runs folder', async () => {
    const directory = tempDir();
    const runsDir = join(directory, 'runs');
    makeRun(runsDir, 'run-a');
    const outsideRoot = join(directory, 'outside-batch-root');
    mkdirSync(outsideRoot, { recursive: true });
    try {
      symlinkSync(
        outsideRoot,
        join(runsDir, '.batch-exports'),
        process.platform === 'win32' ? 'junction' : 'dir',
      );
    } catch {
      canLink = false;
      return;
    }
    const manager = new StudioBatchManager({ runsDir, exporter: fakeExporter });
    expect(() => manager.create({ jobs: [{ runId: 'run-a' }] })).toThrow(
      StudioBatchValidationError,
    );
    expect(manager.list()).toEqual([]);
    expect(() => manager.outputFile('batch-anything-0001', 'run-a', 'output-1')).toThrow(
      StudioBatchNotFoundError,
    );
  });

  it.each([
    ['traversal to the batch root', '../outside.mp4'],
    ['nested traversal', 'outputs/../../outside.mp4'],
    ['traversal to another batch', '../batch-other-0001/outputs/run-a/output-1.mp4'],
    ['mixed separators', 'outputs\\run-a\\output-1.mp4'],
    ['double separators', 'outputs//run-a/output-1.mp4'],
    ['drive letter with backslashes', 'C:\\temp\\outside.mp4'],
    ['drive letter with slashes', 'C:/temp/outside.mp4'],
    ['UNC with backslashes', '\\\\server\\share\\outside.mp4'],
    ['UNC with slashes', '//server/share/outside.mp4'],
    ['NUL byte', 'outputs/run-a/output-1.mp4\0'],
    ['another run folder', 'outputs/run-b/output-1.mp4'],
    ['another extension', 'outputs/run-a/output-1.webm'],
    ['another output name', 'outputs/run-a/output-2.mp4'],
    ['dot segment', 'outputs/./run-a/output-1.mp4'],
    ['missing file', 'outputs/run-a/missing.mp4'],
    ['empty path', ''],
  ])('rejects a manifest-controlled output path: %s', async (_label, outputPath) => {
    const directory = tempDir();
    const runsDir = join(directory, 'runs');
    makeRun(runsDir, 'run-a');
    const manager = new StudioBatchManager({ runsDir, exporter: fakeExporter });
    const batch = manager.create({ jobs: [{ runId: 'run-a' }] });
    await waitForSettled(manager, batch.id);
    const batchDir = join(runsDir, '.batch-exports', batch.id);
    // Files that exist, so only the path checks can reject them.
    writeFileSync(join(runsDir, '.batch-exports', 'outside.mp4'), 'outside');
    mkdirSync(join(runsDir, '.batch-exports', 'batch-other-0001', 'outputs', 'run-a'), {
      recursive: true,
    });
    writeFileSync(
      join(runsDir, '.batch-exports', 'batch-other-0001', 'outputs', 'run-a', 'output-1.mp4'),
      'other',
    );
    mkdirSync(join(batchDir, 'outputs', 'run-b'), { recursive: true });
    writeFileSync(join(batchDir, 'outputs', 'run-a', 'output-2.mp4'), 'other-output');
    tamperManifest(batchDir, (manifest) => {
      manifest.jobs[0]!.outputs[0]!.outputPath = outputPath;
    });
    const reloaded = new StudioBatchManager({ runsDir, exporter: fakeExporter });
    expect(() => reloaded.outputFile(batch.id, 'run-a', 'output-1')).toThrow(
      StudioBatchNotFoundError,
    );
  });

  it('rejects an absolute path to an existing file inside the runs folder', async () => {
    const directory = tempDir();
    const runsDir = join(directory, 'runs');
    makeRun(runsDir, 'run-a');
    const manager = new StudioBatchManager({ runsDir, exporter: fakeExporter });
    const batch = manager.create({ jobs: [{ runId: 'run-a' }] });
    await waitForSettled(manager, batch.id);
    const batchDir = join(runsDir, '.batch-exports', batch.id);
    const absolute = join(batchDir, 'outputs', 'run-a', 'output-1.mp4');
    expect(existsSync(absolute)).toBe(true);
    tamperManifest(batchDir, (manifest) => {
      manifest.jobs[0]!.outputs[0]!.outputPath = absolute;
    });
    const reloaded = new StudioBatchManager({ runsDir, exporter: fakeExporter });
    expect(() => reloaded.outputFile(batch.id, 'run-a', 'output-1')).toThrow(
      StudioBatchNotFoundError,
    );
  });

  it('rejects invalid ids, unfinished outputs, directories and missing files', async () => {
    const directory = tempDir();
    const runsDir = join(directory, 'runs');
    makeRun(runsDir, 'run-a');
    const manager = new StudioBatchManager({ runsDir, exporter: fakeExporter });
    const batch = manager.create({ jobs: [{ runId: 'run-a' }] });
    await waitForSettled(manager, batch.id);
    const batchDir = join(runsDir, '.batch-exports', batch.id);
    const output = join(batchDir, 'outputs', 'run-a', 'output-1.mp4');

    expect(() => manager.outputFile('../batch', 'run-a', 'output-1')).toThrow(
      StudioBatchNotFoundError,
    );
    expect(() => manager.outputFile(batch.id, '../run-a', 'output-1')).toThrow(
      StudioBatchNotFoundError,
    );
    expect(() => manager.outputFile(batch.id, 'run-a', '../output-1')).toThrow(
      StudioBatchNotFoundError,
    );
    expect(() => manager.outputFile(batch.id, 'run-a', 'Output-1')).toThrow(
      StudioBatchNotFoundError,
    );
    expect(() => manager.outputFile(batch.id, 'run-b', 'output-1')).toThrow(
      StudioBatchNotFoundError,
    );
    expect(() => manager.outputFile('batch-missing-0001', 'run-a', 'output-1')).toThrow(
      StudioBatchNotFoundError,
    );

    // Missing file.
    unlinkSync(output);
    expect(() => manager.outputFile(batch.id, 'run-a', 'output-1')).toThrow(
      StudioBatchNotFoundError,
    );

    // A directory where the file should be.
    mkdirSync(output, { recursive: true });
    expect(() => manager.outputFile(batch.id, 'run-a', 'output-1')).toThrow(
      StudioBatchNotFoundError,
    );
    rmSync(output, { recursive: true, force: true });

    // Unfinished output statuses are never served, even with a valid path.
    writeFileSync(output, 'video');
    for (const status of ['pending', 'running', 'failed', 'cancelled']) {
      tamperManifest(batchDir, (manifest) => {
        manifest.jobs[0]!.outputs[0]!.status = status;
      });
      const reloaded = new StudioBatchManager({ runsDir, exporter: fakeExporter });
      expect(() => reloaded.outputFile(batch.id, 'run-a', 'output-1'), status).toThrow(
        StudioBatchNotFoundError,
      );
    }
  });

  it('rejects symlinked output files, output folders and batch folders', async () => {
    const directory = tempDir();
    const runsDir = join(directory, 'runs');
    makeRun(runsDir, 'run-a');
    const manager = new StudioBatchManager({ runsDir, exporter: fakeExporter });
    const batch = manager.create({ jobs: [{ runId: 'run-a' }] });
    await waitForSettled(manager, batch.id);
    const batchDir = join(runsDir, '.batch-exports', batch.id);
    const output = join(batchDir, 'outputs', 'run-a', 'output-1.mp4');
    const outside = join(directory, 'outside');
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(outside, 'secret.mp4'), 'secret');
    try {
      symlinkSync(join(outside, 'secret.mp4'), join(outside, 'link.mp4'), 'file');
      symlinkSync(
        join(outside, 'secret.mp4'),
        join(outside, 'dir-link'),
        process.platform === 'win32' ? 'junction' : 'dir',
      );
    } catch {
      canLink = false;
      return;
    }

    // Symlinked output file pointing outside.
    unlinkSync(output);
    symlinkSync(join(outside, 'secret.mp4'), output, 'file');
    const reloadedFile = new StudioBatchManager({ runsDir, exporter: fakeExporter });
    expect(() => reloadedFile.outputFile(batch.id, 'run-a', 'output-1')).toThrow(
      StudioBatchNotFoundError,
    );
    unlinkSync(output);

    // Symlinked output folder (the POSIX form of a Windows junction).
    const outputDir = join(batchDir, 'outputs', 'run-a');
    rmSync(outputDir, { recursive: true, force: true });
    symlinkSync(outside, outputDir, process.platform === 'win32' ? 'junction' : 'dir');
    const reloadedFolder = new StudioBatchManager({ runsDir, exporter: fakeExporter });
    expect(() => reloadedFolder.outputFile(batch.id, 'run-a', 'output-1')).toThrow(
      StudioBatchNotFoundError,
    );
    rmSync(outputDir, { force: true });

    // Restore this batch's own real output, then add a symlinked batch folder
    // pointing at a copied batch directory outside the runs root.
    mkdirSync(outputDir, { recursive: true });
    writeFileSync(output, 'video');
    const copiedBatch = join(outside, 'copied-batch');
    mkdirSync(join(copiedBatch, 'outputs', 'run-a'), { recursive: true });
    writeFileSync(join(copiedBatch, 'outputs', 'run-a', 'output-1.mp4'), 'outside');
    writeFileSync(join(copiedBatch, 'spec.json'), readFileSync(join(batchDir, 'spec.json')));
    writeFileSync(
      join(copiedBatch, 'manifest.json'),
      readFileSync(join(batchDir, 'manifest.json')),
    );
    const linkedBatchId = 'batch-linked-0002';
    symlinkSync(
      copiedBatch,
      join(runsDir, '.batch-exports', linkedBatchId),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    const reloadedBatch = new StudioBatchManager({ runsDir, exporter: fakeExporter });
    // The real batch still works; the symlinked batch is neither listed nor served.
    expect(reloadedBatch.outputFile(batch.id, 'run-a', 'output-1')).toBe(output);
    expect(() => reloadedBatch.outputFile(linkedBatchId, 'run-a', 'output-1')).toThrow(
      StudioBatchNotFoundError,
    );
    expect(reloadedBatch.list().map((view) => view.id)).not.toContain(linkedBatchId);
  });

  it('re-runs only unfinished outputs on resume and cancels running batches', async () => {
    const directory = tempDir();
    const runsDir = join(directory, 'runs');
    makeRun(runsDir, 'run-a');
    const calls: string[] = [];
    let failSecond = true;
    const flakyExporter: BatchExporter = async (runDir, options) => {
      const outputPath = options.outputPath!;
      calls.push(basename(outputPath));
      if (basename(outputPath) === 'output-2.mp4' && failSecond) {
        failSecond = false;
        throw new Error('encoder failed');
      }
      return fakeExporter(runDir, options);
    };
    const manager = new StudioBatchManager({ runsDir, exporter: flakyExporter });
    const batch = manager.create({
      jobs: [{ runId: 'run-a', outputs: [{ name: 'output-1' }, { name: 'output-2' }] }],
    });
    await waitForSettled(manager, batch.id);
    const failed = manager.get(batch.id);
    expect(failed.status).toBe('failed');
    expect(failed.error).toContain('1 of 2 outputs failed');
    expect(failed.jobs[0]!.outputs.map((output) => output.status)).toEqual(['completed', 'failed']);
    expect(failed.jobs[0]!.outputs[1]!.error).toContain('encoder failed');
    expect(failed.jobs[0]!.outputs[1]!.url).toBeUndefined();
    expect(() => manager.outputFile(batch.id, 'run-a', 'output-2')).toThrow(
      StudioBatchNotFoundError,
    );

    const resumed = manager.resume(batch.id);
    expect(resumed.status).toBe('running');
    expect(() => manager.resume(batch.id)).toThrow(StudioBatchConflictError);
    await waitForSettled(manager, batch.id);
    const completed = manager.get(batch.id);
    expect(completed.status).toBe('completed');
    expect(completed.jobs[0]!.outputs.map((output) => output.status)).toEqual([
      'completed',
      'completed',
    ]);
    expect(calls.filter((name) => name === 'output-1.mp4')).toHaveLength(1);
    expect(calls.filter((name) => name === 'output-2.mp4')).toHaveLength(2);
    expect(manager.outputFile(batch.id, 'run-a', 'output-2')).toBe(
      join(runsDir, '.batch-exports', batch.id, 'outputs', 'run-a', 'output-2.mp4'),
    );
    expect(() => manager.resume(batch.id)).toThrow(StudioBatchConflictError);
    expect(() => manager.cancel(batch.id)).toThrow(StudioBatchConflictError);

    // Cancelling a running batch marks it cancelled and keeps no partial output.
    let started: () => void = () => undefined;
    const startedPromise = new Promise<void>((resolve) => {
      started = resolve;
    });
    const slowExporter: BatchExporter = (_runDir, options) => {
      started();
      return new Promise<string>((_resolve, reject) => {
        options.signal?.addEventListener('abort', () => reject(new Error('Export cancelled.')), {
          once: true,
        });
      });
    };
    const slow = new StudioBatchManager({ runsDir, exporter: slowExporter });
    const running = slow.create({
      jobs: [{ runId: 'run-a', outputs: [{ name: 'slow-1' }, { name: 'slow-2' }] }],
    });
    await startedPromise;
    expect(slow.cancel(running.id).status).toBe('running');
    await waitForSettled(slow, running.id);
    const cancelled = slow.get(running.id);
    expect(cancelled.status).toBe('cancelled');
    expect(cancelled.jobs[0]!.outputs.every((output) => output.status === 'cancelled')).toBe(true);
    expect(() => slow.outputFile(running.id, 'run-a', 'slow-1')).toThrow(StudioBatchNotFoundError);
  });

  it.skipIf(!canLink)('rejects outputs reached through a symlinked parent directory', async () => {
    // Covered above by the output-folder case; this test documents the
    // guarantee for a symlink placed between the batch folder and the file.
    const directory = tempDir();
    const runsDir = join(directory, 'runs');
    makeRun(runsDir, 'run-a');
    const manager = new StudioBatchManager({ runsDir, exporter: fakeExporter });
    const batch = manager.create({ jobs: [{ runId: 'run-a' }] });
    await waitForSettled(manager, batch.id);
    const batchDir = join(runsDir, '.batch-exports', batch.id);
    const outside = join(directory, 'outside');
    mkdirSync(join(outside, 'run-a'), { recursive: true });
    writeFileSync(join(outside, 'run-a', 'output-1.mp4'), 'secret');
    rmSync(join(batchDir, 'outputs'), { recursive: true, force: true });
    symlinkSync(
      outside,
      join(batchDir, 'outputs'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    const reloaded = new StudioBatchManager({ runsDir, exporter: fakeExporter });
    expect(() => reloaded.outputFile(batch.id, 'run-a', 'output-1')).toThrow(
      StudioBatchNotFoundError,
    );
    expect(existsSync(join(outside, 'run-a', 'output-1.mp4'))).toBe(true);
  });
});

describe('Studio batch API routes', () => {
  let app: FastifyInstance | undefined;
  let directory: string | undefined;

  async function server(runsDir: string): Promise<{ instance: FastifyInstance; token: string }> {
    directory = mkdtempSync(join(tmpdir(), 'journey-batches-api-'));
    app = await createStudioServer({
      port: 4317,
      runsDir,
      projectsDir: join(directory, 'projects'),
      uiDir: join(directory, 'missing-ui'),
    });
    const session = await app.inject({ method: 'GET', url: '/api/session', headers: host });
    const { token } = session.json() as { token: string };
    return { instance: app, token };
  }

  afterEach(async () => {
    if (app) await app.close();
    if (directory) rmSync(directory, { recursive: true, force: true });
    app = undefined;
    directory = undefined;
  });

  it('lists, serves and protects completed batch outputs', async () => {
    const runsDir = join(mkdtempSync(join(tmpdir(), 'journey-batches-runs-')), 'runs');
    makeRun(runsDir, 'run-a');
    seedBatch(runsDir, {
      id: 'batch-seeded-0001',
      runId: 'run-a',
      outputName: 'output-1',
      format: 'mp4',
      content: 'seeded-batch-video',
    });
    const { instance, token } = await server(runsDir);
    const headers = { ...host, 'x-journey-token': token };

    const listed = await instance.inject({ method: 'GET', url: '/api/batches', headers: host });
    expect(listed.statusCode).toBe(200);
    const list = listed.json() as { batches: Array<{ id: string; status: string }> };
    expect(list.batches).toMatchObject([{ id: 'batch-seeded-0001', status: 'completed' }]);

    const detail = await instance.inject({
      method: 'GET',
      url: '/api/batches/batch-seeded-0001',
      headers: host,
    });
    expect(detail.statusCode).toBe(200);
    const view = detail.json() as {
      jobs: Array<{ outputs: Array<{ url?: string; outputPath?: string }> }>;
    };
    expect(view.jobs[0]!.outputs[0]!.url).toBe(
      '/api/batches/batch-seeded-0001/outputs/run-a/output-1',
    );

    const file = await instance.inject({
      method: 'GET',
      url: '/api/batches/batch-seeded-0001/outputs/run-a/output-1',
      headers: host,
    });
    expect(file.statusCode).toBe(200);
    expect(file.headers['content-type']).toContain('video/mp4');
    expect(file.body).toBe('seeded-batch-video');

    for (const url of [
      '/api/batches/batch-seeded-0001/outputs/run-a/..%2F..%2Foutside.mp4',
      '/api/batches/batch-seeded-0001/outputs/..%2Frun-a/output-1',
      '/api/batches/batch-seeded-0001/outputs/run-a/output-2',
      '/api/batches/batch-unknown-0001',
      '/api/batches/not-a-batch',
    ]) {
      const attempt = await instance.inject({ method: 'GET', url, headers: host });
      expect(attempt.statusCode, url).toBe(404);
    }

    const withoutToken = await instance.inject({
      method: 'POST',
      url: '/api/batches',
      headers: host,
      payload: { jobs: [{ runId: 'run-a' }] },
    });
    expect(withoutToken.statusCode).toBe(403);

    const missingRun = await instance.inject({
      method: 'POST',
      url: '/api/batches',
      headers,
      payload: { jobs: [{ runId: 'no-such-run' }] },
    });
    expect(missingRun.statusCode).toBe(400);
    expect(missingRun.json()).toEqual({ error: expect.stringContaining('Run not found') });

    const badBody = await instance.inject({
      method: 'POST',
      url: '/api/batches',
      headers,
      payload: { jobs: [{ runId: '../escape' }] },
    });
    expect(badBody.statusCode).toBe(400);

    const conflict = await instance.inject({
      method: 'POST',
      url: '/api/batches/batch-seeded-0001/cancel',
      headers,
    });
    expect(conflict.statusCode).toBe(409);
  });

  it('creates a batch through the API and reports export failures per output', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'journey-batches-api-runs-'));
    const runsDir = join(directory, 'runs');
    makeRun(runsDir, 'run-a');
    const { instance, token } = await server(runsDir);
    const headers = { ...host, 'x-journey-token': token };

    const created = await instance.inject({
      method: 'POST',
      url: '/api/batches',
      headers,
      payload: { jobs: [{ runId: 'run-a', outputs: [{ name: 'clip' }] }], concurrency: 1 },
    });
    expect(created.statusCode).toBe(202);
    const batch = created.json() as { id: string };
    expect(batch.id).toMatch(/^batch-/);

    let settled:
      | { status: string; jobs: Array<{ outputs: Array<{ status: string; error?: string }> }> }
      | undefined;
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      const polled = await instance.inject({
        method: 'GET',
        url: `/api/batches/${batch.id}`,
        headers: host,
      });
      expect(polled.statusCode).toBe(200);
      const view = polled.json() as typeof settled;
      if (view && view.status !== 'running') {
        settled = view;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(settled?.status).toBe('failed');
    expect(settled?.jobs[0]!.outputs[0]!.status).toBe('failed');
    expect(settled?.jobs[0]!.outputs[0]!.error).toContain('not a Journey run');
  });
});
