import { accessSync, chmodSync, constants } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { IDisposable, IPty } from 'node-pty';
import {
  terminalActionSchema,
  terminalOperationSchema,
  type TerminalAction,
} from '@journey/protocol';
import {
  unsupportedTargetOperation,
  type TargetCaptureResult,
  type TargetCapabilities,
  type TargetDiscoveryResult,
  type TargetObservationResult,
  type TargetPlatform,
  type TargetResult,
  type TargetVerificationResult,
} from '../target/index.js';
import {
  TERMINAL_ADAPTER_OPERATIONS,
  type TerminalAdapter,
  type TerminalProfile,
  type TerminalWaitCondition,
} from './adapter.js';
import { parseTerminalProfile } from './profile.js';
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
  /**
   * Receives each redacted output chunk as it arrives, for live progress.
   * Errors thrown by the listener are ignored.
   */
  onOutput?: (text: string) => void;
  /**
   * Host platform override for capability checks and tests. Defaults to
   * `process.platform`; an unsupported platform reports only capabilities and
   * cleanup, and the live operations fail closed as unsupported.
   */
  platform?: NodeJS.Platform;
}

const DEFAULT_COLUMNS = 80;
const DEFAULT_ROWS = 24;
const MAX_TRANSCRIPT_CHARS = 64 * 1024;
const CLEANUP_EXIT_TIMEOUT_MS = 5000;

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

/**
 * Launch-time profile check. The shared parser in core validates env names,
 * secret names, NUL bytes and field types; this wrapper keeps the adapter's
 * launch-field messages and never echoes a value.
 */
function profileIssue(profile: TerminalProfile): string | undefined {
  if (typeof profile.program !== 'string' || profile.program.trim().length === 0) {
    return 'The terminal profile does not define a program.';
  }
  if (typeof profile.cwd !== 'string' || profile.cwd.trim().length === 0) {
    return 'The terminal profile does not define a working directory.';
  }
  const parsed = parseTerminalProfile(profile);
  if (parsed.ok) return undefined;
  switch (parsed.field) {
    case 'args':
      return 'The terminal profile has invalid arguments.';
    case 'env':
      return 'The terminal profile has an invalid environment.';
    case 'secretEnv':
      return 'The terminal profile has an invalid secret environment name.';
    default:
      return 'The terminal profile is invalid.';
  }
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

/**
 * node-pty 1.1.0 publishes its macOS prebuilt `spawn-helper` without the
 * execute bit, so `posix_spawn` fails on a fresh install (node-pty#850). Add
 * the bit before the first spawn when it is missing. Best effort: a failed
 * repair leaves the normal spawn failure in place.
 */
function repairMacSpawnHelper(): void {
  if (process.platform !== 'darwin') return;
  try {
    const entry = createRequire(import.meta.url).resolve('node-pty');
    const root = dirname(dirname(entry));
    const helpers = [
      join(root, 'prebuilds', `darwin-${process.arch}`, 'spawn-helper'),
      join(root, 'build', 'Release', 'spawn-helper'),
    ];
    for (const helper of helpers) {
      try {
        accessSync(helper);
      } catch {
        continue;
      }
      try {
        accessSync(helper, constants.X_OK);
      } catch {
        chmodSync(helper, 0o755);
      }
    }
  } catch {
    // The spawn below reports any remaining problem.
  }
}

interface Waiter {
  text: string;
  settle: (result: TargetResult) => void;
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
 * imports work when the native addon is unavailable. It implements the
 * terminal family behind `TargetAdapter`; the five unsupported contract
 * operations fail closed.
 */
export class PtyTerminalAdapter implements TerminalAdapter {
  attached = false;
  cleanedUp = false;
  cleanupCount = 0;
  profile?: TerminalProfile;
  size = { columns: DEFAULT_COLUMNS, rows: DEFAULT_ROWS };
  private readonly envSource: Readonly<Record<string, string | undefined>>;
  private readonly defaultHome: string | readonly string[];
  private readonly defaultTemp: string | readonly string[];
  private readonly onOutput: ((text: string) => void) | undefined;
  private readonly platform: TargetPlatform | undefined;
  private proc: IPty | undefined;
  private redactor: TerminalRedactor;
  private transcript = '';
  private processExited = false;
  private activeStepId: string | undefined;
  private dataDisposable: IDisposable | undefined;
  private exitDisposable: IDisposable | undefined;
  private readonly waiters = new Set<Waiter>();
  private cleanupPromise: Promise<void> | undefined;

  constructor(options: PtyTerminalAdapterOptions = {}) {
    const platform = options.platform ?? process.platform;
    if (platform === 'win32') this.platform = 'windows';
    else if (platform === 'darwin') this.platform = 'macos';
    else if (platform === 'linux') this.platform = 'linux';
    else this.platform = undefined;
    this.envSource = options.env ?? process.env;
    this.defaultHome = options.home ?? homedir();
    this.defaultTemp = options.temp ?? tmpdir();
    this.onOutput = options.onOutput;
    this.redactor = this.createRedactor(undefined, []);
  }

  capabilities(): TargetCapabilities {
    return {
      family: 'terminal',
      platform: this.platform ?? 'unsupported',
      operations:
        this.platform === undefined
          ? (['capabilities', 'cleanup'] as const)
          : [...TERMINAL_ADAPTER_OPERATIONS],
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

  async discover(): Promise<TargetDiscoveryResult> {
    return unsupportedTargetOperation('discover');
  }

  async launchOrAttach(
    profile: TerminalProfile,
    options: { signal?: AbortSignal } = {},
  ): Promise<TargetResult> {
    if (this.platform === undefined) return unsupportedTargetOperation('launchOrAttach');
    if (options.signal?.aborted) return { ok: false, detail: 'Cancelled before dispatch.' };
    if (this.cleanedUp) return { ok: false, detail: 'The terminal was cleaned up.' };
    if (this.attached) return { ok: false, detail: 'The terminal is already attached.' };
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
      repairMacSpawnHelper();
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

  async observe(): Promise<TargetObservationResult> {
    return unsupportedTargetOperation('observe');
  }

  async interact(
    action: TerminalAction,
    options: { signal?: AbortSignal } = {},
  ): Promise<TargetResult> {
    if (this.platform === undefined) return unsupportedTargetOperation('interact');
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

  async capture(): Promise<TargetCaptureResult> {
    return unsupportedTargetOperation('capture');
  }

  async synchronize(
    condition: TerminalWaitCondition,
    options: { signal?: AbortSignal } = {},
  ): Promise<TargetResult> {
    if (this.platform === undefined) return unsupportedTargetOperation('synchronize');
    if (options.signal?.aborted) return { ok: false, detail: 'Cancelled before dispatch.' };
    if (this.cleanedUp || !this.attached) {
      return { ok: false, detail: 'The terminal is not attached.' };
    }
    if (this.proc === undefined || this.processExited) {
      return { ok: false, detail: 'The terminal has exited.' };
    }
    const parsed = terminalOperationSchema.safeParse(condition);
    if (!parsed.success || parsed.data.operation !== 'waitFor') {
      return { ok: false, detail: 'The terminal wait condition is invalid.' };
    }
    return this.waitFor(parsed.data.text, parsed.data.timeoutMs, options.signal);
  }

  async verifyState(): Promise<TargetVerificationResult> {
    return unsupportedTargetOperation('verifyState');
  }

  async reset(): Promise<TargetResult> {
    return unsupportedTargetOperation('reset');
  }

  async cleanup(): Promise<void> {
    this.cleanupCount += 1;
    this.cleanupPromise ??= this.performCleanup();
    await this.cleanupPromise;
  }

  private async performCleanup(): Promise<void> {
    this.cleanedUp = true;
    this.attached = false;
    const alreadyExited = this.processExited;
    this.processExited = true;
    const proc = this.proc;
    this.proc = undefined;
    this.disposeListeners();
    this.settleWaiters({ ok: false, detail: 'The terminal was cleaned up.' });
    const flushed = this.redactor.flush();
    this.appendTranscript(flushed);
    this.emitOutput(flushed);
    if (proc === undefined) return;
    if (alreadyExited) {
      try {
        proc.kill();
      } catch {
        // The process already exited or the PTY closed.
      }
      return;
    }
    // On Windows, ConPTY kills its child process list asynchronously. Wait for
    // the PTY exit event, bounded by a timeout, so callers normally remove the
    // working directory only after the child stops.
    await new Promise<void>((resolve) => {
      let settled = false;
      let exitListener: IDisposable | undefined;
      const finish = (): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try {
          exitListener?.dispose();
        } catch {
          // Ignore a listener that was already released with the PTY.
        }
        resolve();
      };
      const timer = setTimeout(finish, CLEANUP_EXIT_TIMEOUT_MS);
      let waitForExit = true;
      try {
        exitListener = proc.onExit(finish);
      } catch {
        waitForExit = false;
      }
      try {
        proc.kill();
      } catch {
        finish();
        return;
      }
      if (!waitForExit) finish();
    });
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

  private write(data: string): TargetResult {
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
    this.emitOutput(redacted);
    this.checkWaiters();
  }

  private handleExit(): void {
    if (this.cleanedUp) return;
    this.processExited = true;
    const flushed = this.redactor.flush();
    this.appendTranscript(flushed);
    this.emitOutput(flushed);
    this.disposeListeners();
    this.checkWaiters();
    this.settleWaiters({ ok: false, detail: 'The terminal has exited.' });
  }

  /** Forward a redacted chunk to the live listener; a listener never stops the terminal. */
  private emitOutput(text: string): void {
    if (text.length === 0 || this.onOutput === undefined) return;
    try {
      this.onOutput(text);
    } catch {
      // Ignore a listener failure: live output is best effort.
    }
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

  private settleWaiters(result: TargetResult): void {
    for (const waiter of [...this.waiters]) waiter.settle(result);
  }

  private waitFor(
    text: string,
    timeoutMs: number,
    signal: AbortSignal | undefined,
  ): Promise<TargetResult> {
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
