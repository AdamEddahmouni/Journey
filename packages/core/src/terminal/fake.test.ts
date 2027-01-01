import { describe, expect, it } from 'vitest';
import { terminalActionSchema, type TerminalAction } from '@journey/protocol';
import { FakeTerminalAdapter } from './fake.js';

const profile = { id: 'dev-shell' };

function action(operation: Record<string, unknown>) {
  return terminalActionSchema.parse({ kind: 'terminal', id: 't1', ...operation });
}

describe('FakeTerminalAdapter', () => {
  it('reports its fake capabilities without side effects', () => {
    const terminal = new FakeTerminalAdapter();
    expect(terminal.capabilities()).toEqual({
      family: 'terminal',
      platform: 'fake',
      operations: ['capabilities', 'launchOrAttach', 'interact', 'synchronize', 'cleanup'],
    });
    expect(terminal.performed).toEqual([]);
  });

  it('refuses actions before attach and records nothing', async () => {
    const terminal = new FakeTerminalAdapter();
    expect(await terminal.interact(action({ operation: 'type', text: 'ls' }))).toEqual({
      ok: false,
      detail: 'The terminal is not attached.',
    });
    expect(terminal.performed).toEqual([]);
    expect(terminal.output).toBe('');
  });

  it('produces the same scripted output for the same actions', async () => {
    const outputs = { 'pnpm test': 'ok 12 tests\n' };
    const first = new FakeTerminalAdapter({ outputs });
    const second = new FakeTerminalAdapter({ outputs });
    for (const terminal of [first, second]) {
      expect(await terminal.launchOrAttach(profile)).toEqual({ ok: true });
      expect(
        await terminal.interact(action({ operation: 'command', command: 'pnpm test' })),
      ).toEqual({ ok: true });
      expect(
        await terminal.interact(action({ operation: 'command', command: 'pnpm build' })),
      ).toEqual({ ok: true });
    }
    expect(first.output).toBe('ok 12 tests\n');
    expect(second.output).toBe(first.output);
    expect(first.profile).toEqual(profile);
    expect(first.performed).toHaveLength(2);
  });

  it('does not read prototype properties as scripted output', async () => {
    const terminal = new FakeTerminalAdapter({ outputs: {} });
    await terminal.launchOrAttach(profile);
    for (const name of ['toString', 'constructor', 'valueOf']) {
      expect(await terminal.interact(action({ operation: 'command', command: name }))).toEqual({
        ok: true,
      });
    }
    expect(terminal.output).toBe('');
  });

  it('edits pending input with type, Space, Backspace and Enter', async () => {
    const terminal = new FakeTerminalAdapter({ outputs: { 'pnpm test': 'passed' } });
    await terminal.launchOrAttach(profile);
    await terminal.interact(action({ operation: 'type', text: 'pnpm' }));
    await terminal.interact(action({ operation: 'key', key: 'Space' }));
    await terminal.interact(action({ operation: 'type', text: 'tesX' }));
    await terminal.interact(action({ operation: 'key', key: 'Backspace' }));
    await terminal.interact(action({ operation: 'type', text: 't' }));
    expect(terminal.pendingInput).toBe('pnpm test');
    expect(terminal.output).toBe('');
    await terminal.interact(action({ operation: 'key', key: 'Enter' }));
    expect(terminal.pendingInput).toBe('');
    expect(terminal.output).toBe('passed');
  });

  it('clears pending input on Ctrl+C and ignores navigation keys', async () => {
    const terminal = new FakeTerminalAdapter();
    await terminal.launchOrAttach(profile);
    await terminal.interact(action({ operation: 'type', text: 'draft' }));
    await terminal.interact(action({ operation: 'key', key: 'ArrowUp' }));
    expect(terminal.pendingInput).toBe('draft');
    await terminal.interact(action({ operation: 'key', key: 'Ctrl+C' }));
    expect(terminal.pendingInput).toBe('');
    expect(terminal.output).toBe('');
  });

  it('matches waitFor against literal output only', async () => {
    const terminal = new FakeTerminalAdapter({ outputs: { 'pnpm test': 'build succeeded' } });
    await terminal.launchOrAttach(profile);
    expect(
      await terminal.interact(action({ operation: 'waitFor', text: 'succeeded', timeoutMs: 1000 })),
    ).toEqual({ ok: false, detail: 'The wait text is not in the terminal output.' });
    await terminal.interact(action({ operation: 'command', command: 'pnpm test' }));
    expect(
      await terminal.interact(action({ operation: 'waitFor', text: 'succeeded', timeoutMs: 1000 })),
    ).toEqual({ ok: true });
    expect(
      await terminal.interact(action({ operation: 'waitFor', text: 'build.*ed', timeoutMs: 1000 })),
    ).toEqual({ ok: false, detail: 'The wait text is not in the terminal output.' });
  });

  it('matches synchronize conditions against literal output and validates them', async () => {
    const terminal = new FakeTerminalAdapter({ outputs: { 'pnpm test': 'build succeeded\n' } });
    await terminal.launchOrAttach(profile);
    expect(
      await terminal.synchronize({ operation: 'waitFor', text: 'succeeded', timeoutMs: 1000 }),
    ).toEqual({ ok: false, detail: 'The wait text is not in the terminal output.' });
    await terminal.interact(action({ operation: 'command', command: 'pnpm test' }));
    expect(
      await terminal.synchronize({ operation: 'waitFor', text: 'succeeded', timeoutMs: 1000 }),
    ).toEqual({ ok: true });
    expect(await terminal.synchronize({ operation: 'waitFor', text: '', timeoutMs: 1000 })).toEqual(
      { ok: false, detail: 'The terminal wait condition is invalid.' },
    );
  });

  it('rejects malformed actions without recording or running them', async () => {
    const terminal = new FakeTerminalAdapter({ outputs: { 'pnpm test': 'ok' } });
    await terminal.launchOrAttach(profile);
    expect(
      await terminal.interact({
        kind: 'terminal',
        id: 'bad',
        operation: 'type',
      } as unknown as TerminalAction),
    ).toEqual({ ok: false, detail: 'The terminal action is invalid.' });
    expect(terminal.performed).toEqual([]);
    expect(terminal.output).toBe('');
  });

  it('tracks resize and refuses a second attach', async () => {
    const terminal = new FakeTerminalAdapter();
    expect(await terminal.launchOrAttach(profile)).toEqual({ ok: true });
    expect(await terminal.launchOrAttach(profile)).toEqual({
      ok: false,
      detail: 'The terminal is already attached.',
    });
    await terminal.interact(action({ operation: 'resize', columns: 120, rows: 40 }));
    expect(terminal.size).toEqual({ columns: 120, rows: 40 });
  });

  it('cancels before dispatch when the signal is aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    const terminal = new FakeTerminalAdapter();
    expect(await terminal.launchOrAttach(profile, { signal: controller.signal })).toEqual({
      ok: false,
      detail: 'Cancelled before dispatch.',
    });
    expect(terminal.attached).toBe(false);
    await terminal.launchOrAttach(profile);
    expect(
      await terminal.interact(action({ operation: 'type', text: 'ls' }), {
        signal: controller.signal,
      }),
    ).toEqual({ ok: false, detail: 'Cancelled before dispatch.' });
    expect(terminal.performed).toEqual([]);
  });

  it('detaches on cleanup and refuses later actions', async () => {
    const terminal = new FakeTerminalAdapter();
    await terminal.launchOrAttach(profile);
    await terminal.interact(action({ operation: 'type', text: 'draft' }));
    await terminal.cleanup();
    expect(terminal.cleanupCount).toBe(1);
    expect(terminal.cleanedUp).toBe(true);
    expect(terminal.attached).toBe(false);
    expect(terminal.pendingInput).toBe('');
    expect(await terminal.interact(action({ operation: 'type', text: 'ls' }))).toEqual({
      ok: false,
      detail: 'The terminal is not attached.',
    });
    expect(await terminal.launchOrAttach(profile)).toEqual({
      ok: false,
      detail: 'The terminal was cleaned up.',
    });
    await terminal.cleanup();
    expect(terminal.cleanupCount).toBe(2);
  });
});
