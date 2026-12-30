import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { projectSchema } from '@journey/protocol';
import {
  computeMediaCacheIdentity,
  DRIFT_REGENERATION_PLAN_KIND,
  planSelectiveRegeneration,
  regenerateSelectively,
} from './regeneration.js';
import { baseRunSpec, makeRun } from './test-helpers.js';

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'journey-drift-regen-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function project(
  overrides: {
    clickName?: string;
    summaryClick?: boolean;
    extraStep?: boolean;
    scrollOffsetY?: number;
    theme?: 'dark' | 'light';
  } = {},
) {
  const summarySteps = [
    { id: 'summary-nav', action: 'navigate', url: 'http://app.test/summary', scene: 'summary' },
    {
      id: 'summary-assert',
      action: 'assert',
      target: { strategy: 'css', selector: 'h1' },
      text: 'Summary',
      scene: 'summary',
    },
    ...(overrides.summaryClick
      ? [
          {
            id: 'summary-click',
            action: 'click',
            target: { strategy: 'role', role: 'button', name: 'Refresh' },
            scene: 'summary',
          },
        ]
      : []),
    { id: 'summary-wait', action: 'wait', durationMs: 100, scene: 'summary' },
  ];
  const detailSteps = [
    { id: 'detail-nav', action: 'navigate', url: 'http://app.test/detail', scene: 'detail' },
    {
      id: 'detail-click',
      action: 'click',
      target: { strategy: 'role', role: 'button', name: overrides.clickName ?? 'Show result' },
      scene: 'detail',
    },
    {
      id: 'detail-assert',
      action: 'assert',
      target: { strategy: 'css', selector: '#result' },
      text: 'Ready',
      scene: 'detail',
    },
    {
      id: 'detail-scroll',
      action: 'scroll',
      target: { strategy: 'css', selector: '#result' },
      offsetY: overrides.scrollOffsetY ?? 0,
      scene: 'detail',
    },
    { id: 'detail-wait', action: 'wait', durationMs: 100, scene: 'detail' },
    ...(overrides.extraStep
      ? [{ id: 'detail-extra', action: 'wait' as const, durationMs: 50, scene: 'detail' }]
      : []),
  ];
  return projectSchema.parse({
    schemaVersion: 1,
    name: 'Selective regeneration fixture',
    target: { url: 'http://app.test/' },
    presentation: {
      width: 640,
      height: 360,
      fps: 10,
      theme: overrides.theme ?? 'dark',
      motion: 'smooth',
    },
    steps: [...summarySteps, ...detailSteps],
  });
}

const sourceTimeline = {
  viewport: { width: 64, height: 36 },
  endedAtMs: 1_500,
  events: [
    { type: 'navigate' as const, tMs: 100, url: 'http://app.test/summary' },
    { type: 'wait' as const, tMs: 300, durationMs: 100 },
    { type: 'navigate' as const, tMs: 1_000, url: 'http://app.test/detail' },
    {
      type: 'click' as const,
      tMs: 1_100,
      x: 10,
      y: 10,
      box: null,
      label: 'Show result',
    },
    { type: 'wait' as const, tMs: 1_300, durationMs: 100 },
  ],
};

describe('selective regeneration planning', () => {
  it('reuses an independent scene and recaptures only the affected scene', () => {
    const oldProject = project();
    const newProject = project({ clickName: 'View result' });
    const plan = planSelectiveRegeneration(newProject, {
      sourceProject: oldProject as never,
      sourceTimeline,
      sourceRunId: 'source-run',
    });
    expect(plan.kind).toBe(DRIFT_REGENERATION_PLAN_KIND);
    expect(plan.mode).toBe('selective');
    expect(plan.affectedStepIds).toEqual(['detail-click']);
    expect(plan.scenes.map((scene) => [scene.sceneId, scene.action])).toEqual([
      ['summary', 'reuse'],
      ['detail', 'recapture'],
    ]);
    expect(plan.reusedSceneIds).toEqual(['summary']);
    expect(plan.recapturedSceneIds).toEqual(['detail']);
    expect(plan.ranges.map((range) => [range.action, range.fromStepId, range.toStepId])).toEqual([
      ['reuse', 'summary-nav', 'summary-wait'],
      ['recapture', 'detail-nav', 'detail-wait'],
    ]);
    expect(plan.rebuilt).toContain('video');
    expect(plan.mediaCacheIdentity).toMatch(/^[0-9a-f]{64}$/);
    const detail = plan.scenes[1]!;
    expect(detail.independentlyEstablishable).toBe(true);
    expect(
      detail.dependencies.find((dependency) => dependency.kind === 'navigation')?.satisfied,
    ).toBe(true);
    expect(
      detail.dependencies.find((dependency) => dependency.kind === 'prior-state')?.satisfied,
    ).toBe(true);
  });

  it('detects a changed scroll offset as an affected step in the detail scene', () => {
    const plan = planSelectiveRegeneration(project({ scrollOffsetY: 240 }), {
      sourceProject: project() as never,
      sourceTimeline,
    });
    expect(plan.mode).toBe('selective');
    expect(plan.affectedStepIds).toEqual(['detail-scroll']);
    expect(plan.scenes.map((scene) => [scene.sceneId, scene.action])).toEqual([
      ['summary', 'reuse'],
      ['detail', 'recapture'],
    ]);
  });

  it('requires full replay for project presentation changes and scene regrouping', () => {
    const presentationPlan = planSelectiveRegeneration(project({ theme: 'light' }), {
      sourceProject: project() as never,
      sourceTimeline,
    });
    expect(presentationPlan.mode).toBe('full-replay');
    expect(presentationPlan.reasons).toContain('project-configuration-changed');
    expect(presentationPlan.scenes.every((scene) => scene.reasons.length > 0)).toBe(true);

    const regrouped = project();
    (regrouped.steps[1] as Record<string, unknown>)['scene'] = 'detail';
    const regroupPlan = planSelectiveRegeneration(regrouped, {
      sourceProject: project() as never,
      sourceTimeline,
    });
    expect(regroupPlan.mode).toBe('full-replay');
    expect(regroupPlan.reasons).toContain('project-structure-changed');
    expect(regroupPlan.scenes.every((scene) => scene.reasons.length > 0)).toBe(true);
  });

  it('requires full replay when source scene boundaries are not supplied', () => {
    const plan = planSelectiveRegeneration(project({ clickName: 'View result' }), {
      sourceProject: project() as never,
    });
    expect(plan.mode).toBe('full-replay');
    expect(plan.reasons).toContain('timeline-boundary-unknown');
  });

  it('requires full replay when an earlier scene changed application state', () => {
    const oldProject = project({ summaryClick: true });
    const newProject = project({ summaryClick: true, clickName: 'View result' });
    const plan = planSelectiveRegeneration(newProject, {
      sourceProject: oldProject as never,
      sourceTimeline: {
        ...sourceTimeline,
        events: [
          userEvent('navigate', 100),
          userEvent('click', 250),
          userEvent('wait', 400),
          userEvent('navigate', 1000),
          userEvent('click', 1100),
          userEvent('wait', 1300),
        ],
      },
    });
    expect(plan.mode).toBe('full-replay');
    expect(plan.reasons).toContain('earlier-state-change');
    expect(plan.scenes[1]?.action).toBe('full-replay');
    expect(plan.reusedSceneIds).toEqual([]);
    expect(
      plan.scenes[1]?.dependencies.find((dep) => dep.kind === 'application-data')?.satisfied,
    ).toBe(false);
  });

  it('requires full replay for session state, missing navigation or structure changes', () => {
    const oldProject = project();
    const newProject = project({ clickName: 'View result' });
    const withSession = planSelectiveRegeneration(newProject, {
      sourceProject: oldProject as never,
      sourceTimeline,
      sessionState: true,
    });
    expect(withSession.mode).toBe('full-replay');
    expect(withSession.reasons).toContain('session-state');

    const noNavigation = projectSchema.parse({
      ...project(),
      steps: [
        {
          id: 'first-click',
          action: 'click',
          target: { strategy: 'role', role: 'button', name: 'Go' },
        },
        ...project().steps,
      ],
    });
    const noNavPlan = planSelectiveRegeneration(noNavigation, { affectedStepIds: ['first-click'] });
    expect(noNavPlan.mode).toBe('full-replay');
    expect(noNavPlan.reasons).toContain('scene-start-no-navigate');

    const structurePlan = planSelectiveRegeneration(project({ extraStep: true }), {
      sourceProject: oldProject as never,
      sourceTimeline,
    });
    expect(structurePlan.mode).toBe('full-replay');
    expect(structurePlan.reasons).toContain('project-structure-changed');
  });

  it('requires full replay when the source timeline cannot establish scene boundaries', () => {
    const plan = planSelectiveRegeneration(project({ clickName: 'View result' }), {
      sourceProject: project() as never,
      sourceTimeline: { ...sourceTimeline, events: [] },
    });
    expect(plan.mode).toBe('full-replay');
    expect(plan.reasons).toContain('timeline-boundary-unknown');
  });

  it('validates affected ids and rejects a no-change plan', () => {
    expect(() =>
      planSelectiveRegeneration(project(), { affectedStepIds: ['missing-step'] }),
    ).toThrow(/no step "missing-step"/);
    expect(() =>
      planSelectiveRegeneration(project(), {
        sourceProject: project() as never,
        sourceTimeline,
      }),
    ).toThrow(/No changed steps/);
  });
});

function userEvent(type: 'navigate' | 'click' | 'wait', tMs: number) {
  if (type === 'navigate') return { type, tMs, url: 'http://app.test/' };
  if (type === 'wait') return { type, tMs, durationMs: 100 };
  return { type, tMs, x: 10, y: 10, box: null, label: 'Go' };
}

describe('regeneration media identity and plan-only', () => {
  it('computes a stable cache identity from source frames, timeline and target project', async () => {
    const root = tempDir();
    const runDir = join(root, 'source');
    const steps = project().steps as unknown as Array<
      Record<string, unknown> & { id: string; action: string }
    >;
    makeRun(runDir, baseRunSpec({ steps, events: sourceTimeline.events, endedAtMs: 1_500 }));
    const oldIdentity = computeMediaCacheIdentity(runDir, project());
    const sameIdentity = computeMediaCacheIdentity(runDir, project());
    const changedIdentity = computeMediaCacheIdentity(
      runDir,
      project({ clickName: 'View result' }),
    );
    expect(oldIdentity).toBe(sameIdentity);
    expect(changedIdentity).not.toBe(oldIdentity);

    const planOnly = await regenerateSelectively({
      sourceRunDir: runDir,
      project: project({ clickName: 'View result' }),
      outDir: join(root, 'out'),
      planOnly: true,
    });
    expect(planOnly.mode).toBe('selective');
    expect(planOnly.runDir).toBeNull();
    expect(planOnly.plan.mediaCacheIdentity).toBe(changedIdentity);
  });

  it('does not create output or staging directories when pre-aborted', async () => {
    const root = tempDir();
    const runDir = join(root, 'source');
    const outDir = join(root, 'out');
    const steps = project().steps as unknown as Array<
      Record<string, unknown> & { id: string; action: string }
    >;
    makeRun(runDir, baseRunSpec({ steps, events: sourceTimeline.events, endedAtMs: 1_500 }));
    const controller = new AbortController();
    controller.abort();
    await expect(
      regenerateSelectively({
        sourceRunDir: runDir,
        project: project({ clickName: 'View result' }),
        outDir,
        signal: controller.signal,
      }),
    ).rejects.toThrow(/cancelled/i);
    expect(existsSync(outDir)).toBe(false);
    expect(readdirSync(root).filter((entry) => entry.includes('.partial-'))).toEqual([]);
  });

  it('refuses to replace an existing output directory without the replace option', async () => {
    const root = tempDir();
    const runDir = join(root, 'source');
    const outDir = join(root, 'out');
    const steps = project().steps as unknown as Array<
      Record<string, unknown> & { id: string; action: string }
    >;
    makeRun(runDir, baseRunSpec({ steps, events: sourceTimeline.events, endedAtMs: 1_500 }));
    makeRun(outDir, baseRunSpec());
    await expect(
      regenerateSelectively({
        sourceRunDir: runDir,
        project: project({ clickName: 'View result' }),
        outDir,
      }),
    ).rejects.toThrow(/already exists/i);
    expect(existsSync(join(outDir, 'frames.json'))).toBe(true);
    expect(readdirSync(root).filter((entry) => entry.includes('.partial-'))).toEqual([]);
  });
});
