import { describe, expect, it } from 'vitest';
import { agentSessionSchema, type AgentAction } from '@journey/protocol';
import { FakeDesktop } from '../desktop/fake.js';
import { runAgentSession } from '../desktop/loop.js';
import {
  createTaskPlanner,
  recordTask,
  resolveTask,
  type AgentTask,
  type TaskValues,
} from './task.js';

const createdAt = '2026-12-22T10:00:00.000Z';

function makeTask(overrides: Partial<AgentTask> = {}): AgentTask {
  return {
    schemaVersion: 1,
    kind: 'agent.task',
    id: 'task-1',
    name: 'Fill the form',
    createdAt,
    platform: 'windows',
    inputs: [
      { name: 'title', type: 'string', defaultValue: 'Untitled' },
      { name: 'copies', type: 'number' },
      { name: 'loud', type: 'boolean', defaultValue: false },
    ],
    steps: [
      { action: { kind: 'window', id: 'a1', operation: 'focus', app: 'notepad.exe' } },
      {
        action: {
          kind: 'keys',
          id: 'a2',
          input: { type: 'text', text: '{{title}} x{{copies}}' },
        },
      },
      { action: { kind: 'keys', id: 'a3', input: { type: 'text', text: 'loud={{loud}}' } } },
    ],
    ...overrides,
  };
}

describe('resolveTask', () => {
  it('substitutes supplied values, including a number inside a string field', () => {
    const actions = resolveTask(makeTask(), { title: 'Hello', copies: 3 });
    expect(actions[1]).toMatchObject({ input: { type: 'text', text: 'Hello x3' } });
  });

  it('falls back to the default and keeps falsy defaults', () => {
    const actions = resolveTask(makeTask(), { copies: 1 });
    expect(actions[1]).toMatchObject({ input: { type: 'text', text: 'Untitled x1' } });
    expect(actions[2]).toMatchObject({ input: { type: 'text', text: 'loud=false' } });
  });

  it('prefers a supplied value over the default', () => {
    const actions = resolveTask(makeTask(), { title: 'Custom', copies: 2 });
    expect(actions[1]).toMatchObject({ input: { type: 'text', text: 'Custom x2' } });
  });

  it('walks nested fields, not just top-level strings', () => {
    const task = makeTask({
      steps: [
        {
          action: {
            kind: 'window',
            id: 'a1',
            operation: 'focus',
            app: 'notepad.exe',
            titleMatch: '{{title}}',
          },
        },
      ],
    });
    const actions = resolveTask(task, { title: 'Notes' });
    expect(actions[0]).toMatchObject({ titleMatch: 'Notes' });
  });

  it('throws an error that names a placeholder with neither value nor default', () => {
    const task = makeTask({
      inputs: [{ name: 'missing', type: 'string' }],
      steps: [
        { action: { kind: 'keys', id: 'a1', input: { type: 'text', text: 'a {{missing}} b' } } },
      ],
    });
    expect(() => resolveTask(task, {})).toThrow(/\{\{missing\}\}/);
  });

  it('validates the resolved action', () => {
    const task = makeTask({
      inputs: [{ name: 'chord', type: 'string' }],
      steps: [
        {
          action: {
            kind: 'keys',
            id: 'a1',
            input: { type: 'chord', chord: '{{chord}}' },
          },
        },
      ],
    });
    expect(() => resolveTask(task, { chord: 'Ctrl+Hyper+S' })).toThrow();
  });
});

const session = agentSessionSchema.parse({
  schemaVersion: 1,
  kind: 'agent.session',
  id: 'session-1',
  createdAt,
  platform: 'macos',
  instruction: 'do a few things',
  model: { provider: 'local', name: 'test' },
  entries: [
    {
      action: { kind: 'keys', id: 'x1', input: { type: 'text', text: 'hello' } },
      risk: 'reversible',
      decision: 'allow',
      result: 'executed',
    },
    {
      action: { kind: 'keys', id: 'x2', input: { type: 'chord', chord: 'Enter' } },
      risk: 'consequential',
      decision: 'confirm',
      result: 'refused',
    },
    {
      action: { kind: 'keys', id: 'x3', input: { type: 'text', text: 'later' } },
      risk: 'reversible',
      decision: 'allow',
      result: 'cancelled',
    },
    {
      action: { kind: 'window', id: 'x4', operation: 'focus', app: 'notepad.exe' },
      risk: 'navigate',
      decision: 'allow',
      result: 'executed',
    },
  ],
});

describe('recordTask', () => {
  it('keeps only executed entries, re-ids them and carries the platform', () => {
    const task = recordTask(session, { name: 'Recorded task' });
    expect(task).toMatchObject({
      schemaVersion: 1,
      kind: 'agent.task',
      id: 'session-1',
      name: 'Recorded task',
      createdAt,
      platform: 'macos',
      inputs: [],
    });
    expect(task.steps.map((step) => step.action.id)).toEqual(['a1', 'a2']);
    expect(task.steps.map((step) => step.action.kind)).toEqual(['keys', 'window']);
  });

  it('refuses to record a session where nothing executed', () => {
    const idle = agentSessionSchema.parse({
      ...session,
      entries: session.entries.slice(1, 3),
    });
    expect(() => recordTask(idle, { name: 'Empty' })).toThrow(/no executed actions/);
  });

  it('leaves out an unverified vision click so a task cannot bypass confirmation', () => {
    const unverifiedClick = {
      action: {
        kind: 'pointer',
        id: 'x5',
        gesture: { type: 'click', point: { x: 10, y: 10 } },
      },
      grounding: {
        strategy: 'vision-unverified',
        role: 'Button',
        name: 'Save',
        bounds: { x: 0, y: 0, width: 10, height: 10 },
        confidence: 'low',
      },
      risk: 'reversible',
      decision: 'confirm',
      result: 'executed',
    };
    const withClick = agentSessionSchema.parse({
      ...session,
      entries: [unverifiedClick, ...session.entries],
    });
    const task = recordTask(withClick, { name: 'Without unverified clicks' });
    expect(task.steps.map((step) => step.action.id)).toEqual(['a1', 'a2']);
    expect(task.steps.map((step) => step.action.kind)).toEqual(['keys', 'window']);

    const onlyClick = agentSessionSchema.parse({ ...session, entries: [unverifiedClick] });
    expect(() => recordTask(onlyClick, { name: 'Only a click' })).toThrow(/no executed actions/);
  });
});

describe('createTaskPlanner', () => {
  it('proposes resolved actions in order and then finishes', async () => {
    const planner = createTaskPlanner(makeTask(), { copies: 1 });
    const input = { instruction: 'replay', windows: [], history: [] };

    const first = await planner.propose(input);
    const second = await planner.propose(input);
    const third = await planner.propose(input);
    const done = await planner.propose(input);

    expect(first).toMatchObject({ kind: 'window', operation: 'focus' });
    expect(second).toMatchObject({ input: { type: 'text', text: 'Untitled x1' } });
    expect(third).toMatchObject({ input: { type: 'text', text: 'loud=false' } });
    expect(done).toBeUndefined();
  });

  it('replays a task through runAgentSession, confirming a consequential action', async () => {
    const surface = new FakeDesktop();
    const confirmed: AgentAction[] = [];
    const values: TaskValues = { title: 'Ada' };
    const task = makeTask({
      steps: [
        { action: { kind: 'window', id: 'a1', operation: 'focus', app: 'notepad.exe' } },
        {
          action: { kind: 'keys', id: 'a2', input: { type: 'text', text: 'Hello {{title}}' } },
        },
        { action: { kind: 'keys', id: 'a3', input: { type: 'chord', chord: 'Enter' } } },
      ],
    });

    const session = await runAgentSession({
      sessionId: 'session-2',
      instruction: 'replay the task',
      surface,
      planner: createTaskPlanner(task, values),
      model: { provider: 'local', name: 'test' },
      confirm: async (action) => {
        confirmed.push(action);
        return true;
      },
    });

    expect(confirmed).toHaveLength(1);
    expect(confirmed[0]).toMatchObject({
      kind: 'keys',
      input: { type: 'chord', chord: 'Enter' },
    });
    expect(session.entries.map((entry) => [entry.decision, entry.result])).toEqual([
      ['allow', 'executed'],
      ['allow', 'executed'],
      ['confirm', 'executed'],
    ]);
    expect(session.outcome).toBe('completed');
    expect(surface.performed).toHaveLength(3);
    expect(surface.performed[1]).toMatchObject({
      input: { type: 'text', text: 'Hello Ada' },
    });
  });
});
