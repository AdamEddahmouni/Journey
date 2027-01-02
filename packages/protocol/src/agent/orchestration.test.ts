import { describe, expect, it } from 'vitest';
import {
  anyProjectSchema,
  orchestrationSchema as fromEntry,
  parseOrchestration,
  safeParseOrchestration,
} from '../index.js';
import { agentSessionSchema } from './session.js';
import { agentTaskSchema } from './task.js';
import { orchestrationSchema } from './orchestration.js';

const terminalTarget = {
  id: 'shell',
  family: 'terminal',
  profileId: 'dev-shell',
  allowCommands: ['pnpm test', 'pnpm build'],
};

const orchestration = {
  schemaVersion: 1,
  kind: 'orchestration',
  id: 'release-demo',
  name: 'Release demo refresh',
  createdAt: '2026-12-31T00:00:00.000Z',
  targets: [terminalTarget],
  steps: [
    { type: 'playback', id: 'intro', project: { id: 'browser-demo', schemaVersion: 1 } },
    {
      type: 'terminal',
      id: 'run-tests',
      target: 'shell',
      action: { operation: 'command', command: 'pnpm test' },
    },
  ],
};

describe('orchestrationSchema', () => {
  it('accepts a document with playback and terminal steps', () => {
    const parsed = orchestrationSchema.parse(orchestration);
    expect(parsed.failurePolicy).toBe('stop');
    expect(parsed.steps).toHaveLength(2);
    expect(parseOrchestration(orchestration)).toMatchObject({ kind: 'orchestration' });
    expect(safeParseOrchestration(orchestration).success).toBe(true);
    expect(fromEntry).toBe(orchestrationSchema);
  });

  it('accepts an explicit continue policy and rejects unknown policies', () => {
    expect(
      orchestrationSchema.parse({ ...orchestration, failurePolicy: 'continue' }).failurePolicy,
    ).toBe('continue');
    expect(
      orchestrationSchema.safeParse({ ...orchestration, failurePolicy: 'retry' }).success,
    ).toBe(false);
  });

  it('is an execution document, never a project, session or task', () => {
    expect(anyProjectSchema.safeParse(orchestration).success).toBe(false);
    expect(agentSessionSchema.safeParse(orchestration).success).toBe(false);
    expect(agentTaskSchema.safeParse(orchestration).success).toBe(false);
  });

  it('rejects another schema version or kind', () => {
    expect(orchestrationSchema.safeParse({ ...orchestration, schemaVersion: 2 }).success).toBe(
      false,
    );
    expect(orchestrationSchema.safeParse({ ...orchestration, kind: 'desktop' }).success).toBe(
      false,
    );
    expect(
      orchestrationSchema.safeParse({ ...orchestration, kind: 'orchestration', id: '' }).success,
    ).toBe(false);
  });

  it('accepts playback-only documents with no targets', () => {
    const parsed = orchestrationSchema.parse({
      ...orchestration,
      targets: [],
      steps: [{ type: 'playback', id: 'intro', project: { id: 'saved-demo', schemaVersion: 2 } }],
    });
    expect(parsed.steps).toHaveLength(1);
    expect(parsed.targets).toEqual([]);
  });

  it('rejects path-like project ids and unknown project versions', () => {
    for (const project of [
      { id: '../runs/demo/project.json', schemaVersion: 1 },
      { id: 'saved-demo', schemaVersion: 3 },
    ]) {
      expect(
        orchestrationSchema.safeParse({
          ...orchestration,
          targets: [],
          steps: [{ type: 'playback', id: 'intro', project }],
        }).success,
      ).toBe(false);
    }
  });

  it('rejects duplicate target ids and duplicate allowed commands', () => {
    const duplicateTargets = orchestrationSchema.safeParse({
      ...orchestration,
      targets: [terminalTarget, terminalTarget],
    });
    expect(duplicateTargets.success).toBe(false);
    if (!duplicateTargets.success) {
      expect(duplicateTargets.error.issues[0]?.path).toEqual(['targets', 1, 'id']);
    }

    const duplicateCommands = orchestrationSchema.safeParse({
      ...orchestration,
      targets: [{ ...terminalTarget, allowCommands: ['pnpm test', 'pnpm test'] }],
    });
    expect(duplicateCommands.success).toBe(false);
    if (!duplicateCommands.success) {
      expect(duplicateCommands.error.issues[0]?.path).toEqual(['targets', 0, 'allowCommands', 1]);
    }
  });

  it('bounds the allowlist and command shape', () => {
    const tooMany = Array.from({ length: 51 }, (_, index) => `command-${index}`);
    expect(
      orchestrationSchema.safeParse({
        ...orchestration,
        targets: [{ ...terminalTarget, allowCommands: tooMany }],
      }).success,
    ).toBe(false);
    expect(
      orchestrationSchema.safeParse({
        ...orchestration,
        targets: [{ ...terminalTarget, allowCommands: ['pnpm test\nrm -rf /'] }],
      }).success,
    ).toBe(false);
    expect(
      orchestrationSchema.safeParse({
        ...orchestration,
        targets: [
          { ...terminalTarget, allowCommands: Array.from({ length: 50 }, (_, i) => `cmd ${i}`) },
        ],
        steps: [{ type: 'playback', id: 'intro', project: { id: 'saved-demo', schemaVersion: 2 } }],
      }).success,
    ).toBe(true);
  });

  it('rejects duplicate step ids across step kinds', () => {
    const result = orchestrationSchema.safeParse({
      ...orchestration,
      steps: [
        { type: 'playback', id: 'same', project: { id: 'browser-demo', schemaVersion: 1 } },
        {
          type: 'terminal',
          id: 'same',
          target: 'shell',
          action: { operation: 'command', command: 'pnpm test' },
        },
      ],
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues[0]?.path).toEqual(['steps', 1, 'id']);
    }
  });

  it('requires terminal steps to name a declared target', () => {
    const result = orchestrationSchema.safeParse({
      ...orchestration,
      steps: [
        {
          type: 'terminal',
          id: 'run-tests',
          target: 'missing',
          action: { operation: 'command', command: 'pnpm test' },
        },
      ],
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues[0]?.path).toEqual(['steps', 0, 'target']);
    }
  });

  it('requires command steps to use the bound allowlist exactly', () => {
    const denied = orchestrationSchema.safeParse({
      ...orchestration,
      steps: [
        {
          type: 'terminal',
          id: 'run-tests',
          target: 'shell',
          action: { operation: 'command', command: 'pnpm test --watch' },
        },
      ],
    });
    expect(denied.success).toBe(false);
    if (!denied.success) {
      expect(denied.error.issues[0]?.path).toEqual(['steps', 0, 'action', 'command']);
    }

    const literal = orchestrationSchema.safeParse({
      ...orchestration,
      targets: [{ ...terminalTarget, allowCommands: ['git status'] }],
      steps: [
        {
          type: 'terminal',
          id: 'status',
          target: 'shell',
          action: { operation: 'command', command: 'git status --short' },
        },
      ],
    });
    expect(literal.success).toBe(false);
  });

  it('leaves non-command terminal operations to policy rules', () => {
    expect(
      orchestrationSchema.safeParse({
        ...orchestration,
        targets: [{ ...terminalTarget, allowCommands: [] }],
        steps: [
          {
            type: 'terminal',
            id: 'type',
            target: 'shell',
            action: { operation: 'type', text: 'ls' },
          },
          {
            type: 'terminal',
            id: 'key',
            target: 'shell',
            action: { operation: 'key', key: 'Enter' },
          },
          {
            type: 'terminal',
            id: 'resize',
            target: 'shell',
            action: { operation: 'resize', columns: 80, rows: 24 },
          },
          {
            type: 'terminal',
            id: 'wait',
            target: 'shell',
            action: { operation: 'waitFor', text: 'ok', timeoutMs: 100 },
          },
        ],
      }).success,
    ).toBe(true);
  });

  it('rejects unknown target families, step kinds and operations', () => {
    expect(
      orchestrationSchema.safeParse({
        ...orchestration,
        targets: [{ id: 'notes', family: 'desktop', app: 'notepad.exe' }],
      }).success,
    ).toBe(false);
    expect(
      orchestrationSchema.safeParse({
        ...orchestration,
        steps: [{ type: 'screenshot', id: 'shot' }],
      }).success,
    ).toBe(false);
    expect(
      orchestrationSchema.safeParse({
        ...orchestration,
        steps: [
          {
            type: 'terminal',
            id: 'paste',
            target: 'shell',
            action: { operation: 'paste', text: 'x' },
          },
        ],
      }).success,
    ).toBe(false);
  });

  it('accepts browser targets and browser steps in schemaVersion 1', () => {
    const document = {
      ...orchestration,
      targets: [terminalTarget, { id: 'web', family: 'browser', url: 'http://localhost:3000/' }],
      steps: [
        { type: 'playback', id: 'intro', project: { id: 'browser-demo', schemaVersion: 1 } },
        {
          type: 'terminal',
          id: 'run-tests',
          target: 'shell',
          action: { operation: 'command', command: 'pnpm test' },
        },
        {
          type: 'browser',
          id: 'open',
          target: 'web',
          action: { action: 'navigate', url: 'http://localhost:3000/app' },
        },
        {
          type: 'browser',
          id: 'wait',
          target: 'web',
          action: { action: 'wait', durationMs: 100 },
        },
        {
          type: 'browser',
          id: 'check',
          target: 'web',
          action: {
            action: 'assert',
            target: { strategy: 'role', role: 'heading', name: 'Dashboard' },
            state: 'visible',
          },
        },
        {
          type: 'browser',
          id: 'save',
          target: 'web',
          action: { action: 'click', target: { strategy: 'role', role: 'button', name: 'Save' } },
        },
      ],
    };
    const parsed = orchestrationSchema.parse(document);
    expect(parsed.targets).toHaveLength(2);
    expect(parsed.steps).toHaveLength(6);
    expect(parsed.steps.filter((step) => step.type === 'browser')).toHaveLength(4);
  });

  it('rejects credential-bearing browser targets and non-http URLs', () => {
    for (const url of [
      'http://user:secret@localhost:3000/',
      'http://token@localhost:3000/',
      'javascript:alert(1)',
      'file:///tmp/page.html',
    ]) {
      expect(
        orchestrationSchema.safeParse({
          ...orchestration,
          targets: [{ id: 'web', family: 'browser', url }],
          steps: [
            {
              type: 'browser',
              id: 'open',
              target: 'web',
              action: { action: 'navigate', url: 'http://localhost:3000/' },
            },
          ],
        }).success,
      ).toBe(false);
    }
  });

  it('rejects browser navigation outside the declared target origin', () => {
    const base = {
      ...orchestration,
      targets: [{ id: 'web', family: 'browser', url: 'http://localhost:3000/' }],
    };
    const outside = orchestrationSchema.safeParse({
      ...base,
      steps: [
        {
          type: 'browser',
          id: 'open',
          target: 'web',
          action: { action: 'navigate', url: 'http://evil.example/' },
        },
      ],
    });
    expect(outside.success).toBe(false);
    if (!outside.success) {
      expect(outside.error.issues[0]?.path).toEqual(['steps', 0, 'action', 'url']);
    }
    expect(
      orchestrationSchema.safeParse({
        ...base,
        steps: [
          {
            type: 'browser',
            id: 'open',
            target: 'web',
            action: { action: 'navigate', url: 'http://localhost:3000/app' },
          },
        ],
      }).success,
    ).toBe(true);
    expect(
      orchestrationSchema.safeParse({
        ...orchestration,
        targets: [{ id: 'web', family: 'browser', url: 'https://example.test' }],
        steps: [
          {
            type: 'browser',
            id: 'open',
            target: 'web',
            action: { action: 'navigate', url: 'https://example.test:443/path' },
          },
        ],
      }).success,
    ).toBe(true);
  });

  it('rejects live steps that name a target of the other family', () => {
    const browserTarget = { id: 'web', family: 'browser', url: 'http://localhost:3000/' };
    const terminalOnBrowser = orchestrationSchema.safeParse({
      ...orchestration,
      targets: [browserTarget],
      steps: [
        { type: 'terminal', id: 'run', target: 'web', action: { operation: 'type', text: 'ls' } },
      ],
    });
    expect(terminalOnBrowser.success).toBe(false);
    if (!terminalOnBrowser.success) {
      expect(terminalOnBrowser.error.issues[0]?.path).toEqual(['steps', 0, 'target']);
    }
    const browserOnTerminal = orchestrationSchema.safeParse({
      ...orchestration,
      steps: [
        {
          type: 'browser',
          id: 'open',
          target: 'shell',
          action: { action: 'navigate', url: 'http://localhost:3000/' },
        },
      ],
    });
    expect(browserOnTerminal.success).toBe(false);
    if (!browserOnTerminal.success) {
      expect(browserOnTerminal.error.issues[0]?.path).toEqual(['steps', 0, 'target']);
    }
  });

  it('rejects malformed browser actions', () => {
    expect(
      orchestrationSchema.safeParse({
        ...orchestration,
        targets: [{ id: 'web', family: 'browser', url: 'http://localhost:3000/' }],
        steps: [
          {
            type: 'browser',
            id: 'bad',
            target: 'web',
            action: { action: 'upload', path: '/etc/passwd' },
          },
        ],
      }).success,
    ).toBe(false);
  });

  it('bounds the number of targets and steps', () => {
    const targets = Array.from({ length: 21 }, (_, index) => ({
      ...terminalTarget,
      id: `shell-${index}`,
    }));
    expect(orchestrationSchema.safeParse({ ...orchestration, targets }).success).toBe(false);
    const steps = Array.from({ length: 201 }, (_, index) => ({
      type: 'playback' as const,
      id: `step-${index}`,
      project: { id: 'browser-demo', schemaVersion: 1 as const },
    }));
    expect(orchestrationSchema.safeParse({ ...orchestration, targets: [], steps }).success).toBe(
      false,
    );
    expect(orchestrationSchema.safeParse({ ...orchestration, steps: [] }).success).toBe(false);
  });
});
