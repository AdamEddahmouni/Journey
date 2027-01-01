import { writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { desktopActionSchema } from '@journey/protocol';
import { LINUX_HELPER } from './linux-helper.js';
import { LinuxDesktop } from './linux.js';
import type { CommandRunner } from './surface.js';

class FakeRunner implements CommandRunner {
  calls: string[][] = [];
  outputs: string[] = [];
  session: 'x11' | 'wayland' = 'x11';
  sessionCalls = 0;
  onRun?: (command: string, args: string[]) => void;

  async run(command: string, ...args: string[]): Promise<{ stdout: string; stderr: string }> {
    this.calls.push([command, ...args]);
    if (command === 'session') {
      this.sessionCalls++;
      return { stdout: JSON.stringify({ session: this.session }), stderr: '' };
    }
    this.onRun?.(command, args);
    return { stdout: this.outputs.shift() ?? '', stderr: '' };
  }
}

const action = (input: unknown) => desktopActionSchema.parse(input);

const windowLines = [
  JSON.stringify({ id: '6291459', app: 'firefox', title: 'Mozilla Firefox', active: false }),
  JSON.stringify({
    id: '41943046',
    app: 'code',
    title: 'linux.ts - Visual Studio Code',
    active: true,
  }),
].join('\n');

describe('LinuxDesktop on X11', () => {
  it('parses window JSON lines and prefers the active window', async () => {
    const runner = new FakeRunner();
    runner.outputs = [windowLines, windowLines];
    const desktop = new LinuxDesktop({ runner });

    expect(await desktop.listWindows()).toEqual([
      { app: 'firefox', title: 'Mozilla Firefox', handle: '6291459' },
      { app: 'code', title: 'linux.ts - Visual Studio Code', handle: '41943046' },
    ]);
    expect(await desktop.frontWindow()).toEqual({
      app: 'code',
      title: 'linux.ts - Visual Studio Code',
      handle: '41943046',
    });
    // The session probe runs once and is cached across calls.
    expect(runner.sessionCalls).toBe(1);
  });

  it('falls back to the first window when no active flag is reported', async () => {
    const runner = new FakeRunner();
    runner.outputs = [JSON.stringify({ id: 7, app: 'xterm', title: 'shell' })];
    expect(await new LinuxDesktop({ runner }).frontWindow()).toEqual({
      app: 'xterm',
      title: 'shell',
      handle: '7',
    });
  });

  it('focuses the matching window by handle', async () => {
    const runner = new FakeRunner();
    runner.outputs = [windowLines, JSON.stringify({ focused: true })];
    const result = await new LinuxDesktop({ runner }).perform(
      action({
        kind: 'window',
        id: 'w1',
        operation: 'focus',
        app: 'code',
        titleMatch: 'linux.ts',
      }),
    );
    expect(result).toEqual({ ok: true });
    expect(runner.calls.at(-1)).toEqual(['focus', '41943046']);
  });

  it('reports a missing window instead of guessing', async () => {
    const runner = new FakeRunner();
    runner.outputs = [windowLines];
    const result = await new LinuxDesktop({ runner }).perform(
      action({ kind: 'window', id: 'w1', operation: 'focus', app: 'missing' }),
    );
    expect(result).toMatchObject({ ok: false });
    expect(runner.calls.some((call) => call[0] === 'focus')).toBe(false);
  });

  it('clicks at the gesture point with the requested button', async () => {
    const runner = new FakeRunner();
    runner.outputs = [JSON.stringify({ clicked: {} })];
    await new LinuxDesktop({ runner }).perform(
      action({
        kind: 'pointer',
        id: 'p1',
        gesture: { type: 'click', point: { x: 5, y: 6 }, button: 'right' },
      }),
    );
    expect(runner.calls.at(-1)).toEqual(['click', '5', '6', 'right']);
  });

  it('types text and sends chords through the helper', async () => {
    const runner = new FakeRunner();
    runner.outputs = [JSON.stringify({ typed: true }), JSON.stringify({ key: 'ctrl+shift+s' })];
    const desktop = new LinuxDesktop({ runner });
    await desktop.perform(
      action({ kind: 'keys', id: 'k1', input: { type: 'text', text: 'hello world' } }),
    );
    await desktop.perform(
      action({ kind: 'keys', id: 'k2', input: { type: 'chord', chord: 'Ctrl+Shift+S' } }),
    );
    expect(runner.calls.at(-2)).toEqual(['type', 'hello world']);
    expect(runner.calls.at(-1)).toEqual(['key', 'Ctrl+Shift+S']);
  });

  it('captures a frame through the helper', async () => {
    const runner = new FakeRunner();
    runner.outputs = [JSON.stringify({ captured: 'x' })];
    runner.onRun = (command, args) => {
      const file = args[0];
      if (command === 'capture' && file !== undefined) {
        writeFileSync(file, Buffer.from([1, 2, 3]));
      }
    };
    const frame = await new LinuxDesktop({ runner }).capture();
    expect([...frame]).toEqual([1, 2, 3]);
    expect(runner.calls.at(-1)?.[0]).toBe('capture');
  });

  it('waits for a window to appear on the injected clock', async () => {
    const clock = { now: 0 };
    const runner = new FakeRunner();
    runner.outputs = ['', windowLines];
    const desktop = new LinuxDesktop({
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
        condition: { type: 'window', app: 'code', titleMatch: 'Visual Studio' },
        timeoutMs: 1000,
      }),
    );
    expect(result).toEqual({ ok: true });
  });

  it('times out waiting on the injected clock', async () => {
    const clock = { now: 0 };
    const runner = new FakeRunner();
    const desktop = new LinuxDesktop({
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
        condition: { type: 'window', app: 'firefox' },
        timeoutMs: 500,
      }),
    );
    expect(result).toEqual({ ok: false, detail: 'Timed out waiting' });
  });
});

describe('LinuxDesktop on Wayland', () => {
  it('refuses actions and probes the session once', async () => {
    const runner = new FakeRunner();
    runner.session = 'wayland';
    const desktop = new LinuxDesktop({ runner });

    const result = await desktop.perform(
      action({ kind: 'keys', id: 'k1', input: { type: 'text', text: 'hello' } }),
    );
    expect(result).toEqual({ ok: false, detail: 'Wayland is not supported yet' });
    expect(await desktop.listWindows()).toEqual([]);
    expect(await desktop.frontWindow()).toBeUndefined();
    expect(runner.calls).toEqual([['session']]);
  });
});

describe('LINUX_HELPER', () => {
  it('carries the X11 commands and the Wayland refusal', () => {
    expect(LINUX_HELPER).toContain('wmctrl -lp');
    expect(LINUX_HELPER).toContain('xdotool windowactivate');
    expect(LINUX_HELPER).toContain('xdotool mousemove');
    expect(LINUX_HELPER).toContain('xdotool type --clearmodifiers --');
    expect(LINUX_HELPER).toContain('xdotool key --clearmodifiers');
    expect(LINUX_HELPER).toContain('-f x11grab');
    expect(LINUX_HELPER).toContain('Wayland is not supported yet; see the documented limits');
  });
});
