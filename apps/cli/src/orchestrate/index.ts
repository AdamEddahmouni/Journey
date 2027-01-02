/**
 * `journey orchestrate <file>` - run an orchestration document through the
 * core runner. Terminal steps use the real PTY adapter and the redactor with
 * private local profile files; browser live steps use the browser adapter and
 * can attach to a running browser through a local `--attach` mapping; playback
 * steps use local project mappings (`--project`) and the normal browser or
 * desktop playback path, never an adapter. Policy runs before every live step;
 * when a human is present (a TTY and no `--ci`), consequential actions ask for
 * confirmation; otherwise the run is unattended and the policy refuses them.
 * `--dry-run` validates the document, inputs and policy without running a
 * step. Studio has a read-only review surface and never runs this command.
 */
import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import {
  BrowserTargetAdapter,
  PtyTerminalAdapter,
  browserAttachEndpoint,
  createSafetyPolicy,
  runOrchestration,
} from '@journey/core';
import type {
  JourneyStep,
  OrchestrationDocument,
  OrchestrationStep,
  TerminalAction,
} from '@journey/protocol';
import type { Command } from 'commander';
import { CliUsageError, type CliRuntime } from '../ci.js';
import { formatConfirmation, printableLine } from '../cli-helpers.js';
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
  /** Local browser attach mappings `targetId=cdpEndpoint`; repeatable. */
  attach?: string[] | undefined;
  /** Write the JSON run report to this file. */
  out?: string | undefined;
  json?: boolean | undefined;
  headless?: boolean | undefined;
  allowConsequentialActions?: boolean | undefined;
  dryRun?: boolean | undefined;
}

function collectRepeated(value: string, previous: string[] = []): string[] {
  return [...previous, value];
}

/**
 * Parse local `--attach <targetId>=<cdpEndpoint>` mappings. The endpoint never
 * enters the document or the report; it is validated here before step 1 and
 * only kept in memory for the run.
 */
function parseBrowserAttachments(
  values: readonly string[],
  document: OrchestrationDocument,
): Map<string, string> {
  const attachments = new Map<string, string>();
  for (const value of values) {
    const separator = value.indexOf('=');
    if (separator <= 0 || separator === value.length - 1) {
      throw new CliUsageError('Browser attachments use <targetId>=<cdpEndpoint>.');
    }
    const id = value.slice(0, separator);
    const target = document.targets.find((candidate) => candidate.id === id);
    if (target === undefined || target.family !== 'browser') {
      throw new CliUsageError(
        `Attach target "${printableLine(id.slice(0, 60))}" is not a browser target in this document.`,
      );
    }
    if (attachments.has(id)) {
      throw new CliUsageError(
        `Duplicate browser attachment for target "${printableLine(id.slice(0, 60))}".`,
      );
    }
    const endpoint = browserAttachEndpoint({ cdpEndpoint: value.slice(separator + 1) });
    if (endpoint === undefined) {
      throw new CliUsageError(
        `Invalid browser attach endpoint for target "${printableLine(id.slice(0, 60))}".`,
      );
    }
    attachments.set(id, endpoint);
  }
  return attachments;
}

/**
 * Ask one yes/no question. The readline interface exists only while the prompt
 * is open: a long-lived interface puts stdin in raw mode and consumes Ctrl+C
 * during the steps. Ctrl+C at the prompt aborts the run through the controller.
 */
function promptConfirmation(
  action: TerminalAction | JourneyStep,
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
    .description(
      'Run terminal, browser and playback steps from an orchestration document with local inputs',
    )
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
    .option(
      '--attach <targetId>=<cdpEndpoint>',
      'attach a browser target to a running Chrome DevTools Protocol endpoint (repeatable)',
      collectRepeated,
      [],
    )
    .option(
      '--headless',
      'hide browser windows for playback and live browser steps (always headless under --ci or piped stdin)',
    )
    .option(
      '--allow-consequential-actions',
      'allow consequential actions in browser playback projects',
    )
    .option('--out <file>', 'write the JSON run report to a file')
    .option('--json', 'print the run report document')
    .option('--dry-run', 'validate inputs and policy decisions without running any step')
    .action(async (file: string, options: OrchestrateOptions) => {
      const document = loadOrchestrationDocument(file);
      const mappings = parseProjectMappings(options.project ?? []);
      const attachments = parseBrowserAttachments(options.attach ?? [], document);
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
        const dryRun = options.dryRun === true;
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
          // The runner's policy engine classifies every browser step and asks
          // for confirmation before dispatch; the Actor runs with that decision
          // and keeps origin containment and the sensitive-field rule.
          createBrowserAdapter: (target) =>
            new BrowserTargetAdapter({
              policy: createSafetyPolicy(target.url, { allowConsequentialActions: true }),
              actor: { postInteractionHoldMs: 0 },
            }),
          browserBinding: (target) => {
            const endpoint = attachments.get(target.id);
            if (endpoint !== undefined) {
              return { url: target.url, attach: { cdpEndpoint: endpoint } };
            }
            return {
              url: target.url,
              ...(interactive && options.headless !== true ? { headed: true } : {}),
            };
          },
          ...(dryRun ? {} : { onStepStart: (step: OrchestrationStep) => live.startStep(step) }),
          ...(interactive
            ? {
                confirm: (action: TerminalAction | JourneyStep, reasons: string[]) =>
                  promptConfirmation(action, reasons, controller),
              }
            : {}),
          signal: controller.signal,
          dryRun,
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
