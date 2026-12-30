import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  watchBatchFiles,
  type BatchWatchChange,
  type DirectoryWatcher,
  type WatchFactory,
} from './watch.js';

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'journey-batch-watch-'));
  dirs.push(dir);
  return dir;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

interface FakeWatch {
  factory: WatchFactory;
  emit(directory: string, filename: string | null): void;
  directories(): string[];
  closed: string[];
}

function fakeWatch(): FakeWatch {
  const listeners = new Map<string, Set<(filename: string | null) => void>>();
  const closed: string[] = [];
  return {
    factory: (directory, listener): DirectoryWatcher => {
      const set = listeners.get(directory) ?? new Set();
      set.add(listener);
      listeners.set(directory, set);
      return {
        close: () => {
          const current = listeners.get(directory);
          current?.delete(listener);
          if (current !== undefined && current.size === 0) listeners.delete(directory);
          closed.push(directory);
        },
      };
    },
    emit(directory, filename): void {
      for (const listener of [...(listeners.get(directory) ?? [])]) listener(filename);
    },
    directories(): string[] {
      return [...listeners.keys()].sort();
    },
    closed,
  };
}

describe('watchBatchFiles', () => {
  it('watches config and project directories, debounces bursts and ignores unrelated files', async () => {
    const root = tempDir();
    const projectDir = join(root, 'projects');
    mkdirSync(projectDir, { recursive: true });
    const configPath = join(root, 'batch.json');
    const projectPath = join(projectDir, 'demo.journey.json');
    writeFileSync(configPath, '{}');
    writeFileSync(projectPath, '{}');
    const fake = fakeWatch();
    const changes: BatchWatchChange[] = [];
    const watcher = watchBatchFiles({
      configPath,
      loadProjects: () => [projectPath],
      onChange: (change) => {
        changes.push(change);
      },
      debounceMs: 20,
      watchFactory: fake.factory,
    });
    expect(watcher.watchedDirectories()).toEqual([root, projectDir].sort());

    fake.emit(projectDir, 'unrelated.txt');
    await delay(35);
    expect(changes).toEqual([]);

    fake.emit(projectDir, 'demo.journey.json');
    fake.emit(projectDir, 'demo.journey.json');
    await vi.waitFor(() => expect(changes).toHaveLength(1));
    expect(changes[0]).toEqual({
      configChanged: false,
      projectPaths: [projectPath],
      watchPaths: [],
      paths: [projectPath],
    });
    await delay(35);
    expect(changes).toHaveLength(1);
    watcher.close();
    expect(watcher.watchedDirectories()).toEqual([]);
    expect(fake.directories()).toEqual([]);
  });

  it('reloads projects and rewires watchers when the config changes', async () => {
    const root = tempDir();
    const oldDir = join(root, 'old');
    const newDir = join(root, 'new');
    mkdirSync(oldDir, { recursive: true });
    mkdirSync(newDir, { recursive: true });
    const configPath = join(root, 'batch.json');
    const oldProject = join(oldDir, 'a.journey.json');
    const newProject = join(newDir, 'b.journey.json');
    const fake = fakeWatch();
    let projects = [oldProject];
    const changes: BatchWatchChange[] = [];
    const watcher = watchBatchFiles({
      configPath,
      loadProjects: () => projects,
      onChange: (change) => {
        changes.push(change);
      },
      debounceMs: 5,
      watchFactory: fake.factory,
    });
    expect(watcher.watchedDirectories()).toEqual([root, oldDir].sort());

    projects = [newProject];
    fake.emit(root, 'batch.json');
    await vi.waitFor(() => expect(changes).toHaveLength(1));
    expect(changes[0]?.configChanged).toBe(true);
    expect(watcher.watchedDirectories()).toEqual([root, newDir].sort());
    expect(fake.closed).toContain(oldDir);

    fake.emit(newDir, 'b.journey.json');
    await vi.waitFor(() => expect(changes).toHaveLength(2));
    expect(changes[1]).toEqual({
      configChanged: false,
      projectPaths: [newProject],
      watchPaths: [],
      paths: [newProject],
    });
    watcher.close();
  });

  it('watches extra application files and directories and rewires them with config changes', async () => {
    const root = tempDir();
    const projectDir = join(root, 'projects');
    const appDir = join(root, 'app');
    const stylesDir = join(root, 'styles');
    const nextAppDir = join(root, 'next-app');
    for (const dir of [projectDir, appDir, stylesDir, nextAppDir]) {
      mkdirSync(dir, { recursive: true });
    }
    const configPath = join(root, 'batch.json');
    const projectPath = join(projectDir, 'demo.journey.json');
    const appFile = join(appDir, 'index.html');
    const stylesFile = join(stylesDir, 'theme.css');
    const nextFile = join(nextAppDir, 'index.html');
    writeFileSync(configPath, '{}');
    writeFileSync(projectPath, '{}');
    writeFileSync(appFile, 'v1');
    writeFileSync(stylesFile, 'a {}');
    writeFileSync(nextFile, 'next');
    const fake = fakeWatch();
    const changes: BatchWatchChange[] = [];
    let watchPaths = [appDir, stylesFile];
    const watcher = watchBatchFiles({
      configPath,
      loadProjects: () => [projectPath],
      loadWatchPaths: () => watchPaths,
      onChange: (change) => {
        changes.push(change);
      },
      debounceMs: 5,
      watchFactory: fake.factory,
    });
    expect(watcher.watchedDirectories()).toEqual([root, projectDir, appDir, stylesDir].sort());

    fake.emit(appDir, 'index.html');
    await vi.waitFor(() => expect(changes).toHaveLength(1));
    expect(changes[0]).toEqual({
      configChanged: false,
      projectPaths: [],
      watchPaths: [appFile],
      paths: [appFile],
    });

    fake.emit(stylesDir, 'other.css');
    await delay(20);
    expect(changes).toHaveLength(1);
    fake.emit(stylesDir, 'theme.css');
    await vi.waitFor(() => expect(changes).toHaveLength(2));
    expect(changes[1]?.watchPaths).toEqual([stylesFile]);

    watchPaths = [nextAppDir];
    fake.emit(root, 'batch.json');
    await vi.waitFor(() => expect(changes).toHaveLength(3));
    expect(changes[2]?.configChanged).toBe(true);
    expect(watcher.watchedDirectories()).toEqual([root, projectDir, nextAppDir].sort());

    fake.emit(stylesDir, 'theme.css');
    await delay(20);
    expect(changes).toHaveLength(3);
    fake.emit(nextAppDir, 'index.html');
    await vi.waitFor(() => expect(changes).toHaveLength(4));
    expect(changes[3]?.watchPaths).toEqual([nextFile]);
    watcher.close();
  });

  it('runs one pending rerun after an in-flight handler settles', async () => {
    const root = tempDir();
    const projectDir = join(root, 'projects');
    mkdirSync(projectDir, { recursive: true });
    const configPath = join(root, 'batch.json');
    const projectPath = join(projectDir, 'demo.journey.json');
    const fake = fakeWatch();
    const changes: BatchWatchChange[] = [];
    let active = 0;
    let maxActive = 0;
    let release: (() => void) | undefined;
    const watcher = watchBatchFiles({
      configPath,
      loadProjects: () => [projectPath],
      onChange: (change) => {
        changes.push(change);
        active += 1;
        maxActive = Math.max(maxActive, active);
        return new Promise<void>((resolve) => {
          release = () => {
            active -= 1;
            resolve();
          };
        });
      },
      debounceMs: 10,
      watchFactory: fake.factory,
    });

    fake.emit(projectDir, 'demo.journey.json');
    await vi.waitFor(() => expect(changes).toHaveLength(1));
    expect(active).toBe(1);

    // Changes during the run accumulate and must not start a concurrent handler.
    fake.emit(projectDir, 'demo.journey.json');
    fake.emit(root, 'batch.json');
    await delay(30);
    expect(changes).toHaveLength(1);
    expect(maxActive).toBe(1);

    release?.();
    await vi.waitFor(() => expect(changes).toHaveLength(2));
    expect(changes[1]?.configChanged).toBe(true);
    expect(changes[1]?.projectPaths).toEqual([projectPath]);
    expect(active).toBe(1);
    expect(maxActive).toBe(1);
    release?.();
    await delay(20);
    expect(active).toBe(0);
    watcher.close();
  });

  it('serializes the initial run and queues changes that arrive during it', async () => {
    const root = tempDir();
    const projectDir = join(root, 'projects');
    mkdirSync(projectDir, { recursive: true });
    const configPath = join(root, 'batch.json');
    const projectPath = join(projectDir, 'demo.journey.json');
    const fake = fakeWatch();
    const changes: BatchWatchChange[] = [];
    let active = 0;
    let maxActive = 0;
    let releaseInitial: (() => void) | undefined;
    const watcher = watchBatchFiles({
      configPath,
      loadProjects: () => [projectPath],
      initialRun: () => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        return new Promise<void>((resolve) => {
          releaseInitial = () => {
            active -= 1;
            resolve();
          };
        });
      },
      onChange: (change) => {
        changes.push(change);
        active += 1;
        maxActive = Math.max(maxActive, active);
        active -= 1;
      },
      debounceMs: 10,
      watchFactory: fake.factory,
    });
    await vi.waitFor(() => expect(active).toBe(1));

    // Watchers exist while the initial run is still in flight.
    fake.emit(projectDir, 'demo.journey.json');
    fake.emit(root, 'batch.json');
    await delay(30);
    expect(changes).toEqual([]);
    expect(active).toBe(1);

    releaseInitial?.();
    await vi.waitFor(() => expect(changes).toHaveLength(1));
    expect(changes[0]?.configChanged).toBe(true);
    expect(changes[0]?.projectPaths).toEqual([projectPath]);
    expect(maxActive).toBe(1);
    watcher.close();
  });

  it('cancels a pending debounce and ignores events after close', async () => {
    const root = tempDir();
    const projectDir = join(root, 'projects');
    mkdirSync(projectDir, { recursive: true });
    const configPath = join(root, 'batch.json');
    const projectPath = join(projectDir, 'demo.journey.json');
    const fake = fakeWatch();
    const changes: BatchWatchChange[] = [];
    const watcher = watchBatchFiles({
      configPath,
      loadProjects: () => [projectPath],
      onChange: (change) => {
        changes.push(change);
      },
      debounceMs: 20,
      watchFactory: fake.factory,
    });
    fake.emit(projectDir, 'demo.journey.json');
    watcher.close();
    await delay(35);
    fake.emit(projectDir, 'demo.journey.json');
    await delay(35);
    expect(changes).toEqual([]);
  });

  it('reports load and watch errors without crashing', () => {
    const root = tempDir();
    const errors: string[] = [];
    const watcher = watchBatchFiles({
      configPath: join(root, 'batch.json'),
      loadProjects: () => {
        throw new Error('config unreadable');
      },
      onChange: () => {},
      watchFactory: () => {
        throw new Error('watch denied');
      },
      onError: (error) => errors.push(error instanceof Error ? error.message : String(error)),
    });
    expect(errors).toEqual(['config unreadable', 'watch denied']);
    expect(watcher.watchedDirectories()).toEqual([]);
    watcher.close();
  });

  it('runs repeated application revisions one cycle at a time', async () => {
    const root = tempDir();
    const projectDir = join(root, 'projects');
    mkdirSync(projectDir, { recursive: true });
    const configPath = join(root, 'batch.json');
    const projectPath = join(projectDir, 'demo.journey.json');
    writeFileSync(configPath, '{}');
    writeFileSync(projectPath, '{}');
    const fake = fakeWatch();
    const revisions: string[][] = [];
    let active = 0;
    let maxActive = 0;
    const watcher = watchBatchFiles({
      configPath,
      loadProjects: () => [projectPath],
      onChange: async (change) => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        const revision = `rev-${revisions.length + 1}`;
        writeFileSync(projectPath, JSON.stringify({ revision }));
        await delay(10);
        revisions.push([...change.paths, revision]);
        active -= 1;
      },
      debounceMs: 5,
      watchFactory: fake.factory,
    });
    for (let revision = 1; revision <= 3; revision += 1) {
      const before = revisions.length;
      fake.emit(projectDir, 'demo.journey.json');
      await vi.waitFor(() => expect(revisions).toHaveLength(before + 1));
    }
    expect(revisions.map((entry) => entry.at(-1))).toEqual(['rev-1', 'rev-2', 'rev-3']);
    expect(maxActive).toBe(1);
    watcher.close();
  });

  it('survives an invalid config edit and records the next valid revision', async () => {
    const root = tempDir();
    const appDir = join(root, 'app');
    mkdirSync(appDir, { recursive: true });
    const configPath = join(root, 'batch.json');
    const projectPath = join(root, 'demo.journey.json');
    writeFileSync(configPath, '{}');
    const fake = fakeWatch();
    const changes: BatchWatchChange[] = [];
    const errors: string[] = [];
    let valid = true;
    const watchPaths = [appDir];
    const watcher = watchBatchFiles({
      configPath,
      loadProjects: () => {
        if (!valid) throw new Error('Batch config is invalid: burst load');
        return [projectPath];
      },
      loadWatchPaths: () => {
        if (!valid) throw new Error('Batch config is invalid: burst load');
        return watchPaths;
      },
      onChange: (change) => {
        changes.push(change);
      },
      onError: (error) => errors.push(error instanceof Error ? error.message : String(error)),
      debounceMs: 5,
      watchFactory: fake.factory,
    });
    expect(watcher.watchedDirectories()).toEqual([root, appDir].sort());

    valid = false;
    fake.emit(root, 'batch.json');
    await vi.waitFor(() => expect(changes).toHaveLength(1));
    expect(errors).toContain('Batch config is invalid: burst load');
    expect(changes[0]?.configChanged).toBe(true);
    // The invalid edit leaves the previous watchers in place.
    expect(watcher.watchedDirectories()).toEqual([root, appDir].sort());

    valid = true;
    fake.emit(root, 'batch.json');
    await vi.waitFor(() => expect(changes).toHaveLength(2));
    expect(changes[1]?.configChanged).toBe(true);
    expect(watcher.watchedDirectories()).toEqual([root, ...watchPaths].sort());
    watcher.close();
  });

  it('closes watchers and drops a queued rerun when closed during a cycle', async () => {
    const root = tempDir();
    const projectDir = join(root, 'projects');
    mkdirSync(projectDir, { recursive: true });
    const configPath = join(root, 'batch.json');
    const projectPath = join(projectDir, 'demo.journey.json');
    const fake = fakeWatch();
    const changes: BatchWatchChange[] = [];
    let release: (() => void) | undefined;
    const watcher = watchBatchFiles({
      configPath,
      loadProjects: () => [projectPath],
      onChange: (change) => {
        changes.push(change);
        return new Promise<void>((resolve) => {
          release = resolve;
        });
      },
      debounceMs: 5,
      watchFactory: fake.factory,
    });
    fake.emit(projectDir, 'demo.journey.json');
    await vi.waitFor(() => expect(changes).toHaveLength(1));
    fake.emit(projectDir, 'demo.journey.json');
    watcher.close();
    expect(watcher.watchedDirectories()).toEqual([]);
    expect(fake.directories()).toEqual([]);
    release?.();
    await delay(30);
    expect(changes).toHaveLength(1);
  });

  it('rejects a negative or non-integer debounce', () => {
    const root = tempDir();
    for (const debounceMs of [-1, 1.5]) {
      expect(() =>
        watchBatchFiles({
          configPath: join(root, 'batch.json'),
          loadProjects: () => [],
          onChange: () => {},
          debounceMs,
          watchFactory: fakeWatch().factory,
        }),
      ).toThrow(/Watch debounce must be a non-negative integer/);
    }
  });
});
