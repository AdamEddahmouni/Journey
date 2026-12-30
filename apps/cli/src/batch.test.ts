import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createProgram } from './index.js';

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'journey-cli-batch-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  process.exitCode = 0;
  vi.restoreAllMocks();
});

function writeConfig(root: string, value: unknown): string {
  const path = join(root, 'batch.json');
  writeFileSync(path, JSON.stringify(value));
  return path;
}

describe('journey batch', () => {
  it('prints the resolved plan without recording', async () => {
    const root = tempDir();
    const config = writeConfig(root, {
      schemaVersion: 1,
      projects: [{ project: 'first.journey.json' }, { id: 'second', project: 'second.json' }],
    });
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'journey', 'batch', config, '--plan']);
    const output = log.mock.calls.flat().join('\n');
    expect(output).toContain('Batch plan: 2 project(s), concurrency 1.');
    expect(output).toContain(join(root, 'first.journey.json'));
    expect(output).toContain(join(root, 'artifacts/runs'));
    expect(output).toContain('second:');
  });

  it('lets --concurrency override the config value', async () => {
    const root = tempDir();
    const config = writeConfig(root, {
      schemaVersion: 1,
      concurrency: 2,
      projects: [{ project: 'demo.json' }],
    });
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync([
      'node',
      'journey',
      'batch',
      config,
      '--plan',
      '--concurrency',
      '4',
    ]);
    expect(log.mock.calls.flat().join('\n')).toContain('concurrency 4.');
  });

  it('rejects invalid concurrency, missing configs and invalid configs', async () => {
    const root = tempDir();
    const config = writeConfig(root, { schemaVersion: 1, projects: [{ project: 'a.json' }] });
    await expect(
      createProgram().parseAsync(['node', 'journey', 'batch', config, '--concurrency', '0']),
    ).rejects.toThrow(/Batch concurrency must be an integer between 1 and 16/);
    await expect(
      createProgram().parseAsync(['node', 'journey', 'batch', config, '--concurrency', '17']),
    ).rejects.toThrow(/Batch concurrency must be an integer between 1 and 16/);
    await expect(
      createProgram().parseAsync(['node', 'journey', 'batch', join(root, 'missing.json')]),
    ).rejects.toThrow(/Batch config not found/);

    const invalid = writeConfig(root, { schemaVersion: 2, projects: [] });
    await expect(
      createProgram().parseAsync(['node', 'journey', 'batch', invalid, '--plan']),
    ).rejects.toThrow(/Batch config .* is invalid/);
  });

  it('rejects watch combined with plan or CI before starting a recording', async () => {
    const root = tempDir();
    const config = writeConfig(root, {
      schemaVersion: 1,
      projects: [{ project: 'missing.json' }],
    });
    await expect(
      createProgram().parseAsync(['node', 'journey', 'batch', config, '--plan', '--watch']),
    ).rejects.toThrow(/--plan cannot be combined with --watch/);
    await expect(
      createProgram().parseAsync(['node', 'journey', 'batch', config, '--watch', '--ci']),
    ).rejects.toThrow(/--watch cannot be combined with --ci/);
    await expect(
      createProgram().parseAsync(['node', 'journey', 'batch', config, '--watch-path', root]),
    ).rejects.toThrow(/--watch-path requires --watch/);
  });

  it('reports invalid projects in watch mode, watches --watch-path and stops cleanly on SIGINT', async () => {
    const root = tempDir();
    const appDir = join(root, 'app');
    mkdirSync(appDir, { recursive: true });
    const appFile = join(appDir, 'index.html');
    writeFileSync(appFile, 'v1');
    const config = writeConfig(root, {
      schemaVersion: 1,
      projects: [{ project: 'missing.journey.json' }],
    });
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const output = () => log.mock.calls.flat().join('\n');
    const cycleCount = () => (output().match(/batch complete:/g) ?? []).length;
    const running = createProgram().parseAsync([
      'node',
      'journey',
      'batch',
      config,
      '--watch',
      '--no-export',
      '--watch-path',
      appDir,
    ]);
    await vi.waitFor(() => expect(output()).toContain('[watch] Watching 2 directories'));
    await vi.waitFor(() =>
      expect(output()).toContain('[watch] batch complete: 0 completed, 1 failed, 0 skipped'),
    );
    expect(output()).toContain('Project file not found');
    const cyclesBeforeEdit = cycleCount();
    writeFileSync(appFile, 'v2');
    await vi.waitFor(() => expect(cycleCount()).toBe(cyclesBeforeEdit + 1));
    expect(output()).toContain('[watch] application changed');

    process.emit('SIGINT');
    await running;
    const afterStop = log.mock.calls.length;
    writeConfig(root, { schemaVersion: 1, projects: [{ project: 'changed.json' }] });
    writeFileSync(appFile, 'v3');
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(log.mock.calls.length).toBe(afterStop);
  }, 15_000);
});
