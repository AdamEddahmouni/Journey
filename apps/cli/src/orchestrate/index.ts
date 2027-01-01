/**
 * `journey orchestrate <file>` - run an orchestration document through the
 * core runner. Terminal steps use the real PTY adapter and the redactor with
 * private local profile files; playback steps use local project mappings
 * (`--project`) and the normal browser or desktop playback path, never an
 * adapter. Policy runs before every terminal step; when a human is present (a
 * TTY and no `--ci`), consequential input asks for confirmation; otherwise
 * the run is unattended and the policy refuses it. Studio has no surface for
 * this command.
 */
import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { PtyTerminalAdapter, runOrchestration } from '@journey/core';
import type { OrchestrationStep, TerminalAction } from '@journey/protocol';
import type { Command } from 'commander';
import { CliUsageError, type CliRuntime } from '../ci.js';
import { formatConfirmation } from '../cli-helpers.js';
import { LiveOutput } from './live.js';
import { loadOrchestrationDocument, loadTerminalProfiles } from './loader.js';
import { createLocalPlayback, parseProjectMappings } from './playback.js';
import { formatOrchestrateReport, outcomeError, type OrchestrateReport } from './report.js';

export type {
  OrchestratePlaybackReport,
  OrchestrateReport,
  OrchestrateTerminalReport,
} from './report.js';

export interface OrchestrateOptions {
  /** Private local terminal profile files; repeatable, one profile per file. */
  profile?: string[] | undefined;
  /** Local playback mappings `id=path`; repeatable, one mapping per project id. */
  project?: string[] | undefined;
  /** Write the JSON run report to this file. */
  out?: string | undefined;
  json?: boolean | undefined;
  headless?: boolean | undefined;
  allowConsequentialActions?: boolean | undefined;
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
    .description('Run an orchestration document with local profiles and stored projects')
    .option(
      '--profile <file>',
      'private local terminal profile JSON file (repeatable)',
      collectRepeated,
      [],
    )
    .option(
      '--project <id>=<path>',
      'local browser project file or desktop run directory for a playback id (repeatable)',
      collectRepeated,
      [],
    )
    .option('--headless', 'play browser projects without a visible browser window')
    .option(
      '--allow-consequential-actions',
      'allow consequential actions in browser playback projects',
    )
    .option('--out <file>', 'write the JSON run report to a file')
    .option('--json', 'print the run report document')
    .action(async (file: string, options: OrchestrateOptions) => {
      const document = loadOrchestrationDocument(file);
      const mappings = parseProjectMappings(options.project ?? []);
      const profiles = loadTerminalProfiles(options.profile ?? []);
      const terminals: Array<{ targetId: string; adapter: PtyTerminalAdapter }> = [];
      // CI never prompts, and neither does a piped stdin: both run unattended.
      const interactive = runtime.interactive;
      const controller = new AbortController();
      const abort = (): void => controller.abort();
      const signals = ['SIGINT', 'SIGTERM'] as const;
      // Live lines belong on stdout for humans and on stderr when stdout is
      // reserved for the JSON report. CI mode already routes runtime.info to stderr.
      const emitLive = (line: string): void => {
        if (options.json === true && !runtime.ci) process.stderr.write(`${line}\n`);
        else runtime.info(line);
      };
      const live = new LiveOutput(emitLive);
      for (const signal of signals) process.once(signal, abort);
      try {
        const { playback, playbacks } = createLocalPlayback(document, mappings, {
          headed: interactive && options.headless !== true,
          allowConsequentialActions: options.allowConsequentialActions === true,
          onMessage: (message) => live.note(message),
          onProgress: (fraction) => runtime.progress('Rendering stored frames', fraction),
        });
        // Prepare the report sink before step 1: an unusable --out path must
        // fail as input validation without running the document. The file is
        // written at the end, when the report exists.
        let savedReport: string | undefined;
        if (options.out !== undefined) {
          savedReport = resolve(options.out);
          try {
            mkdirSync(dirname(savedReport), { recursive: true });
          } catch {
            throw new CliUsageError(`Could not prepare the report file: ${savedReport}.`);
          }
          if (existsSync(savedReport) && statSync(savedReport).isDirectory()) {
            throw new CliUsageError(`The report path is a directory: ${savedReport}.`);
          }
        }
        const result = await runOrchestration(document, {
          playback,
          resolveProfile: (profileId) => profiles.get(profileId),
          createAdapter: (target) => {
            const adapter = new PtyTerminalAdapter({
              onOutput: (text) => live.write(target.id, text),
            });
            terminals.push({ targetId: target.id, adapter });
            return adapter;
          },
          onStepStart: (step: OrchestrationStep) => live.startStep(step),
          ...(interactive
            ? {
                confirm: (action: TerminalAction, reasons: string[]) =>
                  promptConfirmation(action, reasons, controller),
              }
            : {}),
          signal: controller.signal,
        });
        live.flush();
        const report: OrchestrateReport = {
          ...result,
          terminals: terminals.map(({ targetId, adapter }) => ({
            targetId,
            output: adapter.redactedOutput(),
            redaction: adapter.redactionReport(),
          })),
          playbacks: [...playbacks],
        };
        if (savedReport !== undefined) {
          try {
            writeFileSync(savedReport, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
          } catch {
            throw new Error(`Could not write the report file: ${savedReport}.`);
          }
        }
        if (options.json === true) {
          // In CI mode the envelope is the only document on stdout.
          if (!runtime.ci) console.log(JSON.stringify(report, null, 2));
        } else {
          for (const line of formatOrchestrateReport(report)) runtime.info(line);
        }
        if (savedReport !== undefined) emitLive(`Report saved: ${savedReport}`);
        if (result.outcome === 'completed') {
          runtime.report('orchestrate', { ok: true, result: report });
        } else {
          runtime.report('orchestrate', { ok: false, error: outcomeError(result), result: report });
        }
      } finally {
        live.flush();
        for (const signal of signals) process.off(signal, abort);
      }
    });
}
