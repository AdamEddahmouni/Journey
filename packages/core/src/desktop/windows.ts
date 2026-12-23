import { execFile } from 'node:child_process';
import { rmSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { AgentAction } from '@journey/protocol';
import type { DesktopSurface, DesktopWindow, PerformResult } from './surface.js';
import { WINDOWS_HELPER } from './windows-helper.js';

const execFileAsync = promisify(execFile);

export interface HelperOutput {
  stdout: string;
  stderr: string;
}

/** Runs the Windows helper. Injectable so the adapter is testable without a desktop. */
export interface HelperRunner {
  run(command: string, ...args: string[]): Promise<HelperOutput>;
}

interface RawWindow {
  hwnd: number;
  app: string;
  title: string;
  foreground: boolean;
}

/** One reply from the helper's uia command. */
interface UiaReply {
  found?: unknown;
  error?: unknown;
  name?: unknown;
  role?: unknown;
  x?: unknown;
  y?: unknown;
  width?: unknown;
  height?: unknown;
}

type WaitCondition = Extract<AgentAction, { kind: 'waitFor' }>['condition'];
type WindowCondition = Extract<WaitCondition, { type: 'window' }>;
type ElementCondition = Extract<WaitCondition, { type: 'element' }>;

/**
 * Reads a uia reply. Anything unreadable, empty or incomplete counts as not
 * found: a poll that cannot answer is a miss, never a success.
 */
function uiaFound(stdout: string): boolean {
  const text = stdout.trim();
  if (text === '') return false;
  try {
    const parsed = JSON.parse(text) as UiaReply | null;
    if (parsed === null || typeof parsed !== 'object') return false;
    return parsed.found === true;
  } catch {
    return false;
  }
}

/**
 * Writes the embedded helper to a temp file once and returns a runner backed by
 * it. The helper is a string so the packaged CLI does not depend on an asset copy.
 */
export async function createPowerShellRunner(): Promise<HelperRunner> {
  const dir = await mkdtemp(join(tmpdir(), 'journey-agent-'));
  const scriptPath = join(dir, 'windows-helper.ps1');
  await writeFile(scriptPath, WINDOWS_HELPER, 'utf8');
  process.once('exit', () => rmSync(dir, { recursive: true, force: true }));
  return {
    async run(command, ...args) {
      const { stdout, stderr } = await execFileAsync(
        'powershell',
        ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath, command, ...args],
        { windowsHide: true, maxBuffer: 10 * 1024 * 1024 },
      );
      return { stdout: String(stdout), stderr: String(stderr) };
    },
  };
}

/** Escapes the characters SendKeys treats as syntax. */
export function escapeSendKeys(text: string): string {
  return text.replace(/([+^%~(){}[\]])/g, '{$1}');
}

const MODIFIERS: Record<string, string> = { Ctrl: '^', Shift: '+', Alt: '%' };
const NAMED_KEYS: Record<string, string> = {
  Enter: '{ENTER}',
  Escape: '{ESC}',
  Tab: '{TAB}',
  Backspace: '{BACKSPACE}',
  Delete: '{DELETE}',
  Space: ' ',
  Home: '{HOME}',
  End: '{END}',
  PageUp: '{PGUP}',
  PageDown: '{PGDN}',
  ArrowUp: '{UP}',
  ArrowDown: '{DOWN}',
  ArrowLeft: '{LEFT}',
  ArrowRight: '{RIGHT}',
};

/**
 * Translate a protocol chord into SendKeys syntax. Returns undefined for keys
 * SendKeys cannot send (the Win modifier), so the caller can refuse instead of
 * sending something wrong.
 */
export function chordToSendKeys(chord: string): string | undefined {
  const parts = chord.split('+');
  const key = parts.pop();
  if (key === undefined) return undefined;
  let prefix = '';
  for (const part of parts) {
    const modifier = MODIFIERS[part];
    if (modifier === undefined) return undefined;
    prefix += modifier;
  }
  const named = NAMED_KEYS[key] ?? (/^F\d{1,2}$/.test(key) ? `{${key}}` : key);
  return `${prefix}${named}`;
}

export interface WindowsDesktopOptions {
  runner: HelperRunner;
  pollIntervalMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

/**
 * The Windows desktop: a thin adapter over the helper script. It never talks to
 * Win32 directly, so the same logic is tested with a fake runner.
 */
export class WindowsDesktop implements DesktopSurface {
  private readonly runner: HelperRunner;
  private readonly pollIntervalMs: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;

  constructor(options: WindowsDesktopOptions) {
    this.runner = options.runner;
    this.pollIntervalMs = options.pollIntervalMs ?? 250;
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.now = options.now ?? Date.now;
  }

  private async rawWindows(): Promise<RawWindow[]> {
    const { stdout } = await this.runner.run('windows');
    const parsed = JSON.parse(stdout.trim() || '[]') as RawWindow[] | RawWindow;
    return Array.isArray(parsed) ? parsed : [parsed];
  }

  async listWindows(): Promise<DesktopWindow[]> {
    return (await this.rawWindows()).map((window) => ({
      app: window.app,
      title: window.title,
      handle: String(window.hwnd),
    }));
  }

  async frontWindow(): Promise<DesktopWindow | undefined> {
    const front = (await this.rawWindows()).find((window) => window.foreground);
    if (!front) return undefined;
    return { app: front.app, title: front.title, handle: String(front.hwnd) };
  }

  private async findWindow(action: Extract<AgentAction, { kind: 'window' }>) {
    const windows = await this.rawWindows();
    return windows.find(
      (window) =>
        window.app === action.app &&
        (action.titleMatch === undefined || window.title.includes(action.titleMatch)),
    );
  }

  private async windowFound(condition: WindowCondition): Promise<boolean> {
    const windows = await this.rawWindows();
    return windows.some((window) => {
      if (window.app !== condition.app) return false;
      if (condition.titleMatch !== undefined) return window.title.includes(condition.titleMatch);
      return true;
    });
  }

  /**
   * Asks the helper's UI Automation search whether the element exists in the
   * app's windows. A helper error, an unreadable reply or a missing element all
   * mean "not yet"; only an explicit found:true counts.
   */
  private async elementFound(condition: ElementCondition): Promise<boolean> {
    try {
      const { stdout } = await this.runner.run(
        'uia',
        condition.name,
        condition.role ?? '',
        condition.app,
      );
      return uiaFound(stdout);
    } catch {
      return false;
    }
  }

  async perform(action: AgentAction): Promise<PerformResult> {
    switch (action.kind) {
      case 'window': {
        if (action.operation === 'launch') {
          await this.runner.run('launch', action.app);
          return { ok: true };
        }
        const match = await this.findWindow(action);
        if (!match) return { ok: false, detail: `No window for ${action.app}` };
        const command = action.operation === 'focus' ? 'focus' : 'close';
        const { stdout } = await this.runner.run(command, String(match.hwnd));
        const result = JSON.parse(stdout) as { focused?: boolean; closed?: boolean };
        if (action.operation === 'focus') {
          return result.focused ? { ok: true } : { ok: false, detail: 'The window refused focus' };
        }
        return result.closed ? { ok: true } : { ok: false, detail: 'The window did not close' };
      }

      case 'pointer': {
        const gesture = action.gesture;
        if (gesture.type === 'move') {
          await this.runner.run('move', String(gesture.point.x), String(gesture.point.y));
          return { ok: true };
        }
        if (gesture.type === 'click' || gesture.type === 'doubleClick') {
          const args = [String(gesture.point.x), String(gesture.point.y), gesture.button];
          await this.runner.run('click', ...args);
          if (gesture.type === 'doubleClick') await this.runner.run('click', ...args);
          return { ok: true };
        }
        if (gesture.type === 'drag') {
          await this.runner.run(
            'drag',
            String(gesture.from.x),
            String(gesture.from.y),
            String(gesture.to.x),
          );
          return { ok: true };
        }
        await this.runner.run(
          'scroll',
          String(gesture.point.x),
          String(gesture.point.y),
          String(gesture.deltaY),
        );
        return { ok: true };
      }

      case 'keys': {
        if (action.input.type === 'text') {
          await this.runner.run('type', escapeSendKeys(action.input.text));
          return { ok: true };
        }
        const sendKeys = chordToSendKeys(action.input.chord);
        if (sendKeys === undefined) {
          return { ok: false, detail: `The chord ${action.input.chord} cannot be sent on Windows` };
        }
        await this.runner.run('type', sendKeys);
        return { ok: true };
      }

      case 'waitFor': {
        const deadline = this.now() + action.timeoutMs;
        for (;;) {
          const found =
            action.condition.type === 'element'
              ? await this.elementFound(action.condition)
              : await this.windowFound(action.condition);
          if (found) return { ok: true };
          if (this.now() >= deadline) return { ok: false, detail: 'Timed out waiting' };
          await this.sleep(this.pollIntervalMs);
        }
      }
    }
  }

  async capture(): Promise<Buffer> {
    const file = join(tmpdir(), `journey-frame-${process.pid}-${Date.now()}.png`);
    await this.runner.run('capture', file);
    const frame = await readFile(file);
    await rm(file, { force: true });
    return frame;
  }
}
