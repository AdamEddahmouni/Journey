import type { TerminalAction, TerminalOperation } from '@journey/protocol';

/**
 * Private local terminal profile. `profileId` in a shareable orchestration
 * document resolves to this record on the local machine; program paths,
 * arguments, working directory, environment values and secret names never
 * enter the document. The fake adapter needs only `id`; the real PTY adapter
 * requires `program` and `cwd`.
 */
export interface TerminalProfile {
  /** Local profile identifier; must match the target binding's `profileId`. */
  id: string;
  /**
   * Local executable the PTY adapter starts. Required by the PTY adapter and
   * ignored by the fake adapter. Never read from a document, model or action.
   */
  program?: string;
  /** Local arguments passed to `program` as an argv array. */
  args?: readonly string[];
  /** Local working directory for the PTY process. Required by the PTY adapter. */
  cwd?: string;
  /** Local environment values added to the child process environment. */
  env?: Readonly<Record<string, string>>;
  /**
   * Local environment variable names. The PTY adapter reads each value from
   * the local environment, passes it to the child and masks it in output.
   * A missing variable fails the launch and names only the variable.
   */
  secretEnv?: readonly string[];
  /** Local home root(s) for path redaction; defaults to the OS home directory. */
  home?: string | readonly string[];
  /** Local temp root(s) for path redaction; defaults to the OS temp directory. */
  temp?: string | readonly string[];
  /**
   * Explicit profile opt-in for unattended exact allowlist matches. Absent or
   * false means every command still needs a human.
   */
  allowUnattendedCommands?: boolean;
}

/** Result of starting a terminal or performing one terminal action. */
export interface TerminalAdapterResult {
  ok: boolean;
  detail?: string;
}

/** What a terminal adapter can do. Read-only; calling it has no side effects. */
export interface TerminalCapabilities {
  /** Platform the adapter drives, `fake` for the in-memory test adapter, or `unsupported`. */
  platform: 'windows' | 'macos' | 'linux' | 'fake' | 'unsupported';
  /** Closed terminal operations this adapter executes. */
  operations: readonly TerminalOperation['operation'][];
}

/**
 * One live terminal target: a session bound to a private local profile. The
 * adapter executes validated actions and reports results. It never classifies
 * risk, decides policy or widens an action; those decisions stay with the
 * policy engine and the runner.
 */
export interface TerminalTargetAdapter {
  capabilities(): TerminalCapabilities;
  /**
   * Start or attach the terminal for a resolved profile. The PTY adapter
   * currently starts a new terminal only; attaching to an existing terminal is
   * deferred until a consumer needs it.
   */
  launchOrAttach(
    profile: TerminalProfile,
    options?: { signal?: AbortSignal },
  ): Promise<TerminalAdapterResult>;
  /** Execute one validated terminal action. */
  interact(
    action: TerminalAction,
    options?: { signal?: AbortSignal },
  ): Promise<TerminalAdapterResult>;
  /** Release the terminal and owned processes. Always called, even after failure. */
  cleanup(): Promise<void>;
}
