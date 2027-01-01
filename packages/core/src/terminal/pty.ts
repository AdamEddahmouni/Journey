import { homedir, tmpdir } from 'node:os';
import type { IDisposable, IPty } from 'node-pty';
import { terminalActionSchema, type TerminalAction } from '@journey/protocol';
import type {
  TerminalAdapterResult,
  TerminalCapabilities,
  TerminalProfile,
  TerminalTargetAdapter,
} from './adapter.js';
import {
  resolveTerminalSecrets,
  TerminalRedactor,
  type TerminalRedactionReport,
} from './redactor.js';

export interface PtyTerminalAdapterOptions {
  /**
   * Environment used to resolve `secretEnv` names and to inherit the safe base
   * variables. Defaults to `process.env`.
   */
  env?: Readonly<Record<string, string | undefined>>;
  /** Home root(s) for path redaction when the profile does not set `home`. */
  home?: string | readonly string[];
  /** Temp root(s) for path redaction when the profile does not set `temp`. */
  temp?: string | readonly string[];
}

const DEFAULT_COLUMNS = 80;
const DEFAULT_ROWS = 24;
const MAX_TRANSCRIPT_CHARS = 64 * 1024;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Safe base variables copied from the local environment. Everything else stays
 * out of the child unless the local profile lists it in `env` or `secretEnv`.
 */
const INHERITED_ENV_KEYS = [
  'PATH',
  'PATHEXT',
  'SYSTEMROOT',
  'COMSPEC',
  'WINDIR',
  'HOME',
  'USERPROFILE',
  'USERNAME',
  'USER',
  'LOGNAME',
  'SHELL',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TERM',
  'TMP',
  'TEMP',
  'TMPDIR',
] as const;

const CURSOR_FINALS: Readonly<Record<string, string>> = {
  ArrowUp: 'A',
  ArrowDown: 'B',
  ArrowRight: 'C',
  ArrowLeft: 'D',
  Home: 'H',
  End: 'F',
};

const SS3_FINALS: Readonly<Record<string, string>> = {
  F1: 'P',
  F2: 'Q',
  F3: 'R',
  F4: 'S',
};

const TILDE_CODES: Readonly<Record<string, number>> = {
  Delete: 3,
  PageUp: 5,
  PageDown: 6,
  F5: 15,
  F6: 17,
  F7: 18,
  F8: 19,
  F9: 20,
  F10: 21,
  F11: 23,
  F12: 24,
};

const MODIFIER_NAMES = new Set(['Ctrl', 'Alt', 'Shift', 'Win', 'Meta', 'Cmd']);

/**
 * Map one documented key chord to the bytes written to the PTY. Returns
 * `undefined` for chords a terminal cannot send, such as OS-level Win, Meta
 * and Cmd shortcuts; callers fail closed instead of guessing.
 */
export function terminalKeySequence(key: string): string | undefined {
  const parts = key.split('+');
  const base = parts.pop() ?? '';
  if (base.length === 0 || parts.some((part) => !MODIFIER_NAMES.has(part))) return undefined;
  if (parts.length !== new Set(parts).size) return undefined;
  if (parts.includes('Win') || parts.includes('Meta') || parts.includes('Cmd')) return undefined;
  const ctrl = parts.includes('Ctrl');
  const alt = parts.includes('Alt');
  const shift = parts.includes('Shift');
  const modifier = 1 + (shift ? 1 : 0) + (alt ? 2 : 0) + (ctrl ? 4 : 0);
  const prefix = (sequence: string): string => (alt ? `\x1b${sequence}` : sequence);

  if (base === 'Enter') {
    if (ctrl) return undefined;
    return alt ? '\x1b\r' : '\r';
  }
  if (base === 'Escape') {
    if (ctrl) return undefined;
    return alt ? '\x1b\x1b' : '\x1b';
  }
  if (base === 'Tab') {
    if (ctrl || alt) return undefined;
    return shift ? '\x1b[Z' : '\t';
  }
  if (base === 'Backspace') {
    if (ctrl) return undefined;
    return alt ? '\x1b\x7f' : '\x7f';
  }
  if (base === 'Space') {
    if (ctrl) return prefix('\x00');
    return alt ? '\x1b ' : ' ';
  }
  const cursorFinal = CURSOR_FINALS[base];
  if (cursorFinal !== undefined) {
    if (modifier === 1) return `\x1b[${cursorFinal}`;
    return `\x1b[1;${modifier}${cursorFinal}`;
  }
  const tildeCode = TILDE_CODES[base];
  if (tildeCode !== undefined) {
    if (modifier === 1) return `\x1b[${tildeCode}~`;
    return `\x1b[${tildeCode};${modifier}~`;
  }
  const ss3Final = SS3_FINALS[base];
  if (ss3Final !== undefined) {
    if (modifier === 1) return `\x1bO${ss3Final}`;
    return `\x1b[1;${modifier}${ss3Final}`;
  }
  if (/^[A-Za-z]$/.test(base)) {
    if (ctrl) {
      const control = String.fromCharCode(base.toUpperCase().charCodeAt(0) - 64);
      return alt ? `\x1b${control}` : control;
    }
    const letter = shift ? base.toUpperCase() : base.toLowerCase();
    return alt ? `\x1b${letter}` : letter;
  }
  if (/^[0-9]$/.test(base)) {
    if (ctrl || shift) return undefined;
    return alt ? `\x1b${base}` : base;
  }
  return undefined;
}

function hasNul(value: string): boolean {
  return value.includes('\0');
}

function profileIssue(profile: TerminalProfile): string | undefined {
  if (typeof profile.id !== 'string' || profile.id.trim().length === 0) {
    return 'The terminal profile is invalid.';
  }
  if (typeof profile.program !== 'string' || profile.program.trim().length === 0) {
    return 'The terminal profile does not define a program.';
  }
  if (hasNul(profile.program)) return 'The terminal profile is invalid.';
  const args: unknown = profile.args;
  if (args !== undefined) {
    if (!Array.isArray(args) || args.some((arg) => typeof arg !== 'string' || hasNul(arg))) {
      return 'The terminal profile has invalid arguments.';
    }
  }
  if (typeof profile.cwd !== 'string' || profile.cwd.trim().length === 0) {
    return 'The terminal profile does not define a working directory.';
  }
  if (hasNul(profile.cwd)) return 'The terminal profile is invalid.';
  const env: unknown = profile.env;
  if (env !== undefined) {
    if (typeof env !== 'object' || env === null || Array.isArray(env)) {
      return 'The terminal profile has an invalid environment.';
    }
    for (const [key, value] of Object.entries(env as Record<string, unknown>)) {
      if (!ENV_NAME.test(key) || typeof value !== 'string' || hasNul(value)) {
        return 'The terminal profile has an invalid environment.';
      }
    }
  }
  const secretEnv: unknown = profile.secretEnv;
  if (secretEnv !== undefined) {
    if (
      !Array.isArray(secretEnv) ||
      secretEnv.some((name) => typeof name !== 'string' || !ENV_NAME.test(name))
    ) {
      return 'The terminal profile has an invalid secret environment name.';
    }
  }
  const rootsOk = (value: unknown): boolean => {
    if (value === undefined) return true;
    if (typeof value === 'string') return !hasNul(value);
    return Array.isArray(value) && value.every((item) => typeof item === 'string' && !hasNul(item));
  };
  if (!rootsOk(profile.home) || !rootsOk(profile.temp)) return 'The terminal profile is invalid.';
  return undefined;
}

function inheritedValue(
  env: Readonly<Record<string, string | undefined>>,
  name: string,
): string | undefined {
  const direct = env[name];
  if (direct !== undefined) return direct;
  const lower = name.toLowerCase();
  for (const [key, value] of Object.entries(env)) {
    if (key.toLowerCase() === lower) return value;
  }
  return undefined;
}

function buildChildEnv(
  profile: TerminalProfile,
  source: Readonly<Record<string, string | undefined>>,
  secrets: readonly string[],
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of INHERITED_ENV_KEYS) {
    const value = inheritedValue(source, name);
    if (value !== undefined) env[name] = value;
  }
  for (const [name, value] of Object.entries(profile.env ?? {})) env[name] = value;
  const names = profile.secretEnv ?? [];
  for (let index = 0; index < names.length; index += 1) {
    const name = names[index];
    const value = secrets[index];
    if (name !== undefined && value !== undefined) env[name] = value;
  }
  if (env.TERM === undefined) env.TERM = 'xterm-256color';
  return env;
}

interface Waiter {
  text: string;
  settle: (result: TerminalAdapterResult) => void;
}

/**
 * Real PTY terminal adapter. It starts only the local profile's program with
 * its argv, cwd and explicit environment, writes validated actions to the PTY
 * and passes all output through the streaming terminal redactor. `waitFor`
 * matches literal text in the redacted stream only; because the redactor
 * holds a trailing word in its carry buffer, wait text at the end of a line
 * needs trailing whitespace, a newline or a stream flush. Step ids on the
 * redaction report credit output to the most recent writing action; output
 * before the first action is counted without a step id. It never classifies
 * risk or decides policy. `node-pty` loads only when a launch starts, so core
 * imports work when the native addon is unavailable.
 */
export class PtyTerminalAdapter implements TerminalTargetAdapter {
  attached = false;
  cleanedUp = false;
  cleanupCount = 0;
  profile?: TerminalProfile;
  size = { columns: DEFAULT_COLUMNS, rows: DEFAULT_ROWS };
  private readonly envSource: Readonly<Record<string, string | undefined>>;
  private readonly defaultHome: string | readonly string[];
  private readonly defaultTemp: string | readonly string[];
  private readonly platform: TerminalCapabilities['platform'] | undefined;
  private proc: IPty | undefined;
  private redactor: TerminalRedactor;
  private transcript = '';
  private processExited = false;
  private activeStepId: string | undefined;
  private dataDisposable: IDisposable | undefined;
  private exitDisposable: IDisposable | undefined;
  private readonly waiters = new Set<Waiter>();

  constructor(options: PtyTerminalAdapterOptions = {}) {
    const platform = process.platform;
    if (platform === 'win32') this.platform = 'windows';
    else if (platform === 'darwin') this.platform = 'macos';
    else if (platform === 'linux') this.platform = 'linux';
    else this.platform = undefined;
    this.envSource = options.env ?? process.env;
    this.defaultHome = options.home ?? homedir();
    this.defaultTemp = options.temp ?? tmpdir();
    this.redactor = this.createRedactor(undefined, []);
  }

  capabilities(): TerminalCapabilities {
    return {
      platform: this.platform ?? 'unsupported',
      operations: ['command', 'type', 'key', 'resize', 'waitFor'],
    };
  }

  /** Process id of the started PTY child, when one exists. */
  get pid(): number | undefined {
    return this.proc?.pid;
  }

  /** True after the child process has exited or been killed. */
  get hasExited(): boolean {
    return this.processExited;
  }

  /** Redacted terminal output seen so far, bounded to the transcript tail. */
  redactedOutput(): string {
    return this.transcript;
  }

  /** Value-free redaction report for all output of this terminal. */
  redactionReport(): TerminalRedactionReport {
    return this.redactor.report();
  }

  async launchOrAttach(
    profile: TerminalProfile,
    options: { signal?: AbortSignal } = {},
  ): Promise<TerminalAdapterResult> {
    if (options.signal?.aborted) return { ok: false, detail: 'Cancelled before dispatch.' };
    if (this.cleanedUp) return { ok: false, detail: 'The terminal was cleaned up.' };
    if (this.attached) return { ok: false, detail: 'The terminal is already attached.' };
    if (this.platform === undefined) {
      return { ok: false, detail: 'The terminal PTY adapter is not supported on this platform.' };
    }
    const issue = profileIssue(profile);
    if (issue !== undefined) return { ok: false, detail: issue };
    let secrets: string[];
    try {
      secrets = resolveTerminalSecrets(profile.secretEnv ?? [], this.envSource);
    } catch (error) {
      return {
        ok: false,
        detail: error instanceof Error ? error.message : 'The terminal secrets are not available.',
      };
    }
    const childEnv = buildChildEnv(profile, this.envSource, secrets);
    let pty: typeof import('node-pty');
    try {
      pty = await import('node-pty');
    } catch {
      return { ok: false, detail: 'The terminal PTY adapter is not available.' };
    }
    let proc: IPty;
    try {
      proc = pty.spawn(profile.program as string, [...(profile.args ?? [])], {
        name: 'xterm-256color',
        cols: DEFAULT_COLUMNS,
        rows: DEFAULT_ROWS,
        cwd: profile.cwd as string,
        env: childEnv,
      });
    } catch {
      return { ok: false, detail: 'The terminal could not be started.' };
    }
    this.proc = proc;
    this.attached = true;
    this.processExited = false;
    this.profile = profile;
    this.size = { columns: DEFAULT_COLUMNS, rows: DEFAULT_ROWS };
    this.transcript = '';
    this.activeStepId = undefined;
    this.redactor = this.createRedactor(profile, secrets);
    this.dataDisposable = proc.onData((data) => {
      this.handleData(data);
    });
    this.exitDisposable = proc.onExit(() => {
      this.handleExit();
    });
    return { ok: true };
  }

  async interact(
    action: TerminalAction,
    options: { signal?: AbortSignal } = {},
  ): Promise<TerminalAdapterResult> {
    if (options.signal?.aborted) return { ok: false, detail: 'Cancelled before dispatch.' };
    if (this.cleanedUp || !this.attached) {
      return { ok: false, detail: 'The terminal is not attached.' };
    }
    if (this.proc === undefined || this.processExited) {
      return { ok: false, detail: 'The terminal has exited.' };
    }
    const parsed = terminalActionSchema.safeParse(action);
    if (!parsed.success) return { ok: false, detail: 'The terminal action is invalid.' };
    const valid = parsed.data;
    switch (valid.operation) {
      case 'command':
        this.activeStepId = valid.id;
        return this.write(`${valid.command}\r`);
      case 'type':
        this.activeStepId = valid.id;
        return this.write(valid.text);
      case 'key': {
        const sequence = terminalKeySequence(valid.key);
        if (sequence === undefined) {
          return { ok: false, detail: 'The terminal key is not supported.' };
        }
        this.activeStepId = valid.id;
        return this.write(sequence);
      }
      case 'resize':
        this.activeStepId = valid.id;
        try {
          this.proc.resize(valid.columns, valid.rows);
        } catch {
          return { ok: false, detail: 'The terminal resize failed.' };
        }
        this.size = { columns: valid.columns, rows: valid.rows };
        return { ok: true };
      case 'waitFor':
        return this.waitFor(valid.text, valid.timeoutMs, options.signal);
    }
  }

  async cleanup(): Promise<void> {
    this.cleanupCount += 1;
    if (this.cleanedUp) return;
    this.cleanedUp = true;
    this.attached = false;
    this.processExited = true;
    const proc = this.proc;
    this.proc = undefined;
    this.disposeListeners();
    this.settleWaiters({ ok: false, detail: 'The terminal was cleaned up.' });
    const flushed = this.redactor.flush();
    this.appendTranscript(flushed);
    if (proc !== undefined) {
      try {
        proc.kill();
      } catch {
        // The process already exited or the PTY closed.
      }
    }
  }

  private createRedactor(profile: TerminalProfile | undefined, secrets: readonly string[]) {
    const home = profile?.home ?? this.defaultHome;
    const temp = profile?.temp ?? this.defaultTemp;
    return new TerminalRedactor({
      secrets,
      ...(home === undefined ? {} : { home }),
      ...(temp === undefined ? {} : { temp }),
      ...(profile?.cwd === undefined ? {} : { cwd: profile.cwd }),
    });
  }

  private write(data: string): TerminalAdapterResult {
    const proc = this.proc;
    if (proc === undefined || this.processExited) {
      return { ok: false, detail: 'The terminal has exited.' };
    }
    try {
      proc.write(data);
      return { ok: true };
    } catch {
      return { ok: false, detail: 'The terminal action failed.' };
    }
  }

  private handleData(data: string): void {
    if (this.cleanedUp || !this.attached) return;
    const redacted = this.redactor.push(data, this.activeStepId);
    this.appendTranscript(redacted);
    this.checkWaiters();
  }

  private handleExit(): void {
    if (this.cleanedUp) return;
    this.processExited = true;
    this.appendTranscript(this.redactor.flush());
    this.disposeListeners();
    this.checkWaiters();
    this.settleWaiters({ ok: false, detail: 'The terminal has exited.' });
  }

  private appendTranscript(text: string): void {
    if (text.length === 0) return;
    this.transcript += text;
    if (this.transcript.length > MAX_TRANSCRIPT_CHARS) {
      this.transcript = this.transcript.slice(this.transcript.length - MAX_TRANSCRIPT_CHARS);
    }
  }

  private checkWaiters(): void {
    if (this.waiters.size === 0) return;
    for (const waiter of [...this.waiters]) {
      if (this.transcript.includes(waiter.text)) waiter.settle({ ok: true });
    }
  }

  private settleWaiters(result: TerminalAdapterResult): void {
    for (const waiter of [...this.waiters]) waiter.settle(result);
  }

  private waitFor(
    text: string,
    timeoutMs: number,
    signal: AbortSignal | undefined,
  ): Promise<TerminalAdapterResult> {
    if (this.transcript.includes(text)) return Promise.resolve({ ok: true });
    if (this.processExited || this.proc === undefined) {
      return Promise.resolve({ ok: false, detail: 'The terminal has exited.' });
    }
    if (timeoutMs <= 0) {
      return Promise.resolve({
        ok: false,
        detail: 'The wait text is not in the terminal output.',
      });
    }
    if (signal?.aborted)
      return Promise.resolve({ ok: false, detail: 'Cancelled before dispatch.' });
    return new Promise((resolve) => {
      const waiter: Waiter = {
        text,
        settle: (result) => {
          if (!this.waiters.has(waiter)) return;
          this.waiters.delete(waiter);
          clearTimeout(timer);
          signal?.removeEventListener('abort', onAbort);
          resolve(result);
        },
      };
      const timer = setTimeout(() => {
        waiter.settle({ ok: false, detail: 'The wait text is not in the terminal output.' });
      }, timeoutMs);
      const onAbort = (): void => {
        waiter.settle({ ok: false, detail: 'The wait was cancelled.' });
      };
      this.waiters.add(waiter);
      signal?.addEventListener('abort', onAbort, { once: true });
      if (signal?.aborted) onAbort();
    });
  }

  private disposeListeners(): void {
    const data = this.dataDisposable;
    const exit = this.exitDisposable;
    this.dataDisposable = undefined;
    this.exitDisposable = undefined;
    try {
      data?.dispose();
    } catch {
      // Ignore a listener that was already released with the PTY.
    }
    try {
      exit?.dispose();
    } catch {
      // Ignore a listener that was already released with the PTY.
    }
  }
}
