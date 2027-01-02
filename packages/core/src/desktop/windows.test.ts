import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { inflateSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import { desktopActionSchema } from '@journey/protocol';
import { framePointToScreen } from './surface.js';
import {
  WindowsDesktop,
  chordToSendKeys,
  createPowerShellRunner,
  escapeSendKeys,
  type HelperOutput,
  type HelperProcess,
  type HelperRunner,
  type PersistentHelperRunner,
} from './windows.js';
import { WINDOWS_HELPER } from './windows-helper.js';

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

interface HelperRequest {
  id: string;
  command: string;
  args: string[];
}

/** Scripted stand-in for the powershell process behind the persistent runner. */
class FakeHelperProcess implements HelperProcess {
  readonly written: string[] = [];
  ended = 0;
  killed = 0;
  private readonly lineListeners: Array<(line: string) => void> = [];
  private readonly exitListeners: Array<(code: number | null) => void> = [];

  write(line: string): void {
    this.written.push(line);
  }

  end(): void {
    this.ended += 1;
  }

  kill(): void {
    this.killed += 1;
  }

  onLine(listener: (line: string) => void): void {
    this.lineListeners.push(listener);
  }

  onExit(listener: (code: number | null) => void): void {
    this.exitListeners.push(listener);
  }

  requests(): HelperRequest[] {
    return this.written.map((line) => JSON.parse(line) as HelperRequest);
  }

  reply(id: string, output: unknown): void {
    const line = JSON.stringify({ id, ok: true, output });
    for (const listener of this.lineListeners) listener(line);
  }

  exit(): void {
    for (const listener of this.exitListeners) listener(0);
  }
}

const windowsJson = JSON.stringify([
  {
    hwnd: 10,
    app: 'explorer.exe',
    title: 'Downloads',
    foreground: false,
    bounds: { x: -1920, y: 0, width: 1280, height: 720 },
  },
  {
    hwnd: 20,
    app: 'notepad.exe',
    title: 'Untitled - Notepad',
    foreground: true,
    bounds: { x: 100, y: 50, width: 800, height: 600 },
  },
]);

const action = (input: unknown) => desktopActionSchema.parse(input);

describe('Windows helper capture script', () => {
  it('uses the physical virtual desktop for both capture paths', () => {
    // The GDI fallback must cover every monitor, not only PrimaryScreen.
    expect(WINDOWS_HELPER).not.toContain('PrimaryScreen');
    for (const metric of [76, 77, 78, 79]) {
      expect(WINDOWS_HELPER).toContain(`GetSystemMetrics(${metric})`);
    }
    const capture = WINDOWS_HELPER.slice(WINDOWS_HELPER.indexOf("'capture' {"));
    expect(capture.match(/Get-VirtualDesktopBounds/g) ?? []).toHaveLength(2);
  });
});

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

  it('refuses Meta and Cmd because Windows has no meta key', () => {
    expect(chordToSendKeys('Meta+R')).toBeUndefined();
    expect(chordToSendKeys('Cmd+R')).toBeUndefined();
  });
});

describe('WindowsDesktop', () => {
  it('lists windows with handles and bounds and finds the foreground one', async () => {
    const runner = new FakeRunner();
    runner.outputs = [windowsJson, windowsJson];
    const desktop = new WindowsDesktop({ runner });

    expect(await desktop.listWindows()).toEqual([
      {
        app: 'explorer.exe',
        title: 'Downloads',
        handle: '10',
        bounds: { x: -1920, y: 0, width: 1280, height: 720 },
      },
      {
        app: 'notepad.exe',
        title: 'Untitled - Notepad',
        handle: '20',
        bounds: { x: 100, y: 50, width: 800, height: 600 },
      },
    ]);
    expect(await desktop.frontWindow()).toEqual({
      app: 'notepad.exe',
      title: 'Untitled - Notepad',
      handle: '20',
      bounds: { x: 100, y: 50, width: 800, height: 600 },
    });
  });

  it('omits window bounds the helper did not report or reported as unusable', async () => {
    const runner = new FakeRunner();
    runner.outputs = [
      JSON.stringify([
        { hwnd: 1, app: 'a.exe', title: 'missing', foreground: false },
        { hwnd: 2, app: 'b.exe', title: 'null', foreground: false, bounds: null },
        {
          hwnd: 3,
          app: 'c.exe',
          title: 'empty',
          foreground: false,
          bounds: { x: 0, y: 0, width: 0, height: 10 },
        },
        {
          hwnd: 4,
          app: 'd.exe',
          title: 'malformed',
          foreground: false,
          bounds: { x: '0', y: 0, width: 10, height: 10 },
        },
      ]),
      JSON.stringify([{ hwnd: 5, app: 'e.exe', title: 'front', foreground: true, bounds: null }]),
    ];
    const desktop = new WindowsDesktop({ runner });
    expect(await desktop.listWindows()).toEqual([
      { app: 'a.exe', title: 'missing', handle: '1' },
      { app: 'b.exe', title: 'null', handle: '2' },
      { app: 'c.exe', title: 'empty', handle: '3' },
      { app: 'd.exe', title: 'malformed', handle: '4' },
    ]);
    // A fresh desktop reads the second listing; the first one is still cached.
    expect(await new WindowsDesktop({ runner }).frontWindow()).toEqual({
      app: 'e.exe',
      title: 'front',
      handle: '5',
    });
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

  it('types text in chunks without losing escaped characters', async () => {
    const runner = new FakeRunner();
    const text = 'a+b^c'.repeat(6);
    const result = await new WindowsDesktop({ runner }).perform(
      action({ kind: 'keys', id: 'k1', input: { type: 'text', text } }),
    );
    expect(result).toEqual({ ok: true });
    expect(runner.calls.length).toBeGreaterThan(1);
    expect(runner.calls.map((call) => call[1] ?? '').join('')).toBe(escapeSendKeys(text));
  });

  it('stops typing between chunks when real input cancels the action', async () => {
    const controller = new AbortController();
    const runner = new FakeRunner();
    runner.onRun = (command) => {
      if (command === 'type') controller.abort();
    };
    const result = await new WindowsDesktop({ runner }).perform(
      action({ kind: 'keys', id: 'k1', input: { type: 'text', text: 'a'.repeat(40) } }),
      { signal: controller.signal },
    );
    expect(result).toMatchObject({ ok: false, detail: /Cancelled/ });
    expect(runner.calls).toHaveLength(1);
    expect(runner.calls[0]?.[1]).toHaveLength(16);
  });

  it('stops a double-click before the second click when cancelled', async () => {
    const controller = new AbortController();
    const runner = new FakeRunner();
    runner.onRun = (command) => {
      if (command === 'click') controller.abort();
    };
    const result = await new WindowsDesktop({ runner }).perform(
      action({
        kind: 'pointer',
        id: 'p1',
        gesture: { type: 'doubleClick', point: { x: 5, y: 6 }, button: 'left' },
      }),
      { signal: controller.signal },
    );
    expect(result).toMatchObject({ ok: false, detail: /Cancelled/ });
    expect(runner.calls).toEqual([['click', '5', '6', 'left']]);
  });

  it('does not type when cancelled after focusing the target window', async () => {
    const controller = new AbortController();
    const runner = new FakeRunner();
    runner.outputs = [JSON.stringify({ focused: true })];
    runner.onRun = (command) => {
      if (command === 'focus') controller.abort();
    };
    const result = await new WindowsDesktop({ runner }).perform(
      action({ kind: 'keys', id: 'k1', input: { type: 'text', text: 'hello' } }),
      {
        signal: controller.signal,
        targetWindow: { app: 'notepad.exe', title: 'Untitled', handle: '20' },
      },
    );
    expect(result).toMatchObject({ ok: false, detail: /Cancelled/ });
    expect(runner.calls).toEqual([['focus', '20']]);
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

  it('captures a frame and its GDI geometry through the helper', async () => {
    const reply = JSON.stringify({
      captured: 'x',
      method: 'gdi',
      bounds: { x: 0, y: 0, width: 4, height: 3 },
      frame: { width: 4, height: 3 },
    });
    const runner = new FakeRunner();
    runner.outputs = [reply, reply];
    runner.onRun = (command, args) => {
      const file = args[0];
      if (command === 'capture' && file !== undefined) writeFileSync(file, Buffer.from([1, 2, 3]));
    };
    const desktop = new WindowsDesktop({ runner });
    expect([...(await desktop.capture())]).toEqual([1, 2, 3]);
    const captured = await desktop.captureFrame();
    expect([...captured.png]).toEqual([1, 2, 3]);
    expect(captured.geometry).toEqual({
      bounds: { x: 0, y: 0, width: 4, height: 3 },
      frame: { width: 4, height: 3 },
      scale: 1,
    });
  });

  it('reports geometry for a GDI capture of a mixed-DPI virtual desktop', async () => {
    const runner = new FakeRunner();
    runner.outputs = [
      JSON.stringify({
        captured: 'x',
        method: 'gdi',
        // A 200% primary screen plus a 100% monitor to its left.
        bounds: { x: -1920, y: 0, width: 4800, height: 1800 },
        frame: { width: 4800, height: 1800 },
      }),
    ];
    runner.onRun = (command, args) => {
      if (command === 'capture') writeFileSync(args[0], Buffer.from([1, 2, 3]));
    };
    const captured = await new WindowsDesktop({ runner }).captureFrame();
    expect(captured.geometry).toEqual({
      bounds: { x: -1920, y: 0, width: 4800, height: 1800 },
      frame: { width: 4800, height: 1800 },
      scale: 1,
    });
    expect(framePointToScreen({ x: 120, y: 100 }, captured.geometry)).toEqual({
      x: -1800,
      y: 100,
    });
  });

  it('reports the geometry of a capture on an offset, scaled desktop', async () => {
    const runner = new FakeRunner();
    runner.outputs = [
      JSON.stringify({
        captured: 'x',
        method: 'ddagrab',
        bounds: { x: -1920, y: -120, width: 3840, height: 2160 },
        frame: { width: 1920, height: 1080 },
      }),
    ];
    runner.onRun = (command, args) => {
      if (command === 'capture') writeFileSync(args[0], Buffer.from([1, 2, 3]));
    };
    const captured = await new WindowsDesktop({ runner }).captureFrame();
    expect(captured.geometry).toEqual({
      bounds: { x: -1920, y: -120, width: 3840, height: 2160 },
      frame: { width: 1920, height: 1080 },
      scale: 2,
    });
  });

  it('refuses a capture whose helper reported no geometry', async () => {
    const runner = new FakeRunner();
    runner.outputs = [JSON.stringify({ captured: 'x' })];
    runner.onRun = (command, args) => {
      if (command === 'capture') writeFileSync(args[0], Buffer.from([1, 2, 3]));
    };
    await expect(new WindowsDesktop({ runner }).captureFrame()).rejects.toThrow('geometry');
  });

  it('reuses one window listing within the cache window', async () => {
    const clock = { now: 0 };
    const runner = new FakeRunner();
    runner.outputs = [windowsJson, windowsJson];
    const desktop = new WindowsDesktop({ runner, now: () => clock.now });
    await desktop.listWindows();
    await desktop.frontWindow();
    expect(runner.calls.filter((call) => call[0] === 'windows')).toHaveLength(1);
    clock.now += 101;
    await desktop.listWindows();
    expect(runner.calls.filter((call) => call[0] === 'windows')).toHaveLength(2);
  });

  it('invalidates the listing after a performed action', async () => {
    const clock = { now: 0 };
    const runner = new FakeRunner();
    runner.outputs = [windowsJson, JSON.stringify({ moved: {} }), windowsJson];
    const desktop = new WindowsDesktop({ runner, now: () => clock.now });
    await desktop.listWindows();
    await desktop.perform(
      action({
        kind: 'pointer',
        id: 'p1',
        gesture: { type: 'move', point: { x: 1, y: 1 } },
      }),
    );
    await desktop.listWindows();
    expect(runner.calls.filter((call) => call[0] === 'windows')).toHaveLength(2);
  });
});

describe('createPowerShellRunner', () => {
  it('routes overlapping replies by id without cross-talk', async () => {
    const helper = new FakeHelperProcess();
    const runner = await createPowerShellRunner({ spawn: () => helper });
    try {
      const listing = runner.run('windows');
      const focusing = runner.run('focus', '20');
      const requests = helper.requests();
      expect(requests).toHaveLength(2);
      const first = requests[0];
      const second = requests[1];
      if (first === undefined || second === undefined) throw new Error('missing requests');
      expect(first.command).toBe('windows');
      expect(second.command).toBe('focus');
      expect(first.id).not.toBe(second.id);

      // Answer in reverse order: each caller must still get its own reply.
      helper.reply(second.id, { focused: true, hwnd: 20, foreground: 20 });
      helper.reply(first.id, [{ hwnd: 20, app: 'notepad.exe', title: 'x', foreground: true }]);

      await expect(focusing).resolves.toEqual({
        stdout: '{"focused":true,"hwnd":20,"foreground":20}',
        stderr: '',
      });
      await expect(listing).resolves.toEqual({
        stdout: '[{"hwnd":20,"app":"notepad.exe","title":"x","foreground":true}]',
        stderr: '',
      });
    } finally {
      runner.dispose();
    }
  });

  it('times out a missing reply and kills the helper', async () => {
    vi.useFakeTimers();
    try {
      const helper = new FakeHelperProcess();
      const runner = await createPowerShellRunner({
        spawn: () => helper,
        timeoutMs: 25,
        startupTimeoutMs: 25,
      });
      try {
        const pending = runner.run('windows');
        const failure = expect(pending).rejects.toThrow(
          'The Windows helper did not answer windows within 25 ms',
        );
        await vi.advanceTimersByTimeAsync(25);
        await failure;
        expect(helper.killed).toBe(1);
      } finally {
        runner.dispose();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('gives the first request a longer startup timeout', async () => {
    vi.useFakeTimers();
    try {
      const helper = new FakeHelperProcess();
      const runner = await createPowerShellRunner({
        spawn: () => helper,
        timeoutMs: 25,
        startupTimeoutMs: 100,
      });
      try {
        const pending = runner.run('windows');
        const failure = expect(pending).rejects.toThrow('within 100 ms');
        await vi.advanceTimersByTimeAsync(50);
        expect(helper.killed).toBe(0);
        await vi.advanceTimersByTimeAsync(50);
        await failure;
      } finally {
        runner.dispose();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('disposes twice safely and refuses later work', async () => {
    const helper = new FakeHelperProcess();
    const runner = await createPowerShellRunner({ spawn: () => helper });
    const pending = runner.run('windows');
    const failure = expect(pending).rejects.toThrow('The Windows helper was disposed');
    runner.dispose();
    runner.dispose();
    await failure;
    expect(helper.ended).toBe(1);
    expect(helper.killed).toBe(1);
    await expect(runner.run('windows')).rejects.toThrow('The Windows helper was disposed');
  });
});

/**
 * True when a non-interlaced 8-bit PNG's filtered pixel bytes (ignoring each
 * scanline's filter marker) contain something other than zero. A zeroed capture
 * - an all-black frame - stays all zero after any PNG filter, so it fails here
 * even when its dimensions and signature are correct.
 */
function pngHasVisiblePixels(png: Buffer): boolean {
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  const bitDepth = png[24];
  const colorType = png[25];
  const interlace = png[28];
  const channelsByColorType: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
  const channels = channelsByColorType[colorType ?? -1];
  if (bitDepth !== 8 || interlace !== 0 || channels === undefined) {
    throw new Error(
      `Unexpected PNG format: depth ${bitDepth}, color ${colorType}, interlace ${interlace}`,
    );
  }
  const idat: Buffer[] = [];
  let offset = 8;
  while (offset + 8 <= png.length) {
    const length = png.readUInt32BE(offset);
    const type = png.toString('ascii', offset + 4, offset + 8);
    if (type === 'IDAT') idat.push(png.subarray(offset + 8, offset + 8 + length));
    offset += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels + 1;
  if (raw.length !== height * stride) {
    throw new Error('Unexpected PNG scanline layout');
  }
  for (let row = 0; row < height; row++) {
    for (let i = 1; i < stride; i++) {
      if ((raw[row * stride + i] ?? 0) !== 0) return true;
    }
  }
  return false;
}

/**
 * The helper prefers FFmpeg's ddagrab filter and falls back to GDI when it is
 * unavailable. This live check hides ddagrab behind a PATH shim, so the real
 * PowerShell helper takes the GDI branch against the current desktop. It
 * changes process.env.PATH for the helper it spawns, so it needs the tests in
 * this file to stay sequential (the vitest default).
 */
describe.skipIf(process.platform !== 'win32')('Windows helper GDI capture', () => {
  it('captures the virtual desktop through GDI when ddagrab is unavailable', async (context) => {
    const dir = mkdtempSync(join(tmpdir(), 'journey-gdi-shim-'));
    const out = join(dir, 'gdi.png');
    const originalPath = process.env.PATH;
    let runner: PersistentHelperRunner | undefined;
    try {
      // A fake ffmpeg whose filter list has no ddagrab makes the helper choose GDI.
      writeFileSync(join(dir, 'ffmpeg.cmd'), '@echo off\r\necho Filters:\r\nexit /b 0\r\n');
      process.env.PATH = `${dir}${delimiter}${originalPath ?? ''}`;
      runner = await createPowerShellRunner();

      let reply: HelperOutput;
      try {
        reply = await runner.run('capture', out);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        // A locked or headless session has no screen for CopyFromScreen. Skip
        // only that environment, not a broken capture; the CI job sets
        // JOURNEY_REQUIRE_LIVE_HELPER=1 so a missing desktop fails there.
        const requireLiveHelper = process.env.JOURNEY_REQUIRE_LIVE_HELPER === '1';
        if (
          !requireLiveHelper &&
          /The handle is invalid|generic error occurred in GDI\+/i.test(message)
        ) {
          context.skip(`No interactive desktop for the GDI capture: ${message}`);
        }
        throw error;
      }
      const parsed = JSON.parse(reply.stdout) as {
        captured: string;
        method: string;
        bounds: { x: number; y: number; width: number; height: number };
        frame: { width: number; height: number };
      };
      expect(parsed.method).toBe('gdi');
      expect(parsed.captured).toBe(out);
      expect(parsed.bounds.width).toBeGreaterThan(0);
      expect(parsed.bounds.height).toBeGreaterThan(0);

      const png = readFileSync(out);
      expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
      expect({ width: png.readUInt32BE(16), height: png.readUInt32BE(20) }).toEqual(parsed.frame);
      expect(parsed.frame.width).toBe(parsed.bounds.width);
      expect(parsed.frame.height).toBe(parsed.bounds.height);
      expect(png.length).toBeGreaterThan(1000);
      expect(pngHasVisiblePixels(png)).toBe(true);

      const captured = await new WindowsDesktop({ runner }).captureFrame();
      expect(captured.geometry).toEqual({
        bounds: parsed.bounds,
        frame: parsed.frame,
        scale: 1,
      });
      expect(captured.png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
    } finally {
      try {
        runner?.dispose();
      } finally {
        if (originalPath === undefined) delete process.env.PATH;
        else process.env.PATH = originalPath;
        rmSync(dir, { recursive: true, force: true });
      }
    }
  }, 60_000);
});
