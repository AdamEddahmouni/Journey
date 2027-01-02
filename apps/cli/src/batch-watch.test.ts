import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { DEFAULT_PRESENTATION, projectSchema } from '@journey/protocol';
import { afterEach, describe, expect, it } from 'vitest';
import type { RecordOptions, RecordResult } from '@journey/core';
import { addBatchWatchOptions, runBatchWatchMode } from './batch-watch.js';
import type { CliOutcome, CliRuntime } from './ci.js';

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'journey-cli-batch-watch-'));
  dirs.push(dir);
  return dir;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}

async function waitFor(predicate: () => boolean, timeoutMs = 5_000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('Timed out waiting for watch condition.');
    await sleep(10);
  }
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function minimalProject(name: string): string {
  return JSON.stringify(
    projectSchema.parse({
      schemaVersion: 1,
      name,
      target: { url: 'http://127.0.0.1:65535' },
      presentation: DEFAULT_PRESENTATION,
      steps: [{ id: 'step-001', action: 'navigate', url: 'http://127.0.0.1:65535' }],
    }),
  );
}

function writeProject(root: string, name: string): string {
  const path = join(root, name);
  writeFileSync(path, minimalProject(name));
  return path;
}

function writeConfig(root: string, projects: string[]): string {
  const path = join(root, 'batch.json');
  writeFileSync(
    path,
    JSON.stringify({
      schemaVersion: 1,
      concurrency: 1,
      projects: projects.map((project) => ({ project })),
    }),
  );
  return path;
}

interface FakeRuntime {
  runtime: CliRuntime;
  info: string[];
  reports: Array<{ command: string; outcome: CliOutcome }>;
}

function fakeRuntime(): FakeRuntime {
  const info: string[] = [];
  const reports: Array<{ command: string; outcome: CliOutcome }> = [];
  const runtime: CliRuntime = {
    ci: false,
    interactive: false,
    info: (message) => info.push(message),
    progress: () => {},
    report: (command, outcome) => reports.push({ command, outcome }),
  };
  return { runtime, info, reports };
}

function fakeRecorder(): {
  calls: Array<{ projectName: string; options: RecordOptions }>;
  record: (project: { name: string }, options: RecordOptions) => Promise<RecordResult>;
} {
  const calls: Array<{ projectName: string; options: RecordOptions }> = [];
  const record = async (
    project: { name: string },
    options: RecordOptions,
  ): Promise<RecordResult> => {
    calls.push({ projectName: project.name, options });
    if (options.outputDir !== undefined) {
      mkdirSync(options.outputDir, { recursive: true });
      writeFileSync(join(options.outputDir, 'manifest.json'), '{}');
    }
    return {
      runDir: options.outputDir ?? '/tmp/run',
      videoPath: null,
      durationMs: 0,
      frameCount: 0,
      output: null,
      recoveries: [],
    };
  };
  return { calls, record };
}

describe('batch watch CLI helpers', () => {
  it('adds --watch and --debounce options to a command', () => {
    const command = addBatchWatchOptions(new Command('batch'));
    const longs = command.options.map((option) => option.long);
    expect(longs).toContain('--watch');
    expect(longs).toContain('--debounce');
  });

  it('rejects --watch with --plan and invalid debounce values before watching', async () => {
    const root = tempDir();
    writeProject(root, 'demo.journey.json');
    const config = writeConfig(root, ['demo.journey.json']);
    const { runtime } = fakeRuntime();
    const fake = fakeRecorder();
    const controller = new AbortController();
    const { loadBatchConfig } = await import('@journey/core');
    const loaded = loadBatchConfig(config);

    await expect(
      runBatchWatchMode(runtime, loaded, { watch: true, plan: true }, 1, {
        recordProject: fake.record,
        signal: controller.signal,
      }),
    ).rejects.toThrow(/--watch cannot be combined with --plan/);

    for (const debounce of ['49', '10001', 'abc', '1.5']) {
      await expect(
        runBatchWatchMode(runtime, loaded, { watch: true, debounce }, 1, {
          recordProject: fake.record,
          signal: controller.signal,
        }),
      ).rejects.toThrow(/Watch debounce must be an integer between 50 and 10000 ms/);
    }
    expect(fake.calls.length).toBe(0);
  });

  it('debounces project edits, reloads config for new projects and stops cleanly', async () => {
    const root = tempDir();
    const demo = join(root, 'demo.journey.json');
    const second = join(root, 'second.journey.json');
    writeProject(root, 'demo.journey.json');
    const config = writeConfig(root, ['demo.journey.json']);
    const reportPath = join(root, 'report.json');
    const { runtime, info, reports } = fakeRuntime();
    const fake = fakeRecorder();
    const controller = new AbortController();
    const { loadBatchConfig } = await import('@journey/core');
    const loaded = loadBatchConfig(config);

    const running = runBatchWatchMode(
      runtime,
      loaded,
      { watch: true, debounce: '80', report: reportPath, export: false },
      1,
      { recordProject: fake.record, signal: controller.signal },
    );
    try {
      await waitFor(() => fake.calls.length === 1);
      await waitFor(() => existsSync(reportPath));
      expect(JSON.parse(readFileSync(reportPath, 'utf8')).completed).toBe(1);

      // Two quick writes to the same project must coalesce into one rerun.
      writeFileSync(demo, minimalProject('demo-one'));
      writeFileSync(demo, minimalProject('demo-two'));
      await waitFor(() => fake.calls.length === 2);
      await sleep(220);
      expect(fake.calls.length).toBe(2);

      // Adding a project to the config reloads it and watches the new file.
      writeProject(root, 'second.journey.json');
      writeConfig(root, ['demo.journey.json', 'second.journey.json']);
      await waitFor(() => fake.calls.length === 4);
      expect(fake.calls.slice(2).map((call) => call.projectName)).toEqual([
        'demo-two',
        'second.journey.json',
      ]);
      expect(info.join('\n')).toContain('reloaded config with 2 project(s)');

      // Editing the newly referenced project reruns the full batch.
      writeFileSync(second, minimalProject('second-edited'));
      await waitFor(() => fake.calls.length === 6);
      await waitFor(() => info.join('\n').includes('Batch complete (run 4)'));
      controller.abort();
      const summary = await running;

      expect(summary.watch).toBe(true);
      expect(summary.stopped).toBe(true);
      expect(summary.debounceMs).toBe(80);
      expect(summary.runs.length).toBe(4);
      expect(summary.lastReport?.total).toBe(2);
      expect(summary.lastReport?.completed).toBe(2);
      expect(JSON.parse(readFileSync(reportPath, 'utf8')).total).toBe(2);
      expect(reports.length).toBe(1);
      expect(reports[0]?.command).toBe('batch');
      expect(reports[0]?.outcome.ok).toBe(true);
      expect(info.join('\n')).toContain('Batch watch stopped after 4 run(s).');
    } finally {
      controller.abort();
      await running.catch(() => {});
    }

    const callsAfterStop = fake.calls.length;
    writeFileSync(demo, minimalProject('after-stop'));
    await sleep(200);
    expect(fake.calls.length).toBe(callsAfterStop);
  });

  it('keeps watching after a failed run and reports the failure on stop', async () => {
    const root = tempDir();
    const config = writeConfig(root, ['missing.journey.json']);
    const { runtime, info, reports } = fakeRuntime();
    const fake = fakeRecorder();
    const controller = new AbortController();
    const { loadBatchConfig } = await import('@journey/core');
    const loaded = loadBatchConfig(config);

    const running = runBatchWatchMode(runtime, loaded, { watch: true, debounce: '50' }, 1, {
      recordProject: fake.record,
      signal: controller.signal,
    });
    try {
      await waitFor(() => info.join('\n').includes('Batch complete (run 1)'));
      expect(info.join('\n')).toContain('Failed project-1: Project file not found');
      expect(fake.calls.length).toBe(0);
      expect(existsSync(join(root, 'missing.journey.json'))).toBe(false);
      controller.abort();
      const summary = await running;
      expect(summary.lastReport?.failed).toBe(1);
      expect(summary.runs.length).toBe(1);
      expect(reports.length).toBe(1);
      expect(reports[0]?.outcome.ok).toBe(false);
    } finally {
      controller.abort();
      await running.catch(() => {});
    }
  });
});
