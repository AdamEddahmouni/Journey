import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  FreshReplayPermissionError,
  aiProviderFromEnv,
  aiProviderName,
  applyRepairProposal,
  buildRepairProposal,
  compareRunToBaseline,
  createBaseline,
  createRecordingOptionsSnapshot,
  isProtectedWatchPath,
  planNarrativeDeterministic,
  planSelectiveRegeneration,
  readRecordingOptionsSnapshot,
  readRepairProject,
  redactDiagnosticText,
  resolveFreshReplayOptions,
  undoLastRepair,
} from '@journey/core';
import {
  PRESENTATION_PRESETS,
  captureViewportForPresentation,
  projectSchema,
  type JourneyProject,
} from '@journey/protocol';
import { createJourney } from '@journey/sdk';
import type {
  DiscoveredElement,
  DiscoveredPage,
  DiscoveryResult,
} from '../../packages/core/src/explorer/index.js';
import { baseRunSpec, makeRun } from '../../packages/core/src/drift/test-helpers.js';

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'journey-next-qualification-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function element(
  overrides: Partial<DiscoveredElement> & Pick<DiscoveredElement, 'role' | 'name'>,
): DiscoveredElement {
  return {
    text: overrides.name,
    sensitive: false,
    href: null,
    tag: 'button',
    inputType: null,
    disabled: false,
    inViewport: true,
    unique: true,
    targetable: true,
    nameTruncated: false,
    section: 'main',
    top: 100,
    state: {},
    ...overrides,
  };
}

function page(overrides: Partial<DiscoveredPage> & Pick<DiscoveredPage, 'url'>): DiscoveredPage {
  return {
    parentUrl: null,
    depth: 0,
    title: '',
    headings: [],
    headingDetails: [],
    landmarks: [],
    elements: [],
    links: [],
    dynamic: false,
    settleMs: 0,
    viewport: { width: 1440, height: 900 },
    ...overrides,
  };
}

function stepTarget(project: JourneyProject, id: string): unknown {
  const step = project.steps.find((entry) => entry.id === id);
  return step !== undefined && 'target' in step ? step.target : undefined;
}

function baseProject(): JourneyProject {
  const portrait = PRESENTATION_PRESETS.portrait;
  return projectSchema.parse({
    schemaVersion: 1,
    name: 'Qualification fixture',
    target: { url: 'http://app.test/' },
    presentation: {
      width: portrait.width,
      height: portrait.height,
      fps: 10,
      theme: 'dark',
      motion: 'smooth',
      captureViewport: { ...portrait.captureViewport },
    },
    steps: [
      {
        id: 'summary-nav',
        action: 'navigate',
        url: 'http://app.test/summary',
        scene: 'summary',
      },
      {
        id: 'summary-assert',
        action: 'assert',
        target: { strategy: 'css', selector: 'h1' },
        text: 'Summary',
        scene: 'summary',
      },
      { id: 'summary-wait', action: 'wait', durationMs: 100, scene: 'summary' },
      { id: 'detail-nav', action: 'navigate', url: 'http://app.test/detail', scene: 'detail' },
      {
        id: 'detail-click',
        action: 'click',
        target: { strategy: 'role', role: 'button', name: 'Show result' },
        scene: 'detail',
      },
      {
        id: 'detail-assert',
        action: 'assert',
        target: { strategy: 'css', selector: '#result' },
        text: 'Ready',
        scene: 'detail',
      },
      { id: 'detail-wait', action: 'wait', durationMs: 100, scene: 'detail' },
    ],
  });
}

const sourceTimeline = {
  viewport: { width: 1_080, height: 1_920 },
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

describe('combined 0.5.0 qualification', () => {
  it('keeps legacy project and manifest defaults while native presets carry viewports', () => {
    const legacy = projectSchema.parse({
      schemaVersion: 1,
      name: 'Legacy project',
      target: { url: 'http://app.test/' },
      presentation: {
        width: 1_920,
        height: 1_080,
        fps: 30,
        theme: 'dark',
        motion: 'smooth',
      },
      steps: [{ id: 'step-001', action: 'navigate', url: 'http://app.test/' }],
    });
    expect(legacy.presentation.captureViewport).toBeUndefined();
    expect(captureViewportForPresentation(legacy.presentation)).toEqual({
      width: 1_920,
      height: 1_080,
    });
    expect(readRecordingOptionsSnapshot(undefined)).toBeNull();
    const legacyReplay = resolveFreshReplayOptions(undefined);
    expect(legacyReplay).toMatchObject({
      headed: false,
      viewport: { width: 1_920, height: 1_080 },
      deviceScaleFactor: 2,
      noSideEffects: false,
      skipExport: false,
      allowConsequentialActions: false,
    });

    for (const name of ['portrait', 'square'] as const) {
      const preset = PRESENTATION_PRESETS[name];
      const project = projectSchema.parse({
        ...legacy,
        presentation: {
          ...legacy.presentation,
          width: preset.width,
          height: preset.height,
          captureViewport: { ...preset.captureViewport },
        },
      });
      expect(captureViewportForPresentation(project.presentation)).toEqual(preset.captureViewport);
      const snapshot = createRecordingOptionsSnapshot(
        { viewport: preset.captureViewport, pace: 'slow', theme: 'light' },
        'light',
      );
      expect(snapshot.viewport).toEqual(preset.captureViewport);
      const resolved = resolveFreshReplayOptions(snapshot);
      expect(resolved.viewport).toEqual(preset.captureViewport);
      expect(resolved.pace).toBe('slow');
      expect(resolved.theme).toBe('light');
    }
  });

  it('preserves repair presentation and safe replay options without inheriting sensitive grants', () => {
    const dir = tempDir();
    const project = baseProject();
    const projectPath = join(dir, 'source.journey.json');
    writeFileSync(projectPath, `${JSON.stringify(project, null, 2)}\n`);
    const sourceBefore = readFileSync(projectPath, 'utf8');

    const snapshot = createRecordingOptionsSnapshot(
      {
        theme: 'light',
        pace: 'slow',
        headed: true,
        viewport: PRESENTATION_PRESETS.portrait.captureViewport,
        deviceScaleFactor: 1.5,
        noSideEffects: true,
        allowRequests: ['POST http://app.test/api/orders'],
        allowConsequentialActions: true,
        storageState: '/private/secret-session.json',
      },
      'light',
    );
    const snapshotText = JSON.stringify(snapshot);
    expect(snapshot.sensitivePermissions).toEqual({
      allowConsequentialActions: true,
      allowRequests: true,
      storageState: true,
    });
    expect(snapshotText).not.toContain('secret-session');
    expect(snapshotText).not.toContain('http://app.test/api/orders');
    expect(snapshotText).not.toContain('CANARY');

    const saved = resolveFreshReplayOptions(snapshot);
    expect(saved).toMatchObject({
      theme: 'light',
      pace: 'slow',
      headed: true,
      viewport: { width: 1_080, height: 1_920 },
      deviceScaleFactor: 1.5,
      noSideEffects: true,
      allowConsequentialActions: false,
    });
    expect(saved.warnings.join(' ')).toContain('Consequential action permission');
    expect(saved.warnings.join(' ')).toContain('allowlist');
    expect(saved.warnings.join(' ')).toContain('session state');
    expect(() => resolveFreshReplayOptions(snapshot, { allowConsequentialActions: true })).toThrow(
      FreshReplayPermissionError,
    );
    expect(
      resolveFreshReplayOptions(snapshot, {
        allowConsequentialActions: true,
        confirmRenewedPermissions: true,
      }).allowConsequentialActions,
    ).toBe(true);

    const proposal = buildRepairProposal(readRepairProject(projectPath), {
      stepId: 'detail-click',
      target: { strategy: 'role', role: 'button', name: 'View result' },
      reason: 'The control was renamed.',
      now: new Date('2026-12-30T09:00:00.000Z'),
    });
    const repairedPath = join(dir, 'repaired.journey.json');
    applyRepairProposal(projectPath, proposal, {
      outPath: repairedPath,
      reviewer: 'Qualification Reviewer',
      now: new Date('2026-12-30T09:01:00.000Z'),
    });
    const repaired = projectSchema.parse(readRepairProject(repairedPath));
    expect(repaired.presentation).toEqual(project.presentation);
    expect(repaired.presentation.captureViewport).toEqual(
      PRESENTATION_PRESETS.portrait.captureViewport,
    );
    expect(stepTarget(repaired, 'detail-click')).toEqual({
      strategy: 'role',
      role: 'button',
      name: 'View result',
    });
    expect(readFileSync(projectPath, 'utf8')).toBe(sourceBefore);

    undoLastRepair(repairedPath, { reviewer: 'Qualification Reviewer' });
    const undone = projectSchema.parse(readRepairProject(repairedPath));
    expect(stepTarget(undone, 'detail-click')).toEqual({
      strategy: 'role',
      role: 'button',
      name: 'Show result',
    });
    expect(undone.presentation.captureViewport).toEqual(
      PRESENTATION_PRESETS.portrait.captureViewport,
    );
  });

  it('plans portrait selective regeneration and forces full replay for viewport or session changes', () => {
    const base = baseProject();
    const renamed = projectSchema.parse({
      ...base,
      steps: base.steps.map((step) =>
        step.id === 'detail-click'
          ? {
              ...step,
              target: { strategy: 'role', role: 'button', name: 'View result' },
            }
          : step,
      ),
    });
    const selective = planSelectiveRegeneration(renamed, {
      sourceProject: base as never,
      sourceTimeline,
      sourceRunId: 'source-run',
    });
    expect(selective.mode).toBe('selective');
    expect(selective.affectedStepIds).toContain('detail-click');
    expect(selective.reusedSceneIds).toContain('summary');
    expect(selective.recapturedSceneIds).toContain('detail');

    const square = PRESENTATION_PRESETS.square;
    const resized = projectSchema.parse({
      ...renamed,
      presentation: {
        ...renamed.presentation,
        width: square.width,
        height: square.height,
        captureViewport: { ...square.captureViewport },
      },
    });
    const resizedPlan = planSelectiveRegeneration(resized, {
      sourceProject: base as never,
      sourceTimeline,
      sourceRunId: 'source-run',
    });
    expect(resizedPlan.mode).toBe('full-replay');
    expect(resizedPlan.reasons).toContain('project-configuration-changed');

    const sessionPlan = planSelectiveRegeneration(renamed, {
      sourceProject: base as never,
      sourceTimeline,
      sourceRunId: 'source-run',
      sessionState: true,
    });
    expect(sessionPlan.mode).toBe('full-replay');
    expect(sessionPlan.reasons).toContain('session-state');
  });

  it('loads and compares a legacy run manifest without new recording or environment fields', async () => {
    const root = tempDir();
    const baseRun = join(root, 'base-run');
    const candidateRun = join(root, 'candidate-run');
    const baselineDir = join(root, 'baseline');
    makeRun(baseRun, baseRunSpec());
    makeRun(candidateRun, baseRunSpec());
    const legacyManifest = JSON.parse(readFileSync(join(baseRun, 'run.json'), 'utf8')) as Record<
      string,
      unknown
    >;
    expect(legacyManifest['environment']).toBeUndefined();
    expect(legacyManifest['recording']).toBeUndefined();

    const baseline = await createBaseline(baseRun, {
      outDir: baselineDir,
      now: new Date('2026-12-30T09:00:00.000Z'),
    });
    expect(baseline.kind).toBe('journey.drift.baseline');
    const comparison = await compareRunToBaseline(candidateRun, baselineDir, {
      now: new Date('2026-12-30T09:01:00.000Z'),
    });
    expect(comparison.ok).toBe(true);
    expect(comparison.classification).toBe('pass');
    expect(comparison.environment.mismatches).toEqual([]);
  });

  it('explains deterministic decisions on changed app links without leaking query secrets', () => {
    const home = page({
      url: 'http://localhost:3000/?access_token=CANARY_PAGE_TOKEN&tab=overview',
      title: 'Atlas home',
      headings: ['Atlas'],
      headingDetails: [{ text: 'Atlas', level: 1, top: 20 }],
      elements: [
        element({
          role: 'textbox',
          name: 'Notify alice@example.test',
          tag: 'input',
          inputType: 'text',
          top: 120,
        }),
        element({
          role: 'link',
          name: 'Pricing',
          href: 'http://localhost:3000/pricing?access_token=CANARY_LINK_TOKEN&view=plans',
          top: 220,
        }),
      ],
      links: ['http://localhost:3000/pricing?access_token=CANARY_LINK_TOKEN&view=plans'],
    });
    const pricing = page({
      url: 'http://localhost:3000/pricing?access_token=CANARY_LINK_TOKEN&view=plans',
      title: 'Pricing',
      headings: ['Plans'],
      headingDetails: [{ text: 'Plans', level: 1, top: 20 }],
      elements: [
        element({ role: 'button', name: 'Compare plans', top: 120 }),
        element({ role: 'button', name: 'Delete account', sensitive: true, top: 200 }),
      ],
    });
    const discovery: DiscoveryResult = {
      startUrl: home.url,
      pages: [home, pricing],
    };
    const narrative = planNarrativeDeterministic(discovery, 20, 'pricing');
    expect(narrative.diagnostics.interactions.length).toBeGreaterThan(0);
    expect(narrative.diagnostics.interactions.some((entry) => entry.decisionRule.length > 0)).toBe(
      true,
    );
    const serialized = JSON.stringify(narrative.diagnostics);
    expect(serialized).not.toContain('CANARY_PAGE_TOKEN');
    expect(serialized).not.toContain('CANARY_LINK_TOKEN');
    expect(serialized).not.toContain('alice@example.test');
  });

  it('keeps model-free planning usable when AI provider configuration is present', () => {
    const keys = ['JOURNEY_AI_PROVIDER', 'JOURNEY_AI_API_KEY', 'JOURNEY_AI_MODEL'] as const;
    const saved = new Map(keys.map((key) => [key, process.env[key]]));
    const originalFetch = globalThis.fetch;
    let fetchCalls = 0;
    process.env.JOURNEY_AI_PROVIDER = 'openai';
    process.env.JOURNEY_AI_API_KEY = 'sk-test-canary-not-real';
    process.env.JOURNEY_AI_MODEL = 'gpt-test';
    globalThis.fetch = (async () => {
      fetchCalls += 1;
      throw new Error('Unexpected network call during deterministic planning.');
    }) as typeof fetch;
    try {
      const provider = aiProviderFromEnv();
      expect(provider).not.toBeNull();
      if (provider) expect(aiProviderName(provider).toLowerCase()).toBe('openai');
      const capabilities = createJourney().capabilities();
      expect(capabilities.operations.planning).toEqual({
        modes: ['automatic', 'manual'],
        modelFree: true,
        aiProviders: false,
      });
      const discovery: DiscoveryResult = {
        startUrl: 'http://localhost:3000/',
        pages: [
          page({
            url: 'http://localhost:3000/',
            title: 'Settings',
            headings: ['Settings'],
            headingDetails: [{ text: 'Settings', level: 1, top: 20 }],
            elements: [
              element({
                role: 'tab',
                name: 'Billing settings',
                state: { selected: false },
                top: 80,
              }),
              element({ role: 'button', name: 'Save changes', top: 120 }),
              element({ role: 'button', name: 'Delete workspace', sensitive: true, top: 200 }),
            ],
          }),
        ],
      };
      const narrative = planNarrativeDeterministic(discovery, 8, 'overview');
      expect(narrative.steps.length).toBeGreaterThan(0);
      expect(
        narrative.steps.some((step) => step.action === 'click' && step.target !== undefined),
      ).toBe(true);
      expect(JSON.stringify(narrative.steps)).not.toContain('Delete workspace');
      expect(fetchCalls).toBe(0);
    } finally {
      globalThis.fetch = originalFetch;
      for (const key of keys) {
        const value = saved.get(key);
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  it('guards output paths and redacts diagnostics across combined boundaries', () => {
    const root = tempDir();
    const outputDir = join(root, 'output');
    const baselineDir = join(root, 'baseline');
    const reportPath = join(root, 'report.json');
    const protectedPaths = {
      outputDirs: [outputDir],
      baselineDirs: [baselineDir],
      reportPath,
    };
    expect(isProtectedWatchPath(join(outputDir, 'run', 'demo.mp4'), protectedPaths)).toBe(true);
    expect(isProtectedWatchPath(join(baselineDir, 'manifest.json'), protectedPaths)).toBe(true);
    expect(isProtectedWatchPath(`${reportPath}.tmp-123`, protectedPaths)).toBe(true);
    expect(isProtectedWatchPath(join(root, 'app', 'index.html'), protectedPaths)).toBe(false);
    expect(isProtectedWatchPath(join(outputDir, '..', 'staging', 'demo.mp4'), protectedPaths)).toBe(
      false,
    );

    const canary =
      'Bearer sk-canary-1234567890 mail alice@example.test url http://app.test/?access_token=CANARY_TOKEN';
    const redacted = redactDiagnosticText(canary);
    expect(redacted).not.toContain('sk-canary-1234567890');
    expect(redacted).not.toContain('alice@example.test');
    expect(redacted).not.toContain('CANARY_TOKEN');
    expect(redacted).toContain('[redacted]');
  });
});
