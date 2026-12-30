import { CORE_VERSION, redactDiagnosticText } from '@journey/core';
import { Command, CommanderError } from 'commander';
import { classifyError, errorMessage, EXIT_CODES, writeDocument } from './ci.js';
import { registerCommands } from './commands.js';

export interface ProgramOptions {
  /** Throw CommanderError instead of terminating the process (used by runCli). */
  exitOverride?: boolean;
}

export function createProgram(options: ProgramOptions = {}): Command {
  const program = new Command();
  // Subcommands capture the exit callback when they are created, so this must
  // happen before registerCommands.
  if (options.exitOverride) program.exitOverride();

  program
    .name('journey')
    .description('Turn a website or local web application into a cinematic product demonstration.')
    .version(CORE_VERSION)
    .option('--ci', 'CI mode: never prompt, emit one JSON document on stdout, classify exit codes')
    // A global option is accepted after any subcommand; show it in their help too.
    .configureHelp({ showGlobalOptions: true });

  registerCommands(program);

  return program;
}

/**
 * Run one CLI invocation: parse, then turn failures into the documented exit
 * code and, in CI mode, one JSON error document on stdout. Human messages
 * always go to stderr so a pipeline can parse stdout blindly.
 */
export async function runCli(argv: string[]): Promise<void> {
  // Throw instead of terminating: the classification below owns the exit code.
  const program = createProgram({ exitOverride: true });
  const ciRequested = (): boolean => program.opts().ci === true || argv.includes('--ci');

  try {
    await program.parseAsync(argv);
  } catch (error) {
    if (error instanceof CommanderError) {
      // Help and version already printed their text and are a success.
      if (error.exitCode === 0) return;
      process.exitCode = EXIT_CODES.validation;
      if (ciRequested()) {
        writeDocument({
          schemaVersion: 1,
          command: commandFromArgv(argv),
          ok: false,
          exitCode: EXIT_CODES.validation,
          error: { kind: 'validation', message: redactDiagnosticText(error.message) },
        });
      }
      return;
    }
    const { kind, exitCode } = classifyError(error);
    const message = errorMessage(error);
    process.exitCode = exitCode;
    console.error(message);
    if (ciRequested()) {
      writeDocument({
        schemaVersion: 1,
        command: commandFromArgv(argv),
        ok: false,
        exitCode,
        error: { kind, message },
      });
    }
  }
}

/**
 * Best-effort command identity for documents written when parsing itself
 * failed, so the envelope still says which command was attempted.
 */
function commandFromArgv(argv: string[]): string {
  const words = argv.slice(2).filter((arg) => !arg.startsWith('-'));
  const first = words[0];
  if (first === undefined) return 'journey';
  if (first === 'session' && words[1] !== undefined) return `session ${words[1]}`;
  return first;
}
