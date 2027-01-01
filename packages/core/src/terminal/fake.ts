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
  type TargetResult,
  type TargetVerificationResult,
} from '../target/index.js';
import {
  TERMINAL_ADAPTER_OPERATIONS,
  type TerminalAdapter,
  type TerminalProfile,
  type TerminalWaitCondition,
} from './adapter.js';

export interface FakeTerminalOptions {
  /**
   * Scripted output keyed by exact command line. When a command runs, its text
   * is appended to the output stream. Unscripted commands produce no output.
   */
  outputs?: Readonly<Record<string, string>>;
}

/**
 * Deterministic in-memory terminal adapter for tests. It starts no process and
 * never touches a PTY. Output comes only from the scripted map, so the same
 * actions always produce the same stream. Redaction is not part of this slice;
 * `waitFor` and `synchronize` match the literal output the fake holds. It
 * implements the `TargetAdapter` terminal family with five supported
 * operations; the other five fail closed with `unsupported`.
 */
export class FakeTerminalAdapter implements TerminalAdapter {
  attached = false;
  cleanedUp = false;
  cleanupCount = 0;
  profile?: TerminalProfile;
  size = { columns: 80, rows: 24 };
  output = '';
  pendingInput = '';
  performed: TerminalAction[] = [];
  synchronized: TerminalWaitCondition[] = [];
  private readonly outputs: ReadonlyMap<string, string>;

  constructor(options: FakeTerminalOptions = {}) {
    this.outputs = new Map(Object.entries(options.outputs ?? {}));
  }

  capabilities(): TargetCapabilities {
    return {
      family: 'terminal',
      platform: 'fake',
      operations: [...TERMINAL_ADAPTER_OPERATIONS],
    };
  }

  async discover(): Promise<TargetDiscoveryResult> {
    return unsupportedTargetOperation('discover');
  }

  async launchOrAttach(
    profile: TerminalProfile,
    options: { signal?: AbortSignal } = {},
  ): Promise<TargetResult> {
    if (options.signal?.aborted) return { ok: false, detail: 'Cancelled before dispatch.' };
    if (this.cleanedUp) return { ok: false, detail: 'The terminal was cleaned up.' };
    if (this.attached) return { ok: false, detail: 'The terminal is already attached.' };
    this.attached = true;
    this.profile = profile;
    return { ok: true };
  }

  async observe(): Promise<TargetObservationResult> {
    return unsupportedTargetOperation('observe');
  }

  async interact(
    action: TerminalAction,
    options: { signal?: AbortSignal } = {},
  ): Promise<TargetResult> {
    if (options.signal?.aborted) return { ok: false, detail: 'Cancelled before dispatch.' };
    if (!this.attached) return { ok: false, detail: 'The terminal is not attached.' };
    const parsed = terminalActionSchema.safeParse(action);
    if (!parsed.success) return { ok: false, detail: 'The terminal action is invalid.' };
    const valid = parsed.data;
    this.performed.push(valid);
    switch (valid.operation) {
      case 'command':
        this.runCommand(valid.command);
        return { ok: true };
      case 'type':
        this.pendingInput += valid.text;
        return { ok: true };
      case 'key':
        this.pressKey(valid.key);
        return { ok: true };
      case 'resize':
        this.size = { columns: valid.columns, rows: valid.rows };
        return { ok: true };
      case 'waitFor':
        return this.matchWait(valid.text);
    }
  }

  async capture(): Promise<TargetCaptureResult> {
    return unsupportedTargetOperation('capture');
  }

  async synchronize(
    condition: TerminalWaitCondition,
    options: { signal?: AbortSignal } = {},
  ): Promise<TargetResult> {
    if (options.signal?.aborted) return { ok: false, detail: 'Cancelled before dispatch.' };
    if (!this.attached) return { ok: false, detail: 'The terminal is not attached.' };
    const parsed = terminalOperationSchema.safeParse(condition);
    if (!parsed.success || parsed.data.operation !== 'waitFor') {
      return { ok: false, detail: 'The terminal wait condition is invalid.' };
    }
    this.synchronized.push(parsed.data);
    return this.matchWait(parsed.data.text);
  }

  async verifyState(): Promise<TargetVerificationResult> {
    return unsupportedTargetOperation('verifyState');
  }

  async reset(): Promise<TargetResult> {
    return unsupportedTargetOperation('reset');
  }

  async cleanup(): Promise<void> {
    this.cleanupCount += 1;
    this.attached = false;
    this.cleanedUp = true;
    this.pendingInput = '';
  }

  private matchWait(text: string): TargetResult {
    return this.output.includes(text)
      ? { ok: true }
      : { ok: false, detail: 'The wait text is not in the terminal output.' };
  }

  private runCommand(command: string): void {
    const scripted = this.outputs.get(command);
    if (scripted !== undefined) this.output += scripted;
  }

  private pressKey(key: string): void {
    if (key === 'Backspace') {
      this.pendingInput = this.pendingInput.slice(0, -1);
      return;
    }
    if (key === 'Space') {
      this.pendingInput += ' ';
      return;
    }
    if (key === 'Enter') {
      const line = this.pendingInput;
      this.pendingInput = '';
      this.runCommand(line);
      return;
    }
    if (key === 'Ctrl+C') {
      this.pendingInput = '';
    }
  }
}
