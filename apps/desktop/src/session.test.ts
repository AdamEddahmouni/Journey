import { describe, expect, it } from 'vitest';
import {
  FakeDesktop,
  UnsupportedPlatformError,
  WindowsDesktop,
  type AgentPlanner,
  type PlannerInput,
} from '@journey/core';
import { ConfirmationQueue } from './confirm.js';
import {
  createShellSurface,
  runDesktopSession,
  type SessionDeps,
  type SessionStatus,
} from './session.js';

class ScriptedPlanner implements AgentPlanner {
  readonly calls: PlannerInput[] = [];
  private readonly queue: unknown[];

  constructor(actions: unknown[]) {
    this.queue = [...actions];
  }

  async propose(input: PlannerInput): Promise<unknown | undefined> {
    this.calls.push(input);
    return this.queue.shift();
  }
}

const enter = { kind: 'keys', id: 'x', input: { type: 'chord', chord: 'Enter' } };
const text = { kind: 'keys', id: 'x', input: { type: 'text', text: 'hello' } };

/** Yield to the event loop until the run has made the expected progress. */
async function until(condition: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  throw new Error('condition was never met');
}

function firstPendingId(queue: ConfirmationQueue): string {
  const [pending] = queue.pending();
  if (pending === undefined) {
    throw new Error('expected a pending confirmation');
  }
  return pending.id;
}

function setup(actions: unknown[], surface = new FakeDesktop()) {
  const confirmations = new ConfirmationQueue();
  const statuses: SessionStatus[] = [];
  const planner = new ScriptedPlanner(actions);
  const deps: SessionDeps = {
    surface,
    planner,
    confirmations,
    onStatus: (status) => statuses.push(status),
  };
  return { deps, confirmations, statuses, planner, surface };
}

describe('createShellSurface', () => {
  it.each(['darwin', 'linux'] as const)(
    'refuses %s instead of spawning the Windows helper',
    async (platform) => {
      await expect(createShellSurface(platform)).rejects.toBeInstanceOf(UnsupportedPlatformError);
      await expect(createShellSurface(platform)).rejects.toThrow(/not implemented on .+ yet/);
    },
  );

  it('builds the Windows surface and shared accessibility source on win32', async () => {
    const shell = await createShellSurface('win32');
    expect(shell.surface).toBeInstanceOf(WindowsDesktop);
    expect(shell.ax).toBeDefined();
    expect(() => shell.dispose()).not.toThrow();
  });
});

describe('runDesktopSession', () => {
  it('emits planning, waiting, acting and stopped statuses in order', async () => {
    const { deps, confirmations, statuses } = setup([enter, text]);

    const run = runDesktopSession(deps, 'press enter and type');
    await until(() => confirmations.pending().length === 1);
    confirmations.resolve(firstPendingId(confirmations), true);
    const session = await run;

    expect(statuses.map((status) => status.state)).toEqual([
      'planning',
      'waiting',
      'acting',
      'acting',
      'planning',
      'acting',
      'planning',
      'stopped',
    ]);
    expect(statuses.at(-1)).toEqual({ state: 'stopped', caption: 'Session complete.' });
    expect(session.entries.map((entry) => entry.result)).toEqual(['executed', 'executed']);
  });

  it('routes a confirmation through the queue and executes it when allowed', async () => {
    const { deps, confirmations } = setup([enter]);

    const run = runDesktopSession(deps, 'press enter');
    await until(() => confirmations.pending().length === 1);

    const [pending] = confirmations.pending();
    expect(pending?.action).toMatchObject({
      kind: 'keys',
      input: { type: 'chord', chord: 'Enter' },
    });
    expect(pending?.reasons).toContain('consequential actions need confirmation');

    confirmations.resolve(pending?.id ?? '', true);
    const session = await run;

    expect(session.entries[0]).toMatchObject({ decision: 'confirm', result: 'executed' });
  });

  it('records a denied confirmation as refused and keeps going', async () => {
    const { deps, confirmations } = setup([enter, text]);

    const run = runDesktopSession(deps, 'press enter then type');
    await until(() => confirmations.pending().length === 1);
    confirmations.resolve(firstPendingId(confirmations), false);
    const session = await run;

    expect(session.entries.map((entry) => entry.result)).toEqual(['refused', 'executed']);
  });

  it('stops the session when the signal is aborted mid-run', async () => {
    const { deps, confirmations, surface, statuses } = setup([enter, text]);
    const controller = new AbortController();

    const run = runDesktopSession(deps, 'press enter then type', {
      signal: controller.signal,
    });
    await until(() => confirmations.pending().length === 1);

    controller.abort();
    const session = await run;

    expect(session.outcome).toBe('stopped');
    expect(surface.performed).toEqual([]);
    expect(confirmations.pending()).toEqual([]);
    expect(statuses.at(-1)?.state).toBe('stopped');
  });

  it('refuses to start when the signal is already aborted', async () => {
    const { deps, planner, statuses } = setup([text]);
    const controller = new AbortController();
    controller.abort();

    await expect(
      runDesktopSession(deps, 'type hello', { signal: controller.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' });

    expect(planner.calls).toHaveLength(0);
    expect(statuses).toEqual([{ state: 'stopped', caption: 'Stopped.' }]);
  });

  it('forwards the action bound to the engine', async () => {
    const { deps } = setup([text, text, text]);

    const session = await runDesktopSession(deps, 'type three times', { maxActions: 1 });

    expect(session.entries).toHaveLength(1);
    expect(session.outcome).toBe('stopped');
  });
});
