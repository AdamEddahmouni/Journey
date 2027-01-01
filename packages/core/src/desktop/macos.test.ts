import { existsSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { desktopActionSchema } from '@journey/protocol';
import { MacDesktop, chordToMacKey } from './macos.js';
import type { CommandRunner } from './surface.js';

class FakeRunner implements CommandRunner {
  calls: string[][] = [];
  outputs: string[] = [];
  onRun?: (command: string, args: string[]) => void;

  async run(command: string, ...args: string[]): Promise<{ stdout: string; stderr: string }> {
    this.calls.push([command, ...args]);
    this.onRun?.(command, args);
    return { stdout: this.outputs.shift() ?? '', stderr: '' };
  }
}

const windowLines = [
  JSON.stringify({ app: 'Finder', title: 'Desktop', id: 1, frontmost: false }),
  JSON.stringify({ app: 'Safari', title: 'Start Page', id: 20, frontmost: true }),
].join('\n');

const action = (input: unknown) => desktopActionSchema.parse(input);

describe('chordToMacKey', () => {
  it('maps named keys, characters and modifiers', () => {
    expect(chordToMacKey('Enter')).toEqual({ code: 36, modifiers: [] });
    expect(chordToMacKey('Ctrl+Shift+S')).toEqual({ code: 1, modifiers: ['control', 'shift'] });
    expect(chordToMacKey('Win+ArrowLeft')).toEqual({ code: 123, modifiers: ['command'] });
  });

  it('refuses a chord it has no key code for', () => {
    expect(chordToMacKey('Ctrl+F13')).toBeUndefined();
    expect(chordToMacKey('Meta+S')).toBeUndefined();
  });
});

describe('MacDesktop', () => {
  it('lists windows with handles and finds the frontmost one', async () => {
    const runner = new FakeRunner();
    runner.outputs = [windowLines, windowLines];
    const desktop = new MacDesktop({ runner });

    expect(await desktop.listWindows()).toEqual([
      { app: 'Finder', title: 'Desktop', handle: '1' },
      { app: 'Safari', title: 'Start Page', handle: '20' },
    ]);
    expect(await desktop.frontWindow()).toEqual({
      app: 'Safari',
      title: 'Start Page',
      handle: '20',
    });
  });

  it('omits the handle when the window has no id', async () => {
    const runner = new FakeRunner();
    runner.outputs = [JSON.stringify({ app: 'Finder', title: 'Desktop', id: null })];
    const [window] = await new MacDesktop({ runner }).listWindows();
    expect(window).toStrictEqual({ app: 'Finder', title: 'Desktop' });
  });

  it('returns no front window when none is frontmost', async () => {
    const runner = new FakeRunner();
    runner.outputs = [JSON.stringify({ app: 'Finder', title: 'Desktop', frontmost: false })];
    expect(await new MacDesktop({ runner }).frontWindow()).toBeUndefined();
  });

  it('focuses the matching application', async () => {
    const runner = new FakeRunner();
    runner.outputs = [windowLines, JSON.stringify({ focused: true })];
    const result = await new MacDesktop({ runner }).perform(
      action({
        kind: 'window',
        id: 'w1',
        operation: 'focus',
        app: 'Safari',
        titleMatch: 'Start',
      }),
    );
    expect(result).toEqual({ ok: true });
    expect(runner.calls).toEqual([['windows'], ['focus', 'Safari']]);
  });

  it('reports a refused focus', async () => {
    const runner = new FakeRunner();
    runner.outputs = [windowLines, JSON.stringify({ focused: false })];
    const result = await new MacDesktop({ runner }).perform(
      action({ kind: 'window', id: 'w1', operation: 'focus', app: 'Safari' }),
    );
    expect(result).toEqual({ ok: false, detail: 'The application refused focus' });
  });

  it('reports a missing window instead of guessing', async () => {
    const runner = new FakeRunner();
    runner.outputs = [windowLines];
    const result = await new MacDesktop({ runner }).perform(
      action({ kind: 'window', id: 'w1', operation: 'focus', app: 'Missing' }),
    );
    expect(result).toMatchObject({ ok: false });
    expect(runner.calls.some((call) => call[0] === 'focus')).toBe(false);
  });

  it('closes the matching window', async () => {
    const runner = new FakeRunner();
    runner.outputs = [windowLines, JSON.stringify({ closed: true })];
    const result = await new MacDesktop({ runner }).perform(
      action({
        kind: 'window',
        id: 'w1',
        operation: 'close',
        app: 'Safari',
        titleMatch: 'Start',
      }),
    );
    expect(result).toEqual({ ok: true });
    expect(runner.calls[1]).toEqual(['close', 'Safari', 'Start']);
  });

  it('launches an application', async () => {
    const runner = new FakeRunner();
    runner.outputs = [JSON.stringify({ launched: true })];
    const result = await new MacDesktop({ runner }).perform(
      action({ kind: 'window', id: 'w1', operation: 'launch', app: 'Safari' }),
    );
    expect(result).toEqual({ ok: true });
    expect(runner.calls[0]).toEqual(['launch', 'Safari']);
  });

  it('moves and clicks through the helper', async () => {
    const runner = new FakeRunner();
    runner.outputs = [JSON.stringify({ moved: {} }), JSON.stringify({ clicked: {} })];
    const desktop = new MacDesktop({ runner });
    await desktop.perform(
      action({ kind: 'pointer', id: 'p1', gesture: { type: 'move', point: { x: 5, y: 6 } } }),
    );
    await desktop.perform(
      action({
        kind: 'pointer',
        id: 'p2',
        gesture: { type: 'click', point: { x: 7, y: 8 }, button: 'right' },
      }),
    );
    expect(runner.calls).toEqual([
      ['move', '5', '6'],
      ['click', '7', '8', 'right'],
    ]);
  });

  it('reports the helper error when pointer control is unavailable', async () => {
    const runner = new FakeRunner();
    runner.outputs = [JSON.stringify({ error: 'cliclick is required for pointer control' })];
    const result = await new MacDesktop({ runner }).perform(
      action({
        kind: 'pointer',
        id: 'p1',
        gesture: { type: 'click', point: { x: 5, y: 6 }, button: 'left' },
      }),
    );
    expect(result).toEqual({ ok: false, detail: 'cliclick is required for pointer control' });
  });

  it('refuses scrolling without calling the helper', async () => {
    const runner = new FakeRunner();
    const result = await new MacDesktop({ runner }).perform(
      action({
        kind: 'pointer',
        id: 'p1',
        gesture: { type: 'scroll', point: { x: 1, y: 2 }, deltaX: 0, deltaY: 120 },
      }),
    );
    expect(result).toEqual({ ok: false, detail: 'Scrolling is not supported on macOS' });
    expect(runner.calls).toHaveLength(0);
  });

  it('types text and sends chord key codes', async () => {
    const runner = new FakeRunner();
    runner.outputs = [JSON.stringify({ typed: true }), JSON.stringify({ pressed: { code: 1 } })];
    const desktop = new MacDesktop({ runner });
    await desktop.perform(
      action({ kind: 'keys', id: 'k1', input: { type: 'text', text: 'hello' } }),
    );
    await desktop.perform(
      action({ kind: 'keys', id: 'k2', input: { type: 'chord', chord: 'Ctrl+Shift+S' } }),
    );
    expect(runner.calls).toEqual([
      ['type', 'hello'],
      ['key', '1', 'control,shift'],
    ]);
  });

  it('waits for a window with an injected clock', async () => {
    const clock = { now: 0 };
    const runner = new FakeRunner();
    runner.outputs = [
      '',
      JSON.stringify({ app: 'Safari', title: 'Start Page', id: 20, frontmost: true }),
    ];
    const desktop = new MacDesktop({
      runner,
      now: () => clock.now,
      sleep: async (ms) => {
        clock.now += ms;
      },
    });
    const result = await desktop.perform(
      action({
        kind: 'waitFor',
        id: 'p1',
        condition: { type: 'window', app: 'Safari' },
        timeoutMs: 1000,
      }),
    );
    expect(result).toEqual({ ok: true });
    expect(runner.calls).toHaveLength(2);
  });

  it('times out on the injected clock', async () => {
    const clock = { now: 0 };
    const runner = new FakeRunner();
    runner.outputs = ['', '', '', '', ''];
    const desktop = new MacDesktop({
      runner,
      now: () => clock.now,
      sleep: async (ms) => {
        clock.now += ms;
      },
    });
    const result = await desktop.perform(
      action({
        kind: 'waitFor',
        id: 'p1',
        condition: { type: 'window', app: 'Safari' },
        timeoutMs: 500,
      }),
    );
    expect(result).toEqual({ ok: false, detail: 'Timed out waiting' });
  });

  it('captures a frame through the helper and removes the temp file', async () => {
    const runner = new FakeRunner();
    runner.outputs = [JSON.stringify({ captured: true })];
    let target = '';
    runner.onRun = (command, args) => {
      if (command !== 'capture') return;
      target = args[0] ?? '';
      writeFileSync(target, Buffer.from([1, 2, 3]));
    };
    const frame = await new MacDesktop({ runner }).capture();
    expect([...frame]).toEqual([1, 2, 3]);
    expect(target).not.toBe('');
    expect(existsSync(target)).toBe(false);
  });
});
