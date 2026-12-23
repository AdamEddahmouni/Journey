import { describe, expect, it } from 'vitest';
import { AGENT_TASK_VERSION, agentTaskSchema, parseAgentTask, safeParseAgentTask } from './task.js';

const task = {
  schemaVersion: 1,
  kind: 'agent.task',
  id: 'task-1',
  name: 'Fill the form',
  createdAt: '2026-12-22T10:00:00.000Z',
  platform: 'windows',
  inputs: [
    { name: 'title', type: 'string', defaultValue: 'Untitled' },
    { name: 'copies', type: 'number', defaultValue: 2 },
    { name: 'loud', type: 'boolean', defaultValue: false },
  ],
  steps: [
    { action: { kind: 'window', id: 'a1', operation: 'focus', app: 'notepad.exe' } },
    { action: { kind: 'keys', id: 'a2', input: { type: 'text', text: '{{title}}' } } },
  ],
};

describe('agentTaskSchema', () => {
  it('parses a task and survives a JSON round trip', () => {
    const parsed = parseAgentTask(task);
    expect(parsed.schemaVersion).toBe(AGENT_TASK_VERSION);
    expect(agentTaskSchema.parse(JSON.parse(JSON.stringify(parsed)))).toEqual(parsed);
  });

  it('rejects duplicate input names', () => {
    expect(
      agentTaskSchema.safeParse({
        ...task,
        inputs: [
          { name: 'title', type: 'string' },
          { name: 'title', type: 'number' },
        ],
      }).success,
    ).toBe(false);
  });

  it('rejects a document version it does not know', () => {
    expect(agentTaskSchema.safeParse({ ...task, schemaVersion: 2 }).success).toBe(false);
  });

  it('rejects a default value that does not match the input type', () => {
    expect(
      agentTaskSchema.safeParse({
        ...task,
        inputs: [{ name: 'copies', type: 'number', defaultValue: 'two' }],
      }).success,
    ).toBe(false);
  });

  it('accepts a matching default value for every input type', () => {
    expect(agentTaskSchema.safeParse(task).success).toBe(true);
  });

  it('rejects an input name that is not an identifier', () => {
    expect(
      agentTaskSchema.safeParse({
        ...task,
        inputs: [{ name: '2-title', type: 'string' }],
      }).success,
    ).toBe(false);
  });

  it('rejects a task without steps', () => {
    expect(agentTaskSchema.safeParse({ ...task, steps: [] }).success).toBe(false);
  });

  it('rejects a document that is not a task', () => {
    expect(agentTaskSchema.safeParse({ ...task, kind: 'agent.session' }).success).toBe(false);
  });
});

describe('safeParseAgentTask', () => {
  it('reports failure instead of throwing', () => {
    const result = safeParseAgentTask({ ...task, platform: 'android' });
    expect(result.success).toBe(false);
  });

  it('returns the parsed task on success', () => {
    const result = safeParseAgentTask(task);
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.name).toBe('Fill the form');
  });
});
