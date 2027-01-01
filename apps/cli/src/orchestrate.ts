/**
 * `journey orchestrate <file>` - run the terminal steps of an orchestration
 * document through the core runner, the real PTY adapter and the redactor.
 *
 * The document (`journey.orchestration`, ADR 0011) holds no program paths,
 * environment values or secrets: each terminal target names a private local
 * profile, loaded from the `--profile` files. Policy runs before every step.
 * When a human is present (a TTY and no `--ci`), consequential input asks for
 * confirmation; otherwise the run is unattended and the policy refuses it.
 * Playback steps are refused until a playback path exists in the CLI, and
 * Studio has no surface for this command.
 */

import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import {
  PtyTerminalAdapter,
  SafetyError,
  runOrchestration,
  type OrchestrationRunResult,
  type TerminalProfile,
  type TerminalRedactionReport,
} from '@journey/core';
import {
  safeParseOrchestration,
  type OrchestrationDocument,
  type TerminalAction,
} from '@journey/protocol';
import type { Command } from 'commander';
import { CliUsageError, formatConfirmation, type CliRuntime } from './ci.js';

export interface OrchestrateOptions {
  /** Private local terminal profile files; repeatable, one profile per file. */
  profile?: string[] | undefined;
  json?: boolean | undefined;
}

/** Redacted terminal state after cleanup; the report never carries a value. */
export interface OrchestrateTerminalReport {
  targetId: string;
  /** Redacted transcript tail, bounded by the adapter. */
  output: string;
  redaction: TerminalRedactionReport;
}

export type OrchestrateReport = OrchestrationRunResult & {
  terminals: OrchestrateTerminalReport[];
};

const PROFILE_FIELDS = new Set([
  'id',
  'program',
  'args',
  'cwd',
  'env',
  'secretEnv',
  'home',
  'temp',
  'allowUnattendedCommands',
]);

function invalidProfile(source: string, issue: string): never {
  throw new CliUsageError(`Terminal profile ${source} ${issue}.`);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

/**
 * Validate one private local profile object. Errors name only the field: env
 * and secretEnv entries may hold private data, so their values are never
 * echoed. Program, cwd, env names and secret names are still checked by the
 * PTY adapter at launch.
 */
export function parseTerminalProfile(input: unknown, source: string): TerminalProfile {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return invalidProfile(source, 'must be a JSON object');
  }
  const raw = input as Record<string, unknown>;
  for (const key of Object.keys(raw)) {
    if (!PROFILE_FIELDS.has(key)) {
      return invalidProfile(source, `has an unknown field "${printableLine(key.slice(0, 60))}"`);
    }
  }
  const id = raw.id;
  if (typeof id !== 'string' || id.trim().length === 0) {
    return invalidProfile(source, 'needs a non-empty string "id"');
  }
  const profile: TerminalProfile = { id };
  if (raw.program !== undefined) {
    if (typeof raw.program !== 'string') return invalidProfile(source, 'has an invalid "program"');
    profile.program = raw.program;
  }
  if (raw.args !== undefined) {
    if (!isStringArray(raw.args)) return invalidProfile(source, 'has an invalid "args"');
    profile.args = raw.args;
  }
  if (raw.cwd !== undefined) {
    if (typeof raw.cwd !== 'string') return invalidProfile(source, 'has an invalid "cwd"');
    profile.cwd = raw.cwd;
  }
  if (raw.env !== undefined) {
    if (typeof raw.env !== 'object' || raw.env === null || Array.isArray(raw.env)) {
      return invalidProfile(source, 'has an invalid "env"');
    }
    const entries: Array<[string, string]> = [];
    for (const [name, value] of Object.entries(raw.env as Record<string, unknown>)) {
      if (typeof value !== 'string') return invalidProfile(source, 'has an invalid "env"');
      entries.push([name, value]);
    }
    profile.env = Object.fromEntries(entries);
  }
  if (raw.secretEnv !== undefined) {
    if (!isStringArray(raw.secretEnv)) {
      return invalidProfile(source, 'has an invalid "secretEnv"');
    }
    profile.secretEnv = raw.secretEnv;
  }
  if (raw.home !== undefined) {
    if (typeof raw.home === 'string') profile.home = raw.home;
    else if (isStringArray(raw.home)) profile.home = raw.home;
    else return invalidProfile(source, 'has an invalid "home"');
  }
  if (raw.temp !== undefined) {
    if (typeof raw.temp === 'string') profile.temp = raw.temp;
    else if (isStringArray(raw.temp)) profile.temp = raw.temp;
    else return invalidProfile(source, 'has an invalid "temp"');
  }
  if (raw.allowUnattendedCommands !== undefined) {
    if (typeof raw.allowUnattendedCommands !== 'boolean') {
      return invalidProfile(source, 'has an invalid "allowUnattendedCommands"');
    }
    profile.allowUnattendedCommands = raw.allowUnattendedCommands;
  }
  return profile;
}

/**
 * Read one JSON file. The parser message is replaced because it can quote the
 * file contents, which may be private values.
 */
function readJsonFile(path: string, label: string): unknown {
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch {
    throw new CliUsageError(`${label} ${path} could not be read.`);
  }
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new CliUsageError(`${label} ${path} is not valid JSON.`);
  }
}

/** Load private local terminal profiles, keyed by their `id`. */
export function loadTerminalProfiles(files: readonly string[]): Map<string, TerminalProfile> {
  const profiles = new Map<string, TerminalProfile>();
  for (const file of files) {
    const path = resolve(file);
    if (!existsSync(path)) {
      throw new CliUsageError(`Terminal profile file not found: ${path}.`);
    }
    const profile = parseTerminalProfile(readJsonFile(path, 'Terminal profile'), path);
    if (profiles.has(profile.id)) {
      throw new CliUsageError(
        `Duplicate terminal profile id "${printableLine(profile.id.slice(0, 60))}".`,
      );
    }
    profiles.set(profile.id, profile);
  }
  return profiles;
}

/**
 * Parse and validate an orchestration document. Playback steps are refused
 * before any step runs: this command has no playback path yet.
 */
export function loadOrchestrationDocument(file: string): OrchestrationDocument {
  const path = resolve(file);
  if (!existsSync(path)) {
    throw new CliUsageError(`Orchestration document not found: ${path}.`);
  }
  const parsed = safeParseOrchestration(readJsonFile(path, 'Orchestration document'));
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('; ');
    throw new CliUsageError(`Invalid orchestration document ${path}: ${issues}`);
  }
  const playback = parsed.data.steps.find((step) => step.type === 'playback');
  if (playback !== undefined) {
    throw new CliUsageError(
      `Playback steps are not supported by "journey orchestrate" yet (step "${playback.id}").`,
    );
  }
  return parsed.data;
}

/** Escape control characters so child output cannot drive the user's terminal. */
function printableLine(line: string): string {
  let out = '';
  for (const char of line) {
    const code = char.codePointAt(0) ?? 0;
    const visible =
      code === 0x09 || (code >= 0x20 && code !== 0x7f && !(code >= 0x80 && code <= 0x9f));
    out += visible ? char : `\\x${code.toString(16).padStart(2, '0')}`;
  }
  return out;
}

function printableLines(text: string): string[] {
  return text.split(/\r?\n/).map(printableLine);
}

/** Human-readable lines for a run report; the JSON report keeps the raw redacted stream. */
export function formatOrchestrateReport(report: OrchestrateReport): string[] {
  const lines: string[] = [];
  lines.push(`Orchestration ${report.orchestrationId ?? '(unknown)'}: ${report.outcome}`);
  if (report.detail !== undefined) lines.push(`  ${printableLine(report.detail)}`);
  for (const step of report.steps) {
    const policy =
      step.policy === undefined ? '' : `  policy ${step.policy.decision} (${step.policy.risk})`;
    const detail = step.detail === undefined ? '' : `  ${printableLine(step.detail)}`;
    lines.push(`  ${step.status.padEnd(9)}  ${step.id}  ${step.type}${policy}${detail}`);
  }
  for (const terminal of report.terminals) {
    lines.push('', `Terminal ${terminal.targetId} (redacted output):`);
    const outputLines = printableLines(terminal.output);
    while (outputLines.length > 0 && outputLines[outputLines.length - 1] === '') {
      outputLines.pop();
    }
    if (outputLines.length === 0) lines.push('  (no output)');
    for (const line of outputLines) lines.push(line.length === 0 ? '' : `  ${line}`);
    const { redactedStepIds, totalRedactions } = terminal.redaction;
    const steps = redactedStepIds.length === 0 ? '' : ` (steps: ${redactedStepIds.join(', ')})`;
    lines.push(`Redactions: ${totalRedactions}${steps}`);
  }
  return lines;
}

/**
 * One classified error for a run that did not complete. A run refused only by
 * policy denials is a safety failure (exit code 3); a failed step, a declined
 * confirmation, cleanup failure or a stop stays a runtime failure.
 */
function outcomeError(result: OrchestrationRunResult): Error {
  const problem = result.steps.find(
    (step) => step.status === 'failed' || step.status === 'refused',
  );
  const message =
    problem !== undefined && problem.detail !== undefined
      ? `Step "${problem.id}" ${problem.status === 'failed' ? 'failed' : 'was refused'}: ${problem.detail}`
      : (result.detail ?? `The orchestration run ${result.outcome}.`);
  const refusedByPolicy = result.steps.some(
    (step) => step.status === 'refused' && step.policy?.decision === 'deny',
  );
  const anyFailed = result.steps.some((step) => step.status === 'failed');
  return refusedByPolicy && !anyFailed ? new SafetyError(message) : new Error(message);
}

function collectRepeated(value: string, previous: string[] = []): string[] {
  return [...previous, value];
}

/**
 * Ask one yes/no question. The readline interface exists only while the prompt
 * is open: a long-lived interface puts stdin in raw mode and consumes Ctrl+C
 * during the steps. Ctrl+C at the prompt aborts the run through the controller.
 */
function promptConfirmation(
  action: TerminalAction,
  reasons: string[],
  controller: AbortController,
): Promise<boolean> {
  if (controller.signal.aborted) return Promise.resolve(false);
  const readline = createInterface({ input: process.stdin, output: process.stdout });
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (confirmed: boolean): void => {
      if (settled) return;
      settled = true;
      controller.signal.removeEventListener('abort', onAbort);
      readline.off('SIGINT', onInterrupt);
      readline.close();
      resolve(confirmed);
    };
    const onAbort = (): void => finish(false);
    const onInterrupt = (): void => {
      controller.abort();
      finish(false);
    };
    controller.signal.addEventListener('abort', onAbort, { once: true });
    readline.once('SIGINT', onInterrupt);
    readline.question(`${formatConfirmation(action, reasons)} [y/N] `).then(
      (answer) => finish(/^y(es)?$/i.test(answer.trim())),
      () => finish(false),
    );
  });
}

export function registerOrchestrateCommand(program: Command, runtime: CliRuntime): void {
  program
    .command('orchestrate <file>')
    .description('Run the terminal steps of an orchestration document with local profiles')
    .option(
      '--profile <file>',
      'private local terminal profile JSON file (repeatable)',
      collectRepeated,
      [],
    )
    .option('--json', 'print the run report document')
    .action(async (file: string, options: OrchestrateOptions) => {
      const document = loadOrchestrationDocument(file);
      const profiles = loadTerminalProfiles(options.profile ?? []);
      const terminals: Array<{ targetId: string; adapter: PtyTerminalAdapter }> = [];
      // CI never prompts, and neither does a piped stdin: both run unattended.
      const interactive = runtime.interactive;
      const controller = new AbortController();
      const abort = (): void => controller.abort();
      const signals = ['SIGINT', 'SIGTERM'] as const;
      for (const signal of signals) process.once(signal, abort);
      try {
        const result = await runOrchestration(document, {
          // Playback steps were refused above; this path fails closed.
          playback: {
            resolve: () => false,
            play: async () => {
              throw new Error('Playback steps are not supported.');
            },
          },
          resolveProfile: (profileId) => profiles.get(profileId),
          createAdapter: (target, _profile) => {
            const adapter = new PtyTerminalAdapter();
            terminals.push({ targetId: target.id, adapter });
            return adapter;
          },
          ...(interactive
            ? {
                confirm: (action: TerminalAction, reasons: string[]) =>
                  promptConfirmation(action, reasons, controller),
              }
            : {}),
          signal: controller.signal,
        });
        const report: OrchestrateReport = {
          ...result,
          terminals: terminals.map(({ targetId, adapter }) => ({
            targetId,
            output: adapter.redactedOutput(),
            redaction: adapter.redactionReport(),
          })),
        };
        if (options.json === true) {
          // In CI mode the envelope is the only document on stdout.
          if (!runtime.ci) console.log(JSON.stringify(report, null, 2));
        } else {
          for (const line of formatOrchestrateReport(report)) runtime.info(line);
        }
        if (result.outcome === 'completed') {
          runtime.report('orchestrate', { ok: true, result: report });
        } else {
          runtime.report('orchestrate', { ok: false, error: outcomeError(result), result: report });
        }
      } finally {
        for (const signal of signals) process.off(signal, abort);
      }
    });
}
