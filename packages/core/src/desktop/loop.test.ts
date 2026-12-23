import { describe, expect, it } from 'vitest';
import { agentSessionSchema, type AgentSession } from '@journey/protocol';
import { FakeDesktop } from './fake.js';
import { InputArbiter } from './policy.js';
import { agentPlatform } from './platform.js';
import { runAgentSession, type AgentPlanner, type PlannerInput } from './loop.js';
import type { AxNode, AxSnapshot } from './perception/ax.js';
import type { DesktopWindow } from './surface.js';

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
const clickPoint = {
  kind: 'pointer',
  id: 'x',
  gesture: { type: 'click', point: { x: 5, y: 5 } },
};

function clickElement(element: Record<string, unknown>) {
  return { kind: 'pointer', id: 'x', gesture: { type: 'click', element } };
}

const save = { app: 'notepad.exe', role: 'Button', name: 'Save' };
const clickSave = clickElement(save);
const clickQuickSave = clickElement({ ...save, automationId: 'QuickSave' });

const notepad: DesktopWindow = { app: 'notepad.exe', title: 'Untitled - Notepad', handle: '42' };
const terminal: DesktopWindow = { app: 'terminal.exe', title: 'Terminal', handle: '7' };

interface NodeOverrides {
  bounds?: AxNode['bounds'];
  enabled?: boolean;
  offscreen?: boolean;
  automationId?: string;
  children?: AxNode[];
}

function node(role: string, name: string, overrides: NodeOverrides = {}): AxNode {
  return {
    role,
    name,
    bounds: overrides.bounds ?? { x: 10, y: 20, width: 100, height: 20 },
    enabled: overrides.enabled ?? true,
    focused: false,
    offscreen: overrides.offscreen ?? false,
    ...(overrides.automationId === undefined ? {} : { automationId: overrides.automationId }),
    children: overrides.children ?? [],
  };
}

function snapshot(nodes: AxNode[], window: DesktopWindow = notepad): AxSnapshot {
  return { window, capturedAt: 1, nodes };
}

/** One window node with the given controls beneath it. */
function tree(...children: AxNode[]): AxSnapshot {
  return snapshot([node('Window', 'Untitled - Notepad', { children })]);
}

function terminalTree(...children: AxNode[]): AxSnapshot {
  return snapshot([node('Window', 'Terminal', { children })], terminal);
}

/** Two enabled Save buttons, distinguishable only by automationId. */
function saveButtons(): AxNode[] {
  return [
    node('Button', 'Save', {
      automationId: 'FileSave',
      bounds: { x: 0, y: 0, width: 10, height: 10 },
    }),
    node('Button', 'Save', {
      automationId: 'QuickSave',
      bounds: { x: 50, y: 50, width: 10, height: 10 },
    }),
  ];
}

function ambiguousTree(): AxSnapshot {
  return tree(...saveButtons());
}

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

/** The compact audit line of one journal entry, for golden assertions. */
function line(entry: AgentSession['entries'][number]): string {
  return 'action' in entry
    ? `${entry.action.id}:${entry.action.kind}:${entry.result}`
    : `refused:${entry.refused.query.name}:${entry.refused.refusal.kind}`;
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
    expect(session.entries.map(line)).toEqual(['a1:keys:executed', 'a2:keys:executed']);
  });

  it('redacts text typed into a sensitive application', async () => {
    const surface = new FakeDesktop([{ app: 'bitwarden.exe', title: 'Vault' }]);
    const session = await run(new ScriptedPlanner([text]), { surface });
    const entry = session.entries[0];
    expect(entry !== undefined && 'action' in entry ? entry.action : undefined).toMatchObject({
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

describe('runAgentSession with accessibility grounding', () => {
  it('adds a bounded AX excerpt to the planner input when a tree is available', async () => {
    const surface = new FakeDesktop([notepad], {
      axTrees: { '42': tree(node('Button', 'Save')) },
    });
    const planner = new ScriptedPlanner([undefined]);
    await run(planner, { surface, ax: surface });
    const ax = planner.calls[0]?.ax;
    expect(ax?.text).toContain('<screen_content source="uia" trust="untrusted">');
    expect(ax?.text).toContain('"name":"Save"');
    expect(ax?.stats.truncated).toBe(false);
  });

  it('leaves the planner input unchanged when the tree is unavailable', async () => {
    const surface = new FakeDesktop([notepad], { axTrees: { '42': () => undefined } });
    const planner = new ScriptedPlanner([undefined]);
    await run(planner, { surface, ax: surface });
    expect(planner.calls[0]).not.toHaveProperty('ax');
  });

  it('keeps the point-based path working without any AX source', async () => {
    const surface = new FakeDesktop();
    const session = await run(new ScriptedPlanner([clickPoint]), { surface });
    expect(surface.performed).toEqual([
      {
        kind: 'pointer',
        id: 'a1',
        gesture: { type: 'click', point: { x: 5, y: 5 }, button: 'left' },
      },
    ]);
    expect(session.entries[0]).not.toHaveProperty('grounding');
  });

  it('grounds an element proposal and journals the evidence', async () => {
    const surface = new FakeDesktop([notepad], {
      axTrees: { '42': tree(node('Button', 'Save')) },
    });
    const session = await run(new ScriptedPlanner([clickSave]), { surface, ax: surface });
    expect(surface.performed).toEqual([
      {
        kind: 'pointer',
        id: 'a1',
        gesture: { type: 'click', point: { x: 60, y: 30 }, button: 'left' },
      },
    ]);
    expect(session.entries[0]).toMatchObject({
      result: 'executed',
      grounding: {
        strategy: 'ax-exact',
        role: 'Button',
        name: 'Save',
        bounds: { x: 10, y: 20, width: 100, height: 20 },
        confidence: 'high',
      },
    });
    expect(agentSessionSchema.safeParse(session).success).toBe(true);
  });

  it('offers exactly one repair when the target is ambiguous', async () => {
    const surface = new FakeDesktop([notepad], { axTrees: { '42': ambiguousTree() } });
    const planner = new ScriptedPlanner([clickSave, clickQuickSave, undefined]);
    const session = await run(planner, { surface, ax: surface, maxActions: 1 });

    expect(planner.calls).toHaveLength(2);
    expect(planner.calls[1]?.repair).toMatchObject({
      query: save,
      refusal: { ok: false, kind: 'ambiguous' },
    });
    expect(planner.calls[1]?.repair?.refusal.candidates).toHaveLength(2);

    expect(surface.performed).toEqual([
      {
        kind: 'pointer',
        id: 'a1',
        gesture: { type: 'click', point: { x: 55, y: 55 }, button: 'left' },
      },
    ]);
    expect(session.entries.map(line)).toEqual(['a1:pointer:executed']);
  });

  it('journals a second refusal with its reason and keeps going', async () => {
    const surface = new FakeDesktop([notepad], { axTrees: { '42': ambiguousTree() } });
    const planner = new ScriptedPlanner([clickSave, clickSave, text, undefined]);
    const session = await run(planner, { surface, ax: surface });

    expect(session.entries.map(line)).toEqual(['refused:Save:ambiguous', 'a2:keys:executed']);
    expect(session.entries[0]).toMatchObject({
      result: 'refused',
      refused: { gesture: 'click', refusal: { kind: 'ambiguous' } },
    });
    // The refusal is part of the history the next proposal sees.
    expect(planner.calls[2]?.history[0]).toMatchObject({ result: 'refused' });
    expect(planner.calls.filter((call) => call.repair !== undefined)).toHaveLength(1);
    expect(surface.performed).toHaveLength(1);
  });

  it('refuses an element target with no AX source and repairs it to a point', async () => {
    const surface = new FakeDesktop();
    const planner = new ScriptedPlanner([clickSave, clickPoint]);
    const session = await run(planner, { surface });

    expect(planner.calls[1]?.repair?.refusal).toMatchObject({ ok: false, kind: 'not-found' });
    expect(surface.performed).toEqual([
      {
        kind: 'pointer',
        id: 'a1',
        gesture: { type: 'click', point: { x: 5, y: 5 }, button: 'left' },
      },
    ]);
    expect(session.entries.map(line)).toEqual(['a1:pointer:executed']);
  });

  it('applies the policy after grounding and still denies a consequential action', async () => {
    const surface = new FakeDesktop([terminal], {
      axTrees: { '7': terminalTree(node('Button', 'Run')) },
    });
    const session = await run(
      new ScriptedPlanner([clickElement({ app: 'terminal.exe', role: 'Button', name: 'Run' })]),
      { surface, ax: surface },
    );

    expect(surface.performed).toHaveLength(0);
    expect(session.entries[0]).toMatchObject({
      risk: 'consequential',
      decision: 'deny',
      result: 'refused',
      grounding: { role: 'Button', name: 'Run' },
    });
  });

  it('confirms a grounded action with its resolved point, not the element query', async () => {
    const surface = new FakeDesktop([terminal], {
      axTrees: { '7': terminalTree(node('Button', 'Run')) },
    });
    const confirmed: unknown[] = [];
    await run(
      new ScriptedPlanner([clickElement({ app: 'terminal.exe', role: 'Button', name: 'Run' })]),
      {
        surface,
        ax: surface,
        confirm: async (action) => {
          confirmed.push(action);
          return true;
        },
      },
    );

    expect(confirmed).toHaveLength(1);
    expect(confirmed[0]).toMatchObject({
      kind: 'pointer',
      gesture: { type: 'click', point: { x: 60, y: 30 } },
    });
    expect((confirmed[0] as { gesture: object }).gesture).not.toHaveProperty('element');
    expect(surface.performed).toHaveLength(1);
  });

  it('journals a deterministic golden sequence', async () => {
    const golden = (): Promise<AgentSession> => {
      const surface = new FakeDesktop([notepad], {
        axTrees: {
          '42': tree(
            node('Button', 'Close', { bounds: { x: 0, y: 0, width: 20, height: 10 } }),
            ...saveButtons(),
          ),
        },
      });
      const planner = new ScriptedPlanner([
        clickElement({ app: 'notepad.exe', role: 'Button', name: 'Close' }),
        text,
        clickSave,
        clickQuickSave,
        clickSave,
        clickSave,
        undefined,
      ]);
      return run(planner, {
        surface,
        ax: surface,
        now: () => new Date('2026-12-23T00:00:00.000Z'),
      });
    };

    const first = await golden();
    const second = await golden();
    expect(JSON.stringify(second)).toBe(JSON.stringify(first));
    expect(first.entries.map(line)).toEqual([
      'a1:pointer:executed',
      'a2:keys:executed',
      'a3:pointer:executed',
      'refused:Save:ambiguous',
    ]);
    expect(first.outcome).toBe('completed');
    expect(agentSessionSchema.safeParse(first).success).toBe(true);
  });
});
