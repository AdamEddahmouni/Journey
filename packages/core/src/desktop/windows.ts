import { spawn } from 'node:child_process';
import { rmSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DesktopAction } from '@journey/protocol';
import {
  frameGeometryOf,
  type ScreenFrame,
  type DesktopSurface,
  type DesktopWindow,
  type PerformOptions,
  type PerformResult,
  type ScreenRectangle,
} from './surface.js';
import { WINDOWS_HELPER } from './windows-helper.js';

export interface HelperOutput {
  stdout: string;
  stderr: string;
}

/** Runs the Windows helper. Injectable so the adapter is testable without a desktop. */
export interface HelperRunner {
  run(command: string, ...args: string[]): Promise<HelperOutput>;
}

/**
 * A line-oriented helper process. The persistent runner only needs these five
 * operations, so tests can script replies without a real PowerShell.
 */
export interface HelperProcess {
  write(line: string): void;
  end(): void;
  kill(): void;
  onLine(listener: (line: string) => void): void;
  onExit(listener: (code: number | null) => void): void;
}

export interface PersistentRunnerOptions {
  /** How long one request may wait for its reply before the helper is killed. Default 10 s. */
  timeoutMs?: number;
  /**
   * How long the first request after a spawn may wait: it pays PowerShell start
   * and the one-time C# compile, which can exceed the normal timeout on a loaded
   * machine. Default 60 s.
   */
  startupTimeoutMs?: number;
  /** Spawns the helper process for a script path. Defaults to powershell reading the script. */
  spawn?: (scriptPath: string) => HelperProcess;
}

/** The runner plus the lifecycle handle callers use when they own the helper. */
export type PersistentHelperRunner = HelperRunner & { dispose(): void };

interface PendingRequest {
  command: string;
  resolve: (output: HelperOutput) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface HelperReply {
  id?: unknown;
  ok?: unknown;
  output?: unknown;
  error?: unknown;
}

/** Spawns powershell with the helper script; stdin and stdout carry the protocol. */
function spawnPowerShell(scriptPath: string): HelperProcess {
  const child = spawn(
    'powershell',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath],
    {
      windowsHide: true,
    },
  );

  // The helper must not keep its parent's event loop alive: commands are
  // expected to exit on their own once they stop waiting for a reply, and the
  // helper exits when the parent's stdin pipe closes.
  child.unref();
  for (const stream of [child.stdin, child.stdout, child.stderr]) {
    (stream as unknown as { unref?: () => void }).unref?.();
  }

  const lineListeners: Array<(line: string) => void> = [];
  const exitListeners: Array<(code: number | null) => void> = [];
  let buffer = '';

  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    buffer += chunk;
    let index = buffer.indexOf('\n');
    while (index >= 0) {
      const line = buffer.slice(0, index).replace(/\r$/, '');
      buffer = buffer.slice(index + 1);
      if (line.trim() !== '') {
        for (const listener of lineListeners) listener(line);
      }
      index = buffer.indexOf('\n');
    }
  });

  // Failures travel on stdout lines; stderr is drained so a full pipe cannot block.
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', () => {});

  // A closed pipe surfaces as an exit; pending requests are rejected there.
  child.stdin.on('error', () => {});

  const notifyExit = (code: number | null): void => {
    for (const listener of exitListeners) listener(code);
  };
  child.on('error', () => notifyExit(null));
  child.on('exit', (code) => notifyExit(code));

  return {
    write(line) {
      child.stdin.write(line);
    },
    end() {
      child.stdin.end();
    },
    kill() {
      child.kill();
    },
    onLine(listener) {
      lineListeners.push(listener);
    },
    onExit(listener) {
      exitListeners.push(listener);
    },
  };
}

/** What the helper's output field becomes on the stdout the desktop adapter parses. */
function replyStdout(output: unknown): string {
  if (output === undefined || output === null) return '';
  return JSON.stringify(output);
}

interface RawWindow {
  hwnd: number;
  app: string;
  title: string;
  foreground: boolean;
  bounds?: ScreenRectangle | null;
}

/** Bounds reported by the helper, when they are finite and non-empty. */
function validBounds(bounds: ScreenRectangle | null | undefined): ScreenRectangle | undefined {
  if (bounds === undefined || bounds === null) return undefined;
  const { x, y, width, height } = bounds;
  if (
    ![x, y, width, height].every((value) => typeof value === 'number' && Number.isFinite(value))
  ) {
    return undefined;
  }
  if (width <= 0 || height <= 0) return undefined;
  return { x, y, width, height };
}

/** One helper window record in the surface shape, with bounds when the helper reported them. */
function windowRecord(window: RawWindow): DesktopWindow {
  const bounds = validBounds(window.bounds);
  return {
    app: window.app,
    title: window.title,
    handle: String(window.hwnd),
    ...(bounds === undefined ? {} : { bounds }),
  };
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

type WaitCondition = Extract<DesktopAction, { kind: 'waitFor' }>['condition'];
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

/** The capture helper's reply: where the frame came from and what it covers. */
interface RawCapture {
  captured?: string;
  method?: string;
  bounds?: ScreenRectangle;
  frame?: { width: number; height: number };
}

/**
 * Writes the embedded helper to a temp file once and returns a runner backed by
 * one persistent helper process, spawned lazily on the first request. Requests
 * and replies are correlated by id, so overlapping calls cannot cross. A reply
 * that misses the timeout rejects its request and kills the process; the next
 * request starts a fresh one. The helper is a string so the packaged CLI does
 * not depend on an asset copy.
 */
export async function createPowerShellRunner(
  options: PersistentRunnerOptions = {},
): Promise<PersistentHelperRunner> {
  const dir = await mkdtemp(join(tmpdir(), 'journey-agent-'));
  const scriptPath = join(dir, 'windows-helper.ps1');
  await writeFile(scriptPath, WINDOWS_HELPER, 'utf8');
  process.once('exit', () => rmSync(dir, { recursive: true, force: true }));

  const timeoutMs = options.timeoutMs ?? 10_000;
  const startupTimeoutMs = options.startupTimeoutMs ?? 60_000;
  const spawnHelper = options.spawn ?? spawnPowerShell;
  const pending = new Map<string, PendingRequest>();
  let nextId = 0;
  let helper: HelperProcess | undefined;
  let disposed = false;

  const failAll = (message: string): void => {
    for (const request of pending.values()) {
      clearTimeout(request.timer);
      request.reject(new Error(message));
    }
    pending.clear();
  };

  const handleLine = (line: string): void => {
    let reply: HelperReply;
    try {
      reply = JSON.parse(line) as HelperReply;
    } catch {
      return;
    }
    if (reply === null || typeof reply !== 'object' || typeof reply.id !== 'string') return;
    const request = pending.get(reply.id);
    if (request === undefined) return;
    pending.delete(reply.id);
    clearTimeout(request.timer);
    if (reply.ok === true) {
      request.resolve({ stdout: replyStdout(reply.output), stderr: '' });
    } else {
      request.reject(
        new Error(typeof reply.error === 'string' ? reply.error : `${request.command} failed`),
      );
    }
  };

  const start = (): HelperProcess => {
    const started = spawnHelper(scriptPath);
    started.onLine(handleLine);
    started.onExit(() => {
      if (helper !== started) return;
      helper = undefined;
      failAll('The Windows helper exited');
    });
    return started;
  };

  return {
    run(command, ...args) {
      if (disposed) return Promise.reject(new Error('The Windows helper was disposed'));
      const starting = helper === undefined;
      if (helper === undefined) helper = start();
      const target = helper;
      const id = String(++nextId);
      const effectiveTimeout = starting ? startupTimeoutMs : timeoutMs;
      return new Promise<HelperOutput>((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(
            new Error(`The Windows helper did not answer ${command} within ${effectiveTimeout} ms`),
          );
          failAll('The Windows helper was killed after a timeout');
          if (helper === target) helper = undefined;
          target.kill();
        }, effectiveTimeout);
        pending.set(id, { command, resolve, reject, timer });
        try {
          target.write(`${JSON.stringify({ id, command, args })}\n`);
        } catch (error) {
          pending.delete(id);
          clearTimeout(timer);
          reject(error instanceof Error ? error : new Error(String(error)));
        }
      });
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      failAll('The Windows helper was disposed');
      const target = helper;
      helper = undefined;
      if (target !== undefined) {
        target.end();
        target.kill();
      }
    },
  };
}

/** Escapes the characters SendKeys treats as syntax. */
export function escapeSendKeys(text: string): string {
  return text.replace(/([+^%~(){}[\]])/g, '{$1}');
}

const MODIFIERS: Record<string, string> = { Ctrl: '^', Shift: '+', Alt: '%' };
const TYPE_CHUNK_SIZE = 16;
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
 * SendKeys cannot send (the Win, Meta and Cmd modifiers), so the caller can
 * refuse instead of sending something wrong.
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
  /** How long one window listing is reused. Default 100 ms. */
  cacheTtlMs?: number;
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
  private readonly cacheTtlMs: number;
  private cachedWindows: { at: number; windows: RawWindow[] } | undefined;

  constructor(options: WindowsDesktopOptions) {
    this.runner = options.runner;
    this.pollIntervalMs = options.pollIntervalMs ?? 250;
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.now = options.now ?? Date.now;
    this.cacheTtlMs = options.cacheTtlMs ?? 100;
  }

  private async rawWindows(): Promise<RawWindow[]> {
    const now = this.now();
    if (this.cachedWindows !== undefined && now - this.cachedWindows.at < this.cacheTtlMs) {
      return this.cachedWindows.windows;
    }
    const { stdout } = await this.runner.run('windows');
    const parsed = JSON.parse(stdout.trim() || '[]') as RawWindow[] | RawWindow;
    const windows = Array.isArray(parsed) ? parsed : [parsed];
    this.cachedWindows = { at: now, windows };
    return windows;
  }

  async listWindows(): Promise<DesktopWindow[]> {
    return (await this.rawWindows()).map(windowRecord);
  }

  async frontWindow(): Promise<DesktopWindow | undefined> {
    const front = (await this.rawWindows()).find((window) => window.foreground);
    return front === undefined ? undefined : windowRecord(front);
  }

  private async findWindow(action: Extract<DesktopAction, { kind: 'window' }>) {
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

  async perform(action: DesktopAction, options: PerformOptions = {}): Promise<PerformResult> {
    if (options.signal?.aborted) return { ok: false, detail: 'Cancelled before dispatch' };
    try {
      return await this.performAction(action, options);
    } finally {
      // Any action can change the screen: never serve a stale listing afterwards.
      this.cachedWindows = undefined;
    }
  }

  private async performAction(
    action: DesktopAction,
    options: PerformOptions,
  ): Promise<PerformResult> {
    const signal = options.signal;
    if (signal?.aborted) return { ok: false, detail: 'Cancelled before dispatch' };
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
          if (gesture.type === 'doubleClick') {
            if (signal?.aborted) {
              return { ok: false, detail: 'Cancelled before the second click' };
            }
            await this.runner.run('click', ...args);
          }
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
        const targetHandle = options.targetWindow?.handle;
        if (targetHandle !== undefined) {
          const { stdout } = await this.runner.run('focus', targetHandle);
          const focused = (JSON.parse(stdout) as { focused?: boolean }).focused === true;
          if (!focused) return { ok: false, detail: 'The action target window refused focus' };
          if (signal?.aborted) {
            return { ok: false, detail: 'Cancelled after focusing the target window' };
          }
        }
        if (action.input.type === 'text') {
          return this.typeText(action.input.text, signal);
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
          if (signal?.aborted) return { ok: false, detail: 'Cancelled while waiting' };
          const found =
            action.condition.type === 'element'
              ? await this.elementFound(action.condition)
              : await this.windowFound(action.condition);
          if (signal?.aborted) return { ok: false, detail: 'Cancelled while waiting' };
          if (found) return { ok: true };
          if (this.now() >= deadline) return { ok: false, detail: 'Timed out waiting' };
          if (!(await this.sleepUnlessAborted(this.pollIntervalMs, signal))) {
            return { ok: false, detail: 'Cancelled while waiting' };
          }
        }
      }
    }
  }

  /** Send text in short chunks so an abort stops long typing between helper calls. */
  private async typeText(text: string, signal: AbortSignal | undefined): Promise<PerformResult> {
    const characters = Array.from(text);
    for (let offset = 0; offset < characters.length; offset += TYPE_CHUNK_SIZE) {
      if (signal?.aborted) return { ok: false, detail: 'Cancelled while typing' };
      const chunk = characters.slice(offset, offset + TYPE_CHUNK_SIZE).join('');
      await this.runner.run('type', escapeSendKeys(chunk));
    }
    return { ok: true };
  }

  /** Sleep, but return false as soon as the signal aborts instead of outliving it. */
  private async sleepUnlessAborted(ms: number, signal: AbortSignal | undefined): Promise<boolean> {
    if (signal === undefined) {
      await this.sleep(ms);
      return true;
    }
    if (signal.aborted) return false;
    let onAbort: (() => void) | undefined;
    const aborted = new Promise<false>((resolve) => {
      onAbort = () => resolve(false);
      signal.addEventListener('abort', onAbort, { once: true });
    });
    const waited = this.sleep(ms).then(() => true as const);
    try {
      return await Promise.race([waited, aborted]);
    } finally {
      if (onAbort !== undefined) signal.removeEventListener('abort', onAbort);
    }
  }

  async capture(): Promise<Buffer> {
    return (await this.captureFrame()).png;
  }

  /**
   * Capture one frame and the geometry the helper reports for it. The helper
   * runs DPI-aware, so its bounds are physical pixels; a downscale by a future
   * adapter is folded into the scale by frameGeometryOf.
   */
  async captureFrame(): Promise<ScreenFrame> {
    const file = join(tmpdir(), `journey-frame-${process.pid}-${Date.now()}.png`);
    try {
      const { stdout } = await this.runner.run('capture', file);
      const png = await readFile(file);
      const parsed = JSON.parse(stdout.trim() || '{}') as RawCapture;
      if (parsed.bounds === undefined || parsed.frame === undefined) {
        throw new Error('The capture helper did not report the frame geometry');
      }
      return { png, geometry: frameGeometryOf(parsed.bounds, parsed.frame) };
    } finally {
      await rm(file, { force: true });
    }
  }
}
