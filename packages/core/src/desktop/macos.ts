import { execFile } from 'node:child_process';
import { rmSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { DesktopAction } from '@journey/protocol';
import type { CommandRunner, DesktopSurface, DesktopWindow, PerformResult } from './surface.js';
import { MACOS_HELPER } from './macos-helper.js';

const execFileAsync = promisify(execFile);

/** A window as the helper prints it: one JSON object per line. */
interface RawWindow {
  app: string;
  title: string;
  id?: number | string | null;
  frontmost?: boolean;
}

/** The single JSON object every non-listing helper command prints. */
interface HelperReply {
  error?: string;
  focused?: boolean;
  closed?: boolean;
}

/**
 * Writes the embedded helper to a temp file once and returns a runner backed by
 * it. The helper is a string so the packaged CLI does not depend on an asset copy.
 */
export async function createMacRunner(): Promise<CommandRunner> {
  const dir = await mkdtemp(join(tmpdir(), 'journey-mac-'));
  const scriptPath = join(dir, 'macos-helper.sh');
  await writeFile(scriptPath, MACOS_HELPER.replace(/\r\n/g, '\n'), 'utf8');
  process.once('exit', () => rmSync(dir, { recursive: true, force: true }));
  return {
    async run(command, ...args) {
      try {
        const { stdout, stderr } = await execFileAsync('bash', [scriptPath, command, ...args], {
          maxBuffer: 10 * 1024 * 1024,
        });
        return { stdout: String(stdout), stderr: String(stderr) };
      } catch (error) {
        // The helper reports failures as JSON and may exit non-zero (a missing
        // cliclick exits 2); hand that JSON back instead of throwing.
        const failure = error as { stdout?: string | Buffer; stderr?: string | Buffer };
        const stdout = failure.stdout === undefined ? '' : String(failure.stdout);
        if (stdout === '') throw error;
        const stderr = failure.stderr === undefined ? '' : String(failure.stderr);
        return { stdout, stderr };
      }
    },
  };
}

const MODIFIERS: Record<string, string> = {
  Ctrl: 'control',
  Alt: 'option',
  Shift: 'shift',
  Win: 'command',
};

/** AppleScript key codes for the named keys the protocol allows. */
const NAMED_KEY_CODES: Record<string, number> = {
  Enter: 36,
  Escape: 53,
  Tab: 48,
  Backspace: 51,
  Delete: 117,
  Space: 49,
  Home: 115,
  End: 119,
  PageUp: 116,
  PageDown: 121,
  ArrowUp: 126,
  ArrowDown: 125,
  ArrowLeft: 123,
  ArrowRight: 124,
  F1: 122,
  F2: 120,
  F3: 99,
  F4: 118,
  F5: 96,
  F6: 97,
  F7: 98,
  F8: 100,
  F9: 101,
  F10: 109,
  F11: 103,
  F12: 111,
};

/**
 * ANSI key codes for letters and digits. They follow physical key positions,
 * so they assume a US layout; other layouts may produce a different character.
 */
const CHARACTER_KEY_CODES: Record<string, number> = {
  a: 0,
  s: 1,
  d: 2,
  f: 3,
  h: 4,
  g: 5,
  z: 6,
  x: 7,
  c: 8,
  v: 9,
  b: 11,
  q: 12,
  w: 13,
  e: 14,
  r: 15,
  y: 16,
  t: 17,
  '1': 18,
  '2': 19,
  '3': 20,
  '4': 21,
  '6': 22,
  '5': 23,
  '9': 25,
  '7': 26,
  '8': 28,
  '0': 29,
  o: 31,
  u: 32,
  i: 34,
  p: 35,
  l: 37,
  j: 38,
  k: 40,
  n: 45,
  m: 46,
};

export interface MacKey {
  code: number;
  modifiers: string[];
}

/**
 * Translate a protocol chord into a key code plus modifier names for the
 * helper. Returns undefined for a chord macOS cannot send, so the caller can
 * refuse instead of sending something wrong.
 */
export function chordToMacKey(chord: string): MacKey | undefined {
  const parts = chord.split('+');
  const key = parts.pop();
  if (key === undefined) return undefined;
  const modifiers: string[] = [];
  for (const part of parts) {
    const modifier = MODIFIERS[part];
    if (modifier === undefined) return undefined;
    modifiers.push(modifier);
  }
  const code = NAMED_KEY_CODES[key] ?? CHARACTER_KEY_CODES[key.toLowerCase()];
  if (code === undefined) return undefined;
  return { code, modifiers };
}

export interface MacDesktopOptions {
  runner: CommandRunner;
  pollIntervalMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

function toDesktopWindow(raw: RawWindow): DesktopWindow {
  const handle = raw.id === undefined || raw.id === null ? undefined : String(raw.id);
  return {
    app: raw.app,
    title: raw.title,
    ...(handle === undefined ? {} : { handle }),
  };
}

/**
 * The macOS desktop: a thin adapter over the helper script. It never talks to
 * AppKit or AppleScript directly, so the same logic is tested with a fake runner.
 */
export class MacDesktop implements DesktopSurface {
  private readonly runner: CommandRunner;
  private readonly pollIntervalMs: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;

  constructor(options: MacDesktopOptions) {
    this.runner = options.runner;
    this.pollIntervalMs = options.pollIntervalMs ?? 250;
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.now = options.now ?? Date.now;
  }

  private async rawWindows(): Promise<RawWindow[]> {
    const { stdout } = await this.runner.run('windows');
    return stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
      .map((line) => JSON.parse(line) as RawWindow);
  }

  private async runHelper(command: string, ...args: string[]): Promise<HelperReply> {
    const { stdout } = await this.runner.run(command, ...args);
    const text = stdout.trim();
    if (text === '') return { error: `The macOS helper returned no output for ${command}` };
    try {
      const parsed = JSON.parse(text) as unknown;
      if (parsed !== null && typeof parsed === 'object') return parsed as HelperReply;
      return { error: 'The macOS helper returned an unexpected value' };
    } catch {
      return { error: `The macOS helper returned unreadable output: ${text.slice(0, 120)}` };
    }
  }

  private async resultOf(command: string, ...args: string[]): Promise<PerformResult> {
    const reply = await this.runHelper(command, ...args);
    return reply.error === undefined ? { ok: true } : { ok: false, detail: reply.error };
  }

  async listWindows(): Promise<DesktopWindow[]> {
    return (await this.rawWindows()).map(toDesktopWindow);
  }

  async frontWindow(): Promise<DesktopWindow | undefined> {
    const front = (await this.rawWindows()).find((window) => window.frontmost === true);
    return front === undefined ? undefined : toDesktopWindow(front);
  }

  private async findWindow(
    action: Extract<DesktopAction, { kind: 'window' }>,
  ): Promise<RawWindow | undefined> {
    const windows = await this.rawWindows();
    return windows.find(
      (window) =>
        window.app === action.app &&
        (action.titleMatch === undefined || window.title.includes(action.titleMatch)),
    );
  }

  async perform(action: DesktopAction): Promise<PerformResult> {
    switch (action.kind) {
      case 'window': {
        if (action.operation === 'launch') {
          return this.resultOf('launch', action.app);
        }
        const match = await this.findWindow(action);
        if (match === undefined) return { ok: false, detail: `No window for ${action.app}` };
        if (action.operation === 'focus') {
          const reply = await this.runHelper('focus', action.app);
          if (reply.error !== undefined) return { ok: false, detail: reply.error };
          return reply.focused === true
            ? { ok: true }
            : { ok: false, detail: 'The application refused focus' };
        }
        const reply = await this.runHelper('close', action.app, action.titleMatch ?? '');
        if (reply.error !== undefined) return { ok: false, detail: reply.error };
        return reply.closed === true
          ? { ok: true }
          : { ok: false, detail: 'The window did not close' };
      }

      case 'pointer': {
        const gesture = action.gesture;
        if (gesture.type === 'scroll') {
          return { ok: false, detail: 'Scrolling is not supported on macOS' };
        }
        if (gesture.type === 'move') {
          return this.resultOf('move', String(gesture.point.x), String(gesture.point.y));
        }
        if (gesture.type === 'drag') {
          return this.resultOf(
            'drag',
            String(gesture.from.x),
            String(gesture.from.y),
            String(gesture.to.x),
            String(gesture.to.y),
          );
        }
        const first = await this.resultOf(
          'click',
          String(gesture.point.x),
          String(gesture.point.y),
          gesture.button,
        );
        if (!first.ok || gesture.type === 'click') return first;
        return this.resultOf(
          'click',
          String(gesture.point.x),
          String(gesture.point.y),
          gesture.button,
        );
      }

      case 'keys': {
        if (action.input.type === 'text') {
          return this.resultOf('type', action.input.text);
        }
        const key = chordToMacKey(action.input.chord);
        if (key === undefined) {
          return { ok: false, detail: `The chord ${action.input.chord} cannot be sent on macOS` };
        }
        const code = String(key.code);
        return key.modifiers.length === 0
          ? this.resultOf('key', code)
          : this.resultOf('key', code, key.modifiers.join(','));
      }

      case 'waitFor': {
        const deadline = this.now() + action.timeoutMs;
        for (;;) {
          const windows = await this.rawWindows();
          const found = windows.some((window) => {
            if (window.app !== action.condition.app) return false;
            if (action.condition.type === 'window' && action.condition.titleMatch !== undefined) {
              return window.title.includes(action.condition.titleMatch);
            }
            return true;
          });
          if (found) return { ok: true };
          if (this.now() >= deadline) return { ok: false, detail: 'Timed out waiting' };
          await this.sleep(this.pollIntervalMs);
        }
      }
    }
  }

  async capture(): Promise<Buffer> {
    const file = join(tmpdir(), `journey-mac-frame-${process.pid}-${Date.now()}.png`);
    try {
      await this.runner.run('capture', file);
      return await readFile(file);
    } finally {
      await rm(file, { force: true });
    }
  }
}
