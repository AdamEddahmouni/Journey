import { describe, expect, it } from 'vitest';
import type { JourneyStep, TerminalAction, TerminalOperation } from '@journey/protocol';
import { unsupportedTargetOperation, type TargetResult } from '../target/index.js';
import type {
  TerminalAdapter,
  TerminalProfile,
  TerminalWaitCondition,
} from '../terminal/adapter.js';
import { FakeTerminalAdapter } from '../terminal/fake.js';
import { runOrchestration, type OrchestrationRunnerOptions } from './runner.js';

const createdAt = '2026-12-31T00:00:00.000Z';

const attendedProfile: TerminalProfile = { id: 'dev-shell' };
const unattendedProfile: TerminalProfile = { id: 'dev-shell', allowUnattendedCommands: true };

const terminalTarget = {
  id: 'shell',
  family: 'terminal' as const,
  profileId: 'dev-shell',
  allowCommands: ['pnpm test'],
};

const playbackStep = (
  id: string,
  projectId = 'saved-demo',
  schemaVersion: 1 | 2 = 2,
): Record<string, unknown> => ({
  type: 'playback',
  id,
  project: { id: projectId, schemaVersion },
});

const terminalStep = (
  id: string,
  action: TerminalOperation,
  target = 'shell',
): Record<string, unknown> => ({
  type: 'terminal',
  id,
  target,
  action,
});

const command = (line: string): TerminalOperation => ({ operation: 'command', command: line });
const typeText = (text: string): TerminalOperation => ({ operation: 'type', text });
const key = (name: string): TerminalOperation => ({ operation: 'key', key: name });

function makeDoc(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: 1,
    kind: 'orchestration',
    id: 'release-demo',
    name: 'Release demo',
    createdAt,
    targets: [terminalTarget],
    failurePolicy: 'stop',
    steps: [playbackStep('intro'), terminalStep('run-tests', command('pnpm test'))],
    ...overrides,
  };
}

type InteractHandler = (
  action: TerminalAction,
  signal?: AbortSignal,
) => TargetResult | Promise<TargetResult>;

type SynchronizeHandler = (
  condition: TerminalWaitCondition,
  signal?: AbortSignal,
) => TargetResult | Promise<TargetResult>;

interface SpyBehavior {
  launch?: TargetResult;
  interact?: InteractHandler;
  synchronize?: SynchronizeHandler;
  cleanupError?: boolean;
}

class SpyTerminalAdapter implements TerminalAdapter {
  calls: string[] = [];
  actions: TerminalAction[] = [];
  synchronized: TerminalWaitCondition[] = [];
  profile?: TerminalProfile;
  private readonly behavior: SpyBehavior;

  constructor(behavior: SpyBehavior = {}) {
    this.behavior = behavior;
  }

  capabilities() {
    return {
      family: 'terminal',
      platform: 'fake' as const,
      operations: ['capabilities', 'launchOrAttach', 'interact', 'synchronize', 'cleanup'] as const,
    };
  }

  async discover() {
    return unsupportedTargetOperation('discover');
  }

  async launchOrAttach(profile: TerminalProfile): Promise<TargetResult> {
    this.calls.push('launchOrAttach');
    this.profile = profile;
    return this.behavior.launch ?? { ok: true };
  }

  async observe() {
    return unsupportedTargetOperation('observe');
  }

  async interact(
    action: TerminalAction,
    options: { signal?: AbortSignal } = {},
  ): Promise<TargetResult> {
    this.calls.push('interact');
    this.actions.push(action);
    if (options.signal?.aborted) return { ok: false, detail: 'Cancelled before dispatch.' };
    return this.behavior.interact ? this.behavior.interact(action, options.signal) : { ok: true };
  }

  async capture() {
    return unsupportedTargetOperation('capture');
  }

  async synchronize(
    condition: TerminalWaitCondition,
    options: { signal?: AbortSignal } = {},
  ): Promise<TargetResult> {
    this.calls.push('synchronize');
    this.synchronized.push(condition);
    if (options.signal?.aborted) return { ok: false, detail: 'Cancelled before dispatch.' };
    return this.behavior.synchronize
      ? this.behavior.synchronize(condition, options.signal)
      : { ok: true };
  }

  async verifyState() {
    return unsupportedTargetOperation('verifyState');
  }

  async reset() {
    return unsupportedTargetOperation('reset');
  }

  async cleanup(): Promise<void> {
    this.calls.push('cleanup');
    if (this.behavior.cleanupError === true) throw new Error('cleanup failed');
  }
}

function makeHarness(
  overrides: Partial<OrchestrationRunnerOptions> & { behavior?: SpyBehavior } = {},
): {
  calls: string[];
  adapters: SpyTerminalAdapter[];
  played: Array<{ id: string; schemaVersion: number }>;
  options: OrchestrationRunnerOptions;
} {
  const calls: string[] = [];
  const adapters: SpyTerminalAdapter[] = [];
  const played: Array<{ id: string; schemaVersion: number }> = [];
  const { behavior, ...rest } = overrides;
  const options: OrchestrationRunnerOptions = {
    playback: {
      resolve: () => true,
      play: async (reference) => {
        calls.push(`play:${reference.id}:${reference.schemaVersion}`);
        played.push(reference);
      },
    },
    resolveProfile: (profileId) => (profileId === 'dev-shell' ? attendedProfile : undefined),
    createAdapter: () => {
      calls.push('createAdapter');
      const adapter = new SpyTerminalAdapter(behavior);
      adapters.push(adapter);
      return adapter;
    },
    ...rest,
  };
  return { calls, adapters, played, options };
}

describe('runOrchestration', () => {
  it('plays stored projects without creating or calling any terminal adapter', async () => {
    const h = makeHarness();
    const result = await runOrchestration(
      makeDoc({
        steps: [playbackStep('intro', 'browser-demo', 1), playbackStep('demo', 'saved-demo', 2)],
      }),
      h.options,
    );
    expect(result).toEqual({
      orchestrationId: 'release-demo',
      outcome: 'completed',
      steps: [
        { id: 'intro', type: 'playback', status: 'executed' },
        { id: 'demo', type: 'playback', status: 'executed' },
      ],
    });
    expect(h.calls).toEqual(['play:browser-demo:1', 'play:saved-demo:2']);
    expect(h.adapters).toHaveLength(0);
  });

  it('announces each started step and ignores listener errors', async () => {
    const started: Array<{ id: string; index: number }> = [];
    const h = makeHarness({
      resolveProfile: () => unattendedProfile,
      onStepStart: (step, index) => {
        started.push({ id: step.id, index });
        throw new Error('listener failed');
      },
    });
    const result = await runOrchestration(makeDoc(), h.options);
    expect(result.outcome).toBe('completed');
    expect(started).toEqual([
      { id: 'intro', index: 0 },
      { id: 'run-tests', index: 1 },
    ]);
  });

  it('runs playback before terminal steps and only then creates the adapter', async () => {
    const h = makeHarness({ resolveProfile: () => unattendedProfile });
    const result = await runOrchestration(makeDoc(), h.options);
    expect(result.outcome).toBe('completed');
    expect(result.steps).toMatchObject([
      { id: 'intro', type: 'playback', status: 'executed' },
      {
        id: 'run-tests',
        type: 'terminal',
        status: 'executed',
        policy: { risk: 'consequential', decision: 'allow' },
      },
    ]);
    expect(h.calls).toEqual(['play:saved-demo:2', 'createAdapter']);
    expect(h.adapters).toHaveLength(1);
    expect(h.adapters[0]?.profile).toEqual(unattendedProfile);
    expect(h.adapters[0]?.calls).toEqual(['launchOrAttach', 'interact', 'cleanup']);
    expect(h.adapters[0]?.actions).toEqual([
      { kind: 'terminal', id: 'run-tests', operation: 'command', command: 'pnpm test' },
    ]);
  });

  it('denies an allowlisted command unattended unless the profile opts in', async () => {
    const h = makeHarness();
    const result = await runOrchestration(
      makeDoc({ steps: [terminalStep('run-tests', command('pnpm test'))] }),
      h.options,
    );
    expect(result.outcome).toBe('failed');
    expect(result.detail).toBe('Step "run-tests" was refused.');
    expect(result.steps[0]).toMatchObject({
      status: 'refused',
      policy: { risk: 'consequential', decision: 'deny' },
    });
    expect(result.steps[0]?.detail).toContain(
      'the terminal profile does not allow unattended commands',
    );
    expect(h.calls).toEqual([]);
    expect(h.adapters).toHaveLength(0);
  });

  it('confirms consequential terminal input when attended and runs it only when confirmed', async () => {
    const prompts: Array<{ action: TerminalAction | JourneyStep; reasons: string[] }> = [];
    const h = makeHarness({
      confirm: async (action, reasons) => {
        prompts.push({ action, reasons });
        return true;
      },
    });
    const doc = makeDoc({ steps: [terminalStep('run-input', key('Enter'))] });
    const allowed = await runOrchestration(doc, h.options);
    expect(allowed.outcome).toBe('completed');
    expect(prompts).toHaveLength(1);
    expect(prompts[0]?.action).toMatchObject({
      kind: 'terminal',
      id: 'run-input',
      operation: 'key',
      key: 'Enter',
    });
    expect(prompts[0]?.reasons).toContain('consequential actions need confirmation');
    expect(h.adapters[0]?.calls).toEqual(['launchOrAttach', 'interact', 'cleanup']);

    const declined = makeHarness({ confirm: async () => false });
    const refused = await runOrchestration(doc, declined.options);
    expect(refused.outcome).toBe('failed');
    expect(refused.steps[0]).toMatchObject({
      status: 'refused',
      detail: 'The action was not confirmed.',
    });
    expect(declined.calls).toEqual([]);
    expect(declined.adapters).toHaveLength(0);
  });

  it('cancels a pending confirmation when the signal aborts', async () => {
    const controller = new AbortController();
    const h = makeHarness({
      signal: controller.signal,
      confirm: async () => {
        controller.abort();
        return false;
      },
    });
    const result = await runOrchestration(
      makeDoc({ steps: [terminalStep('commit', key('Enter')), playbackStep('after')] }),
      h.options,
    );
    expect(result.outcome).toBe('stopped');
    expect(result.detail).toBe('Stopped before step "commit".');
    expect(result.steps).toMatchObject([
      { id: 'commit', status: 'cancelled' },
      { id: 'after', status: 'skipped' },
    ]);
    expect(h.calls).toEqual([]);
    expect(h.adapters).toHaveLength(0);
  });

  it('keeps type and key input outside the allowlist grant', async () => {
    const h = makeHarness({ resolveProfile: () => unattendedProfile });
    const result = await runOrchestration(
      makeDoc({
        steps: [
          terminalStep('type-command', typeText('pnpm test')),
          terminalStep('commit-command', key('Enter')),
          playbackStep('after'),
        ],
      }),
      h.options,
    );
    expect(result.outcome).toBe('failed');
    expect(result.steps).toMatchObject([
      { id: 'type-command', status: 'executed' },
      {
        id: 'commit-command',
        status: 'refused',
        policy: { risk: 'consequential', decision: 'deny' },
      },
      { id: 'after', status: 'skipped' },
    ]);
    expect(h.adapters[0]?.calls).toEqual(['launchOrAttach', 'interact', 'cleanup']);
    expect(h.adapters[0]?.actions).toEqual([
      { kind: 'terminal', id: 'type-command', operation: 'type', text: 'pnpm test' },
    ]);
    expect(h.played).toHaveLength(0);
  });

  it('stops after the first failed step, skips the rest and never retries', async () => {
    const h = makeHarness({
      resolveProfile: () => unattendedProfile,
      behavior: { interact: () => ({ ok: false, detail: 'The command failed.' }) },
    });
    const result = await runOrchestration(
      makeDoc({
        steps: [
          terminalStep('first', command('pnpm test')),
          playbackStep('second'),
          terminalStep('third', command('pnpm test')),
        ],
      }),
      h.options,
    );
    expect(result.outcome).toBe('failed');
    expect(result.detail).toBe('Step "first" failed.');
    expect(result.steps).toMatchObject([
      { id: 'first', status: 'failed', detail: 'The command failed.' },
      { id: 'second', status: 'skipped' },
      { id: 'third', status: 'skipped' },
    ]);
    expect(h.played).toHaveLength(0);
    expect(h.adapters).toHaveLength(1);
    expect(h.adapters[0]?.calls).toEqual(['launchOrAttach', 'interact', 'cleanup']);
  });

  it('continues after a failed step under the continue policy and still fails the run', async () => {
    let interactions = 0;
    const h = makeHarness({
      resolveProfile: () => unattendedProfile,
      behavior: {
        interact: () => {
          interactions += 1;
          return interactions === 1 ? { ok: false, detail: 'First command failed.' } : { ok: true };
        },
      },
    });
    const result = await runOrchestration(
      makeDoc({
        failurePolicy: 'continue',
        steps: [
          terminalStep('first', command('pnpm test')),
          playbackStep('second'),
          terminalStep('third', command('pnpm test')),
        ],
      }),
      h.options,
    );
    expect(result.outcome).toBe('failed');
    expect(result.steps).toMatchObject([
      { id: 'first', status: 'failed' },
      { id: 'second', status: 'executed' },
      { id: 'third', status: 'executed' },
    ]);
    expect(h.played).toEqual([{ id: 'saved-demo', schemaVersion: 2 }]);
    expect(h.adapters).toHaveLength(1);
    expect(h.adapters[0]?.calls).toEqual(['launchOrAttach', 'interact', 'interact', 'cleanup']);
  });

  it('skips later terminal steps when playback fails under stop and calls no adapter', async () => {
    const h = makeHarness({
      playback: {
        resolve: () => true,
        play: async () => {
          throw new Error('decode failed');
        },
      },
    });
    const result = await runOrchestration(
      makeDoc({
        steps: [playbackStep('intro'), terminalStep('run-tests', command('pnpm test'))],
      }),
      h.options,
    );
    expect(result.outcome).toBe('failed');
    expect(result.detail).toBe('Step "intro" failed.');
    expect(result.steps).toMatchObject([
      { id: 'intro', status: 'failed', detail: 'The playback step failed.' },
      { id: 'run-tests', status: 'skipped' },
    ]);
    expect(h.calls).toEqual([]);
    expect(h.adapters).toHaveLength(0);
  });

  it('runs later steps and cleans up when playback fails under continue', async () => {
    const h = makeHarness({
      resolveProfile: () => unattendedProfile,
      playback: {
        resolve: () => true,
        play: async () => {
          throw new Error('decode failed');
        },
      },
    });
    const result = await runOrchestration(
      makeDoc({
        failurePolicy: 'continue',
        steps: [playbackStep('intro'), terminalStep('run-tests', command('pnpm test'))],
      }),
      h.options,
    );
    expect(result.outcome).toBe('failed');
    expect(result.steps).toMatchObject([
      { id: 'intro', status: 'failed' },
      { id: 'run-tests', status: 'executed' },
    ]);
    expect(h.adapters[0]?.calls).toEqual(['launchOrAttach', 'interact', 'cleanup']);
  });

  it('fails the step and cleans up when the adapter cannot start', async () => {
    const h = makeHarness({
      resolveProfile: () => unattendedProfile,
      behavior: { launch: { ok: false, detail: 'The shell did not start.' } },
    });
    const result = await runOrchestration(
      makeDoc({ steps: [terminalStep('run-tests', command('pnpm test'))] }),
      h.options,
    );
    expect(result.outcome).toBe('failed');
    expect(result.steps[0]).toMatchObject({
      status: 'failed',
      detail: 'The shell did not start.',
    });
    expect(h.adapters[0]?.calls).toEqual(['launchOrAttach', 'cleanup']);
  });

  it('fails later steps on a target whose adapter did not start, without retrying or interacting', async () => {
    const h = makeHarness({
      resolveProfile: () => unattendedProfile,
      behavior: { launch: { ok: false, detail: 'The shell did not start.' } },
    });
    const result = await runOrchestration(
      makeDoc({
        failurePolicy: 'continue',
        steps: [
          terminalStep('first', command('pnpm test')),
          terminalStep('second', command('pnpm test')),
        ],
      }),
      h.options,
    );
    expect(result.outcome).toBe('failed');
    expect(result.steps).toMatchObject([
      { id: 'first', status: 'failed', detail: 'The shell did not start.' },
      { id: 'second', status: 'failed', detail: 'The terminal target did not start.' },
    ]);
    expect(h.adapters).toHaveLength(1);
    expect(h.adapters[0]?.calls).toEqual(['launchOrAttach', 'cleanup']);
    expect(h.calls).toEqual(['createAdapter']);
  });

  it('stops on abort, records skipped steps and always calls cleanup', async () => {
    const controller = new AbortController();
    const h = makeHarness({
      resolveProfile: () => unattendedProfile,
      signal: controller.signal,
      behavior: {
        interact: () => {
          controller.abort();
          return { ok: false, detail: 'Cancelled' };
        },
      },
    });
    const result = await runOrchestration(
      makeDoc({
        steps: [
          terminalStep('first', command('pnpm test')),
          terminalStep('second', command('pnpm test')),
        ],
      }),
      h.options,
    );
    expect(result.outcome).toBe('stopped');
    expect(result.steps).toMatchObject([
      { id: 'first', status: 'cancelled' },
      { id: 'second', status: 'skipped' },
    ]);
    expect(h.adapters[0]?.calls).toEqual(['launchOrAttach', 'interact', 'cleanup']);
  });

  it('stops before step 1 when the signal is already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    const h = makeHarness({ signal: controller.signal });
    const result = await runOrchestration(makeDoc(), h.options);
    expect(result.outcome).toBe('stopped');
    expect(result.detail).toBe('Stopped before step 1.');
    expect(result.steps.every((step) => step.status === 'skipped')).toBe(true);
    expect(h.calls).toEqual([]);
    expect(h.adapters).toHaveLength(0);
  });

  it('fails before step 1 when a playback project reference cannot be resolved', async () => {
    const h = makeHarness({
      playback: { resolve: (reference) => reference.id !== 'missing', play: async () => {} },
    });
    const result = await runOrchestration(
      makeDoc({
        steps: [playbackStep('intro', 'missing'), terminalStep('run-tests', command('pnpm test'))],
      }),
      h.options,
    );
    expect(result).toMatchObject({
      outcome: 'failed',
      detail: 'Step "intro" references an unavailable project.',
    });
    expect(result.steps).toMatchObject([
      { id: 'intro', status: 'skipped' },
      { id: 'run-tests', status: 'skipped' },
    ]);
    expect(h.calls).toEqual([]);
    expect(h.adapters).toHaveLength(0);
  });

  it('fails before step 1 when a terminal profile cannot be resolved', async () => {
    const h = makeHarness({ resolveProfile: () => undefined });
    const result = await runOrchestration(makeDoc(), h.options);
    expect(result).toMatchObject({
      outcome: 'failed',
      detail: 'Terminal profile "dev-shell" is not available.',
    });
    expect(result.steps.every((step) => step.status === 'skipped')).toBe(true);
    expect(h.calls).toEqual([]);
    expect(h.adapters).toHaveLength(0);
  });

  it('fails before step 1 when the profile resolver throws', async () => {
    const h = makeHarness({
      resolveProfile: () => {
        throw new Error('profile store unreadable');
      },
    });
    const result = await runOrchestration(makeDoc(), h.options);
    expect(result).toMatchObject({
      outcome: 'failed',
      detail: 'Terminal profile "dev-shell" is not available.',
    });
    expect(result.steps.every((step) => step.status === 'skipped')).toBe(true);
    expect(h.calls).toEqual([]);
    expect(h.adapters).toHaveLength(0);
  });

  it('refuses a secret-bearing allowlist entry before step 1 without echoing it', async () => {
    const canary = 'ghp_CANARY1234567890';
    const h = makeHarness();
    const result = await runOrchestration(
      makeDoc({
        targets: [
          {
            ...terminalTarget,
            allowCommands: [
              `curl -H "Authorization: Bearer ${canary}" https://example.test`,
              'pnpm test',
            ],
          },
        ],
        steps: [playbackStep('intro')],
      }),
      h.options,
    );
    expect(result.outcome).toBe('failed');
    expect(result.detail).toBe('The terminal allowlist must not contain secret-bearing entries');
    expect(JSON.stringify(result)).not.toContain(canary);
    expect(h.calls).toEqual([]);
  });

  it('rejects an invalid or changed document without running any step', async () => {
    const h = makeHarness();
    const invalid = await runOrchestration({ kind: 'orchestration' }, h.options);
    expect(invalid).toEqual({
      outcome: 'failed',
      detail: 'The orchestration document is invalid.',
      steps: [],
    });

    const changed = await runOrchestration(
      makeDoc({ steps: [terminalStep('run-tests', command('pnpm test --watch'))] }),
      h.options,
    );
    expect(changed.outcome).toBe('failed');
    expect(changed.detail).toBe('The orchestration document is invalid.');
    expect(changed.steps).toEqual([]);
    expect(h.calls).toEqual([]);
  });

  it('never calls reset after a failed step', async () => {
    const calls: string[] = [];
    const adapter: TerminalAdapter = {
      capabilities: () => ({
        family: 'terminal',
        platform: 'fake',
        operations: ['capabilities', 'launchOrAttach', 'interact', 'synchronize', 'cleanup'],
      }),
      discover: async () => unsupportedTargetOperation('discover'),
      launchOrAttach: async () => {
        calls.push('launchOrAttach');
        return { ok: true };
      },
      observe: async () => unsupportedTargetOperation('observe'),
      interact: async () => {
        calls.push('interact');
        return { ok: false, detail: 'The command failed.' };
      },
      capture: async () => unsupportedTargetOperation('capture'),
      synchronize: async () => {
        calls.push('synchronize');
        return { ok: true };
      },
      verifyState: async () => unsupportedTargetOperation('verifyState'),
      reset: async () => {
        calls.push('reset');
        return { ok: true };
      },
      cleanup: async () => {
        calls.push('cleanup');
      },
    };
    const result = await runOrchestration(
      makeDoc({ steps: [terminalStep('run-tests', command('pnpm test'))] }),
      {
        playback: { resolve: () => true, play: async () => {} },
        resolveProfile: () => unattendedProfile,
        createAdapter: () => adapter,
      },
    );
    expect(result.outcome).toBe('failed');
    expect(calls).toEqual(['launchOrAttach', 'interact', 'cleanup']);
  });

  it('runs the fake terminal adapter behind policy without a real PTY', async () => {
    const terminal = new FakeTerminalAdapter({ outputs: { 'pnpm test': 'ok 12 tests' } });
    const result = await runOrchestration(
      makeDoc({
        steps: [
          terminalStep('run-tests', command('pnpm test')),
          terminalStep('wait', { operation: 'waitFor', text: 'ok 12 tests', timeoutMs: 1000 }),
        ],
      }),
      {
        playback: { resolve: () => true, play: async () => {} },
        resolveProfile: () => unattendedProfile,
        createAdapter: () => terminal,
      },
    );
    expect(result.outcome).toBe('completed');
    expect(result.steps.map((step) => step.status)).toEqual(['executed', 'executed']);
    expect(terminal.performed).toEqual([
      { kind: 'terminal', id: 'run-tests', operation: 'command', command: 'pnpm test' },
    ]);
    expect(terminal.synchronized).toEqual([
      { operation: 'waitFor', text: 'ok 12 tests', timeoutMs: 1000 },
    ]);
    expect(terminal.output).toBe('ok 12 tests');
    expect(terminal.cleanupCount).toBe(1);
  });

  it('dispatches terminal waitFor steps through synchronize', async () => {
    const h = makeHarness({ resolveProfile: () => unattendedProfile });
    const result = await runOrchestration(
      makeDoc({
        steps: [terminalStep('wait', { operation: 'waitFor', text: 'ready', timeoutMs: 1000 })],
      }),
      h.options,
    );
    expect(result.outcome).toBe('completed');
    expect(result.steps[0]).toMatchObject({ id: 'wait', type: 'terminal', status: 'executed' });
    expect(h.adapters[0]?.calls).toEqual(['launchOrAttach', 'synchronize', 'cleanup']);
    expect(h.adapters[0]?.actions).toEqual([]);
    expect(h.adapters[0]?.synchronized).toEqual([
      { operation: 'waitFor', text: 'ready', timeoutMs: 1000 },
    ]);
  });

  it('checks inputs and policy in dry-run mode without playing, launching or prompting', async () => {
    const prompts: unknown[] = [];
    const h = makeHarness({
      resolveProfile: () => unattendedProfile,
      confirm: async (action) => {
        prompts.push(action);
        return true;
      },
    });
    const result = await runOrchestration(makeDoc(), { ...h.options, dryRun: true });
    expect(result).toEqual({
      orchestrationId: 'release-demo',
      outcome: 'completed',
      detail: 'Dry run: no steps were run.',
      steps: [
        {
          id: 'intro',
          type: 'playback',
          status: 'skipped',
          detail: 'Dry run: would play the stored project.',
        },
        {
          id: 'run-tests',
          type: 'terminal',
          status: 'skipped',
          detail: 'Dry run: would run.',
          policy: {
            risk: 'consequential',
            decision: 'allow',
            reasons: ['terminal command execution is consequential', 'exact allowlist match'],
          },
        },
      ],
    });
    expect(h.calls).toEqual([]);
    expect(h.adapters).toHaveLength(0);
    expect(h.played).toHaveLength(0);
    expect(prompts).toEqual([]);

    const confirmNeeded = await runOrchestration(
      makeDoc({ steps: [terminalStep('run-input', key('Enter'))] }),
      {
        ...makeHarness({ confirm: async () => true }).options,
        dryRun: true,
      },
    );
    expect(confirmNeeded.outcome).toBe('completed');
    expect(confirmNeeded.steps[0]).toMatchObject({
      status: 'skipped',
      detail: 'Dry run: would wait for confirmation.',
      policy: { risk: 'consequential', decision: 'confirm' },
    });

    const denied = await runOrchestration(
      makeDoc({ steps: [terminalStep('run-input', key('Enter'))] }),
      { ...makeHarness().options, dryRun: true },
    );
    expect(denied.outcome).toBe('failed');
    expect(denied.steps[0]).toMatchObject({
      status: 'refused',
      policy: { risk: 'consequential', decision: 'deny' },
    });
    expect(denied.steps[0]?.detail).toContain('consequential actions are never taken unattended');
  });

  it('marks a completed run failed when cleanup throws', async () => {
    const h = makeHarness({
      resolveProfile: () => unattendedProfile,
      behavior: { cleanupError: true },
    });
    const result = await runOrchestration(
      makeDoc({ steps: [terminalStep('run-tests', command('pnpm test'))] }),
      h.options,
    );
    expect(result.outcome).toBe('failed');
    expect(result.detail).toBe('Target cleanup failed.');
    expect(result.cleanupFailed).toBe(true);
    expect(result.steps[0]?.status).toBe('executed');
    expect(h.adapters[0]?.calls).toEqual(['launchOrAttach', 'interact', 'cleanup']);
  });

  it('records cleanup failure without hiding an earlier failure', async () => {
    const h = makeHarness({
      resolveProfile: () => unattendedProfile,
      behavior: {
        interact: () => ({ ok: false, detail: 'The command failed.' }),
        cleanupError: true,
      },
    });
    const result = await runOrchestration(
      makeDoc({ steps: [terminalStep('run-tests', command('pnpm test'))] }),
      h.options,
    );
    expect(result).toMatchObject({
      outcome: 'failed',
      detail: 'Step "run-tests" failed.',
      cleanupFailed: true,
    });
  });
});
