/**
 * Operating-system input monitor for the desktop kill switch.
 *
 * The monitor reports lower-level keyboard and mouse input from Windows hooks
 * so the shell can tell a person's input from its own injected helper actions.
 * The hooks never swallow input: every event is passed to the next hook.
 */
import { spawn as nodeSpawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** One input event from the monitor. */
export interface InputMonitorEvent {
  type: 'input';
  source: 'keyboard' | 'mouse';
  /** Present on keyboard events. */
  key?: string | undefined;
  /** Mouse action such as `down`, `wheel` or `move`. */
  action?: string | undefined;
  /** Windows virtual-key code for a keyboard event. */
  vk?: number | undefined;
  /** Modifier state reported with a keyboard event. */
  ctrl?: boolean | undefined;
  alt?: boolean | undefined;
  shift?: boolean | undefined;
  /** True when Windows marks the event as injected (for example SendInput). */
  injected: boolean;
}

/** Handle for a running monitor. */
export interface InputMonitor {
  stop(): void;
}

const MONITOR_SCRIPT = String.raw`$ErrorActionPreference = 'Stop'
Add-Type @"
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;

public static class JourneyInputMonitor
{
    private delegate IntPtr HookProc(int nCode, IntPtr wParam, IntPtr lParam);
    private const int WH_KEYBOARD_LL = 13;
    private const int WH_MOUSE_LL = 14;
    private const int WM_KEYDOWN = 0x0100;
    private const int WM_SYSKEYDOWN = 0x0104;
    private const int WM_QUIT = 0x0012;
    private const uint LLKHF_INJECTED = 0x10;
    private const uint LLMHF_INJECTED = 0x01;
    private static HookProc keyboardProc = KeyboardHook;
    private static HookProc mouseProc = MouseHook;
    private static IntPtr keyboardHook = IntPtr.Zero;
    private static IntPtr mouseHook = IntPtr.Zero;
    private static Stopwatch clock = Stopwatch.StartNew();
    private static long lastMoveMs = -1000;

    [StructLayout(LayoutKind.Sequential)]
    private struct POINT { public int x; public int y; }

    [StructLayout(LayoutKind.Sequential)]
    private struct KBDLLHOOKSTRUCT
    {
        public uint vkCode;
        public uint scanCode;
        public uint flags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct MSLLHOOKSTRUCT
    {
        public POINT pt;
        public uint mouseData;
        public uint flags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct MSG
    {
        public IntPtr hwnd;
        public uint message;
        public IntPtr wParam;
        public IntPtr lParam;
        public uint time;
        public POINT pt;
    }

    [DllImport("user32.dll", SetLastError = true)]
    private static extern IntPtr SetWindowsHookEx(int idHook, HookProc lpfn, IntPtr hMod, uint threadId);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool UnhookWindowsHookEx(IntPtr hhk);

    [DllImport("user32.dll")]
    private static extern IntPtr CallNextHookEx(IntPtr hhk, int nCode, IntPtr wParam, IntPtr lParam);

    [DllImport("user32.dll")]
    private static extern int GetMessage(out MSG msg, IntPtr hWnd, uint min, uint max);

    [DllImport("user32.dll")]
    private static extern short GetAsyncKeyState(int vKey);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr GetModuleHandle(string name);

    private static void Emit(string line)
    {
        Console.Out.WriteLine(line);
        Console.Out.Flush();
    }

    private static IntPtr KeyboardHook(int nCode, IntPtr wParam, IntPtr lParam)
    {
        if (nCode >= 0)
        {
            int message = wParam.ToInt32();
            if (message == WM_KEYDOWN || message == WM_SYSKEYDOWN)
            {
                KBDLLHOOKSTRUCT data = Marshal.PtrToStructure<KBDLLHOOKSTRUCT>(lParam);
                bool injected = (data.flags & LLKHF_INJECTED) != 0;
                string key = data.vkCode == 0x1B ? ",\"key\":\"Escape\"" : "";
                bool ctrl = (GetAsyncKeyState(0x11) & 0x8000) != 0;
                bool alt = (GetAsyncKeyState(0x12) & 0x8000) != 0;
                bool shift = (GetAsyncKeyState(0x10) & 0x8000) != 0;
                string mods = ",\"ctrl\":" + (ctrl ? "true" : "false") + ",\"alt\":" + (alt ? "true" : "false") + ",\"shift\":" + (shift ? "true" : "false");
                Emit("{\"type\":\"input\",\"source\":\"keyboard\",\"vk\":" + data.vkCode + key + mods + ",\"injected\":" + (injected ? "true" : "false") + "}");
            }
        }
        return CallNextHookEx(IntPtr.Zero, nCode, wParam, lParam);
    }

    private static IntPtr MouseHook(int nCode, IntPtr wParam, IntPtr lParam)
    {
        if (nCode >= 0)
        {
            int message = wParam.ToInt32();
            if (message >= 0x0200 && message <= 0x020E)
            {
                MSLLHOOKSTRUCT data = Marshal.PtrToStructure<MSLLHOOKSTRUCT>(lParam);
                bool injected = (data.flags & LLMHF_INJECTED) != 0;
                string action = null;
                if (message == 0x0200)
                {
                    long now = clock.ElapsedMilliseconds;
                    if (now - lastMoveMs < 150) return CallNextHookEx(IntPtr.Zero, nCode, wParam, lParam);
                    lastMoveMs = now;
                    action = "move";
                }
                else if (message == 0x0201 || message == 0x0204 || message == 0x0207 || message == 0x020B) action = "down";
                else if (message == 0x0202 || message == 0x0205 || message == 0x0208 || message == 0x020C) action = "up";
                else if (message == 0x020A || message == 0x020E) action = "wheel";
                if (action != null)
                {
                    Emit("{\"type\":\"input\",\"source\":\"mouse\",\"action\":\"" + action + "\",\"injected\":" + (injected ? "true" : "false") + "}");
                }
            }
        }
        return CallNextHookEx(IntPtr.Zero, nCode, wParam, lParam);
    }

    public static void Run()
    {
        IntPtr module = GetModuleHandle(null);
        keyboardHook = SetWindowsHookEx(WH_KEYBOARD_LL, keyboardProc, module, 0);
        mouseHook = SetWindowsHookEx(WH_MOUSE_LL, mouseProc, module, 0);
        if (keyboardHook == IntPtr.Zero || mouseHook == IntPtr.Zero)
        {
            Emit("{\"type\":\"error\",\"message\":\"Could not install input hooks.\"}");
            return;
        }
        Emit("{\"type\":\"ready\"}");
        MSG msg;
        while (GetMessage(out msg, IntPtr.Zero, 0, 0) > 0)
        {
        }
        if (keyboardHook != IntPtr.Zero) UnhookWindowsHookEx(keyboardHook);
        if (mouseHook != IntPtr.Zero) UnhookWindowsHookEx(mouseHook);
    }
}
"@
[JourneyInputMonitor]::Run()
`;

/** Parse one line from the monitor process. Unknown or malformed lines become undefined. */
export function parseInputMonitorLine(line: string): InputMonitorEvent | undefined {
  let value: unknown;
  try {
    value = JSON.parse(line) as unknown;
  } catch {
    return undefined;
  }
  if (typeof value !== 'object' || value === null) return undefined;
  const record = value as Record<string, unknown>;
  if (record.type !== 'input') return undefined;
  if (record.source !== 'keyboard' && record.source !== 'mouse') return undefined;
  if (typeof record.injected !== 'boolean') return undefined;
  const event: InputMonitorEvent = {
    type: 'input',
    source: record.source,
    injected: record.injected,
  };
  if (typeof record.key === 'string') event.key = record.key;
  if (typeof record.action === 'string') event.action = record.action;
  if (typeof record.vk === 'number' && Number.isFinite(record.vk)) event.vk = record.vk;
  if (typeof record.ctrl === 'boolean') event.ctrl = record.ctrl;
  if (typeof record.alt === 'boolean') event.alt = record.alt;
  if (typeof record.shift === 'boolean') event.shift = record.shift;
  return event;
}

/**
 * Callbacks receive injected input too; the caller keeps the synthetic gate.
 * The event stream tells the shell whether a person acted, and separately
 * whether the input came from our own helper.
 */
export interface SyntheticInputGateOptions {
  /** Ignore injected events that arrive shortly after an action ends. */
  trailingMs?: number | undefined;
}

/**
 * Tracks whether current input belongs to our own surface action. While an
 * action is active, injected events and mouse moves are suppressed: Windows
 * marks SendInput events as injected, but SetCursorPos moves are not marked.
 * Real keys (including Escape) and mouse buttons or the wheel pass through so
 * they can stop an active pointer or keys action. After an action ends, only
 * injected events in the short trailing window are suppressed; external
 * injected input at any other time counts as real input.
 */
export class SyntheticInputGate {
  private active = 0;
  private suppressUntil = -Infinity;
  private readonly trailingMs: number;

  constructor(options: SyntheticInputGateOptions = {}) {
    this.trailingMs = options.trailingMs ?? 300;
  }

  enter(): void {
    this.active += 1;
  }

  leave(now = Date.now()): void {
    this.active = Math.max(0, this.active - 1);
    if (this.active === 0) this.suppressUntil = now + this.trailingMs;
  }

  /** Return true only for input that our own helper produced. */
  isSuppressed(
    event: Pick<InputMonitorEvent, 'source' | 'action' | 'injected'>,
    now = Date.now(),
  ): boolean {
    if (this.active > 0) {
      const syntheticMove = event.source === 'mouse' && event.action === 'move';
      return event.injected || syntheticMove;
    }
    return event.injected && now <= this.suppressUntil;
  }
}

/** Counts Escape presses; true on the second press inside the window. */
export class DoubleEscapeDetector {
  private lastAt = -Infinity;
  private readonly windowMs: number;

  constructor(windowMs = 800) {
    this.windowMs = windowMs;
  }

  reset(): void {
    this.lastAt = -Infinity;
  }

  press(now = Date.now()): boolean {
    if (now - this.lastAt <= this.windowMs) {
      this.lastAt = -Infinity;
      return true;
    }
    this.lastAt = now;
    return false;
  }
}

type SpawnMonitor = (
  command: string,
  args: string[],
  options: { windowsHide: boolean },
) => ChildProcess;

export interface StartInputMonitorOptions {
  /** Called once when the low-level hooks are installed. */
  onReady?: (() => void) | undefined;
  /** Process factory injection for tests. */
  spawn?: SpawnMonitor | undefined;
  /** Platform injection for tests. */
  platform?: NodeJS.Platform | undefined;
}

/** Start the Windows low-level input monitor; other platforms do nothing. */
export async function startInputMonitor(
  onEvent: (event: InputMonitorEvent) => void,
  options: StartInputMonitorOptions = {},
): Promise<InputMonitor> {
  const platform = options.platform ?? process.platform;
  if (platform !== 'win32') return { stop() {} };

  const dir = mkdtempSync(join(tmpdir(), 'journey-input-monitor-'));
  const scriptPath = join(dir, 'input-monitor.ps1');
  writeFileSync(scriptPath, MONITOR_SCRIPT, 'utf8');
  const spawn =
    options.spawn ?? ((command, args, spawnOptions) => nodeSpawn(command, args, spawnOptions));
  const child = spawn(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath],
    { windowsHide: true },
  );

  let buffer = '';
  let ready = false;
  child.stdout?.setEncoding('utf8');
  child.stdout?.on('data', (chunk: string) => {
    buffer += chunk;
    for (;;) {
      const newline = buffer.indexOf('\n');
      if (newline < 0) break;
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (line.length === 0) continue;
      try {
        const message = JSON.parse(line) as { type?: unknown };
        if (message.type === 'ready') {
          if (!ready) {
            ready = true;
            options.onReady?.();
          }
          continue;
        }
      } catch {
        // Fall through to the event parser for a non-JSON line.
      }
      const event = parseInputMonitorLine(line);
      if (event !== undefined) onEvent(event);
    }
  });
  child.stderr?.resume();
  // The monitor is best-effort: if it cannot start, the shortcut, overlay and
  // tray stop controls still work.
  child.on('error', () => undefined);

  let stopped = false;
  const cleanup = (): void => {
    if (stopped) return;
    stopped = true;
    child.kill();
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // Best effort cleanup of the temp script.
    }
  };
  child.once('exit', cleanup);

  return { stop: cleanup };
}
