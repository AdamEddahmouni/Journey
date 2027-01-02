import { chmodSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { terminalActionSchema, type TerminalAction } from '@journey/protocol';
import { describeTargetAdapterConformance } from '../../../../tests/helpers/target-adapter-conformance.js';
import type { TerminalProfile, TerminalWaitCondition } from './adapter.js';
import { PtyTerminalAdapter, terminalKeySequence } from './pty.js';
import { ensureSpawnHelpersExecutable, macSpawnHelperPaths } from './spawn-helper.js';

const CHILD_SCRIPT = `
const readline = require('node:readline');
const secret = process.env.JOURNEY_PTY_SECRET;
process.stdout.write('READY-MARKER\\n');
if (typeof process.stdout.on === 'function') {
  process.stdout.on('resize', () => {
    process.stdout.write('SIZE:' + process.stdout.columns + 'x' + process.stdout.rows + '\\n');
  });
}
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  if (line === 'exit') {
    process.stdout.write('BYE-MARKER\\n');
    process.exit(0);
  }
  if (line === 'secret') {
    process.stdout.write('token=ghp_' + 'PtyTest1234567890' + '\\n');
    return;
  }
  if (line === 'envsecret') {
    process.stdout.write('envsecret=' + (secret || 'none') + '\\n');
    return;
  }
  if (line === 'envdump') {
    process.stdout.write(
      'profile=' + (process.env.JOURNEY_PROFILE_VALUE || 'absent') +
      ' parent=' + (process.env.JOURNEY_UNRELATED_PARENT_SECRET || 'absent') + '\\n',
    );
    return;
  }
  if (line === 'plain') {
    process.stdout.write('PLAIN-OUTPUT\\n');
    return;
  }
  if (line === 'unterminated') {
    process.stdout.write('UNTERMINATED-PROMPT');
    return;
  }
  if (line === 'flood') {
    process.stdout.write('word '.repeat(20000) + '\\nEND-FLOOD\\n');
    return;
  }
  process.stdout.write('GOT:' + line + '\\n');
});
`;

const DECLARED_SECRET = 'pty-declared-secret-42';
const PROVIDER_SECRET = 'ghp_PtyTest1234567890';

let workDir = '';
let childScript = '';
let adapters: PtyTerminalAdapter[] = [];

function action(operation: Record<string, unknown>): TerminalAction {
  return terminalActionSchema.parse({ kind: 'terminal', id: 't1', ...operation });
}

function makeAdapter(options: ConstructorParameters<typeof PtyTerminalAdapter>[0] = {}) {
  const adapter = new PtyTerminalAdapter(options);
  adapters.push(adapter);
  return adapter;
}

function localProfile(overrides: Partial<TerminalProfile> = {}): TerminalProfile {
  return {
    id: 'dev-shell',
    program: process.execPath,
    args: [childScript],
    cwd: workDir,
    ...overrides,
  };
}

async function waitFor(adapter: PtyTerminalAdapter, text: string, timeoutMs = 5000) {
  return adapter.interact(
    terminalActionSchema.parse({
      kind: 'terminal',
      id: 'wait',
      operation: 'waitFor',
      text,
      timeoutMs,
    }),
  );
}

async function waitForDeath(pid: number, timeoutMs = 2000): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      process.kill(pid, 0);
    } catch {
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return false;
}

beforeAll(() => {
  workDir = mkdtempSync(join(tmpdir(), 'journey-pty-'));
  childScript = join(workDir, 'child.cjs');
  writeFileSync(childScript, CHILD_SCRIPT, 'utf8');
});

afterEach(async () => {
  for (const adapter of adapters) await adapter.cleanup();
  adapters = [];
});

afterAll(() => {
  rmSync(workDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe('terminalKeySequence', () => {
  it('maps documented control, navigation and function keys', () => {
    expect(terminalKeySequence('Enter')).toBe('\r');
    expect(terminalKeySequence('Shift+Enter')).toBe('\r');
    expect(terminalKeySequence('Alt+Enter')).toBe('\x1b\r');
    expect(terminalKeySequence('Escape')).toBe('\x1b');
    expect(terminalKeySequence('Tab')).toBe('\t');
    expect(terminalKeySequence('Shift+Tab')).toBe('\x1b[Z');
    expect(terminalKeySequence('Backspace')).toBe('\x7f');
    expect(terminalKeySequence('Space')).toBe(' ');
    expect(terminalKeySequence('Ctrl+Space')).toBe('\x00');
    expect(terminalKeySequence('ArrowUp')).toBe('\x1b[A');
    expect(terminalKeySequence('ArrowDown')).toBe('\x1b[B');
    expect(terminalKeySequence('ArrowRight')).toBe('\x1b[C');
    expect(terminalKeySequence('ArrowLeft')).toBe('\x1b[D');
    expect(terminalKeySequence('Shift+ArrowUp')).toBe('\x1b[1;2A');
    expect(terminalKeySequence('Ctrl+ArrowUp')).toBe('\x1b[1;5A');
    expect(terminalKeySequence('Alt+ArrowDown')).toBe('\x1b[1;3B');
    expect(terminalKeySequence('Home')).toBe('\x1b[H');
    expect(terminalKeySequence('End')).toBe('\x1b[F');
    expect(terminalKeySequence('PageUp')).toBe('\x1b[5~');
    expect(terminalKeySequence('Shift+PageUp')).toBe('\x1b[5;2~');
    expect(terminalKeySequence('Delete')).toBe('\x1b[3~');
    expect(terminalKeySequence('F1')).toBe('\x1bOP');
    expect(terminalKeySequence('Shift+F1')).toBe('\x1b[1;2P');
    expect(terminalKeySequence('F5')).toBe('\x1b[15~');
    expect(terminalKeySequence('F12')).toBe('\x1b[24~');
  });

  it('maps control and alt chords and refuses unsupported OS chords', () => {
    expect(terminalKeySequence('Ctrl+C')).toBe('\x03');
    expect(terminalKeySequence('Ctrl+D')).toBe('\x04');
    expect(terminalKeySequence('Ctrl+L')).toBe('\x0c');
    expect(terminalKeySequence('Ctrl+Z')).toBe('\x1a');
    expect(terminalKeySequence('Alt+x')).toBe('\x1bx');
    expect(terminalKeySequence('Alt+Shift+X')).toBe('\x1bX');
    expect(terminalKeySequence('Shift+A')).toBe('A');
    expect(terminalKeySequence('Ctrl+Alt+C')).toBe('\x1b\x03');
    expect(terminalKeySequence('Alt+1')).toBe('\x1b1');
    for (const key of [
      'Meta+C',
      'Cmd+C',
      'Win+C',
      'Ctrl+Ctrl+C',
      'Ctrl+Tab',
      'Ctrl+Enter',
      'Ctrl+1',
      'Shift+1',
      'Bogus+C',
      'Ctrl+?',
    ]) {
      expect(terminalKeySequence(key), key).toBeUndefined();
    }
  });
});

describe('macOS spawn-helper repair', () => {
  it('builds the prebuild and build helper paths for the architecture', () => {
    expect(macSpawnHelperPaths('/opt/node-pty', 'arm64')).toEqual([
      join('/opt/node-pty', 'prebuilds', 'darwin-arm64', 'spawn-helper'),
      join('/opt/node-pty', 'build', 'Release', 'spawn-helper'),
    ]);
  });

  it('adds the execute bit to an existing helper and ignores missing files', () => {
    const dir = mkdtempSync(join(tmpdir(), 'journey-spawn-helper-'));
    try {
      const helper = join(dir, 'spawn-helper');
      writeFileSync(helper, 'helper');
      if (process.platform !== 'win32') chmodSync(helper, 0o644);
      const missing = join(dir, 'missing', 'spawn-helper');
      expect(() => ensureSpawnHelpersExecutable([missing, helper])).not.toThrow();
      if (process.platform !== 'win32') {
        expect(statSync(helper).mode & 0o777).toBe(0o755);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('PtyTerminalAdapter', () => {
  it('reports platform capabilities without side effects', () => {
    const adapter = makeAdapter();
    const platform =
      process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'macos' : 'linux';
    expect(adapter.capabilities()).toEqual({
      family: 'terminal',
      platform,
      operations: ['capabilities', 'launchOrAttach', 'interact', 'synchronize', 'cleanup'],
    });
    expect(adapter.attached).toBe(false);
    expect(adapter.cleanupCount).toBe(0);
    expect(adapter.redactionReport().totalRedactions).toBe(0);
  });

  it('reports unsupported platform capabilities and fails closed', async () => {
    const adapter = makeAdapter({ platform: 'freebsd' });
    expect(adapter.capabilities()).toEqual({
      family: 'terminal',
      platform: 'unsupported',
      operations: ['capabilities', 'cleanup'],
    });
    expect(await adapter.launchOrAttach(localProfile())).toEqual({
      ok: false,
      code: 'unsupported',
      detail: 'The target adapter does not support the launchOrAttach operation.',
    });
    expect(await adapter.interact(action({ operation: 'type', text: 'x' }))).toEqual({
      ok: false,
      code: 'unsupported',
      detail: 'The target adapter does not support the interact operation.',
    });
    expect(await adapter.synchronize({ operation: 'waitFor', text: 'x', timeoutMs: 1000 })).toEqual(
      {
        ok: false,
        code: 'unsupported',
        detail: 'The target adapter does not support the synchronize operation.',
      },
    );
  });

  it('requires local program, cwd and valid env fields without echoing values', async () => {
    const adapter = makeAdapter();
    expect(await adapter.launchOrAttach({ id: 'dev' })).toEqual({
      ok: false,
      detail: 'The terminal profile does not define a program.',
    });
    expect(await adapter.launchOrAttach({ id: 'dev', program: process.execPath })).toEqual({
      ok: false,
      detail: 'The terminal profile does not define a working directory.',
    });
    expect(
      await adapter.launchOrAttach(
        localProfile({ env: { 'BAD-NAME': 'value-1' } as Record<string, string> }),
      ),
    ).toEqual({ ok: false, detail: 'The terminal profile has an invalid environment.' });
    expect(await adapter.launchOrAttach(localProfile({ secretEnv: ['BAD-NAME'] }))).toEqual({
      ok: false,
      detail: 'The terminal profile has an invalid secret environment name.',
    });
    expect(adapter.attached).toBe(false);
    expect(adapter.redactedOutput()).toBe('');
  });

  it('streams redacted output chunks as they arrive and ignores listener errors', async () => {
    const chunks: string[] = [];
    const env = { ...process.env, JOURNEY_PTY_SECRET: DECLARED_SECRET };
    const adapter = makeAdapter({ env, onOutput: (text) => chunks.push(text) });
    expect(
      await adapter.launchOrAttach(localProfile({ secretEnv: ['JOURNEY_PTY_SECRET'] })),
    ).toEqual({
      ok: true,
    });
    expect(await waitFor(adapter, 'READY-MARKER')).toEqual({ ok: true });
    expect(chunks.join('')).toContain('READY-MARKER');
    expect(
      await adapter.interact(action({ id: 'cmd-secret', operation: 'command', command: 'secret' })),
    ).toEqual({ ok: true });
    expect(await waitFor(adapter, 'token=')).toEqual({ ok: true });
    const live = chunks.join('');
    expect(live).toContain('token=***');
    expect(live).not.toContain(PROVIDER_SECRET);
    expect(live).not.toContain(DECLARED_SECRET);

    const throwing = makeAdapter({
      onOutput: () => {
        throw new Error('listener failed');
      },
    });
    expect(await throwing.launchOrAttach(localProfile())).toEqual({ ok: true });
    expect(await waitFor(throwing, 'READY-MARKER')).toEqual({ ok: true });
  });

  it('fails on a missing secret variable and names only that variable', async () => {
    const missing = 'JOURNEY_PTY_MISSING_SECRET_VAR';
    const env = { ...process.env };
    delete env[missing];
    const adapter = makeAdapter({ env });
    expect(await adapter.launchOrAttach(localProfile({ secretEnv: [missing] }))).toEqual({
      ok: false,
      detail: `Terminal secret variable "${missing}" is not set.`,
    });
    expect(adapter.attached).toBe(false);
    expect(adapter.redactedOutput()).toBe('');
  });

  it('runs commands, types keys, resizes and redacts the real PTY stream', async () => {
    const env = {
      ...process.env,
      JOURNEY_PTY_SECRET: DECLARED_SECRET,
      JOURNEY_UNRELATED_PARENT_SECRET: 'parent-secret-value',
    };
    const adapter = makeAdapter({ env });
    const profile = localProfile({
      env: { JOURNEY_PROFILE_VALUE: 'local-profile-value' },
      secretEnv: ['JOURNEY_PTY_SECRET'],
    });
    expect(await adapter.launchOrAttach(profile)).toEqual({ ok: true });
    expect(adapter.attached).toBe(true);
    expect(await waitFor(adapter, 'READY-MARKER')).toEqual({ ok: true });
    expect(await adapter.launchOrAttach(profile)).toEqual({
      ok: false,
      detail: 'The terminal is already attached.',
    });

    expect(
      await adapter.interact(action({ id: 'cmd-secret', operation: 'command', command: 'secret' })),
    ).toEqual({
      ok: true,
    });
    expect(
      await adapter.interact(
        action({
          id: 'wait-token',
          operation: 'waitFor',
          text: 'token=',
          timeoutMs: 5000,
        }),
      ),
    ).toEqual({ ok: true });
    expect(adapter.redactedOutput()).not.toContain(PROVIDER_SECRET);

    expect(
      await adapter.interact(action({ id: 'cmd-env', operation: 'command', command: 'envsecret' })),
    ).toEqual({ ok: true });
    expect(
      await adapter.interact(
        action({
          id: 'wait-env',
          operation: 'waitFor',
          text: 'envsecret=',
          timeoutMs: 5000,
        }),
      ),
    ).toEqual({ ok: true });
    expect(adapter.redactedOutput()).not.toContain(DECLARED_SECRET);

    expect(
      await adapter.interact(
        action({ id: 'cmd-envdump', operation: 'command', command: 'envdump' }),
      ),
    ).toEqual({ ok: true });
    expect(await waitFor(adapter, 'profile=local-profile-value parent=absent')).toEqual({
      ok: true,
    });

    expect(await adapter.interact(action({ id: 'type', operation: 'type', text: 'a' }))).toEqual({
      ok: true,
    });
    expect(await adapter.interact(action({ id: 'space', operation: 'key', key: 'Space' }))).toEqual(
      {
        ok: true,
      },
    );
    expect(await adapter.interact(action({ id: 'type2', operation: 'type', text: 'bX' }))).toEqual({
      ok: true,
    });
    expect(
      await adapter.interact(action({ id: 'back', operation: 'key', key: 'Backspace' })),
    ).toEqual({ ok: true });
    expect(await adapter.interact(action({ id: 'type3', operation: 'type', text: 'c' }))).toEqual({
      ok: true,
    });
    expect(await adapter.interact(action({ id: 'enter', operation: 'key', key: 'Enter' }))).toEqual(
      {
        ok: true,
      },
    );
    expect(await waitFor(adapter, 'GOT:a bc')).toEqual({ ok: true });

    expect(
      await adapter.interact(action({ id: 'resize', operation: 'resize', columns: 100, rows: 30 })),
    ).toEqual({ ok: true });
    expect(adapter.size).toEqual({ columns: 100, rows: 30 });
    if (process.platform !== 'win32') {
      expect(await waitFor(adapter, 'SIZE:100x30')).toEqual({ ok: true });
    }

    const report = adapter.redactionReport();
    expect(report.counts['provider-key']).toBeGreaterThanOrEqual(1);
    expect(report.counts['declared-secret']).toBeGreaterThanOrEqual(1);
    expect(report.redactedStepIds).toContain('cmd-secret');
    expect(report.redactedStepIds).toContain('cmd-env');
    expect(report.redactedStepIds).not.toContain('wait-token');
    expect(report.totalRedactions).toBe(
      Object.values(report.counts).reduce((sum, count) => sum + count, 0),
    );
    const serialized = JSON.stringify(report);
    expect(serialized).not.toContain(PROVIDER_SECRET);
    expect(serialized).not.toContain(DECLARED_SECRET);
    expect(serialized).not.toContain('parent-secret-value');
  });

  it('matches waitFor as literal redacted text with a timeout', async () => {
    const adapter = makeAdapter();
    expect(await adapter.launchOrAttach(localProfile())).toEqual({ ok: true });
    expect(await waitFor(adapter, 'READY-MARKER')).toEqual({ ok: true });
    expect(
      await adapter.interact(action({ id: 'plain', operation: 'command', command: 'plain' })),
    ).toEqual({ ok: true });
    expect(await waitFor(adapter, 'PLAIN-OUTPUT')).toEqual({ ok: true });
    expect(await waitFor(adapter, 'PLAIN.*', 50)).toEqual({
      ok: false,
      detail: 'The wait text is not in the terminal output.',
    });
    expect(await waitFor(adapter, 'NEVER-APPEARS', 0)).toEqual({
      ok: false,
      detail: 'The wait text is not in the terminal output.',
    });
  });

  it('holds unterminated waitFor text until trailing whitespace or flush', async () => {
    const adapter = makeAdapter();
    expect(await adapter.launchOrAttach(localProfile())).toEqual({ ok: true });
    expect(await waitFor(adapter, 'READY-MARKER')).toEqual({ ok: true });
    expect(
      await adapter.interact(
        action({ id: 'cmd-unterminated', operation: 'command', command: 'unterminated' }),
      ),
    ).toEqual({ ok: true });
    expect(await waitFor(adapter, 'UNTERMINATED-PROMPT', 120)).toEqual({
      ok: false,
      detail: 'The wait text is not in the terminal output.',
    });
    expect(adapter.redactedOutput()).not.toContain('UNTERMINATED-PROMPT');
    expect(await adapter.interact(action({ id: 'space', operation: 'key', key: 'Space' }))).toEqual(
      {
        ok: true,
      },
    );
    expect(await waitFor(adapter, 'UNTERMINATED-PROMPT')).toEqual({ ok: true });
  });

  it('cancels waitFor on abort and refuses dispatch before start', async () => {
    const adapter = makeAdapter();
    expect(await adapter.launchOrAttach(localProfile())).toEqual({ ok: true });
    expect(await waitFor(adapter, 'READY-MARKER')).toEqual({ ok: true });
    const controller = new AbortController();
    const pending = adapter.interact(
      action({
        id: 'wait-abort',
        operation: 'waitFor',
        text: 'NEVER-APPEARS',
        timeoutMs: 5000,
      }),
      { signal: controller.signal },
    );
    setTimeout(() => controller.abort(), 30);
    expect(await pending).toEqual({ ok: false, detail: 'The wait was cancelled.' });

    const aborted = new AbortController();
    aborted.abort();
    expect(
      await adapter.interact(action({ id: 'type-abort', operation: 'type', text: 'x' }), {
        signal: aborted.signal,
      }),
    ).toEqual({ ok: false, detail: 'Cancelled before dispatch.' });
    const launchAborted = makeAdapter();
    expect(await launchAborted.launchOrAttach(localProfile(), { signal: aborted.signal })).toEqual({
      ok: false,
      detail: 'Cancelled before dispatch.',
    });
    expect(launchAborted.attached).toBe(false);
    expect(launchAborted.pid).toBeUndefined();
  });

  it('cancels a pending synchronize condition and stays usable', async () => {
    const adapter = makeAdapter();
    expect(await adapter.launchOrAttach(localProfile())).toEqual({ ok: true });
    expect(await waitFor(adapter, 'READY-MARKER')).toEqual({ ok: true });
    const controller = new AbortController();
    const pending = adapter.synchronize(
      { operation: 'waitFor', text: 'NEVER-APPEARS', timeoutMs: 5000 },
      { signal: controller.signal },
    );
    setTimeout(() => controller.abort(), 30);
    expect(await pending).toEqual({ ok: false, detail: 'The wait was cancelled.' });
    expect(
      await adapter.synchronize({ operation: 'waitFor', text: 'NEVER-APPEARS', timeoutMs: 0 }),
    ).toEqual({ ok: false, detail: 'The wait text is not in the terminal output.' });
    expect(await waitFor(adapter, 'READY-MARKER')).toEqual({ ok: true });
  });

  it('rejects malformed actions and unsupported key chords without writing', async () => {
    const adapter = makeAdapter();
    expect(await adapter.launchOrAttach(localProfile())).toEqual({ ok: true });
    expect(await waitFor(adapter, 'READY-MARKER')).toEqual({ ok: true });
    expect(
      await adapter.interact({
        kind: 'terminal',
        id: 'bad',
        operation: 'type',
      } as unknown as TerminalAction),
    ).toEqual({ ok: false, detail: 'The terminal action is invalid.' });
    expect(await adapter.interact(action({ id: 'meta', operation: 'key', key: 'Meta+C' }))).toEqual(
      { ok: false, detail: 'The terminal key is not supported.' },
    );
    // A stray character from an unsupported chord would reach the child when
    // Enter commits the line; the child echoes it as GOT:<line>.
    expect(await adapter.interact(action({ id: 'probe', operation: 'key', key: 'Enter' }))).toEqual(
      { ok: true },
    );
    expect(await waitFor(adapter, 'GOT:')).toEqual({ ok: true });
    expect(adapter.redactedOutput()).not.toContain('GOT:C');
  });

  it('bounds the redacted transcript tail on large output', async () => {
    const adapter = makeAdapter();
    expect(await adapter.launchOrAttach(localProfile())).toEqual({ ok: true });
    expect(await waitFor(adapter, 'READY-MARKER')).toEqual({ ok: true });
    expect(
      await adapter.interact(action({ id: 'flood', operation: 'command', command: 'flood' })),
    ).toEqual({
      ok: true,
    });
    expect(await waitFor(adapter, 'END-FLOOD')).toEqual({ ok: true });
    expect(adapter.redactedOutput().length).toBeLessThanOrEqual(64 * 1024);
  });

  it('reports an exited PTY and refuses later actions', async () => {
    const adapter = makeAdapter();
    expect(await adapter.launchOrAttach(localProfile())).toEqual({ ok: true });
    expect(await waitFor(adapter, 'READY-MARKER')).toEqual({ ok: true });
    expect(
      await adapter.interact(action({ id: 'exit', operation: 'command', command: 'exit' })),
    ).toEqual({
      ok: true,
    });
    expect(await waitFor(adapter, 'BYE-MARKER')).toEqual({ ok: true });
    expect(await waitFor(adapter, 'NEVER-APPEARS', 2000)).toEqual({
      ok: false,
      detail: 'The terminal has exited.',
    });
    expect(adapter.hasExited).toBe(true);
    expect(
      await adapter.interact(action({ id: 'after-exit', operation: 'type', text: 'x' })),
    ).toEqual({ ok: false, detail: 'The terminal has exited.' });
  });

  it('kills the PTY child on cleanup and is idempotent', async () => {
    const adapter = makeAdapter();
    expect(await adapter.launchOrAttach(localProfile())).toEqual({ ok: true });
    expect(await waitFor(adapter, 'READY-MARKER')).toEqual({ ok: true });
    const pid = adapter.pid;
    expect(typeof pid).toBe('number');
    await adapter.cleanup();
    expect(adapter.attached).toBe(false);
    expect(adapter.cleanedUp).toBe(true);
    expect(adapter.cleanupCount).toBe(1);
    expect(adapter.pid).toBeUndefined();
    await adapter.cleanup();
    expect(adapter.cleanupCount).toBe(2);
    expect(
      await adapter.interact(action({ id: 'after-cleanup', operation: 'type', text: 'x' })),
    ).toEqual({ ok: false, detail: 'The terminal is not attached.' });
    expect(
      await adapter.interact({
        kind: 'terminal',
        id: 'bad',
        operation: 'type',
      } as unknown as TerminalAction),
    ).toEqual({ ok: false, detail: 'The terminal is not attached.' });
    expect(await adapter.launchOrAttach(localProfile())).toEqual({
      ok: false,
      detail: 'The terminal was cleaned up.',
    });
    if (process.platform !== 'win32' && pid !== undefined) {
      expect(await waitForDeath(pid)).toBe(true);
    }
  });

  it('shares one cleanup wait between concurrent callers', async () => {
    const adapter = makeAdapter();
    let finishExit: (() => void) | undefined;
    let killed = 0;
    const internals = adapter as unknown as { proc: unknown; attached: boolean };
    internals.proc = {
      onExit: (listener: () => void) => {
        finishExit = listener;
        return { dispose: () => undefined };
      },
      kill: () => {
        killed += 1;
      },
    };
    internals.attached = true;
    const settled: boolean[] = [];
    const first = adapter.cleanup().then(() => settled.push(true));
    const second = adapter.cleanup().then(() => settled.push(true));
    expect(killed).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(settled).toEqual([]);
    expect(finishExit).toBeDefined();
    finishExit?.();
    await Promise.all([first, second]);
    expect(settled).toEqual([true, true]);
    expect(adapter.cleanupCount).toBe(2);
  });

  it('kills the PTY even when exit listener registration fails', async () => {
    const adapter = makeAdapter();
    let killed = 0;
    const internals = adapter as unknown as { proc: unknown; attached: boolean };
    internals.proc = {
      onExit: () => {
        throw new Error('exit listener failed');
      },
      kill: () => {
        killed += 1;
      },
    };
    internals.attached = true;
    await adapter.cleanup();
    expect(killed).toBe(1);
  });
});

describeTargetAdapterConformance<TerminalAction, TerminalProfile, TerminalWaitCondition, unknown>({
  name: 'PtyTerminalAdapter',
  createAdapter: () => makeAdapter(),
  inputs: () => ({
    launch: localProfile(),
    action: action({ id: 'conformance-action', operation: 'command', command: 'plain' }),
    condition: { operation: 'waitFor', text: 'PLAIN-OUTPUT', timeoutMs: 5000 },
    invalidAction: { kind: 'terminal', id: 'invalid-action', operation: 'type' },
    invalidCondition: { operation: 'waitFor', text: '', timeoutMs: 1000 },
  }),
  state: (adapter) => {
    const terminal = adapter as unknown as PtyTerminalAdapter;
    return {
      attached: terminal.attached,
      pid: terminal.pid,
      exited: terminal.hasExited,
      size: terminal.size,
    };
  },
});
