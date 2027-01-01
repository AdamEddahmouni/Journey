import { describe, expect, it } from 'vitest';
import type { JourneyStep } from '@journey/protocol';
import { fakeBrowserPage } from '../../../../tests/helpers/fake-browser-page.js';
import { unsupportedTargetOperation, type TargetResult } from '../target/index.js';
import {
  BrowserTargetAdapter,
  type BrowserActorSession,
  type BrowserAdapter,
} from '../actor/target-adapter.js';
import { createSafetyPolicy } from '../safety/index.js';
import { FakeTerminalAdapter } from '../terminal/fake.js';
import type { TerminalProfile } from '../terminal/adapter.js';
import { runOrchestration, type OrchestrationRunnerOptions } from './runner.js';

const createdAt = '2026-12-31T00:00:00.000Z';
const START_URL = 'http://localhost:3000/';
const profile: TerminalProfile = { id: 'fake-shell', allowUnattendedCommands: true };

const browserTarget = { id: 'web', family: 'browser' as const, url: START_URL };
const terminalTarget = {
  id: 'shell',
  family: 'terminal' as const,
  profileId: 'fake-shell',
  allowCommands: ['echo ok'],
};

interface BrowserFixture {
  adapter: BrowserAdapter;
  gotos: string[];
  opens: () => number;
  closes: () => number;
  state: () => { attached: boolean; opens: number; closes: number; gotos: string[] };
}

function createBrowserFixture(
  pageOptions: Parameters<typeof fakeBrowserPage>[0] = {},
  fixtureOptions: { failClose?: boolean } = {},
): BrowserFixture {
  const fake = fakeBrowserPage(pageOptions, START_URL);
  let opens = 0;
  let closes = 0;
  const adapter = new BrowserTargetAdapter({
    policy: createSafetyPolicy(START_URL),
    actor: { postInteractionHoldMs: 0, recoveryBudgetMs: 0 },
    now: () => 0,
    openSession: async (): Promise<BrowserActorSession> => {
      opens += 1;
      return {
        page: fake.page,
        close: async () => {
          closes += 1;
          if (fixtureOptions.failClose === true) throw new Error('browser cleanup failed');
        },
      };
    },
  });
  return {
    adapter,
    gotos: fake.gotos,
    opens: () => opens,
    closes: () => closes,
    state: () => ({ attached: adapter.attached, opens, closes, gotos: [...fake.gotos] }),
  };
}

function createSpyBrowserAdapter(): {
  adapter: BrowserAdapter;
  calls: string[];
  actions: JourneyStep[];
} {
  const calls: string[] = [];
  const actions: JourneyStep[] = [];
  const adapter: BrowserAdapter = {
    capabilities: () => ({
      family: 'browser',
      platform: 'fake',
      operations: [
        'capabilities',
        'launchOrAttach',
        'interact',
        'synchronize',
        'verifyState',
        'reset',
        'cleanup',
      ],
    }),
    discover: async () => unsupportedTargetOperation('discover'),
    launchOrAttach: async (): Promise<TargetResult> => {
      calls.push('launchOrAttach');
      return { ok: true };
    },
    observe: async () => unsupportedTargetOperation('observe'),
    interact: async (action): Promise<TargetResult> => {
      calls.push('interact');
      actions.push(action);
      return { ok: true };
    },
    capture: async () => unsupportedTargetOperation('capture'),
    synchronize: async (): Promise<TargetResult> => {
      calls.push('synchronize');
      return { ok: true };
    },
    verifyState: async () => {
      calls.push('verifyState');
      return { ok: true, verified: true };
    },
    reset: async (): Promise<TargetResult> => {
      calls.push('reset');
      return { ok: true };
    },
    cleanup: async (): Promise<void> => {
      calls.push('cleanup');
    },
  };
  return { adapter, calls, actions };
}

function makeDoc(
  steps: unknown[],
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    schemaVersion: 1,
    kind: 'orchestration',
    id: 'cross-family',
    name: 'Cross family run',
    createdAt,
    targets: [terminalTarget, browserTarget],
    failurePolicy: 'stop',
    steps,
    ...overrides,
  };
}

const terminalCommand = (id: string, command = 'echo ok') => ({
  type: 'terminal',
  id,
  target: 'shell',
  action: { operation: 'command', command },
});
const terminalWait = (id: string, text = 'ok') => ({
  type: 'terminal',
  id,
  target: 'shell',
  action: { operation: 'waitFor', text, timeoutMs: 1000 },
});
const terminalKey = (id: string, key = 'Enter') => ({
  type: 'terminal',
  id,
  target: 'shell',
  action: { operation: 'key', key },
});
const browserNavigate = (id = 'open', url = `${START_URL}app`) => ({
  type: 'browser',
  id,
  target: 'web',
  action: { action: 'navigate', url },
});
const browserWait = (id = 'wait') => ({
  type: 'browser',
  id,
  target: 'web',
  action: { action: 'wait', durationMs: 0 },
});
const browserAssert = (id = 'check') => ({
  type: 'browser',
  id,
  target: 'web',
  action: {
    action: 'assert',
    target: { strategy: 'role', role: 'button', name: 'Ready' },
    state: 'visible',
    text: 'Ready',
  },
});
const browserClick = (id: string, name: string) => ({
  type: 'browser',
  id,
  target: 'web',
  action: { action: 'click', target: { strategy: 'role', role: 'button', name } },
});

describe('orchestration across terminal and browser families', () => {
  it('runs terminal and browser live steps through the same runner and contract, then cleans up both', async () => {
    const terminal = new FakeTerminalAdapter({ outputs: { 'echo ok': 'ok' } });
    const browser = createBrowserFixture();
    const result = await runOrchestration(
      makeDoc([
        terminalCommand('run'),
        browserNavigate(),
        browserWait(),
        browserAssert(),
        terminalWait('observed'),
      ]),
      {
        playback: { resolve: () => true, play: async () => {} },
        resolveProfile: (id) => (id === 'fake-shell' ? profile : undefined),
        createAdapter: () => terminal,
        createBrowserAdapter: () => browser.adapter,
      },
    );
    expect(result).toEqual({
      orchestrationId: 'cross-family',
      outcome: 'completed',
      steps: [
        {
          id: 'run',
          type: 'terminal',
          status: 'executed',
          policy: {
            risk: 'consequential',
            decision: 'allow',
            reasons: ['terminal command execution is consequential', 'exact allowlist match'],
          },
        },
        {
          id: 'open',
          type: 'browser',
          status: 'executed',
          policy: { risk: 'navigate', decision: 'allow', reasons: ['navigation changes the page'] },
        },
        {
          id: 'wait',
          type: 'browser',
          status: 'executed',
          policy: {
            risk: 'observe',
            decision: 'allow',
            reasons: ['wait does not change application state'],
          },
        },
        {
          id: 'check',
          type: 'browser',
          status: 'executed',
          policy: {
            risk: 'observe',
            decision: 'allow',
            reasons: ['assert does not change application state'],
          },
        },
        {
          id: 'observed',
          type: 'terminal',
          status: 'executed',
          policy: { risk: 'observe', decision: 'allow', reasons: ['waiting changes nothing'] },
        },
      ],
    });
    expect(terminal.performed).toEqual([
      { kind: 'terminal', id: 'run', operation: 'command', command: 'echo ok' },
    ]);
    expect(terminal.synchronized).toEqual([{ operation: 'waitFor', text: 'ok', timeoutMs: 1000 }]);
    expect(terminal.cleanupCount).toBe(1);
    expect(browser.gotos).toEqual([`${START_URL}app`]);
    expect(browser.opens()).toBe(1);
    expect(browser.closes()).toBe(1);
    expect(browser.state().attached).toBe(false);
  });

  it('asks one confirmation gate for consequential actions of both families', async () => {
    const prompts: Array<{ action: unknown; reasons: string[] }> = [];
    const terminal = new FakeTerminalAdapter();
    const browser = createSpyBrowserAdapter();
    const options: OrchestrationRunnerOptions = {
      playback: { resolve: () => true, play: async () => {} },
      resolveProfile: () => profile,
      createAdapter: () => terminal,
      createBrowserAdapter: () => browser.adapter,
      confirm: async (action, reasons) => {
        prompts.push({ action, reasons });
        return true;
      },
    };
    const result = await runOrchestration(
      makeDoc([terminalKey('commit'), browserNavigate(), browserClick('remove', 'Delete account')]),
      options,
    );
    expect(result.outcome).toBe('completed');
    expect(result.steps.map((step) => step.status)).toEqual(['executed', 'executed', 'executed']);
    expect(result.steps[0]?.policy).toMatchObject({ risk: 'consequential', decision: 'confirm' });
    expect(result.steps[2]?.policy).toMatchObject({ risk: 'consequential', decision: 'confirm' });
    expect(prompts).toHaveLength(2);
    expect(prompts[0]?.action).toMatchObject({ kind: 'terminal', operation: 'key', key: 'Enter' });
    expect(prompts[1]?.action).toMatchObject({
      action: 'click',
      target: { strategy: 'role', role: 'button', name: 'Delete account' },
    });
    expect(prompts[1]?.reasons).toContain('consequential actions need confirmation');
    expect(browser.calls).toEqual(['launchOrAttach', 'interact', 'interact', 'cleanup']);
    expect(terminal.cleanupCount).toBe(1);

    const declinedTerminal = new FakeTerminalAdapter();
    const declinedBrowser = createSpyBrowserAdapter();
    const declined = await runOrchestration(
      makeDoc([terminalKey('commit'), browserClick('remove', 'Delete account')], {
        failurePolicy: 'continue',
      }),
      {
        playback: { resolve: () => true, play: async () => {} },
        resolveProfile: () => profile,
        createAdapter: () => declinedTerminal,
        createBrowserAdapter: () => declinedBrowser.adapter,
        confirm: async () => false,
      },
    );
    expect(declined.outcome).toBe('failed');
    expect(declined.steps.map((step) => step.status)).toEqual(['refused', 'refused']);
    expect(declined.steps.map((step) => step.detail)).toEqual([
      'The action was not confirmed.',
      'The action was not confirmed.',
    ]);
    expect(declinedTerminal.cleanupCount).toBe(0);
    expect(declinedBrowser.calls).toEqual([]);
  });

  it('denies consequential actions of both families unattended without creating adapters', async () => {
    let terminalCreated = 0;
    let browserCreated = 0;
    const result = await runOrchestration(
      makeDoc([terminalKey('commit'), browserNavigate(), browserClick('remove', 'Delete account')]),
      {
        playback: { resolve: () => true, play: async () => {} },
        resolveProfile: () => profile,
        createAdapter: () => {
          terminalCreated += 1;
          return new FakeTerminalAdapter();
        },
        createBrowserAdapter: () => {
          browserCreated += 1;
          return createBrowserFixture().adapter;
        },
      },
    );
    expect(result.outcome).toBe('failed');
    expect(result.detail).toBe('Step "commit" was refused.');
    expect(result.steps).toMatchObject([
      {
        id: 'commit',
        status: 'refused',
        policy: { risk: 'consequential', decision: 'deny' },
      },
      { id: 'open', status: 'skipped' },
      { id: 'remove', status: 'skipped' },
    ]);
    expect(result.steps[0]?.detail).toContain('consequential actions are never taken unattended');
    expect(terminalCreated).toBe(0);
    expect(browserCreated).toBe(0);
  });

  it('cleans up both attached adapters when a browser step fails under the stop policy', async () => {
    const terminal = new FakeTerminalAdapter({ outputs: { 'echo ok': 'ok' } });
    const browser = createBrowserFixture({ text: 'Wrong' });
    const result = await runOrchestration(
      makeDoc([
        terminalCommand('run'),
        browserNavigate(),
        browserAssert('check'),
        terminalWait('after'),
      ]),
      {
        playback: { resolve: () => true, play: async () => {} },
        resolveProfile: () => profile,
        createAdapter: () => terminal,
        createBrowserAdapter: () => browser.adapter,
      },
    );
    expect(result.outcome).toBe('failed');
    expect(result.steps).toMatchObject([
      { id: 'run', status: 'executed' },
      { id: 'open', status: 'executed' },
      { id: 'check', type: 'browser', status: 'failed' },
      { id: 'after', status: 'skipped' },
    ]);
    expect(result.steps[2]?.detail).toContain('Assertion failed');
    expect(terminal.cleanupCount).toBe(1);
    expect(browser.closes()).toBe(1);
    expect(browser.state().attached).toBe(false);
  });

  it('records cleanup failure for both families without hiding an earlier failure', async () => {
    const terminal = new FakeTerminalAdapter({ outputs: { 'echo ok': 'ok' } });
    terminal.cleanup = async () => {
      terminal.cleanupCount += 1;
      throw new Error('terminal cleanup failed');
    };
    const browser = createBrowserFixture({ text: 'Wrong' }, { failClose: true });
    const result = await runOrchestration(
      makeDoc([terminalCommand('run'), browserAssert('check')]),
      {
        playback: { resolve: () => true, play: async () => {} },
        resolveProfile: () => profile,
        createAdapter: () => terminal,
        createBrowserAdapter: () => browser.adapter,
      },
    );
    expect(result.outcome).toBe('failed');
    expect(result.cleanupFailed).toBe(true);
    expect(result.detail).toBe('Step "check" failed.');
    expect(terminal.cleanupCount).toBe(1);
    expect(browser.closes()).toBe(1);
  });

  it('fails before step 1 when a browser target has no adapter factory', async () => {
    const result = await runOrchestration(makeDoc([browserNavigate()]), {
      playback: { resolve: () => true, play: async () => {} },
      resolveProfile: () => profile,
      createAdapter: () => new FakeTerminalAdapter(),
    });
    expect(result).toMatchObject({
      outcome: 'failed',
      detail: 'Browser targets are not supported by this runner.',
    });
    expect(result.steps.every((step) => step.status === 'skipped')).toBe(true);
  });

  it('uses a runner-supplied binding for browser launch and blocks browser targets in dry-run without launching', async () => {
    const bindings: unknown[] = [];
    let created = 0;
    const browser = createBrowserFixture();
    const options: OrchestrationRunnerOptions = {
      playback: { resolve: () => true, play: async () => {} },
      resolveProfile: () => profile,
      createAdapter: () => new FakeTerminalAdapter(),
      createBrowserAdapter: (_target, binding) => {
        created += 1;
        bindings.push(binding);
        return browser.adapter;
      },
      browserBinding: (target) => ({ url: target.url, headed: true }),
      confirm: async () => false,
      dryRun: true,
    };
    const planned = await runOrchestration(
      makeDoc([
        terminalCommand('run'),
        browserNavigate(),
        browserClick('remove', 'Delete account'),
      ]),
      options,
    );
    expect(planned.outcome).toBe('completed');
    expect(planned.detail).toBe('Dry run: no steps were run.');
    expect(planned.steps).toMatchObject([
      { id: 'run', status: 'skipped', detail: 'Dry run: would run.' },
      { id: 'open', status: 'skipped', detail: 'Dry run: would run.' },
      {
        id: 'remove',
        status: 'skipped',
        detail: 'Dry run: would wait for confirmation.',
        policy: { risk: 'consequential', decision: 'confirm' },
      },
    ]);
    expect(created).toBe(0);
    expect(bindings).toEqual([]);
    expect(browser.opens()).toBe(0);

    const denied = await runOrchestration(makeDoc([browserClick('remove', 'Delete account')]), {
      playback: { resolve: () => true, play: async () => {} },
      resolveProfile: () => profile,
      createAdapter: () => new FakeTerminalAdapter(),
      createBrowserAdapter: () => browser.adapter,
      dryRun: true,
    });
    expect(denied.outcome).toBe('failed');
    expect(denied.steps[0]).toMatchObject({
      status: 'refused',
      policy: { risk: 'consequential', decision: 'deny' },
    });
    expect(browser.opens()).toBe(0);
  });
});
