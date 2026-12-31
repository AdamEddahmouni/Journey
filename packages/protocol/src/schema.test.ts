import { describe, expect, it } from 'vitest';
import {
  ACTION_NAMES,
  PRESENTATION_PRESETS,
  captureViewportForPresentation,
  parseProject,
  safeParseProject,
} from './index.js';

const exampleProject = {
  schemaVersion: 1,
  name: 'Product demonstration',
  target: { url: 'http://localhost:3000' },
  presentation: {
    width: 1920,
    height: 1080,
    fps: 30,
    theme: 'dark',
    motion: 'smooth',
  },
  steps: [
    { id: 'step-001', action: 'navigate', url: 'http://localhost:3000' },
    {
      id: 'step-002',
      action: 'scroll',
      target: { strategy: 'heading', name: 'Features' },
    },
    {
      id: 'step-003',
      action: 'click',
      target: { strategy: 'role', role: 'button', name: 'Get started' },
      motion: { zoom: 1.3, durationMs: 600 },
    },
    { id: 'step-004', action: 'wait', durationMs: 1500 },
  ],
};

describe('presentation appearance (additive)', () => {
  const withAppearance = (appearance: Record<string, unknown>) => ({
    ...exampleProject,
    presentation: { ...exampleProject.presentation, ...appearance },
  });

  it('accepts stage and cursor options and round-trips them', () => {
    const project = parseProject(
      withAppearance({ stage: { background: 'grid', radius: 0 }, cursor: 'dot' }),
    );
    expect(project.presentation.stage).toEqual({ background: 'grid', radius: 0 });
    expect(project.presentation.cursor).toBe('dot');
  });

  it('keeps projects without appearance options valid and unchanged', () => {
    const project = parseProject(exampleProject);
    expect(project.presentation.stage).toBeUndefined();
    expect(project.presentation.cursor).toBeUndefined();
  });

  it('rejects unknown backgrounds, cursors and out-of-range radii', () => {
    expect(safeParseProject(withAppearance({ stage: { background: 'video' } })).success).toBe(
      false,
    );
    expect(safeParseProject(withAppearance({ cursor: 'hand' })).success).toBe(false);
    expect(safeParseProject(withAppearance({ stage: { radius: 49 } })).success).toBe(false);
  });
});

describe('scene transitions and pacing (additive)', () => {
  const withDirection = (direction: Record<string, unknown>) => ({
    ...exampleProject,
    presentation: { ...exampleProject.presentation, ...direction },
  });

  it('accepts a scene transition and subject-aware pacing overrides', () => {
    const project = parseProject(
      withDirection({
        sceneTransition: { kind: 'fade', durationMs: 600 },
        pacing: { camera: 'subject', cursor: 'deliberate' },
      }),
    );
    expect(project.presentation.sceneTransition).toEqual({ kind: 'fade', durationMs: 600 });
    expect(project.presentation.pacing).toEqual({ camera: 'subject', cursor: 'deliberate' });
  });

  it('keeps projects without direction settings valid and unchanged', () => {
    const project = parseProject(exampleProject);
    expect(project.presentation.sceneTransition).toBeUndefined();
    expect(project.presentation.pacing).toBeUndefined();
  });

  it('accepts partial pacing, cut transitions and omitted transition duration', () => {
    expect(parseProject(withDirection({ pacing: { camera: 'wide' } })).presentation.pacing).toEqual(
      {
        camera: 'wide',
      },
    );
    expect(
      parseProject(withDirection({ sceneTransition: { kind: 'cut' } })).presentation
        .sceneTransition,
    ).toEqual({ kind: 'cut' });
    expect(
      parseProject(withDirection({ sceneTransition: { kind: 'dip', durationMs: 100 } }))
        .presentation.sceneTransition,
    ).toEqual({ kind: 'dip', durationMs: 100 });
  });

  it('rejects unsupported transition kinds, durations and pacing values', () => {
    expect(safeParseProject(withDirection({ sceneTransition: { kind: 'spin' } })).success).toBe(
      false,
    );
    expect(
      safeParseProject(withDirection({ sceneTransition: { kind: 'fade', durationMs: 50 } }))
        .success,
    ).toBe(false);
    expect(
      safeParseProject(withDirection({ sceneTransition: { kind: 'fade', durationMs: 2_100 } }))
        .success,
    ).toBe(false);
    expect(safeParseProject(withDirection({ pacing: { camera: 'macro' } })).success).toBe(false);
    expect(safeParseProject(withDirection({ pacing: { cursor: 'instant' } })).success).toBe(false);
  });
});

describe('native capture viewport presets', () => {
  it('round-trips a portrait capture viewport and exports matching presets', () => {
    const project = parseProject({
      ...exampleProject,
      presentation: { ...exampleProject.presentation, ...PRESENTATION_PRESETS.portrait },
    });
    expect(project.presentation.width).toBe(1_080);
    expect(project.presentation.height).toBe(1_920);
    expect(project.presentation.captureViewport).toEqual({ width: 1_080, height: 1_920 });
    expect(PRESENTATION_PRESETS.portrait.width / PRESENTATION_PRESETS.portrait.height).toBeCloseTo(
      9 / 16,
      6,
    );
    expect(PRESENTATION_PRESETS.square.width).toBe(PRESENTATION_PRESETS.square.height);
  });

  it('defaults legacy projects to the 1920x1080 capture viewport', () => {
    const project = parseProject(exampleProject);
    expect(project.presentation.captureViewport).toBeUndefined();
    expect(captureViewportForPresentation(project.presentation)).toEqual({
      width: 1_920,
      height: 1_080,
    });
  });

  it('rejects odd, tiny or oversized capture viewports', () => {
    const withViewport = (captureViewport: unknown) => ({
      ...exampleProject,
      presentation: { ...exampleProject.presentation, captureViewport },
    });
    expect(safeParseProject(withViewport({ width: 1_081, height: 1_920 })).success).toBe(false);
    expect(safeParseProject(withViewport({ width: 1_080, height: 1_919 })).success).toBe(false);
    expect(safeParseProject(withViewport({ width: 318, height: 1_080 })).success).toBe(false);
    expect(safeParseProject(withViewport({ width: 3_840, height: 3_842 })).success).toBe(false);
    expect(safeParseProject(withViewport({ width: 1_080, height: 1_080 })).success).toBe(true);
  });
});

describe('project schema', () => {
  it('accepts the documented example project', () => {
    const project = parseProject(exampleProject);
    expect(project.steps).toHaveLength(4);
    expect(project.schemaVersion).toBe(1);
  });

  it('rejects unknown actions', () => {
    const result = safeParseProject({
      ...exampleProject,
      steps: [{ id: 'step-001', action: 'executeJavaScript', code: 'alert(1)' }],
    });
    expect(result.success).toBe(false);
  });

  it('rejects non-http targets', () => {
    const result = safeParseProject({
      ...exampleProject,
      target: { url: 'javascript:alert(1)' },
    });
    expect(result.success).toBe(false);
  });

  it('rejects an unknown ARIA role with a clear message', () => {
    const result = safeParseProject({
      ...exampleProject,
      steps: [
        {
          id: 'step-001',
          action: 'click',
          target: { strategy: 'role', role: 'buttn', name: 'Get started' },
        },
      ],
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues[0]?.message).toMatch(/Unknown ARIA role "buttn"/);
    }
  });

  it('keeps the action list closed', () => {
    expect(ACTION_NAMES).not.toContain('executeJavaScript');
    expect(ACTION_NAMES).toContain('click');
  });

  it('accepts an optional scene without requiring one', () => {
    const withScene = safeParseProject({
      ...exampleProject,
      steps: [
        { id: 'step-001', action: 'navigate', url: 'http://localhost:3000', scene: 'Introduction' },
      ],
    });
    expect(withScene.success).toBe(true);
    if (withScene.success) expect(withScene.data.steps[0]?.scene).toBe('Introduction');

    const tooLong = safeParseProject({
      ...exampleProject,
      steps: [
        { id: 'step-001', action: 'navigate', url: 'http://localhost:3000', scene: 'x'.repeat(61) },
      ],
    });
    expect(tooLong.success).toBe(false);
    // A v0.1.0 project without scenes stays valid.
    expect(safeParseProject(exampleProject).success).toBe(true);
  });
});

describe('motion keyframes (ADR 0004)', () => {
  const stepWithMotion = (motion: unknown) => ({
    ...exampleProject,
    steps: [
      {
        id: 'step-001',
        action: 'click',
        target: { strategy: 'role', role: 'button', name: 'Get started' },
        motion,
      },
    ],
  });

  it('accepts bounded, ordered keyframes and round-trips them', () => {
    const project = parseProject(
      stepWithMotion({
        zoom: 1.2,
        durationMs: 800,
        keyframes: [
          { atMs: 0, zoom: 1.0, easing: 'cubic' },
          { atMs: 400, zoom: 1.35, cursorX: 640, cursorY: 360 },
          { atMs: 800, zoom: 1.1, easing: 'minimum-jerk' },
        ],
      }),
    );
    const step = project.steps[0]!;
    expect(step.motion?.keyframes).toHaveLength(3);
    // Serialization and deserialization are lossless for the new field.
    const roundTripped = parseProject(JSON.parse(JSON.stringify(project)) as unknown);
    expect(roundTripped).toEqual(project);
    // A project without keyframes is unchanged.
    expect(parseProject(stepWithMotion({ zoom: 1.2 })).steps[0]?.motion?.keyframes).toBeUndefined();
  });

  it('rejects more keyframes than the bound', () => {
    const frames = Array.from({ length: 21 }, (_, index) => ({ atMs: index * 10, zoom: 1.1 }));
    const result = safeParseProject(stepWithMotion({ keyframes: frames }));
    expect(result.success).toBe(false);
  });

  it('rejects decreasing times', () => {
    const result = safeParseProject(
      stepWithMotion({
        keyframes: [
          { atMs: 200, zoom: 1.2 },
          { atMs: 100, zoom: 1.1 },
        ],
      }),
    );
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.some((issue) => /non-decreasing/.test(issue.message))).toBe(true);
    }
  });

  it('rejects a keyframe that sets nothing or half a cursor', () => {
    expect(safeParseProject(stepWithMotion({ keyframes: [{ atMs: 0 }] })).success).toBe(false);
    expect(
      safeParseProject(stepWithMotion({ keyframes: [{ atMs: 0, cursorX: 100 }] })).success,
    ).toBe(false);
  });

  it('rejects out-of-range values and unknown easings', () => {
    expect(safeParseProject(stepWithMotion({ keyframes: [{ atMs: 0, zoom: 2 }] })).success).toBe(
      false,
    );
    expect(
      safeParseProject(stepWithMotion({ keyframes: [{ atMs: 0, zoom: 1, easing: 'bounce' }] }))
        .success,
    ).toBe(false);
  });
});
