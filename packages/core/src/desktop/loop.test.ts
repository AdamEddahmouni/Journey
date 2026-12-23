import { describe, expect, it } from 'vitest';
import { agentSessionSchema } from '@journey/protocol';
import { FakeDesktop } from './fake.js';
import { InputArbiter } from './policy.js';
import { agentPlatform } from './platform.js';
import { runAgentSession, type AgentPlanner, type PlannerInput } from './loop.js';

class ScriptedPlanner implements AgentPlanner {
  queue: unknown[];
  calls: PlannerInput[] = [];

  constructor(queue: unknown[]) {
    this.queue = [...queue];
  }

  async propose(input: PlannerInput): Promise<unknown | undefined> {
    this.calls.push(input);
    return this.queue.shift();
  }
}

const model = { provider: 'local', name: 'test' };
const launch = { kind: 'window', id: 'x', operation: 'launch', app: 'notepad.exe' };
const enter = { kind: 'keys', id: 'x', input: { type: 'chord', chord: 'Enter' } };
const text = { kind: 'keys', id: 'x', input: { type: 'text', text: 'hello' } };

function run(planner: AgentPlanner, options: Partial<Parameters<typeof runAgentSession>[0]> = {}) {
  return runAgentSession({
    sessionId: 's1',
    instruction: 'do it',
    surface: new FakeDesktop(),
    planner,
    model,
    ...options,
  });
}

describe('runAgentSession', () => {
  it('executes allowed actions and returns a valid session', async () => {
    const planner = new ScriptedPlanner([launch, text]);
    const session = await run(planner);
    expect(session.entries).toHaveLength(2);
    expect(session.entries.every((entry) => entry.result === 'executed')).toBe(true);
    expect(session.outcome).toBe('completed');
    expect(session.outcomeDetail).toBeUndefined();
    expect(agentSessionSchema.safeParse(session).success).toBe(true);
    expect(planner.calls[1].history).toHaveLength(1);
  });

  it('stamps every entry with the injected clock', async () => {
    const fixed = new Date('2026-12-22T10:00:00.000Z');
    const session = await run(new ScriptedPlanner([launch, text]), { now: () => fixed });
    expect(session.entries.map((entry) => entry.startedAt)).toEqual([
      '2026-12-22T10:00:00.000Z',
      '2026-12-22T10:00:00.000Z',
    ]);
  });

  it('records the platform explicitly or from the host', async () => {
    expect((await run(new ScriptedPlanner([]), { platform: 'macos' })).platform).toBe('macos');
    expect((await run(new ScriptedPlanner([]))).platform).toBe(agentPlatform());
  });

  it('stops at the action bound', async () => {
    const session = await run(new ScriptedPlanner([text, text, text]), { maxActions: 2 });
    expect(session.entries).toHaveLength(2);
    expect(session.outcome).toBe('stopped');
    expect(session.outcomeDetail).toBe('The action bound was reached.');
  });

  it('executes a consequential action once confirmed', async () => {
    const session = await run(new ScriptedPlanner([enter]), { confirm: async () => true });
    expect(session.entries[0]).toMatchObject({ decision: 'confirm', result: 'executed' });
  });

  it('records a declined action as refused', async () => {
    const session = await run(new ScriptedPlanner([enter]), { confirm: async () => false });
    expect(session.entries[0]).toMatchObject({ decision: 'confirm', result: 'refused' });
  });

  it('denies consequential actions when unattended', async () => {
    const session = await run(new ScriptedPlanner([enter]));
    expect(session.entries[0]).toMatchObject({ decision: 'deny', result: 'refused' });
  });

  it('stops immediately when the kill switch is engaged', async () => {
    const arbiter = new InputArbiter();
    arbiter.engage('stop hotkey');
    const surface = new FakeDesktop();
    const session = await run(new ScriptedPlanner([text]), { arbiter, surface });
    expect(session.entries[0].result).toBe('cancelled');
    expect(session.outcome).toBe('stopped');
    expect(session.outcomeDetail).toBe('Stopped before dispatch.');
    expect(surface.performed).toHaveLength(0);
  });

  it('stops before dispatch when the signal is already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    const surface = new FakeDesktop();
    const session = await run(new ScriptedPlanner([text]), {
      signal: controller.signal,
      surface,
    });
    expect(session.entries).toHaveLength(0);
    expect(session.outcome).toBe('stopped');
    expect(session.outcomeDetail).toBe('Stopped before dispatch.');
    expect(surface.performed).toHaveLength(0);
  });

  it('journals a proposed action as cancelled when the signal aborts before dispatch', async () => {
    const controller = new AbortController();
    const planner: AgentPlanner = {
      async propose() {
        controller.abort();
        return text;
      },
    };
    const surface = new FakeDesktop();
    const session = await run(planner, { signal: controller.signal, surface });
    expect(session.entries[0].result).toBe('cancelled');
    expect(session.outcome).toBe('stopped');
    expect(session.outcomeDetail).toBe('Stopped before dispatch.');
    expect(surface.performed).toHaveLength(0);
  });

  it('cancels while the user is actively using the machine', async () => {
    const arbiter = new InputArbiter();
    arbiter.noteRealInput();
    const session = await run(new ScriptedPlanner([text]), { arbiter });
    expect(session.entries[0].result).toBe('cancelled');
  });

  it('fails the session on invalid planner output without performing it', async () => {
    const surface = new FakeDesktop();
    const session = await run(new ScriptedPlanner([{ kind: 'shell', command: 'whoami' }]), {
      surface,
    });
    expect(session.outcome).toBe('failed');
    expect(session.outcomeDetail).toBe('The model proposed an invalid action.');
    expect(session.entries).toHaveLength(0);
    expect(surface.performed).toHaveLength(0);
  });

  it('fails the session when the planner throws', async () => {
    const planner: AgentPlanner = {
      async propose() {
        throw new Error('planner unavailable');
      },
    };
    const session = await run(planner);
    expect(session.outcome).toBe('failed');
    expect(session.outcomeDetail).toBe('The planner failed.');
    expect(session.entries).toHaveLength(0);
  });

  it('replaces model-supplied ids so entries stay unique', async () => {
    const session = await run(new ScriptedPlanner([text, text]));
    expect(session.entries.map((entry) => entry.action.id)).toEqual(['a1', 'a2']);
  });

  it('redacts text typed into a sensitive application', async () => {
    const surface = new FakeDesktop([{ app: 'bitwarden.exe', title: 'Vault' }]);
    const session = await run(new ScriptedPlanner([text]), { surface });
    expect(session.entries[0].action).toMatchObject({
      input: { type: 'text', text: '[redacted 5 chars]' },
    });
  });

  it('stops before the next action when the signal aborts', async () => {
    const controller = new AbortController();
    const surface = new FakeDesktop();
    const perform = surface.perform.bind(surface);
    surface.perform = async (action) => {
      const result = await perform(action);
      controller.abort();
      return result;
    };
    const session = await run(new ScriptedPlanner([text, text]), {
      surface,
      signal: controller.signal,
    });
    expect(session.entries).toHaveLength(1);
    expect(session.outcome).toBe('stopped');
  });
});
