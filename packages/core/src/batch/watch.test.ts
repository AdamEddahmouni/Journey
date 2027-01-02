import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createTargetWatcher,
  createWatchScheduler,
  DEFAULT_WATCH_DEBOUNCE_MS,
  MAX_WATCH_DEBOUNCE_MS,
  MIN_WATCH_DEBOUNCE_MS,
  parseWatchDebounceMs,
  type WatchRunContext,
} from './watch.js';

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'journey-batch-watch-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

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

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
}

function deferred<T>(): Deferred<T> {
  let resolveValue!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolveValue = resolvePromise;
  });
  return { promise, resolve: resolveValue };
}

describe('watch debounce parsing', () => {
  it('uses a 300 ms default and accepts the inclusive 50-10000 range', () => {
    expect(parseWatchDebounceMs(undefined)).toBe(DEFAULT_WATCH_DEBOUNCE_MS);
    expect(parseWatchDebounceMs('50')).toBe(MIN_WATCH_DEBOUNCE_MS);
    expect(parseWatchDebounceMs(String(MAX_WATCH_DEBOUNCE_MS))).toBe(MAX_WATCH_DEBOUNCE_MS);
    expect(parseWatchDebounceMs(500)).toBe(500);
    expect(parseWatchDebounceMs(' 750 ')).toBe(750);
  });

  it('rejects non-integers and out-of-range values', () => {
    for (const value of ['49', '10001', 'abc', '1.5', '-1', '', 49, 10001, 12.5]) {
      expect(() => parseWatchDebounceMs(value)).toThrow(
        /Watch debounce must be an integer between 50 and 10000 ms/,
      );
    }
  });
});

describe('watch scheduler', () => {
  it('coalesces a burst of changes into one debounced rerun', async () => {
    const root = tempDir();
    const config = join(root, 'batch.json');
    writeFileSync(config, '{}');
    const runs: WatchRunContext[] = [];
    const scheduler = createWatchScheduler({
      targets: [config],
      debounceMs: 50,
      run: (context) => {
        runs.push(context);
      },
    });
    try {
      await waitFor(() => runs.length === 1);
      await scheduler.whenIdle();
      expect(runs[0]?.changedPaths).toEqual([]);

      for (let index = 0; index < 6; index += 1) scheduler.notify(config);
      await waitFor(() => runs.length === 2);
      await sleep(130);
      expect(runs.length).toBe(2);
      expect(runs[1]?.changedPaths).toEqual([resolve(config)]);
      expect(runs[1]?.runNumber).toBe(2);
      await scheduler.whenIdle();
    } finally {
      await scheduler.close();
    }
  });

  it('never overlaps runs and queues at most one rerun with the latest changes', async () => {
    const root = tempDir();
    const config = join(root, 'batch.json');
    writeFileSync(config, '{}');
    const runs: WatchRunContext[] = [];
    const gates: Array<Deferred<void>> = [];
    let active = 0;
    let maxActive = 0;
    const scheduler = createWatchScheduler({
      targets: [config],
      debounceMs: 50,
      run: async (context) => {
        runs.push(context);
        active += 1;
        maxActive = Math.max(maxActive, active);
        const gate = deferred<void>();
        gates.push(gate);
        try {
          await gate.promise;
        } finally {
          active -= 1;
        }
      },
    });
    try {
      await waitFor(() => runs.length === 1 && gates.length === 1);
      scheduler.notify(config);
      await sleep(75);
      scheduler.notify(config);
      await sleep(75);
      expect(runs.length).toBe(1);
      expect(active).toBe(1);

      gates[0]?.resolve();
      await waitFor(() => runs.length === 2 && gates.length === 2);
      expect(maxActive).toBe(1);
      expect(runs[1]?.changedPaths).toEqual([resolve(config)]);

      gates[1]?.resolve();
      await scheduler.whenIdle();
      await sleep(110);
      expect(runs.length).toBe(2);
      expect(maxActive).toBe(1);
    } finally {
      for (const gate of gates) gate.resolve();
      await scheduler.close();
    }
  });

  it('watches newly referenced files after updateTargets and drops removed ones', async () => {
    const root = tempDir();
    const config = join(root, 'batch.json');
    const project = join(root, 'second.journey.json');
    writeFileSync(config, '{}');
    const runs: WatchRunContext[] = [];
    const scheduler = createWatchScheduler({
      targets: [config],
      debounceMs: 50,
      run: (context) => {
        runs.push(context);
        if (context.runNumber === 1) scheduler.updateTargets([config, project]);
      },
    });
    try {
      await waitFor(() => runs.length === 1);
      await scheduler.whenIdle();

      writeFileSync(project, '{"first":true}');
      await waitFor(() => runs.length === 2);
      expect(runs[1]?.changedPaths).toEqual([resolve(project)]);
      await scheduler.whenIdle();

      scheduler.updateTargets([config]);
      writeFileSync(project, '{"second":true}');
      await sleep(160);
      expect(runs.length).toBe(2);
    } finally {
      await scheduler.close();
    }
  });

  it('handles target deletion and recreation', async () => {
    const root = tempDir();
    const config = join(root, 'batch.json');
    const project = join(root, 'demo.journey.json');
    writeFileSync(config, '{}');
    writeFileSync(project, '{"one":1}');
    const runs: WatchRunContext[] = [];
    const scheduler = createWatchScheduler({
      targets: [config, project],
      debounceMs: 50,
      run: (context) => {
        runs.push(context);
      },
    });
    try {
      await waitFor(() => runs.length === 1);
      await scheduler.whenIdle();

      unlinkSync(project);
      await waitFor(() => runs.length >= 2);
      expect(runs[1]?.changedPaths).toContain(resolve(project));
      await scheduler.whenIdle();

      const beforeRecreate = runs.length;
      writeFileSync(project, '{"two":2}');
      await waitFor(() => runs.length > beforeRecreate);
      expect(runs[runs.length - 1]?.changedPaths).toContain(resolve(project));
      await scheduler.whenIdle();
    } finally {
      await scheduler.close();
    }
  });

  it('ignores paths inside configured ignored directories', async () => {
    const root = tempDir();
    const outDir = join(root, 'runs');
    const project = join(outDir, 'demo.journey.json');
    mkdirSync(outDir, { recursive: true });
    writeFileSync(project, '{}');
    const runs: WatchRunContext[] = [];
    const scheduler = createWatchScheduler({
      targets: [project],
      ignoredPaths: [outDir],
      debounceMs: 50,
      run: (context) => {
        runs.push(context);
      },
    });
    try {
      await waitFor(() => runs.length === 1);
      await scheduler.whenIdle();
      scheduler.notify(project);
      await sleep(110);
      expect(runs.length).toBe(1);
    } finally {
      await scheduler.close();
    }
  });

  it('stops cleanly on abort, aborts an active run and closes the watcher', async () => {
    const root = tempDir();
    const config = join(root, 'batch.json');
    writeFileSync(config, '{}');
    const controller = new AbortController();
    let started!: () => void;
    const startedPromise = new Promise<void>((resolveStarted) => {
      started = resolveStarted;
    });
    let runs = 0;
    let sawAbort = false;
    const scheduler = createWatchScheduler({
      targets: [config],
      debounceMs: 50,
      signal: controller.signal,
      run: async ({ signal }) => {
        runs += 1;
        started();
        await new Promise<void>((resolveRun) => {
          if (signal.aborted) {
            sawAbort = true;
            resolveRun();
            return;
          }
          signal.addEventListener(
            'abort',
            () => {
              sawAbort = true;
              resolveRun();
            },
            { once: true },
          );
        });
      },
    });
    await startedPromise;
    scheduler.notify(config);
    await sleep(75);
    controller.abort();
    await scheduler.whenIdle();
    expect(scheduler.isClosed()).toBe(true);
    expect(sawAbort).toBe(true);
    const before = runs;
    writeFileSync(config, '{"changed":true}');
    await sleep(120);
    expect(runs).toBe(before);
    await scheduler.close();
    expect(scheduler.isClosed()).toBe(true);
  });

  it('does not start when the signal is already aborted', async () => {
    const root = tempDir();
    const config = join(root, 'batch.json');
    writeFileSync(config, '{}');
    const controller = new AbortController();
    controller.abort();
    let runs = 0;
    const scheduler = createWatchScheduler({
      targets: [config],
      signal: controller.signal,
      run: () => {
        runs += 1;
      },
    });
    await scheduler.whenIdle();
    expect(runs).toBe(0);
    expect(scheduler.isClosed()).toBe(true);
    await scheduler.close();
  });
});

describe('target watcher polling fallback', () => {
  it('detects changes after a missing directory is created and stops after close', async () => {
    const root = tempDir();
    const nested = join(root, 'nested');
    const file = join(nested, 'project.json');
    const changes: Array<string | undefined> = [];
    const watcher = createTargetWatcher([file], {
      pollIntervalMs: 20,
      onChange: (path) => changes.push(path),
    });
    try {
      await sleep(50);
      mkdirSync(nested);
      writeFileSync(file, '{"one":1}');
      await waitFor(() => changes.includes(resolve(file)));
      const beforeEdit = changes.length;
      writeFileSync(file, '{"two":2}');
      await waitFor(() => changes.length > beforeEdit);
    } finally {
      watcher.close();
    }
    const finalCount = changes.length;
    writeFileSync(file, '{"three":3}');
    await sleep(90);
    expect(changes.length).toBe(finalCount);
  });
});
