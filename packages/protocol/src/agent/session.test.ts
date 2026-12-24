import { describe, expect, it } from 'vitest';
import { agentActionSchema } from './actions.js';
import { agentActionSchema as fromEntry } from '../index.js';
import {
  agentSessionSchema,
  journaledAction,
  journalEntrySchema,
  parseAgentSession,
} from './session.js';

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

  it('accepts startedAt on a refused proposal entry', () => {
    expect(
      journalEntrySchema.safeParse({
        refused: {
          query: { app: 'notepad.exe', role: 'Button', name: 'Save' },
          gesture: 'click',
          refusal: { kind: 'not-found', detail: 'No match.' },
        },
        startedAt: '2026-12-22T10:00:00.000Z',
        result: 'refused',
      }).success,
    ).toBe(true);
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

const grounding = {
  strategy: 'ax-normalized',
  role: 'button',
  name: 'Save',
  bounds: { x: 10, y: 20, width: 80, height: 24 },
  confidence: 'high',
};

describe('journalEntrySchema grounding evidence', () => {
  it('accepts an entry with grounding evidence', () => {
    const parsed = journalEntrySchema.parse({
      action,
      risk: 'reversible',
      decision: 'allow',
      result: 'executed',
      grounding,
    });
    expect(parsed.grounding).toMatchObject({ strategy: 'ax-normalized', confidence: 'high' });
  });

  it('accepts every documented strategy', () => {
    for (const strategy of [
      'ax-exact',
      'ax-normalized',
      'ax-unique-name',
      'vision-verified',
      'vision-unverified',
    ]) {
      expect(
        journalEntrySchema.safeParse({
          action,
          risk: 'reversible',
          decision: 'allow',
          result: 'executed',
          grounding: { ...grounding, strategy },
        }).success,
      ).toBe(true);
    }
  });

  it('accepts an entry without grounding evidence', () => {
    expect(
      journalEntrySchema.safeParse({
        action,
        risk: 'reversible',
        decision: 'allow',
        result: 'executed',
      }).success,
    ).toBe(true);
  });

  it('bounds the optional element rectangle', () => {
    for (const bounds of [
      { x: 0, y: 0, width: -1, height: 10 },
      { x: 0, y: 0, width: 10, height: 1.5 },
    ]) {
      expect(
        journalEntrySchema.safeParse({
          action,
          risk: 'reversible',
          decision: 'allow',
          result: 'executed',
          grounding: { ...grounding, bounds },
        }).success,
      ).toBe(false);
    }
  });

  it('rejects an unknown strategy, confidence or empty name', () => {
    for (const override of [{ strategy: 'vibes' }, { confidence: 'certain' }, { name: '' }]) {
      expect(
        journalEntrySchema.safeParse({
          action,
          risk: 'reversible',
          decision: 'allow',
          result: 'executed',
          grounding: { ...grounding, ...override },
        }).success,
      ).toBe(false);
    }
  });

  it('strips policy fields smuggled into grounding', () => {
    const parsed = journalEntrySchema.parse({
      action,
      risk: 'reversible',
      decision: 'allow',
      result: 'executed',
      grounding: { ...grounding, risk: 'observe', decision: 'allow' },
    });
    expect(parsed.grounding).not.toHaveProperty('risk');
    expect(parsed.grounding).not.toHaveProperty('decision');
  });
});

const refused = {
  refused: {
    query: { app: 'notepad.exe', role: 'Button', name: 'Save' },
    gesture: 'click',
    refusal: { kind: 'ambiguous', detail: '2 nodes matched; refusing to pick one.' },
  },
  app: 'notepad.exe',
  result: 'refused',
};

describe('journalEntrySchema refused proposals', () => {
  it('accepts a refused element proposal with its reason', () => {
    const parsed = journalEntrySchema.parse(refused);
    expect(parsed).toMatchObject({ result: 'refused', refused: { gesture: 'click' } });
    expect(journaledAction(parsed)).toBeUndefined();
  });

  it('requires a refused proposal to be recorded as refused', () => {
    expect(journalEntrySchema.safeParse({ ...refused, result: 'executed' }).success).toBe(false);
  });

  it('rejects an unknown refusal kind, an empty detail or an unknown gesture', () => {
    for (const override of [
      { refusal: { kind: 'vibes', detail: 'no' } },
      { refusal: { kind: 'ambiguous', detail: '' } },
      { gesture: 'drag' },
    ]) {
      expect(
        journalEntrySchema.safeParse({
          ...refused,
          refused: { ...refused.refused, ...override },
        }).success,
      ).toBe(false);
    }
  });

  it('never lets policy fields or an action ride along with a refusal', () => {
    expect(
      journalEntrySchema.safeParse({
        ...refused,
        action,
        risk: 'reversible',
        decision: 'allow',
      }).success,
    ).toBe(false);
  });

  it('returns the action of an action entry through journaledAction', () => {
    const parsed = journalEntrySchema.parse({
      action,
      risk: 'reversible',
      decision: 'allow',
      result: 'executed',
    });
    expect(journaledAction(parsed)).toEqual(action);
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

  it('still parses a document written before grounding evidence existed', () => {
    const legacy = JSON.parse(JSON.stringify(session));
    const parsed = parseAgentSession(legacy);
    expect(parsed.entries[0]).not.toHaveProperty('grounding');
  });

  it('parses a session whose entries carry grounding evidence', () => {
    const grounded = {
      ...session,
      entries: [
        {
          ...session.entries[0],
          grounding: { strategy: 'ax-exact', role: 'button', name: 'Save', confidence: 'high' },
        },
      ],
    };
    const entry = parseAgentSession(grounded).entries[0];
    expect(
      entry !== undefined && 'grounding' in entry ? entry.grounding?.strategy : undefined,
    ).toBe('ax-exact');
  });

  it('parses a session that journals a refused proposal', () => {
    const mixed = { ...session, entries: [session.entries[0], refused] };
    const parsed = parseAgentSession(mixed);
    expect(parsed.schemaVersion).toBe(1);
    expect(parsed.entries.map((entry) => entry.result)).toEqual(['executed', 'refused']);
    expect(agentSessionSchema.parse(JSON.parse(JSON.stringify(parsed)))).toEqual(parsed);
  });

  it('does not count refusal entries toward duplicate action ids', () => {
    const entries = [session.entries[0], refused, refused];
    expect(agentSessionSchema.safeParse({ ...session, entries }).success).toBe(true);
  });

  it('is exported from the package entry point', () => {
    expect(fromEntry).toBe(agentActionSchema);
  });
});
