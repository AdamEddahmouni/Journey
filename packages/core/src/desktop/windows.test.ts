import { writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { agentActionSchema } from '@journey/protocol';
import {
  WindowsDesktop,
  chordToSendKeys,
  escapeSendKeys,
  type HelperOutput,
  type HelperRunner,
} from './windows.js';

class FakeRunner implements HelperRunner {
  calls: string[][] = [];
  outputs: string[] = [];
  onRun?: (command: string, args: string[]) => void;

  async run(command: string, ...args: string[]): Promise<HelperOutput> {
    this.calls.push([command, ...args]);
    this.onRun?.(command, args);
    return { stdout: this.outputs.shift() ?? '', stderr: '' };
  }
}

const windowsJson = JSON.stringify([
  { hwnd: 10, app: 'explorer.exe', title: 'Downloads', foreground: false },
  { hwnd: 20, app: 'notepad.exe', title: 'Untitled - Notepad', foreground: true },
]);

const action = (input: unknown) => agentActionSchema.parse(input);

describe('escapeSendKeys and chordToSendKeys', () => {
  it('escapes SendKeys syntax characters', () => {
    expect(escapeSendKeys('a+b^c')).toBe('a{+}b{^}c');
  });

  it('translates modifiers and named keys', () => {
    expect(chordToSendKeys('Ctrl+Shift+S')).toBe('^+S');
    expect(chordToSendKeys('Enter')).toBe('{ENTER}');
    expect(chordToSendKeys('Alt+F4')).toBe('%{F4}');
  });

  it('refuses the Win modifier instead of sending something wrong', () => {
    expect(chordToSendKeys('Win+R')).toBeUndefined();
  });
});

describe('WindowsDesktop', () => {
  it('lists windows with handles and finds the foreground one', async () => {
    const runner = new FakeRunner();
    runner.outputs = [windowsJson, windowsJson];
    const desktop = new WindowsDesktop({ runner });

    expect(await desktop.listWindows()).toEqual([
      { app: 'explorer.exe', title: 'Downloads', handle: '10' },
      { app: 'notepad.exe', title: 'Untitled - Notepad', handle: '20' },
    ]);
    expect(await desktop.frontWindow()).toMatchObject({ app: 'notepad.exe', handle: '20' });
  });

  it('returns no front window when none is foreground', async () => {
    const runner = new FakeRunner();
    runner.outputs = [JSON.stringify([{ hwnd: 1, app: 'x.exe', title: 'x', foreground: false }])];
    expect(await new WindowsDesktop({ runner }).frontWindow()).toBeUndefined();
  });

  it('focuses the matching window and reports a refusal', async () => {
    const runner = new FakeRunner();
    runner.outputs = [
      windowsJson,
      JSON.stringify({ focused: true, hwnd: 20, foreground: 20 }),
      windowsJson,
      JSON.stringify({ focused: false, hwnd: 20, foreground: 10 }),
    ];
    const desktop = new WindowsDesktop({ runner });
    const focus = action({
      kind: 'window',
      id: 'w1',
      operation: 'focus',
      app: 'notepad.exe',
      titleMatch: 'Untitled',
    });
    expect(await desktop.perform(focus)).toEqual({ ok: true });
    expect(await desktop.perform(focus)).toMatchObject({ ok: false });
    expect(runner.calls.filter((c) => c[0] === 'focus').map((c) => c[1])).toEqual(['20', '20']);
  });

  it('reports a missing window instead of guessing', async () => {
    const runner = new FakeRunner();
    runner.outputs = [windowsJson];
    const result = await new WindowsDesktop({ runner }).perform(
      action({ kind: 'window', id: 'w1', operation: 'focus', app: 'missing.exe' }),
    );
    expect(result).toMatchObject({ ok: false });
    expect(runner.calls.some((c) => c[0] === 'focus')).toBe(false);
  });

  it('launches an application', async () => {
    const runner = new FakeRunner();
    runner.outputs = [JSON.stringify({ launched: 'notepad.exe', pid: 1 })];
    const result = await new WindowsDesktop({ runner }).perform(
      action({ kind: 'window', id: 'w1', operation: 'launch', app: 'notepad.exe' }),
    );
    expect(result).toEqual({ ok: true });
    expect(runner.calls[0]).toEqual(['launch', 'notepad.exe']);
  });

  it('clicks at the gesture point', async () => {
    const runner = new FakeRunner();
    runner.outputs = [JSON.stringify({ clicked: {} })];
    await new WindowsDesktop({ runner }).perform(
      action({
        kind: 'pointer',
        id: 'p1',
        gesture: { type: 'click', point: { x: 5, y: 6 }, button: 'right' },
      }),
    );
    expect(runner.calls[0]).toEqual(['click', '5', '6', 'right']);
  });

  it('refuses an unsupported chord without sending anything', async () => {
    const runner = new FakeRunner();
    const result = await new WindowsDesktop({ runner }).perform(
      action({ kind: 'keys', id: 'k1', input: { type: 'chord', chord: 'Win+R' } }),
    );
    expect(result).toMatchObject({ ok: false });
    expect(runner.calls).toHaveLength(0);
  });

  it('waits for a window with an injected clock', async () => {
    const clock = { now: 0 };
    const runner = new FakeRunner();
    runner.outputs = [
      '[]',
      JSON.stringify([{ hwnd: 1, app: 'notepad.exe', title: 'x', foreground: true }]),
    ];
    const desktop = new WindowsDesktop({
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
        condition: { type: 'window', app: 'notepad.exe' },
        timeoutMs: 1000,
      }),
    );
    expect(result).toEqual({ ok: true });
  });

  it('times out on the injected clock', async () => {
    const clock = { now: 0 };
    const runner = new FakeRunner();
    runner.outputs = ['[]', '[]', '[]', '[]', '[]'];
    const desktop = new WindowsDesktop({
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
        condition: { type: 'window', app: 'notepad.exe' },
        timeoutMs: 500,
      }),
    );
    expect(result).toMatchObject({ ok: false, detail: 'Timed out waiting' });
  });

  it('waits for an element and succeeds after a uia miss', async () => {
    const clock = { now: 0 };
    const runner = new FakeRunner();
    runner.outputs = [
      JSON.stringify({ found: false }),
      JSON.stringify({
        found: true,
        name: 'Save',
        role: 'Button',
        x: 1,
        y: 2,
        width: 3,
        height: 4,
      }),
    ];
    const desktop = new WindowsDesktop({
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
        condition: { type: 'element', app: 'notepad.exe', name: 'Save', role: 'button' },
        timeoutMs: 1000,
      }),
    );
    expect(result).toEqual({ ok: true });
    expect(runner.calls).toEqual([
      ['uia', 'Save', 'button', 'notepad.exe'],
      ['uia', 'Save', 'button', 'notepad.exe'],
    ]);
  });

  it('times out waiting for an element that never appears', async () => {
    const clock = { now: 0 };
    const runner = new FakeRunner();
    runner.outputs = Array.from({ length: 5 }, () => JSON.stringify({ found: false }));
    const desktop = new WindowsDesktop({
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
        condition: { type: 'element', app: 'notepad.exe', name: 'Save' },
        timeoutMs: 500,
      }),
    );
    expect(result).toMatchObject({ ok: false, detail: 'Timed out waiting' });
    expect(runner.calls).toHaveLength(3);
    expect(runner.calls[0]).toEqual(['uia', 'Save', '', 'notepad.exe']);
  });

  it('treats a uia error reply as not found and keeps polling', async () => {
    const clock = { now: 0 };
    const runner = new FakeRunner();
    runner.outputs = [
      JSON.stringify({ found: false, error: 'ElementNotAvailable' }),
      JSON.stringify({ found: true, name: 'Save', role: 'Button' }),
    ];
    const desktop = new WindowsDesktop({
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
        condition: { type: 'element', app: 'notepad.exe', name: 'Save', role: 'button' },
        timeoutMs: 1000,
      }),
    );
    expect(result).toEqual({ ok: true });
    expect(runner.calls).toHaveLength(2);
  });

  it('captures a frame through the helper', async () => {
    const runner = new FakeRunner();
    runner.outputs = [JSON.stringify({ captured: 'x' })];
    runner.onRun = (command, args) => {
      if (command === 'capture') writeFileSync(args[0], Buffer.from([1, 2, 3]));
    };
    const frame = await new WindowsDesktop({ runner }).capture();
    expect([...frame]).toEqual([1, 2, 3]);
  });
});
