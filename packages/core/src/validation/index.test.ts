import { projectSchema, stepSchema, type JourneyStep } from '@journey/protocol';
import { describe, expect, it } from 'vitest';
import { isSensitiveField } from '../safety/index.js';
import { assertValidPlan, PlanValidationError, validateProject, validateSteps } from './index.js';

const target = 'http://localhost:3000';
const step = (value: unknown): JourneyStep => stepSchema.parse(value);
const navigate = step({ id: 'nav', action: 'navigate', url: target });
const codes = (steps: JourneyStep[], options = {}): string[] =>
  validateSteps(steps, { targetUrl: target, ...options }).map((issue) => issue.code);

describe('plan validation', () => {
  it('accepts a plan that starts at the application and stays inside it', () => {
    const plan = [
      navigate,
      step({ id: 'scroll', action: 'scroll', target: { strategy: 'heading', name: 'Features' } }),
      step({
        id: 'hover',
        action: 'hover',
        target: { strategy: 'role', role: 'button', name: 'Try it' },
      }),
    ];
    expect(validateSteps(plan, { targetUrl: target })).toEqual([]);
  });

  it('rejects an empty plan', () => {
    expect(codes([])).toContain('empty-plan');
  });

  it('requires a navigation before the first interaction', () => {
    const plan = [
      step({
        id: 'click',
        action: 'click',
        target: { strategy: 'role', role: 'button', name: 'Go' },
      }),
    ];
    expect(codes(plan)).toContain('missing-initial-navigation');
    expect(codes(plan, { requireInitialNavigation: false })).not.toContain(
      'missing-initial-navigation',
    );
    // A leading wait is harmless and stays valid.
    const waited = [
      step({ id: 'wait', action: 'wait', durationMs: 250 }),
      navigate,
      step({
        id: 'hover',
        action: 'hover',
        target: { strategy: 'role', role: 'button', name: 'Go' },
      }),
    ];
    expect(codes(waited)).not.toContain('missing-initial-navigation');
  });

  it('rejects navigation outside the approved origins', () => {
    const plan = [navigate, step({ id: 'away', action: 'navigate', url: 'http://evil.example/' })];
    expect(codes(plan)).toContain('unapproved-origin');
  });

  it('rejects duplicate step ids', () => {
    const plan = [navigate, step({ id: 'nav', action: 'wait', durationMs: 10 })];
    expect(codes(plan)).toContain('duplicate-step-id');
  });

  it('refuses consequential clicks unless explicitly allowed', () => {
    const plan = [
      navigate,
      step({
        id: 'send',
        action: 'click',
        target: { strategy: 'role', role: 'button', name: 'Send message' },
      }),
    ];
    const issues = validateSteps(plan, { targetUrl: target });
    const consequential = issues.find((issue) => issue.code === 'consequential-action');
    expect(consequential?.message).toMatch(/Refusing consequential action/);
    expect(codes(plan, { allowConsequentialActions: true })).not.toContain('consequential-action');
  });

  it('refuses typing into sensitive fields', () => {
    const plan = [
      navigate,
      step({
        id: 'card',
        action: 'type',
        target: { strategy: 'label', name: 'Card number' },
        text: '4242',
      }),
    ];
    expect(codes(plan)).toContain('sensitive-input');
    expect(isSensitiveField('Card number')).toBe(true);
    expect(isSensitiveField('Full name')).toBe(false);
  });

  it('rejects actions that a role cannot receive', () => {
    const plan = [
      navigate,
      step({
        id: 'type-tab',
        action: 'type',
        target: { strategy: 'role', role: 'tab', name: 'Settings' },
        text: 'x',
      }),
    ];
    expect(codes(plan)).toContain('unsupported-action-target');
  });

  it('bounds declared waits', () => {
    const plan = [navigate, step({ id: 'wait', action: 'wait', durationMs: 30_000 })];
    expect(codes(plan, { maxDurationMs: 20_000 })).toContain('too-long');
  });

  it('warns about redundant scrolls and weak assertions', () => {
    const plan = [
      navigate,
      step({ id: 's1', action: 'scroll', target: { strategy: 'heading', name: 'Features' } }),
      step({ id: 's2', action: 'scroll', target: { strategy: 'heading', name: 'Features' } }),
      step({ id: 'a1', action: 'assert', target: { strategy: 'heading', name: 'Features' } }),
    ];
    expect(codes(plan)).toEqual(expect.arrayContaining(['redundant-action', 'weak-assertion']));
  });

  it('rejects a keyframe after the step’s declared span', () => {
    const plan = [
      navigate,
      step({
        id: 'kf',
        action: 'click',
        target: { strategy: 'role', role: 'button', name: 'Open' },
        motion: {
          durationMs: 400,
          keyframes: [
            { atMs: 100, zoom: 1.2 },
            { atMs: 600, zoom: 1.4 },
          ],
        },
      }),
    ];
    expect(codes(plan)).toContain('keyframe-out-of-span');
  });

  it('warns that keyframes on a non-pointer action have no effect', () => {
    const plan = [
      navigate,
      step({
        id: 'wait',
        action: 'wait',
        durationMs: 500,
        motion: { keyframes: [{ atMs: 100, zoom: 1.2 }] },
      }),
    ];
    expect(codes(plan)).toContain('keyframe-ineffective');
  });

  it('accepts keyframes inside the span on a pointer action', () => {
    const plan = [
      navigate,
      step({
        id: 'kf',
        action: 'click',
        target: { strategy: 'role', role: 'button', name: 'Open' },
        motion: {
          durationMs: 800,
          keyframes: [
            { atMs: 0, zoom: 1 },
            { atMs: 400, cursorX: 100, cursorY: 200, easing: 'cubic' },
            { atMs: 800, zoom: 1.1 },
          ],
        },
      }),
    ];
    expect(codes(plan)).not.toContain('keyframe-out-of-span');
    expect(codes(plan)).not.toContain('keyframe-ineffective');
  });

  it('throws a readable error with the blocking issues', () => {
    expect(() => assertValidPlan([])).toThrow(PlanValidationError);
    try {
      assertValidPlan(
        [navigate, step({ id: 'away', action: 'navigate', url: 'http://evil.example/' })],
        {
          targetUrl: target,
        },
      );
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(PlanValidationError);
      expect((error as PlanValidationError).issues.map((issue) => issue.code)).toContain(
        'unapproved-origin',
      );
      expect((error as Error).message).toContain('The plan is not valid');
    }
  });
});

describe('presentation validation', () => {
  const project = (width: number, height: number) =>
    projectSchema.parse({
      schemaVersion: 1,
      name: 'Presentation',
      target: { url: target },
      presentation: { width, height, fps: 30, theme: 'dark', motion: 'smooth' },
      steps: [navigate],
    });

  it('accepts a stage the renderer can encode', () => {
    expect(validateProject(project(1_280, 720))).toEqual([]);
    expect(validateProject(project(1_920, 1_080))).toEqual([]);
  });

  it('rejects an unsupported stage before a browser starts', () => {
    expect(validateProject(project(1_921, 1_080)).map((issue) => issue.code)).toContain(
      'unsupported-presentation',
    );
    expect(validateProject(project(7_680, 4_320)).map((issue) => issue.code)).toContain(
      'unsupported-presentation',
    );
  });
});
