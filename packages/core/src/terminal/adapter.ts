import type { TerminalAction, TerminalOperation } from '@journey/protocol';
import type { TargetAdapter, TargetAdapterOperation } from '../target/index.js';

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

/** One bounded terminal wait condition for the `synchronize` contract operation. */
export type TerminalWaitCondition = Extract<TerminalOperation, { operation: 'waitFor' }>;

/**
 * Contract operations the terminal family supports. The fake and PTY adapters
 * support these five; the other five fail closed with a typed `unsupported`
 * result.
 */
export const TERMINAL_ADAPTER_OPERATIONS = [
  'capabilities',
  'launchOrAttach',
  'interact',
  'synchronize',
  'cleanup',
] as const satisfies readonly TargetAdapterOperation[];

/**
 * Terminal family behind the universal `TargetAdapter` contract. The adapter
 * executes validated actions and reports results. It never classifies risk,
 * decides policy or widens an action; those decisions stay with the policy
 * engine and the runner.
 */
export type TerminalAdapter = TargetAdapter<TerminalAction, TerminalProfile, TerminalWaitCondition>;
