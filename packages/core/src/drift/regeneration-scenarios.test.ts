import {
  appendFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { projectSchema } from '@journey/protocol';
import {
  computeMediaCacheIdentity,
  planSelectiveRegeneration,
  regenerateSelectively,
} from './regeneration.js';
import { baseRunSpec, makeRun } from './test-helpers.js';

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'journey-drift-regen-scenarios-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

interface ScenarioProjectOverrides {
  theme?: 'dark' | 'light';
  motion?: 'smooth' | 'none';
  width?: number;
  height?: number;
  captureViewport?: { width: number; height: number };
  overviewText?: string;
  catalogText?: string;
  galleryText?: string;
  catalogNavUrl?: string;
  galleryScrollOffsetY?: number;
  settingsClickName?: string;
  reorderScenes?: boolean;
}

function scenarioProject(overrides: ScenarioProjectOverrides = {}) {
  const overviewSteps = [
    { id: 'overview-nav', action: 'navigate', url: 'http://app.test/overview', scene: 'overview' },
    {
      id: 'overview-assert',
      action: 'assert',
      target: { strategy: 'css', selector: 'h1' },
      text: overrides.overviewText ?? 'Overview',
      scene: 'overview',
    },
    { id: 'overview-wait', action: 'wait', durationMs: 100, scene: 'overview' },
  ];
  const catalogSteps = [
    {
      id: 'catalog-nav',
      action: 'navigate',
      url: overrides.catalogNavUrl ?? 'http://app.test/catalog',
      scene: 'catalog',
    },
    {
      id: 'catalog-assert',
      action: 'assert',
      target: { strategy: 'css', selector: 'h1' },
      text: overrides.catalogText ?? 'Catalog',
      scene: 'catalog',
    },
    { id: 'catalog-wait', action: 'wait', durationMs: 100, scene: 'catalog' },
  ];
  const gallerySteps = [
    { id: 'gallery-nav', action: 'navigate', url: 'http://app.test/gallery', scene: 'gallery' },
    {
      id: 'gallery-assert',
      action: 'assert',
      target: { strategy: 'css', selector: 'h1' },
      text: overrides.galleryText ?? 'Gallery',
      scene: 'gallery',
    },
    {
      id: 'gallery-scroll',
      action: 'scroll',
      target: { strategy: 'css', selector: '#gallery-list' },
      offsetY: overrides.galleryScrollOffsetY ?? 0,
      scene: 'gallery',
    },
    { id: 'gallery-wait', action: 'wait', durationMs: 100, scene: 'gallery' },
  ];
  const settingsSteps = [
    { id: 'settings-nav', action: 'navigate', url: 'http://app.test/settings', scene: 'settings' },
    {
      id: 'settings-click',
      action: 'click',
      target: {
        strategy: 'role',
        role: 'button',
        name: overrides.settingsClickName ?? 'Save settings',
      },
      scene: 'settings',
    },
    {
      id: 'settings-assert',
      action: 'assert',
      target: { strategy: 'css', selector: '#result' },
      text: 'Settings saved',
      scene: 'settings',
    },
    { id: 'settings-wait', action: 'wait', durationMs: 100, scene: 'settings' },
  ];
  const steps = overrides.reorderScenes
    ? [
        ...overviewSteps.slice(0, 1),
        ...catalogSteps,
        ...overviewSteps.slice(1),
        ...gallerySteps,
        ...settingsSteps,
      ]
    : [...overviewSteps, ...catalogSteps, ...gallerySteps, ...settingsSteps];
  return projectSchema.parse({
    schemaVersion: 1,
    name: 'Selective regeneration scenario fixture',
    target: { url: 'http://app.test/' },
    presentation: {
      width: overrides.width ?? 1280,
      height: overrides.height ?? 720,
      fps: 24,
      theme: overrides.theme ?? 'dark',
      motion: overrides.motion ?? 'smooth',
      ...(overrides.captureViewport === undefined
        ? {}
        : { captureViewport: overrides.captureViewport }),
    },
    steps,
  });
}

const scenarioTimeline = {
  viewport: { width: 1280, height: 720 },
  endedAtMs: 3_500,
  events: [
    { type: 'navigate' as const, tMs: 100, url: 'http://app.test/overview' },
    { type: 'wait' as const, tMs: 250, durationMs: 100 },
    { type: 'navigate' as const, tMs: 1_000, url: 'http://app.test/catalog' },
    { type: 'wait' as const, tMs: 1_150, durationMs: 100 },
    { type: 'navigate' as const, tMs: 1_900, url: 'http://app.test/gallery' },
    { type: 'wait' as const, tMs: 2_050, durationMs: 100 },
    { type: 'navigate' as const, tMs: 2_800, url: 'http://app.test/settings' },
    {
      type: 'click' as const,
      tMs: 3_000,
      x: 120,
      y: 180,
      box: null,
      label: 'Save settings',
    },
    { type: 'wait' as const, tMs: 3_200, durationMs: 100 },
  ],
};

function writeSourceRun(root: string, project: ReturnType<typeof scenarioProject>): string {
  const runDir = join(root, 'source');
  const steps = project.steps as unknown as Array<
    Record<string, unknown> & { id: string; action: string }
  >;
  makeRun(
    runDir,
    baseRunSpec({
      steps,
      events: scenarioTimeline.events,
      endedAtMs: scenarioTimeline.endedAtMs,
      width: 1280,
      height: 720,
      presentation: {
        width: 1280,
        height: 720,
        fps: 24,
        theme: 'dark',
        motion: 'smooth',
      },
    }),
  );
  return runDir;
}

function plan(target: ReturnType<typeof scenarioProject>, source = scenarioProject(), extra = {}) {
  return planSelectiveRegeneration(target, {
    sourceProject: source as never,
    sourceTimeline: scenarioTimeline,
    sourceRunId: 'scenario-source',
    ...extra,
  });
}

describe('selective regeneration scenario planning', () => {
  it('reuses untouched scenes and recaptures only changed independent scenes', () => {
    const source = scenarioProject();
    const target = scenarioProject({
      catalogText: 'Catalog v2',
      settingsClickName: 'Apply settings',
    });
    const result = plan(target, source);
    expect(result.mode).toBe('selective');
    expect(result.affectedStepIds).toEqual(['catalog-assert', 'settings-click']);
    expect(result.scenes.map((scene) => [scene.sceneId, scene.action])).toEqual([
      ['overview', 'reuse'],
      ['catalog', 'recapture'],
      ['gallery', 'reuse'],
      ['settings', 'recapture'],
    ]);
    expect(result.ranges.map((range) => [range.action, range.sceneIndexes])).toEqual([
      ['reuse', [0]],
      ['recapture', [1]],
      ['reuse', [2]],
      ['recapture', [3]],
    ]);
    expect(result.reusedSceneIds).toEqual(['overview', 'gallery']);
    expect(result.recapturedSceneIds).toEqual(['catalog', 'settings']);
    expect(result.mediaCacheIdentity).toMatch(/^[0-9a-f]{64}$/);
    for (const scene of result.scenes) {
      expect(scene.dependencies.every((dependency) => dependency.satisfied)).toBe(true);
    }
  });

  it('plans a large change set by recapturing every scene without reuse', () => {
    const source = scenarioProject();
    const target = scenarioProject({
      overviewText: 'Overview v2',
      catalogText: 'Catalog v2',
      galleryText: 'Gallery v2',
      galleryScrollOffsetY: 180,
      settingsClickName: 'Apply settings',
    });
    const result = plan(target, source);
    expect(result.mode).toBe('selective');
    expect(result.reusedSceneIds).toEqual([]);
    expect(result.recapturedSceneIds).toEqual(['overview', 'catalog', 'gallery', 'settings']);
    expect(result.scenes.every((scene) => scene.action === 'recapture')).toBe(true);
    expect(result.ranges).toHaveLength(1);
    expect(result.ranges[0]?.action).toBe('recapture');
  });

  it('treats a navigation URL change as an affected step in that scene only', () => {
    const source = scenarioProject();
    const target = scenarioProject({ catalogNavUrl: 'http://app.test/catalog?rev=2' });
    const result = plan(target, source);
    expect(result.mode).toBe('selective');
    expect(result.affectedStepIds).toEqual(['catalog-nav']);
    expect(result.scenes.map((scene) => scene.action)).toEqual([
      'reuse',
      'recapture',
      'reuse',
      'reuse',
    ]);
    expect(result.recapturedSceneIds).toEqual(['catalog']);
  });

  it('treats a scroll offset change as an affected step in that scene only', () => {
    const source = scenarioProject();
    const target = scenarioProject({ galleryScrollOffsetY: 180 });
    const result = plan(target, source);
    expect(result.mode).toBe('selective');
    expect(result.affectedStepIds).toEqual(['gallery-scroll']);
    expect(result.scenes.map((scene) => scene.action)).toEqual([
      'reuse',
      'reuse',
      'recapture',
      'reuse',
    ]);
  });

  it('supports portrait selective planning when source and target share the viewport', () => {
    const source = scenarioProject({
      width: 720,
      height: 1280,
      captureViewport: { width: 720, height: 1280 },
    });
    const target = scenarioProject({
      width: 720,
      height: 1280,
      captureViewport: { width: 720, height: 1280 },
      settingsClickName: 'Apply settings',
    });
    const result = plan(target, source);
    expect(result.mode).toBe('selective');
    expect(result.affectedStepIds).toEqual(['settings-click']);
    expect(result.recapturedSceneIds).toEqual(['settings']);
  });

  it('requires full replay for presentation, viewport and session-state uncertainty', () => {
    const source = scenarioProject();
    const motionChange = plan(scenarioProject({ motion: 'none' }), source);
    expect(motionChange.mode).toBe('full-replay');
    expect(motionChange.reasons).toContain('project-configuration-changed');
    expect(motionChange.reusedSceneIds).toEqual([]);

    const viewportChange = plan(
      scenarioProject({
        width: 720,
        height: 1280,
        captureViewport: { width: 720, height: 1280 },
      }),
      source,
    );
    expect(viewportChange.mode).toBe('full-replay');
    expect(viewportChange.reasons).toContain('project-configuration-changed');

    const sessionChange = plan(scenarioProject({ settingsClickName: 'Apply settings' }), source, {
      sessionState: true,
    });
    expect(sessionChange.mode).toBe('full-replay');
    expect(sessionChange.reasons).toContain('session-state');
    expect(sessionChange.scenes.every((scene) => scene.action === 'full-replay')).toBe(true);
  });

  it('requires full replay for project reordering', () => {
    const source = scenarioProject();
    const reordered = scenarioProject({
      reorderScenes: true,
      settingsClickName: 'Apply settings',
    });
    const result = plan(reordered, source);
    expect(result.mode).toBe('full-replay');
    expect(result.reasons).toContain('project-structure-changed');
    expect(result.recapturedSceneIds).toEqual([]);
  });

  it('requires full replay when an earlier scene contains a state-changing step', () => {
    const withCatalogClick = (settingsClickName: string) => {
      const base = scenarioProject({ settingsClickName });
      const steps = base.steps.map((step) =>
        step.id === 'catalog-wait'
          ? {
              id: 'catalog-click',
              action: 'click',
              target: { strategy: 'role', role: 'button', name: 'Refresh catalog' },
              scene: 'catalog',
            }
          : step,
      );
      return projectSchema.parse({ ...base, steps });
    };
    const source = withCatalogClick('Save settings');
    const target = withCatalogClick('Apply settings');
    const result = planSelectiveRegeneration(target, {
      sourceProject: source as never,
      sourceTimeline: scenarioTimeline,
    });
    expect(result.mode).toBe('full-replay');
    expect(result.reasons).toContain('earlier-state-change');
  });
});

describe('selective regeneration scenario artifacts and cache identity', () => {
  it('fails before writing output or staging when source artifacts are missing', async () => {
    const root = tempDir();
    const project = scenarioProject();
    const sourceRun = writeSourceRun(root, project);

    const missingTimeline = join(root, 'missing-timeline');
    makeRun(missingTimeline, baseRunSpec());
    unlinkSync(join(missingTimeline, 'timeline.json'));
    const outMissingTimeline = join(root, 'out-missing-timeline');
    await expect(
      regenerateSelectively({
        sourceRunDir: missingTimeline,
        project: scenarioProject({ settingsClickName: 'Apply settings' }),
        outDir: outMissingTimeline,
      }),
    ).rejects.toThrow(/missing timeline\.json/);
    expect(existsSync(outMissingTimeline)).toBe(false);

    const missingFrameRun = join(root, 'source-mutated');
    makeRun(missingFrameRun, baseRunSpec({ width: 1280, height: 720 }));
    const frames = JSON.parse(readFileSync(join(missingFrameRun, 'frames.json'), 'utf8')) as Array<{
      file: string;
    }>;
    unlinkSync(join(missingFrameRun, 'frames', frames[0]!.file));
    const outMissingFrame = join(root, 'out-missing-frame');
    await expect(
      regenerateSelectively({
        sourceRunDir: missingFrameRun,
        project: scenarioProject({ settingsClickName: 'Apply settings' }),
        outDir: outMissingFrame,
      }),
    ).rejects.toThrow(/Frame file not found/);
    expect(existsSync(outMissingFrame)).toBe(false);
    expect(readdirSync(root).filter((entry) => entry.includes('.partial-'))).toEqual([]);

    // The valid source run still plans without touching the filesystem output.
    const planOnly = await regenerateSelectively({
      sourceRunDir: sourceRun,
      project: scenarioProject({ settingsClickName: 'Apply settings' }),
      outDir: join(root, 'never-written'),
      planOnly: true,
    });
    expect(planOnly.mode).toBe('selective');
    expect(planOnly.runDir).toBeNull();
    expect(existsSync(join(root, 'never-written'))).toBe(false);
  });

  it('invalidates the media cache identity when target, timeline or source frames change', async () => {
    const root = tempDir();
    const project = scenarioProject();
    const sourceRun = writeSourceRun(root, project);
    const changed = scenarioProject({ settingsClickName: 'Apply settings' });
    const original = computeMediaCacheIdentity(sourceRun, project);
    const repeated = computeMediaCacheIdentity(sourceRun, project);
    expect(repeated).toBe(original);

    const targetChanged = computeMediaCacheIdentity(sourceRun, changed);
    expect(targetChanged).not.toBe(original);

    const frames = JSON.parse(readFileSync(join(sourceRun, 'frames.json'), 'utf8')) as Array<{
      file: string;
    }>;
    const framePath = join(sourceRun, 'frames', frames[0]!.file);
    appendFileSync(framePath, Buffer.from([0]));
    const frameChanged = computeMediaCacheIdentity(sourceRun, project);
    expect(frameChanged).not.toBe(original);

    const timelinePath = join(sourceRun, 'timeline.json');
    const timeline = JSON.parse(readFileSync(timelinePath, 'utf8')) as { endedAtMs: number };
    writeFileSync(
      timelinePath,
      `${JSON.stringify({ ...timeline, endedAtMs: timeline.endedAtMs + 1 })}\n`,
    );
    const timelineChanged = computeMediaCacheIdentity(sourceRun, project);
    expect(timelineChanged).not.toBe(frameChanged);

    const planOnly = await regenerateSelectively({
      sourceRunDir: sourceRun,
      project: changed,
      outDir: join(root, 'out'),
      planOnly: true,
    });
    expect(planOnly.plan.mediaCacheIdentity).toBe(computeMediaCacheIdentity(sourceRun, changed));
    expect(planOnly.plan.mediaCacheIdentity).not.toBe(targetChanged);
    expect(planOnly.mode).toBe('selective');
  });
});
