import type { TerminalAction } from '@journey/protocol';
import type {
  TerminalAdapterResult,
  TerminalCapabilities,
  TerminalProfile,
  TerminalTargetAdapter,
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
 * `waitFor` matches the literal output the fake holds.
 */
export class FakeTerminalAdapter implements TerminalTargetAdapter {
  attached = false;
  cleanedUp = false;
  cleanupCount = 0;
  profile?: TerminalProfile;
  size = { columns: 80, rows: 24 };
  output = '';
  pendingInput = '';
  performed: TerminalAction[] = [];
  private readonly outputs: ReadonlyMap<string, string>;

  constructor(options: FakeTerminalOptions = {}) {
    this.outputs = new Map(Object.entries(options.outputs ?? {}));
  }

  capabilities(): TerminalCapabilities {
    return {
      platform: 'fake',
      operations: ['command', 'type', 'key', 'resize', 'waitFor'],
    };
  }

  async launchOrAttach(profile: TerminalProfile): Promise<TerminalAdapterResult> {
    if (this.cleanedUp) return { ok: false, detail: 'The terminal was cleaned up.' };
    if (this.attached) return { ok: false, detail: 'The terminal is already attached.' };
    this.attached = true;
    this.profile = profile;
    return { ok: true };
  }

  async interact(
    action: TerminalAction,
    options: { signal?: AbortSignal } = {},
  ): Promise<TerminalAdapterResult> {
    if (options.signal?.aborted) return { ok: false, detail: 'Cancelled before dispatch.' };
    if (!this.attached) return { ok: false, detail: 'The terminal is not attached.' };
    this.performed.push(action);
    switch (action.operation) {
      case 'command':
        this.runCommand(action.command);
        return { ok: true };
      case 'type':
        this.pendingInput += action.text;
        return { ok: true };
      case 'key':
        this.pressKey(action.key);
        return { ok: true };
      case 'resize':
        this.size = { columns: action.columns, rows: action.rows };
        return { ok: true };
      case 'waitFor':
        return this.output.includes(action.text)
          ? { ok: true }
          : { ok: false, detail: 'The wait text is not in the terminal output.' };
    }
  }

  async cleanup(): Promise<void> {
    this.cleanupCount += 1;
    this.attached = false;
    this.cleanedUp = true;
    this.pendingInput = '';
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
