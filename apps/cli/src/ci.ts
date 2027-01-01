/**
 * CI mode - the machine-readable CLI contract.
 *
 * One global `--ci` flag switches every command to a non-interactive run:
 * stdin is never read, stdout carries exactly one JSON document and the
 * process exits with a classified code. Human progress and errors stay on
 * stderr so a pipeline can parse stdout blindly.
 */

import { createInterface } from 'node:readline/promises';
import {
  PlanValidationError,
  SafetyError,
  redactDiagnosticText,
  type ValidationCode,
} from '@journey/core';

/**
 * Exit codes of the CLI contract. A process killed by a signal keeps the
 * shell's own code (130 for SIGINT), which is outside this table.
 */
export const EXIT_CODES = {
  success: 0,
  /** The run started but the engine, browser, encoder, model or environment failed. */
  runtime: 1,
  /** The input was unusable: usage, project, option or file errors. */
  validation: 2,
  /** The safety policy refused an action (unapproved origin or consequential action). */
  safety: 3,
} as const;

export type ExitCode = (typeof EXIT_CODES)[keyof typeof EXIT_CODES];

export type FailureKind = 'validation' | 'safety' | 'runtime';

export interface CliFailure {
  kind: FailureKind;
  exitCode: Exclude<ExitCode, 0>;
}

/** A CLI-level input error: reported as a validation failure, never a crash. */
export class CliUsageError extends Error {
  override name = 'CliUsageError';
}

/**
 * Validation codes that mean the safety policy refused the plan rather than
 * that the plan is malformed. A plan blocked only by these is a safety
 * refusal, so a pipeline can tell "fix the project" from "approve the action".
 */
const SAFETY_CODES: ReadonlySet<ValidationCode> = new Set([
  'consequential-action',
  'unapproved-origin',
]);

/** Classify any error into the documented failure kinds. */
export function classifyError(error: unknown): CliFailure {
  if (error instanceof SafetyError) {
    return { kind: 'safety', exitCode: EXIT_CODES.safety };
  }
  if (error instanceof PlanValidationError) {
    const errors = error.issues.filter((issue) => issue.severity === 'error');
    const safetyOnly = errors.length > 0 && errors.every((issue) => SAFETY_CODES.has(issue.code));
    return safetyOnly
      ? { kind: 'safety', exitCode: EXIT_CODES.safety }
      : { kind: 'validation', exitCode: EXIT_CODES.validation };
  }
  if (error instanceof CliUsageError) {
    return { kind: 'validation', exitCode: EXIT_CODES.validation };
  }
  // Protocol parse errors are Zod errors: they carry their issues.
  if (typeof error === 'object' && error !== null && 'issues' in error) {
    return { kind: 'validation', exitCode: EXIT_CODES.validation };
  }
  return { kind: 'runtime', exitCode: EXIT_CODES.runtime };
}

export function errorMessage(error: unknown): string {
  return redactDiagnosticText(error instanceof Error ? error.message : String(error));
}

/** A stable error code when the engine attaches one (for example AMBIGUOUS_TARGET). */
export function errorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' && code.length > 0 ? code : undefined;
}

export interface CliResultDocument<T = unknown> {
  schemaVersion: 1;
  command: string;
  ok: true;
  exitCode: 0;
  result: T;
}

export interface CliErrorDocument {
  schemaVersion: 1;
  command: string;
  ok: false;
  exitCode: Exclude<ExitCode, 0>;
  error: { kind: FailureKind; message: string; code?: string };
  /** Partial command output, when the failure still produced something to inspect. */
  result?: unknown;
}

export type CliDocument = CliResultDocument | CliErrorDocument;

export type CliOutcome =
  { ok: true; result: unknown } | { ok: false; error: unknown; result?: unknown };

/** Write one JSON document to stdout, formatted for both humans and jq. */
export function writeDocument(document: CliDocument): void {
  process.stdout.write(`${JSON.stringify(document, null, 2)}\n`);
}

export interface CliRuntime {
  /** True when the global --ci flag is set for this invocation. */
  readonly ci: boolean;
  /** True only when stdin can actually be prompted: not CI, and a TTY. */
  readonly interactive: boolean;
  /** Human-readable output: stdout normally, stderr in CI mode. */
  info(message: string): void;
  /** Progress with an optional fraction; the bar always belongs to stderr. */
  progress(message: string, fraction?: number): void;
  /** Render the command outcome (and set the exit code) at the end of a command. */
  report(command: string, outcome: CliOutcome): void;
}

export function createRuntime(isCi: () => boolean): CliRuntime {
  const info = (message: string): void => {
    if (isCi()) console.error(message);
    else console.log(message);
  };
  return {
    get ci() {
      return isCi();
    },
    get interactive() {
      // Short-circuit: in CI mode stdin is never even inspected.
      return !isCi() && Boolean(process.stdin.isTTY);
    },
    info,
    progress(message, fraction) {
      if (fraction === undefined) {
        info(message);
        return;
      }
      const percent = String(Math.round(fraction * 100)).padStart(3);
      process.stderr.write(`\r${message} ${percent}%`);
      if (fraction >= 1) process.stderr.write('\n');
    },
    report(command, outcome) {
      if (outcome.ok) {
        process.exitCode = EXIT_CODES.success;
        if (isCi()) {
          writeDocument({
            schemaVersion: 1,
            command,
            ok: true,
            exitCode: EXIT_CODES.success,
            result: outcome.result,
          });
        }
        return;
      }
      const { kind, exitCode } = classifyError(outcome.error);
      const code = errorCode(outcome.error);
      process.exitCode = exitCode;
      if (!isCi()) return;
      writeDocument({
        schemaVersion: 1,
        command,
        ok: false,
        exitCode,
        error: {
          kind,
          message: errorMessage(outcome.error),
          ...(code === undefined ? {} : { code }),
        },
        ...(outcome.result === undefined ? {} : { result: outcome.result }),
      });
    },
  };
}

/**
 * Ask a yes/no question, unless stdin must not be read. CI mode never prompts:
 * callers treat the answer as "no" and must carry an explicit opt-in flag.
 */
export async function askConfirmation(runtime: CliRuntime, question: string): Promise<boolean> {
  if (runtime.ci) return false;
  const readline = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await readline.question(`${question} [y/N] `);
    return /^y(es)?$/i.test(answer.trim());
  } finally {
    readline.close();
  }
}

/**
 * Ctrl+C or SIGTERM during a running command aborts it through the engine's
 * normal cancellation path, so owned processes close and the run records
 * `cancelled` instead of being left half-written. The listeners are removed
 * afterwards; a second signal terminates as usual.
 */
export async function withInterruptCancellation<T>(
  work: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  const abort = (): void => controller.abort();
  const signals = ['SIGINT', 'SIGTERM'] as const;
  for (const signal of signals) process.once(signal, abort);
  try {
    return await work(controller.signal);
  } finally {
    for (const signal of signals) process.off(signal, abort);
  }
}

/** How much of the action JSON the confirmation line shows before cutting it. */
const CONFIRMATION_ACTION_LIMIT = 200;

/**
 * One-line confirmation prompt: the policy's reasons, then the exact action as
 * compact JSON. The action is untrusted model or document output, so the JSON
 * is bounded and the kind is read defensively instead of assumed.
 */
export function formatConfirmation(action: unknown, reasons: string[]): string {
  const kind =
    typeof action === 'object' &&
    action !== null &&
    'kind' in action &&
    typeof action.kind === 'string'
      ? action.kind
      : 'action';
  const json = compactJson(action);
  const bounded =
    json.length > CONFIRMATION_ACTION_LIMIT
      ? `${json.slice(0, CONFIRMATION_ACTION_LIMIT)}...`
      : json;
  return `Allow ${kind} (${reasons.join('; ')}): ${bounded}`;
}

function compactJson(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}
