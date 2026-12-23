import { describe, expect, it } from 'vitest';
import { agentActionSchema } from './actions.js';
import { agentActionSchema as fromEntry } from '../index.js';
import { agentSessionSchema, journalEntrySchema, parseAgentSession } from './session.js';

const action = { kind: 'pointer', id: 'a1', gesture: { type: 'move', point: { x: 0, y: 0 } } };

describe('journalEntrySchema', () => {
  it('accepts a denied action recorded as refused', () => {
    expect(
      journalEntrySchema.safeParse({
        action,
        risk: 'consequential',
        decision: 'deny',
        result: 'refused',
      }).success,
    ).toBe(true);
  });

  it('rejects a denied action recorded as executed', () => {
    expect(
      journalEntrySchema.safeParse({
        action,
        risk: 'consequential',
        decision: 'deny',
        result: 'executed',
      }).success,
    ).toBe(false);
  });

  it('rejects an unknown risk class', () => {
    expect(
      journalEntrySchema.safeParse({
        action,
        risk: 'dangerous',
        decision: 'allow',
        result: 'executed',
      }).success,
    ).toBe(false);
  });
});

const session = {
  schemaVersion: 1,
  kind: 'agent.session',
  id: 's1',
  createdAt: '2026-12-22T10:00:00.000Z',
  platform: 'windows',
  instruction: 'Open Notepad and type hello',
  model: { provider: 'local', name: 'qwen2.5-vl-3b' },
  entries: [
    {
      action: { kind: 'window', id: 'a1', operation: 'launch', app: 'notepad.exe' },
      risk: 'navigate',
      decision: 'allow',
      result: 'executed',
    },
  ],
};

describe('agentSessionSchema', () => {
  it('parses a minimal session and survives a JSON round trip', () => {
    const parsed = parseAgentSession(session);
    expect(agentSessionSchema.parse(JSON.parse(JSON.stringify(parsed)))).toEqual(parsed);
  });

  it('rejects duplicate action ids', () => {
    const duplicate = { ...session, entries: [session.entries[0], session.entries[0]] };
    expect(agentSessionSchema.safeParse(duplicate).success).toBe(false);
  });

  it('accepts a session without startedAt and outcomeDetail', () => {
    const parsed = parseAgentSession(session);
    expect(parsed.entries[0].startedAt).toBeUndefined();
    expect(parsed.outcomeDetail).toBeUndefined();
  });

  it('round-trips startedAt on an entry and outcomeDetail on the session', () => {
    const detailed = {
      ...session,
      entries: [{ ...session.entries[0], startedAt: '2026-12-22T10:00:01.000Z' }],
      outcome: 'stopped',
      outcomeDetail: 'The action bound was reached.',
    };
    const parsed = parseAgentSession(detailed);
    expect(parsed.entries[0].startedAt).toBe('2026-12-22T10:00:01.000Z');
    expect(parsed.outcomeDetail).toBe('The action bound was reached.');
    expect(agentSessionSchema.parse(JSON.parse(JSON.stringify(parsed)))).toEqual(parsed);
  });

  it('rejects an invalid startedAt', () => {
    const invalid = {
      ...session,
      entries: [{ ...session.entries[0], startedAt: '2026-12-22 10:00' }],
    };
    expect(agentSessionSchema.safeParse(invalid).success).toBe(false);
  });

  it('rejects a document that is not an agent session', () => {
    expect(agentSessionSchema.safeParse({ ...session, kind: 'agent.task' }).success).toBe(false);
  });

  it('is exported from the package entry point', () => {
    expect(fromEntry).toBe(agentActionSchema);
  });
});
