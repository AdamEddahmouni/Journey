import { describe, expect, it } from 'vitest';
import { ACTION_NAMES, parseProject, safeParseProject } from './index.js';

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
