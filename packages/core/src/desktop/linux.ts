import { execFile } from 'node:child_process';
import { rmSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { DesktopAction } from '@journey/protocol';
import type { CommandRunner, DesktopSurface, DesktopWindow, PerformResult } from './surface.js';
import { LINUX_HELPER } from './linux-helper.js';

const execFileAsync = promisify(execFile);

/**
 * Writes the embedded helper to a temp file once and returns a runner backed by
 * bash. The helper is a string so the packaged CLI does not depend on an asset copy.
 */
export async function createLinuxRunner(): Promise<CommandRunner> {
  const dir = await mkdtemp(join(tmpdir(), 'journey-agent-'));
  const scriptPath = join(dir, 'linux-helper.sh');
  await writeFile(scriptPath, LINUX_HELPER, 'utf8');
  process.once('exit', () => rmSync(dir, { recursive: true, force: true }));
  return {
    async run(command, ...args) {
      const { stdout, stderr } = await execFileAsync('bash', [scriptPath, command, ...args], {
        maxBuffer: 10 * 1024 * 1024,
      });
      return { stdout: String(stdout), stderr: String(stderr) };
    },
  };
}

export type LinuxSession = 'x11' | 'wayland';

interface RawWindow {
  id: string | number;
  app?: string;
  title?: string;
  active?: boolean;
}

/** The helper prints one JSON object per window; a JSON array is tolerated too. */
function parseWindows(stdout: string): RawWindow[] {
  const windows: RawWindow[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const text = line.trim();
    if (text === '') continue;
    const parsed = JSON.parse(text) as RawWindow | RawWindow[];
    if (Array.isArray(parsed)) windows.push(...parsed);
    else windows.push(parsed);
  }
  return windows;
}

function toDesktopWindow(window: RawWindow): DesktopWindow {
  return {
    app: window.app ?? 'unknown',
    title: window.title ?? '',
    handle: String(window.id),
  };
}

export interface LinuxDesktopOptions {
  runner: CommandRunner;
  pollIntervalMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

/**
 * The Linux desktop: a thin adapter over the bash helper. It supports X11
 * sessions today; on Wayland it refuses input and window actions instead of
 * pretending they worked. The session probe runs once and is cached.
 */
export class LinuxDesktop implements DesktopSurface {
  private readonly runner: CommandRunner;
  private readonly pollIntervalMs: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;
  private sessionPromise: Promise<LinuxSession> | undefined;

  constructor(options: LinuxDesktopOptions) {
    this.runner = options.runner;
    this.pollIntervalMs = options.pollIntervalMs ?? 250;
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.now = options.now ?? Date.now;
  }

  private session(): Promise<LinuxSession> {
    this.sessionPromise ??= this.detectSession().catch((error: unknown) => {
      this.sessionPromise = undefined;
      throw error;
    });
    return this.sessionPromise;
  }

  private async detectSession(): Promise<LinuxSession> {
    const { stdout } = await this.runner.run('session');
    try {
      const parsed = JSON.parse(stdout.trim() || '{}') as { session?: unknown };
      return parsed.session === 'wayland' ? 'wayland' : 'x11';
    } catch {
      return 'x11';
    }
  }

  private async onWayland(): Promise<boolean> {
    return (await this.session()) === 'wayland';
  }

  private async rawWindows(): Promise<RawWindow[]> {
    const { stdout } = await this.runner.run('windows');
    return parseWindows(stdout);
  }

  async listWindows(): Promise<DesktopWindow[]> {
    if (await this.onWayland()) return [];
    return (await this.rawWindows()).map(toDesktopWindow);
  }

  async frontWindow(): Promise<DesktopWindow | undefined> {
    if (await this.onWayland()) return undefined;
    const windows = await this.rawWindows();
    const front = windows.find((window) => window.active === true) ?? windows[0];
    return front === undefined ? undefined : toDesktopWindow(front);
  }

  private async findWindow(
    action: Extract<DesktopAction, { kind: 'window' }>,
  ): Promise<RawWindow | undefined> {
    const windows = await this.rawWindows();
    return windows.find((window) => {
      if (window.app !== action.app) return false;
      if (action.titleMatch === undefined) return true;
      return (window.title ?? '').includes(action.titleMatch);
    });
  }

  async perform(action: DesktopAction): Promise<PerformResult> {
    if (await this.onWayland()) {
      return { ok: false, detail: 'Wayland is not supported yet' };
    }
    switch (action.kind) {
      case 'window': {
        if (action.operation === 'launch') {
          await this.runner.run('launch', action.app);
          return { ok: true };
        }
        const match = await this.findWindow(action);
        if (match === undefined) return { ok: false, detail: `No window for ${action.app}` };
        const handle = String(match.id);
        if (action.operation === 'focus') {
          const { stdout } = await this.runner.run('focus', handle);
          const result = JSON.parse(stdout.trim() || '{}') as { focused?: boolean };
          return result.focused === true
            ? { ok: true }
            : { ok: false, detail: 'The window refused focus' };
        }
        const { stdout } = await this.runner.run('close', handle);
        const result = JSON.parse(stdout.trim() || '{}') as { closed?: boolean };
        return result.closed === true
          ? { ok: true }
          : { ok: false, detail: 'The window did not close' };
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
            String(gesture.to.y),
            gesture.button,
          );
          return { ok: true };
        }
        await this.runner.run(
          'scroll',
          String(gesture.point.x),
          String(gesture.point.y),
          String(gesture.deltaX),
          String(gesture.deltaY),
        );
        return { ok: true };
      }

      case 'keys': {
        if (action.input.type === 'text') {
          await this.runner.run('type', action.input.text);
          return { ok: true };
        }
        await this.runner.run('key', action.input.chord);
        return { ok: true };
      }

      case 'waitFor': {
        const deadline = this.now() + action.timeoutMs;
        for (;;) {
          const windows = await this.rawWindows();
          const found = windows.some((window) => {
            if (window.app !== action.condition.app) return false;
            if (action.condition.type === 'window' && action.condition.titleMatch !== undefined) {
              return (window.title ?? '').includes(action.condition.titleMatch);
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
    const dir = await mkdtemp(join(tmpdir(), 'journey-frame-'));
    const file = join(dir, 'frame.png');
    try {
      await this.runner.run('capture', file);
      return await readFile(file);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
}
