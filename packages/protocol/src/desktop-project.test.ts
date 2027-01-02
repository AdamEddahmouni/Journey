import { describe, expect, it } from 'vitest';
import {
  anyProjectSchema,
  describeDesktopStep,
  desktopProjectSchema,
  estimateDesktopStepDurationMs,
  parseAnyProject,
  projectSchema,
  safeParseAnyProject,
} from './index.js';

const desktopProject = {
  schemaVersion: 2,
  kind: 'desktop',
  name: 'Desktop session',
  target: { platform: 'windows', app: 'notepad.exe', viewport: { width: 1280, height: 720 } },
  presentation: { width: 1920, height: 1080, fps: 30, theme: 'dark', motion: 'smooth' },
  steps: [
    {
      id: 'a1',
      action: 'desktop',
      desktop: {
        kind: 'pointer',
        id: 'a1',
        gesture: { type: 'click', point: { x: 20, y: 30 }, button: 'left' },
      },
      atMs: 0,
      holdMs: 800,
      scene: 'notepad.exe',
      focus: { x: 0.1, y: 0.2, width: 0.3, height: 0.4 },
      description: 'click 20,30',
    },
  ],
};

describe('desktop project schema v2', () => {
  it('accepts a v2 desktop project and keeps v1 unchanged', () => {
    expect(desktopProjectSchema.safeParse(desktopProject).success).toBe(true);
    expect(anyProjectSchema.safeParse(desktopProject).success).toBe(true);
    const v1 = {
      schemaVersion: 1,
      name: 'Browser project',
      target: { url: 'http://localhost:3000' },
      presentation: { width: 1920, height: 1080, fps: 30, theme: 'dark', motion: 'smooth' },
      steps: [{ id: 'step-001', action: 'navigate', url: 'http://localhost:3000' }],
    };
    expect(parseAnyProject(v1)).toMatchObject({ schemaVersion: 1 });
  });

  it('old v1 readers reject v2 with an explicit schema error', () => {
    const result = projectSchema.safeParse(desktopProject);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues[0]?.path).toEqual(['schemaVersion']);
    }
  });

  it('rejects a malformed desktop step, focus region or action', () => {
    expect(safeParseAnyProject({ ...desktopProject, schemaVersion: 3 }).success).toBe(false);
    expect(
      safeParseAnyProject({
        ...desktopProject,
        steps: [{ ...desktopProject.steps[0], focus: { x: 1.2, y: 0, width: 0.4, height: 0.2 } }],
      }).success,
    ).toBe(false);
    expect(
      safeParseAnyProject({
        ...desktopProject,
        steps: [
          {
            ...desktopProject.steps[0],
            desktop: {
              kind: 'pointer',
              id: 'a1',
              gesture: { type: 'click', point: { x: 1, y: 1 }, button: 'middle' },
            },
          },
        ],
      }).success,
    ).toBe(true);
    expect(
      safeParseAnyProject({
        ...desktopProject,
        steps: [
          { ...desktopProject.steps[0], desktop: { kind: 'shell', id: 'a1', command: 'whoami' } },
        ],
      }).success,
    ).toBe(false);
  });

  it('rejects a live-only terminal action in a v2 desktop step', () => {
    const result = desktopProjectSchema.safeParse({
      ...desktopProject,
      steps: [
        {
          ...desktopProject.steps[0],
          desktop: {
            kind: 'terminal',
            id: 'a1',
            operation: 'command',
            command: 'pnpm test',
          },
        },
      ],
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues[0]?.path).toEqual(['steps', 0, 'desktop', 'kind']);
    }
  });

  it('describes desktop steps without including typed text', () => {
    const step = {
      ...desktopProject.steps[0]!,
      desktop: { kind: 'keys', id: 'a2', input: { type: 'text', text: 'secret-password' } },
      description: 'type text',
    };
    const parsed = desktopProjectSchema.parse({
      ...desktopProject,
      steps: [{ ...step, id: 'a2' }],
    });
    const projected = parsed.steps[0]!;
    expect(describeDesktopStep(projected)).toBe('type text');
    expect(JSON.stringify(describeDesktopStep(projected))).not.toContain('secret-password');
    expect(estimateDesktopStepDurationMs(projected)).toBe(800);
    expect(estimateDesktopStepDurationMs({ ...projected, holdMs: 1250 })).toBe(1250);
  });
});
