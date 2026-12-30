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
import { basename, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBaseline, compareRunToBaseline } from '../drift/baseline.js';
import { readRun } from '../drift/run.js';
import { planSelectiveRegeneration, regenerateSelectively } from '../drift/regeneration.js';
import type { DriftComparison } from '../drift/types.js';
import {
  NAV_STEP,
  CLICK_STEP,
  TEST_PRESENTATION,
  baseRunSpec,
  makeRun,
} from '../drift/test-helpers.js';
import { recordProject, type RecordResult } from '../replay/index.js';
import {
  isProtectedWatchPath,
  runWatchDriftCycle,
  runWatchDriftOnce,
  watchDriftBatch,
  type WatchDriftDependencies,
  type WatchDriftItem,
} from './watch-drift.js';
import { watchBatchFiles, type DirectoryWatcher, type WatchFactory } from './watch.js';

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'journey-watch-drift-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function baseProject(): unknown {
  return {
    schemaVersion: 1,
    name: 'Synthetic app',
    target: { url: 'http://app.test/' },
    presentation: TEST_PRESENTATION,
    steps: [NAV_STEP, CLICK_STEP],
  };
}

function changedProject(): unknown {
  return {
    ...(baseProject() as Record<string, unknown>),
    steps: [
      NAV_STEP,
      {
        id: 'step-002',
        action: 'click',
        target: { strategy: 'role', role: 'button', name: 'View result' },
      },
    ],
  };
}

function writeProject(path: string, value: unknown): string {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
  return path;
}

async function setupBaseline(root: string, outputDir: string, baselineDir: string): Promise<void> {
  const sourceDir = join(outputDir, 'source-run');
  makeRun(sourceDir, baseRunSpec({ runId: 'source-run' }));
  await createBaseline(sourceDir, { outDir: baselineDir });
}

let recordCounter = 0;

function fakeRecordResult(runDir: string, video: boolean): RecordResult {
  return {
    runDir,
    videoPath: video ? join(runDir, 'demo.mp4') : null,
    durationMs: video ? 1_200 : 0,
    frameCount: 3,
    output: video ? { width: 64, height: 36, fps: 10, frames: 3 } : null,
    recoveries: [],
  };
}

const fakeRecord = vi.fn(async (project: unknown, options: { outputDir: string }) => {
  recordCounter += 1;
  const runDir = join(options.outputDir, `recorded-${recordCounter}`);
  makeRun(runDir, baseRunSpec({ runId: basename(runDir) }));
  return fakeRecordResult(runDir, true);
}) as unknown as WatchDriftDependencies['record'];

const fakeRegenerate = vi.fn(
  async (options: {
    sourceRunDir: string;
    outDir: string;
    project?: unknown;
    affectedStepIds?: readonly string[];
  }) => {
    const source = readRun(options.sourceRunDir);
    const plan = planSelectiveRegeneration(options.project, {
      sourceProject: source.project,
      sourceTimeline: source.timeline,
      sourceRunId: source.runId,
      affectedStepIds: options.affectedStepIds,
    });
    makeRun(options.outDir, baseRunSpec({ runId: basename(options.outDir) }));
    return {
      mode: 'selective' as const,
      plan,
      runDir: options.outDir,
      videoPath: join(options.outDir, 'demo.mp4'),
      regenerationPath: join(options.outDir, 'regeneration.json'),
      timings: {
        totalMs: 10,
        captureMs: 4,
        exportMs: 6,
        renderMs: 5,
        encodeMs: 1,
        reusedFrames: 1,
        recapturedFrames: 2,
        reusedEvents: 1,
        recapturedEvents: 2,
        recapturedScenes: ['detail'],
      },
      fallbackReason: null,
    };
  },
) as unknown as WatchDriftDependencies['regenerate'];

describe('drift-aware watch cycle', () => {
  it('records and compares a fresh run against an existing baseline in one pass', async () => {
    const root = tempDir();
    const outputDir = join(root, 'runs');
    const baselineDir = join(root, 'baseline');
    const projectPath = writeProject(join(root, 'demo.journey.json'), baseProject());
    mkdirSync(outputDir, { recursive: true });
    await setupBaseline(root, outputDir, baselineDir);
    const compare = vi.fn(compareRunToBaseline);
    const item: WatchDriftItem = {
      id: 'demo',
      projectPath,
      outputDir,
      baselineDir,
    };
    const report = await runWatchDriftOnce({
      items: [item],
      dependencies: {
        record: fakeRecord as unknown as typeof recordProject,
        compare,
        regenerate: fakeRegenerate as unknown as typeof regenerateSelectively,
      },
      now: () => new Date('2026-12-30T00:00:00.000Z'),
    });
    expect(report.ok).toBe(true);
    expect(report.total).toBe(1);
    expect(report.completed).toBe(1);
    expect(report.failed).toBe(0);
    expect(report.driftDetected).toBe(0);
    const result = report.items[0]!;
    expect(result.status).toBe('completed');
    expect(result.action).toBe('record');
    expect(result.outcome).toBe('recaptured');
    expect(result.baselineAccepted).toBe(false);
    expect(result.requiresReview).toBe(false);
    expect(result.projectChanged).toBe(false);
    expect(result.drift?.classification).toBe('pass');
    expect(result.drift?.requiresReview).toBe(false);
    expect(result.run?.videoPath).toContain('demo.mp4');
    expect(result.notes).toContain('baseline-review-required-for-changes');
    expect(compare).toHaveBeenCalledTimes(1);
    expect(compare.mock.calls[0]?.[1]).toBe(baselineDir);
  });

  it('uses selective regeneration for a project-only edit and compares the result', async () => {
    const root = tempDir();
    const outputDir = join(root, 'runs');
    const baselineDir = join(root, 'baseline');
    const projectPath = writeProject(join(root, 'demo.journey.json'), baseProject());
    mkdirSync(outputDir, { recursive: true });
    await setupBaseline(root, outputDir, baselineDir);
    writeProject(projectPath, changedProject());
    const regenerate = vi.fn(fakeRegenerate);
    const record = vi.fn(fakeRecord);
    const report = await runWatchDriftOnce({
      items: [{ id: 'demo', projectPath, outputDir, baselineDir }],
      dependencies: {
        record: record as unknown as typeof recordProject,
        regenerate: regenerate as unknown as typeof regenerateSelectively,
      },
    });
    expect(record).not.toHaveBeenCalled();
    expect(regenerate).toHaveBeenCalledTimes(1);
    const options = regenerate.mock.calls[0]?.[0];
    expect(options?.sourceRunDir).toBe(join(outputDir, 'source-run'));
    expect(options?.affectedStepIds).toContain('step-002');
    const result = report.items[0]!;
    expect(result.status).toBe('completed');
    expect(result.action).toBe('regenerate');
    expect(result.outcome).toBe('regenerated');
    expect(result.projectChanged).toBe(true);
    expect(result.baselineAccepted).toBe(false);
    expect(result.regeneration?.mode).toBe('selective');
    expect(result.regeneration?.affectedStepIds).toContain('step-002');
    expect(result.drift?.classification).toBe('pass');
    expect(report.ok).toBe(true);
  });

  it('skips a project event when the project content did not change', async () => {
    const root = tempDir();
    const outputDir = join(root, 'runs');
    const baselineDir = join(root, 'baseline');
    const projectPath = writeProject(join(root, 'demo.journey.json'), baseProject());
    mkdirSync(outputDir, { recursive: true });
    await setupBaseline(root, outputDir, baselineDir);
    const record = vi.fn(fakeRecord);
    const regenerate = vi.fn(fakeRegenerate);
    const before = readdirSync(outputDir).sort();
    const report = await runWatchDriftCycle({
      items: [{ id: 'demo', projectPath, outputDir, baselineDir }],
      trigger: {
        applicationChanged: false,
        projectChanged: true,
        configChanged: false,
        paths: [projectPath],
      },
      mode: 'watch',
      cycle: 2,
      dependencies: {
        record: record as unknown as typeof recordProject,
        regenerate: regenerate as unknown as typeof regenerateSelectively,
      },
    });
    expect(record).not.toHaveBeenCalled();
    expect(regenerate).not.toHaveBeenCalled();
    expect(report.items[0]?.status).toBe('completed');
    expect(report.items[0]?.outcome).toBe('unchanged');
    expect(report.items[0]?.notes).toContain('project-unchanged');
    expect(report.ok).toBe(true);
    expect(readdirSync(outputDir).sort()).toEqual(before);
  });

  it('reports meaningful drift for review and never accepts the baseline', async () => {
    const root = tempDir();
    const outputDir = join(root, 'runs');
    const baselineDir = join(root, 'baseline');
    const projectPath = writeProject(join(root, 'demo.journey.json'), baseProject());
    mkdirSync(outputDir, { recursive: true });
    await setupBaseline(root, outputDir, baselineDir);
    const comparison = {
      ok: false,
      classification: 'target-loss',
      code: 'drift.target-loss',
      differences: [{ stepId: 'step-002', classification: 'target-loss' }],
      alignment: {
        targetChangedStepIds: ['step-002'],
        missingStepIds: [],
        addedStepIds: [],
      },
      environment: { mismatches: [] },
    } as unknown as DriftComparison;
    const compare = vi.fn(async () => comparison);
    const report = await runWatchDriftOnce({
      items: [{ id: 'demo', projectPath, outputDir, baselineDir }],
      dependencies: {
        record: fakeRecord as unknown as typeof recordProject,
        compare: compare as unknown as typeof compareRunToBaseline,
        regenerate: fakeRegenerate as unknown as typeof regenerateSelectively,
      },
    });
    const result = report.items[0]!;
    expect(result.status).toBe('completed');
    expect(result.outcome).toBe('drift-detected');
    expect(result.requiresReview).toBe(true);
    expect(result.baselineAccepted).toBe(false);
    expect(result.drift?.targetChangedStepIds).toEqual(['step-002']);
    expect(report.driftDetected).toBe(1);
    expect(report.ok).toBe(false);
    // No accept call exists in this workflow; baseline files were untouched.
    const baseline = JSON.parse(readFileSync(join(baselineDir, 'baseline.json'), 'utf8')) as {
      digest: string;
    };
    expect(baseline.digest).toBeTruthy();
    expect(existsSync(join(baselineDir, 'review.json'))).toBe(false);
  });

  it('reports per-item failures without stopping other items and never creates a missing baseline', async () => {
    const root = tempDir();
    const outputDir = join(root, 'runs');
    const missingBaseline = join(root, 'missing-baseline');
    const goodProject = writeProject(join(root, 'good.journey.json'), baseProject());
    const report = await runWatchDriftOnce({
      items: [
        { id: 'missing-project', projectPath: join(root, 'nope.json'), outputDir },
        { id: 'good', projectPath: goodProject, outputDir },
        {
          id: 'missing-baseline',
          projectPath: goodProject,
          outputDir,
          baselineDir: missingBaseline,
        },
      ],
      dependencies: {
        record: fakeRecord as unknown as typeof recordProject,
        regenerate: fakeRegenerate as unknown as typeof regenerateSelectively,
      },
    });
    expect(report.total).toBe(3);
    expect(report.completed).toBe(1);
    expect(report.failed).toBe(2);
    expect(report.ok).toBe(false);
    expect(report.items[0]?.error).toContain('Project file not found');
    expect(report.items[1]?.outcome).toBe('recorded');
    expect(report.items[2]?.status).toBe('failed');
    expect(report.items[2]?.error).toMatch(/baseline/i);
    expect(report.items[2]?.baselineAccepted).toBe(false);
    expect(existsSync(missingBaseline)).toBe(false);
  });

  it('marks items cancelled when the signal is already aborted', async () => {
    const root = tempDir();
    const outputDir = join(root, 'runs');
    const projectPath = writeProject(join(root, 'demo.journey.json'), baseProject());
    const controller = new AbortController();
    controller.abort();
    const report = await runWatchDriftOnce({
      items: [{ id: 'demo', projectPath, outputDir }],
      signal: controller.signal,
      dependencies: { record: fakeRecord as unknown as typeof recordProject },
    });
    expect(report.ok).toBe(false);
    expect(report.cancelled).toBe(true);
    expect(report.skipped).toBe(1);
    expect(report.items[0]?.outcome).toBe('cancelled');
    expect(report.items[0]?.baselineAccepted).toBe(false);
  });
});

interface FakeWatch {
  factory: WatchFactory;
  emit(directory: string, filename: string | null): void;
}

function fakeWatch(): FakeWatch {
  const listeners = new Map<string, Set<(filename: string | null) => void>>();
  return {
    factory: (directory, listener): DirectoryWatcher => {
      const set = listeners.get(directory) ?? new Set();
      set.add(listener);
      listeners.set(directory, set);
      return {
        close: () => {
          set.delete(listener);
        },
      };
    },
    emit(directory, filename): void {
      for (const listener of [...(listeners.get(directory) ?? [])]) listener(filename);
    },
  };
}

describe('watchDriftBatch safeguards', () => {
  it('ignores generated output and report feedback and records application changes once', async () => {
    const root = tempDir();
    const appDir = join(root, 'app');
    const outputDir = join(root, 'runs');
    const reportsDir = join(root, 'reports');
    mkdirSync(appDir, { recursive: true });
    mkdirSync(outputDir, { recursive: true });
    mkdirSync(reportsDir, { recursive: true });
    const projectPath = writeProject(join(root, 'demo.journey.json'), baseProject());
    const reportPath = join(appDir, 'watch-report.json');
    const fake = fakeWatch();
    const record = vi.fn(fakeRecord);
    const cycles: number[] = [];
    const handle = watchDriftBatch({
      configPath: join(root, 'batch.json'),
      loadItems: () => [{ id: 'demo', projectPath, outputDir }],
      loadWatchPaths: () => [appDir],
      extraWatchPaths: [outputDir],
      reportPath,
      debounceMs: 5,
      watchFactory: fake.factory,
      dependencies: {
        record: record as unknown as typeof recordProject,
        regenerate: fakeRegenerate as unknown as typeof regenerateSelectively,
      },
      onCycle: (report) => cycles.push(report.cycle),
    });
    await vi.waitFor(() => expect(cycles).toEqual([1]));
    expect(handle.watchedDirectories()).toEqual([root, appDir].sort());
    expect(record).toHaveBeenCalledTimes(1);

    // Output directory events and report-file writes must not schedule cycles.
    fake.emit(outputDir, 'recorded-1');
    fake.emit(outputDir, 'anything.json');
    fake.emit(appDir, 'watch-report.json');
    fake.emit(appDir, 'watch-report.json.tmp-123');
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(cycles).toEqual([1]);
    expect(record).toHaveBeenCalledTimes(1);

    // A real application file event records exactly one new cycle.
    fake.emit(appDir, 'index.html');
    await vi.waitFor(() => expect(cycles).toEqual([1, 2]));
    expect(record).toHaveBeenCalledTimes(2);
    expect(existsSync(reportPath)).toBe(true);
    const report = JSON.parse(readFileSync(reportPath, 'utf8')) as {
      cycle: number;
      trigger: { applicationChanged: boolean };
    };
    expect(report.cycle).toBe(2);
    expect(report.trigger.applicationChanged).toBe(true);
    handle.close();
    await handle.idle();
    expect(handle.watchedDirectories()).toEqual([]);
  });

  it('filters protected watch paths and reports invalid config edits as a failed cycle', async () => {
    const root = tempDir();
    const outputDir = join(root, 'runs');
    const projectPath = writeProject(join(root, 'demo.journey.json'), baseProject());
    mkdirSync(outputDir, { recursive: true });
    const errors: unknown[] = [];
    const reports: { ok: boolean; error?: string }[] = [];
    const fake = fakeWatch();
    let valid = false;
    const handle = watchDriftBatch({
      configPath: join(root, 'batch.json'),
      loadItems: () => {
        if (!valid) throw new Error('Batch config is invalid: schemaVersion');
        return [{ id: 'demo', projectPath, outputDir }];
      },
      extraWatchPaths: [outputDir],
      debounceMs: 5,
      watchFactory: fake.factory,
      dependencies: { record: fakeRecord as unknown as typeof recordProject },
      onCycle: (report) => reports.push(report),
      onError: (error) => errors.push(error),
    });
    await vi.waitFor(() => expect(reports.length).toBeGreaterThanOrEqual(1));
    expect(reports[0]?.ok).toBe(false);
    expect(reports[0]?.error).toContain('Batch config is invalid');
    expect(handle.watchedDirectories().includes(outputDir)).toBe(false);
    // Output-only events are ignored before a valid config is available.
    fake.emit(outputDir, 'file.txt');
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(reports).toHaveLength(1);
    valid = true;
    fake.emit(root, 'batch.json');
    await vi.waitFor(() => expect(reports.length).toBeGreaterThanOrEqual(2));
    expect(reports[reports.length - 1]?.ok).toBe(true);
    expect(errors.length).toBeGreaterThanOrEqual(0);
    handle.close();
    await handle.idle();
  });

  it('protects output, baseline and report paths', () => {
    const root = tempDir();
    const protectedPaths = {
      outputDirs: [join(root, 'runs')],
      baselineDirs: [join(root, 'baseline')],
      reportPath: join(root, 'app', 'watch-report.json'),
    };
    expect(isProtectedWatchPath(join(root, 'runs', 'x.json'), protectedPaths)).toBe(true);
    expect(isProtectedWatchPath(join(root, 'baseline', 'frames', 'a.png'), protectedPaths)).toBe(
      true,
    );
    expect(isProtectedWatchPath(join(root, 'app', 'watch-report.json'), protectedPaths)).toBe(true);
    expect(isProtectedWatchPath(join(root, 'app', 'watch-report.json.tmp-1'), protectedPaths)).toBe(
      true,
    );
    expect(isProtectedWatchPath(join(root, 'app', 'index.html'), protectedPaths)).toBe(false);
  });

  it('caps pending paths without dropping the scheduled cycle', async () => {
    const root = tempDir();
    const appDir = join(root, 'app');
    mkdirSync(appDir, { recursive: true });
    const configPath = join(root, 'batch.json');
    const projectPath = join(root, 'demo.journey.json');
    writeFileSync(configPath, '{}');
    writeFileSync(projectPath, '{}');
    const fake = fakeWatch();
    const errors: unknown[] = [];
    const changes: number[] = [];
    const watcher = watchBatchFiles({
      configPath,
      loadProjects: () => [projectPath],
      loadWatchPaths: () => [appDir],
      debounceMs: 5,
      watchFactory: fake.factory,
      maxPendingPaths: 2,
      onChange: (change) => {
        changes.push(change.watchPaths.length);
      },
      onError: (error) => errors.push(error),
    });
    fake.emit(appDir, 'a.html');
    fake.emit(appDir, 'b.html');
    fake.emit(appDir, 'c.html');
    fake.emit(appDir, 'd.html');
    await vi.waitFor(() => expect(changes).toHaveLength(1));
    expect(errors.some((error) => String(error).includes('pending change set'))).toBe(true);
    expect(changes[0]).toBeLessThanOrEqual(2);
    watcher.close();
  });
});
