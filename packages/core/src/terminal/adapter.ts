import type { TerminalAction, TerminalOperation } from '@journey/protocol';

/**
 * Private local terminal profile. `profileId` in a shareable orchestration
 * document resolves to this record on the local machine; program paths,
 * arguments, working directory, environment values and secret names never
 * enter the document. Slice 1 carries only what policy and the fake adapter
 * need; the real PTY adapter extends it with the local profile fields.
 */
export interface TerminalProfile {
  /** Local profile identifier; must match the target binding's `profileId`. */
  id: string;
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
  /** Platform the adapter drives, or `fake` for the in-memory test adapter. */
  platform: 'windows' | 'macos' | 'linux' | 'fake';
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
  /** Start or attach the terminal for a resolved profile. */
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
