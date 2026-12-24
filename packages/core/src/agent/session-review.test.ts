import { describe, expect, it } from 'vitest';
import {
  agentSessionSchema,
  journaledAction,
  type AgentAction,
  type AgentSession,
} from '@journey/protocol';
import { FakeDesktop } from '../desktop/fake.js';
import { runAgentSession } from '../desktop/loop.js';
import { createReplayPlanner, planReplay, summarizeSession } from './session-review.js';

const textAction = { kind: 'keys', id: 'k1', input: { type: 'text', text: 'hello' } };
const enterAction = { kind: 'keys', id: 'k2', input: { type: 'chord', chord: 'Enter' } };

function makeSession(entries: unknown[]): AgentSession {
  return agentSessionSchema.parse({
    schemaVersion: 1,
    kind: 'agent.session',
    id: 's1',
    createdAt: new Date().toISOString(),
    platform: 'windows',
    instruction: 'review the session',
    model: { provider: 'local', name: 'test' },
    entries,
    outcome: 'completed',
  });
}

function makeEntry(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    action: textAction,
    risk: 'reversible',
    decision: 'allow',
    result: 'executed',
    ...overrides,
  };
}

describe('summarizeSession', () => {
  it('counts results, apps and duration', () => {
    const session = makeSession([
      makeEntry({ action: { ...textAction, id: 'e1' }, app: 'notepad.exe', durationMs: 10 }),
      makeEntry({ action: { ...textAction, id: 'e2' }, app: 'notepad.exe', durationMs: 5 }),
      makeEntry({
        action: { ...textAction, id: 'e3' },
        app: 'chrome.exe',
        result: 'refused',
        decision: 'deny',
        durationMs: 7,
      }),
      makeEntry({ action: { ...textAction, id: 'e4' }, result: 'failed' }),
      makeEntry({ action: { ...textAction, id: 'e5' }, app: 'notepad.exe', result: 'cancelled' }),
    ]);

    expect(summarizeSession(session)).toEqual({
      total: 5,
      executed: 2,
      refused: 1,
      failed: 1,
      cancelled: 1,
      byApp: { 'notepad.exe': 3, 'chrome.exe': 1, unknown: 1 },
      durationMs: 22,
    });
  });
});

describe('planReplay', () => {
  it('replays only executed entries', () => {
    const session = makeSession([
      makeEntry({ action: { ...textAction, id: 'e1' } }),
      makeEntry({ action: { ...textAction, id: 'e2' }, result: 'refused', decision: 'deny' }),
      makeEntry({ action: { ...textAction, id: 'e3' }, result: 'failed' }),
      makeEntry({ action: { ...textAction, id: 'e4' }, result: 'cancelled' }),
    ]);

    const plan = planReplay(session);
    expect(plan.entries.map((entry) => entry.action.id)).toEqual(['e1']);
    expect(plan.skipped).toBe(3);
  });

  it('excludes consequential entries unless asked', () => {
    const session = makeSession([
      makeEntry({ action: { ...textAction, id: 'e1' } }),
      makeEntry({
        action: { ...enterAction, id: 'e2' },
        risk: 'consequential',
        decision: 'confirm',
      }),
    ]);

    const conservative = planReplay(session);
    expect(conservative.entries.map((entry) => entry.action.id)).toEqual(['e1']);
    expect(conservative.skipped).toBe(1);

    const full = planReplay(session, { includeConsequential: true });
    expect(full.entries.map((entry) => entry.action.id)).toEqual(['e1', 'e2']);
    expect(full.skipped).toBe(0);
  });

  it('replays through the loop, which asks for confirmation again', async () => {
    const original = makeSession([
      makeEntry({ action: { ...textAction, id: 'k1' } }),
      makeEntry({
        action: { ...enterAction, id: 'k2' },
        risk: 'consequential',
        decision: 'confirm',
      }),
    ]);
    const plan = planReplay(original, { includeConsequential: true });
    const confirmations: AgentAction[] = [];
    const surface = new FakeDesktop();

    const replayed = await runAgentSession({
      sessionId: 'replay-session',
      instruction: 'replay the session',
      surface,
      planner: createReplayPlanner(plan.entries),
      model: { provider: 'local', name: 'test' },
      confirm: async (action) => {
        confirmations.push(action);
        return true;
      },
    });

    // The loop, not the planner, decides that Enter needs a human again.
    expect(confirmations).toHaveLength(1);
    expect(confirmations[0]).toMatchObject({
      kind: 'keys',
      input: { type: 'chord', chord: 'Enter' },
    });
    expect(replayed.entries.map((entry) => journaledAction(entry)?.id)).toEqual(['a1', 'a2']);
    expect(replayed.entries.map((entry) => entry.result)).toEqual(['executed', 'executed']);
    expect(surface.performed).toHaveLength(2);
  });
});
