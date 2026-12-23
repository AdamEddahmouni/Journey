import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import {
  agentPlatform,
  aiEndpointIssue,
  aiProviderFromEnv,
  checkChromium,
  createDesktopSurface,
  createModelPlanner,
  createOpenAiCompatibleProvider,
  DEFAULT_EXPLORER_OPTIONS,
  describeAiEndpoint,
  discover,
  experimentalCompose,
  exportRun,
  FakeDesktop,
  MINIMUM_NODE_VERSION,
  plan,
  presentProject,
  previewProject,
  recordProject,
  runAgentSession,
  saveAuthorizedSession,
  supportsNodeVersion,
  validateProject,
  type AgentPlanner,
  type AiProviderConfig,
  type DesktopSurface,
  type ExportQuality,
  type PlannerMode,
  type Pace,
  type PlanResult,
  type PersistentHelperRunner,
  type ThemeName,
  type VideoFormat,
} from '@journey/core';
import {
  DEFAULT_PRESENTATION,
  describeTarget,
  parseProject,
  projectSchema,
  stepSchema,
  type AgentAction,
  type JourneyProject,
  type JourneyStep,
} from '@journey/protocol';
import type { Command } from 'commander';
import { runMcpServer } from './mcp.js';

/**
 * The CLI contract from the MVP specification (section 7.4). Commands are
 * thin shells over the shared core engine.
 */
export function registerCommands(program: Command): void {
  program
    .command('init')
    .description('Initialize a demonstration project')
    .option('-o, --out <file>', 'output file', 'demo.journey.json')
    .option('--url <url>', 'target application URL', 'http://localhost:3000')
    .option('--name <name>', 'project name', 'Product demonstration')
    .action((options: { out: string; url: string; name: string }) => {
      const project = projectSchema.parse({
        schemaVersion: 1,
        name: options.name,
        target: { url: options.url },
        presentation: DEFAULT_PRESENTATION,
        steps: [
          { id: 'step-001', action: 'navigate', url: options.url },
          { id: 'step-002', action: 'wait', durationMs: 1_000 },
        ],
      });
      writeFileSync(resolve(options.out), `${JSON.stringify(project, null, 2)}\n`);
      console.log(`Created ${options.out}`);
    });

  program
    .command('discover <url>')
    .description('Inspect an application')
    .option('--json', 'print the raw discovery result')
    .option('--probe-states', 'activate up to four safe view controls per page to observe them')
    .option(
      '--max-pages <count>',
      'maximum pages to discover',
      String(DEFAULT_EXPLORER_OPTIONS.maxPages),
    )
    .option(
      '--max-depth <depth>',
      'maximum link depth to discover',
      String(DEFAULT_EXPLORER_OPTIONS.maxDepth),
    )
    .option(
      '--discovery-timeout <seconds>',
      'discovery budget in seconds',
      String(DEFAULT_EXPLORER_OPTIONS.timeoutMs / 1_000),
    )
    .option(
      '--storage-state <file>',
      'authorized browser session state for a logged-in application',
    )
    .action(
      async (
        url: string,
        options: {
          json?: boolean;
          probeStates?: boolean;
          storageState?: string;
          maxPages: string;
          maxDepth: string;
          discoveryTimeout: string;
        },
      ) => {
        // --json promises machine-readable output: the progress line would
        // corrupt it, so it is only printed for the human-readable form.
        if (!options.json) progress(`Discovering ${url}`);
        const result = await discover(url, {
          ...DEFAULT_EXPLORER_OPTIONS,
          maxPages: parseInteger(options.maxPages, 'max-pages', 1),
          maxDepth: parseInteger(options.maxDepth, 'max-depth', 0),
          timeoutMs: parseInteger(options.discoveryTimeout, 'discovery-timeout', 1) * 1_000,
          ...(options.probeStates ? { maxProbesPerPage: 4 } : {}),
          storageState: options.storageState,
        });
        if (options.json) {
          console.log(JSON.stringify(result, null, 2));
          return;
        }
        console.log(`\nDiscovered ${result.pages.length} page(s):`);
        for (const page of result.pages) {
          console.log(`\n  ${page.url}`);
          console.log(`    title:    ${page.title}`);
          if (page.headings.length > 0) {
            console.log(`    headings: ${page.headings.slice(0, 5).join(' | ')}`);
          }
          const sensitive = page.elements.filter((element) => element.sensitive).length;
          console.log(`    elements: ${page.elements.length} (${sensitive} sensitive)`);
          if (page.views?.length) {
            console.log(
              `    views:    ${page.views.length} (${page.views.filter((view) => view.active).length} active)`,
            );
          }
          if (page.transitions?.length) {
            const observed = page.transitions.filter((entry) => entry.observed).length;
            console.log(`    transitions: ${page.transitions.length} (${observed} observed)`);
          }
          if (page.featureGroups?.length) {
            console.log(`    feature groups: ${page.featureGroups.length}`);
          }
        }
        const diagnostics = result.diagnostics;
        if (diagnostics) {
          console.log(
            `\nDiscovery: ${diagnostics.pagesVisited} page(s), ${diagnostics.pagesSkipped} skipped, ${(diagnostics.elapsedMs / 1_000).toFixed(1)}s, stopped: ${diagnostics.stopReason}`,
          );
          if (diagnostics.probes) {
            const probes = diagnostics.probes;
            console.log(
              `  probes: ${probes.attempted} attempted, ${probes.observed} observed, ${probes.restored} restored${probes.failedRestore > 0 ? `, ${probes.failedRestore} NOT restored` : ''}`,
            );
          }
          if (
            diagnostics.inaccessible.viewsWithoutControl > 0 ||
            diagnostics.inaccessible.hiddenElementsWithoutPrerequisite > 0
          ) {
            console.log(
              `  inaccessible: ${diagnostics.inaccessible.viewsWithoutControl} view(s) without a control, ${diagnostics.inaccessible.hiddenElementsWithoutPrerequisite} hidden control(s) without a prerequisite`,
            );
          }
          for (const message of diagnostics.unsupportedInteractions.slice(0, 8)) {
            console.log(`  unsupported: ${message}`);
          }
        }
      },
    );

  addSessionOption(
    addPlanOptions(
      program
        .command('plan <url>')
        .description('Generate a demonstration sequence')
        .option('-o, --out <file>', 'output project file', 'demo.journey.json')
        .option('--name <name>', 'project name', 'Product demonstration')
        .option('--json', 'print the plan, notes and narrative diagnostics as JSON'),
    ),
  ).action(
    async (url: string, options: PlanOptions & { out: string; name: string; json?: boolean }) => {
      const result = await planFromOptions(url, options);
      const project = buildProject(url, options.name, result.steps);
      writeFileSync(resolve(options.out), `${JSON.stringify(project, null, 2)}\n`);
      if (options.json) {
        // One JSON document on stdout; the file note goes to stderr so a pipe
        // stays machine-readable.
        console.log(
          JSON.stringify(
            {
              planner: result.planner,
              steps: result.steps,
              notes: result.notes,
              narrative: result.narrative ?? null,
            },
            null,
            2,
          ),
        );
        console.error(`Wrote ${options.out}`);
        return;
      }
      printPlan(result.steps, result.notes);
      console.log(`\nWrote ${options.out}`);
    },
  );

  program
    .command('validate <file>')
    .description('Validate a project')
    .action((file: string) => {
      const project = readProject(file);
      const issues = validateProject(project);
      const errors = issues.filter((issue) => issue.severity === 'error');
      for (const issue of issues) {
        const location = issue.stepId ? `[${issue.stepId}] ` : '';
        console.log(`${issue.severity === 'error' ? 'FAIL' : 'WARN'}  ${location}${issue.message}`);
      }
      if (errors.length > 0) {
        console.error(`\nInvalid project: ${errors.length} error(s).`);
        process.exitCode = 1;
        return;
      }
      console.log(
        `\nValid project: ${project.name} (${project.steps.length} steps, target ${project.target.url})`,
      );
    });

  program
    .command('preview <file>')
    .description('Execute a visible preview')
    .option('--headless', 'run without a visible browser')
    .option('--allow-consequential-actions', 'permit clicks the safety policy blocks by default')
    .option(
      '--storage-state <file>',
      'authorized browser session state for a logged-in application',
    )
    .action(
      async (
        file: string,
        options: {
          headless?: boolean;
          allowConsequentialActions?: boolean;
          storageState?: string;
        },
      ) => {
        const project = readProject(file);
        progress(`Previewing ${project.name}`);
        await withInterruptCancellation((signal) =>
          previewProject(project, {
            headed: !options.headless,
            allowConsequentialActions: Boolean(options.allowConsequentialActions),
            storageState: options.storageState,
            signal,
            onProgress: (message) => console.log(`  ${message}`),
          }),
        );
        console.log('Preview complete.');
      },
    );

  addSessionOption(
    addRecordingOptions(
      program
        .command('record <file>')
        .description('Execute and capture the demonstration')
        .option('-o, --out <dir>', 'runs directory', 'artifacts/runs')
        .option('--no-export', 'capture only; do not compose a video'),
    ),
  ).action(async (file: string, options: RecordOptions & { out: string; export?: boolean }) => {
    const project = readProject(file);
    await recordFromOptions(project, options, options.export === false);
  });

  program
    .command('export <run>')
    .description('Render an existing recording into MP4, WebM or GIF')
    .option('--theme <theme>', 'light | dark')
    .option('--pace <pace>', 'fast | normal | slow')
    .option('--size <WxH>', 'output size override, e.g. 1280x720')
    .option('--format <format>', 'mp4 | webm | gif', 'mp4')
    .option('--fps <fps>', 'output frame rate override')
    .option('--quality <quality>', 'draft | balanced | high', 'balanced')
    .option('--gif-palette <mode>', 'GIF palette: auto | single-pass | two-pass')
    .option('--no-cache', 're-encode instead of reusing an identical cached export')
    .option('-o, --out <file>', 'output video file')
    .action(
      async (
        run: string,
        options: {
          theme?: string;
          pace?: string;
          size?: string;
          format?: string;
          fps?: string;
          quality?: string;
          gifPalette?: string;
          cache?: boolean;
          out?: string;
        },
      ) => {
        progress('Composing video', 0);
        const stage = options.size ? parseStageSize(options.size) : undefined;
        const output = await withInterruptCancellation((signal) =>
          exportRun(resolve(run), {
            theme: parseTheme(options.theme),
            pace: parsePace(options.pace),
            stage,
            format: parseVideoFormat(options.format),
            fps: options.fps === undefined ? undefined : parseInteger(options.fps, 'fps', 1),
            quality: parseQuality(options.quality),
            gifPalette: parseGifPalette(options.gifPalette),
            cache: options.cache === false ? false : undefined,
            outputPath: options.out ? resolve(options.out) : undefined,
            signal,
            onCache: (hit) => {
              if (hit) console.log('Reused a cached export for identical inputs.');
            },
            onProgress: (fraction) => progress('Composing video', fraction),
          }),
        );
        console.log(`\nExported ${output}`);
      },
    );

  program
    .command('compose <file>')
    .description('Render a multi-clip composition document (experimental, ADR 0006)')
    .option('-o, --out <file>', 'output video file', 'composition.mp4')
    .action(async (file: string, options: { out: string }) => {
      const composition = experimentalCompose.readComposition(resolve(file));
      progress('Composing clips', 0);
      const result = await withInterruptCancellation((signal) =>
        experimentalCompose.exportComposition(composition, {
          outputPath: resolve(options.out),
          signal,
          onProgress: (fraction) => progress('Composing clips', fraction),
        }),
      );
      console.log(
        `\nComposed ${result.frames} frames (${(result.durationMs / 1_000).toFixed(1)} s) into ${result.outputPath}`,
      );
    });

  addSessionOption(
    addRecordingOptions(
      addPlanOptions(
        program
          .command('generate <url>')
          .description('Generate a plan and, after approval, export a demonstration')
          .option('--name <name>', 'project name', 'Generated demonstration')
          .option('-o, --out <dir>', 'runs directory', 'artifacts/runs')
          .option('--yes', 'record without asking for confirmation'),
      ),
    ),
  ).action(
    async (
      url: string,
      options: PlanOptions & RecordOptions & { name: string; out: string; yes?: boolean },
    ) => {
      progress(`Planning demonstration for ${url}`);
      const result = await planFromOptions(url, options);
      printPlan(result.steps, result.notes);

      if (!options.yes && !(await confirm('Record this demonstration?'))) {
        console.log('Not recorded. Adjust --goal or --planner and try again.');
        return;
      }

      const project = buildProject(url, options.name, result.steps);
      await recordFromOptions(project, options);
    },
  );

  addSessionOption(
    program
      .command('present <file>')
      .description('Present a demonstration step by step in a real browser')
      .option('--headless', 'run without a visible browser')
      .option('--allow-consequential-actions', 'permit clicks the safety policy blocks by default'),
  ).action(
    async (
      file: string,
      options: { headless?: boolean; allowConsequentialActions?: boolean; storageState?: string },
    ) => {
      const project = readProject(file);
      const interactive = Boolean(process.stdin.isTTY);
      const readline = interactive
        ? createInterface({ input: process.stdin, output: process.stdout })
        : null;
      try {
        const outcome = await presentProject(project, {
          headed: !options.headless,
          allowConsequentialActions: Boolean(options.allowConsequentialActions),
          storageState: options.storageState,
          onProgress: (message) => console.log(`  ${message}`),
          requestAdvance: async (info) => {
            console.log(
              `\n[${info.index}/${info.total}]${info.scene ? ` (${info.scene})` : ''} ${describeStep(info.step)}`,
            );
            if (!readline) {
              await new Promise((resolveDelay) => setTimeout(resolveDelay, 400));
              return 'advance';
            }
            const answer = (await readline.question('Enter = next · p = pause · q = stop > '))
              .trim()
              .toLowerCase();
            if (answer === 'q') return 'stop';
            if (answer === 'p') return 'pause';
            return 'advance';
          },
          onStepError: async (info, error) => {
            console.error(`Step ${info.index} failed: ${error.message}`);
            if (!readline) return false;
            const answer = await readline.question('Continue with the next step? [y/N] ');
            return /^y(es)?$/i.test(answer.trim());
          },
        });

        console.log(`\nPresented ${outcome.executed}/${outcome.total} step(s).`);
        if (outcome.stopped) console.log('Stopped by the viewer.');
        if (outcome.failure) {
          console.error(`Failed at step ${outcome.failure.index}: ${outcome.failure.message}`);
          process.exitCode = 1;
        }
        if (outcome.completed) console.log('Presentation complete.');
      } finally {
        readline?.close();
      }
    },
  );

  program
    .command('mcp')
    .description('Serve Journey operations over the MCP stdio protocol (optional adapter)')
    .action(async () => {
      // Stdout belongs to the protocol: every human notice goes to stderr.
      console.error('Journey MCP server listening on stdio.');
      await runMcpServer();
    });

  program
    .command('studio')
    .description('Launch Studio Lite')
    .option('--port <port>', 'local Studio port', '4317')
    .option('--no-open', 'do not open the browser')
    .action(async (options: { port: string; open?: boolean }) => {
      const { startStudioServer } = await import('@journey/studio/server');
      const handle = await startStudioServer({
        port: parseInteger(options.port, 'port', 0),
        openBrowser: options.open !== false,
      });
      console.log(`Journey Studio running at ${handle.url}`);
      console.log('Press Ctrl+C to stop.');
      await new Promise<void>((resolve) => {
        process.once('SIGINT', resolve);
        process.once('SIGTERM', resolve);
      });
      await handle.close();
    });

  program
    .command('agent <instruction>')
    .description('Run a bounded desktop agent session (experimental)')
    .option('--max-actions <count>', 'maximum dispatched actions', '10')
    .option('--script <file>', 'JSON array of proposed actions instead of a model')
    .option('--fake', 'run against the in-memory fake desktop')
    .option('--no-frames', 'do not send screen frames to the model')
    .option('--out <file>', 'write the session journal')
    .option('--json', 'print the session document')
    .action(
      async (
        instruction: string,
        options: {
          maxActions: string;
          script?: string;
          fake?: boolean;
          frames?: boolean;
          out?: string;
          json?: boolean;
        },
      ) => {
        const session = await runAgentCommand(instruction, options);
        if (options.json) {
          console.log(JSON.stringify(session, null, 2));
        } else {
          console.log(
            `\nSession ${session.id}: ${session.outcome} (${session.entries.length} action(s))`,
          );
          for (const entry of session.entries) {
            console.log(
              `  ${entry.risk.padEnd(13)} ${entry.decision.padEnd(7)} ${entry.result.padEnd(10)} ${entry.action.kind}`,
            );
          }
        }
        if (options.out) {
          writeFileSync(resolve(options.out), `${JSON.stringify(session, null, 2)}\n`);
          console.log(`Wrote ${options.out}`);
        }
      },
    );

  program
    .command('doctor [project]')
    .description('Diagnose installation and dependency problems, and validate a project file')
    .action(runDoctor);

  const session = program
    .command('session')
    .description('Manage authorized browser sessions (stored locally, never in a project)');

  session
    .command('save <url>')
    .description('Open a browser, sign in, and save the session state')
    .option('-o, --out <file>', 'session file', 'artifacts/sessions/session.json')
    .action(async (url: string, options: { out: string }) => {
      let parsed: URL;
      try {
        parsed = new URL(url);
      } catch {
        return fail(`Invalid URL "${url}".`);
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return fail(`Session URLs must be http(s), got "${parsed.protocol}".`);
      }
      const out = resolve(options.out);
      const readline = createInterface({ input: process.stdin, output: process.stdout });
      try {
        console.log('A browser window will open. Sign in, then return here.');
        const saved = await saveAuthorizedSession(url, out, {
          headed: true,
          onOpened: (opened) => console.log(`Opened ${opened}`),
          waitForUser: async () => {
            await readline.question(
              'Press Enter when the application shows the signed-in state... ',
            );
          },
        });
        console.log(`\nSession saved to ${saved}`);
        console.log(
          "This file grants access like a password. Keep it local and never commit it. Deleting it revokes Journey's use; sign out of the application to revoke its session.",
        );
      } finally {
        readline.close();
      }
    });

  session
    .command('clear <file>')
    .description('Delete a saved session file (does not sign out the application)')
    .action((file: string) => {
      const path = resolve(file);
      if (!existsSync(path)) return fail(`No session file at ${path}.`);
      unlinkSync(path);
      console.log(`Removed ${path}.`);
      console.log('Sign out of the application to revoke the session it issued.');
    });
}

interface PlanOptions {
  goal?: string | undefined;
  planner: string;
  maxSteps: string;
  /** Rough demonstration length in seconds. */
  targetDuration?: string | undefined;
  /** Serialized step targets to leave out (the application map's format). */
  exclude?: string[] | undefined;
  /** Steps for manual planning: a project file or a JSON array. */
  steps?: string | undefined;
  /** Authorized session state file for a logged-in application. */
  storageState?: string | undefined;
  /** Discovery budgets, as command-line strings. */
  maxPages: string;
  maxDepth: string;
  discoveryTimeout: string;
}

interface RecordOptions {
  theme?: string | undefined;
  pace?: string | undefined;
  headed?: boolean | undefined;
  allowConsequentialActions?: boolean | undefined;
  /** Authorized session state file for a logged-in application. */
  storageState?: string | undefined;
}

/** Options shared by every command that produces a plan. */
function addPlanOptions(command: Command): Command {
  return command
    .option('--goal <goal>', 'demonstration objective')
    .option('--planner <mode>', 'automatic | ai (experimental) | manual', 'automatic')
    .option(
      '--max-steps <count>',
      'maximum generated steps (manual plans keep their own length)',
      '16',
    )
    .option('--target-duration <seconds>', 'rough demonstration length; scales page budgets')
    .option(
      '--exclude <target>',
      'serialized step target to leave out (repeatable; Studio maps produce them)',
      (value: string, previous: string[] = []) => [...previous, value],
      [],
    )
    .option('--steps <file>', 'manual mode: a project file or a JSON array of steps')
    .option(
      '--max-pages <count>',
      'maximum pages to discover',
      String(DEFAULT_EXPLORER_OPTIONS.maxPages),
    )
    .option(
      '--max-depth <depth>',
      'maximum link depth to discover',
      String(DEFAULT_EXPLORER_OPTIONS.maxDepth),
    )
    .option(
      '--discovery-timeout <seconds>',
      'discovery budget in seconds',
      String(DEFAULT_EXPLORER_OPTIONS.timeoutMs / 1_000),
    );
}

/** Options shared by every command that records a demonstration. */
function addRecordingOptions(command: Command): Command {
  return command
    .option('--theme <theme>', 'light | dark')
    .option('--pace <pace>', 'fast | normal | slow')
    .option('--headed', 'show the browser while recording')
    .option('--allow-consequential-actions', 'permit clicks the safety policy blocks by default');
}

/** Authorized session state, shared by discovery and recording commands. */
function addSessionOption(command: Command): Command {
  return command.option(
    '--storage-state <file>',
    'authorized browser session state for a logged-in application',
  );
}

async function planFromOptions(url: string, options: PlanOptions): Promise<PlanResult> {
  const mode = parsePlannerMode(options.planner);
  const ai = aiProviderFromEnv();
  if (mode === 'ai') discloseAi(ai);

  if (mode === 'manual') {
    if (!options.steps) {
      return fail(
        'Manual planning needs an action sequence. Create a draft with "journey init", edit it, then run "journey plan <url> --planner manual --steps <file>".',
      );
    }
    return plan({ url, mode, manualSteps: readManualSteps(options.steps) });
  }

  return plan({
    url,
    goal: options.goal,
    mode,
    maxSteps: parseInteger(options.maxSteps, 'max-steps', 1),
    targetDurationMs:
      options.targetDuration === undefined
        ? undefined
        : parseInteger(options.targetDuration, 'target-duration', 1) * 1_000,
    ...(options.exclude && options.exclude.length > 0 ? { exclude: options.exclude } : {}),
    explorerMaxPages: parseInteger(options.maxPages, 'max-pages', 1),
    explorerMaxDepth: parseInteger(options.maxDepth, 'max-depth', 0),
    explorerTimeoutMs: parseInteger(options.discoveryTimeout, 'discovery-timeout', 1) * 1_000,
    ai,
    storageState: options.storageState,
  });
}

/**
 * Manual planning operates on an editable project file. Accept either a full
 * project (only its steps are used) or a bare JSON array of steps, and report
 * exactly which step is malformed.
 */
function readManualSteps(file: string): JourneyStep[] {
  const path = resolve(file);
  if (!existsSync(path)) fail(`Steps file not found: ${path}`);
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    return fail(`Steps file ${path} is not valid JSON: ${formatError(error)}`);
  }
  const raw = Array.isArray(value)
    ? value
    : typeof value === 'object' && value !== null && 'steps' in value
      ? (value as { steps?: unknown }).steps
      : undefined;
  if (!Array.isArray(raw)) {
    return fail(`Steps file ${path} must contain a steps array or a Journey project.`);
  }
  const steps: JourneyStep[] = [];
  raw.forEach((candidate, index) => {
    const parsed = stepSchema.safeParse(candidate);
    if (!parsed.success) {
      return fail(`Step ${index + 1} in ${path} is invalid: ${formatError(parsed.error)}`);
    }
    steps.push(parsed.data);
  });
  return steps;
}

async function recordFromOptions(
  project: JourneyProject,
  options: RecordOptions & { out: string },
  skipExport = false,
): Promise<void> {
  const run = await withInterruptCancellation((signal) =>
    recordProject(project, {
      outputDir: resolve(options.out),
      headed: Boolean(options.headed),
      theme: parseTheme(options.theme),
      pace: parsePace(options.pace),
      allowConsequentialActions: Boolean(options.allowConsequentialActions),
      storageState: options.storageState,
      skipExport,
      signal,
      onProgress: progress,
    }),
  );
  console.log(`\nRun:   ${run.runDir}`);
  if (run.videoPath) console.log(`Video: ${run.videoPath}`);
  for (const recovery of run.recoveries) {
    console.log(`Recovered: ${recovery.requested} -> ${recovery.recovered} (${recovery.reason})`);
  }
}

/**
 * Ctrl+C during a recording or export aborts it through the engine's normal
 * cancellation path, so the browser closes, the encoder stops and the run
 * manifest records `cancelled` instead of leaving a half-written run behind.
 * The listeners are removed afterwards; a second Ctrl+C terminates as usual.
 */
async function withInterruptCancellation<T>(work: (signal: AbortSignal) => Promise<T>): Promise<T> {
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

function buildProject(url: string, name: string, steps: JourneyStep[]): JourneyProject {
  return projectSchema.parse({
    schemaVersion: 1,
    name,
    target: { url },
    presentation: DEFAULT_PRESENTATION,
    steps,
  });
}

function readProject(file: string): JourneyProject {
  const path = resolve(file);
  if (!existsSync(path)) fail(`Project file not found: ${path}`);
  try {
    return parseProject(JSON.parse(readFileSync(path, 'utf8')));
  } catch (error) {
    fail(`Invalid project ${path}: ${formatError(error)}`);
  }
}

function printPlan(steps: JourneyStep[], notes: string[]): void {
  console.log(`\nDemonstration sequence (${steps.length} steps):`);
  steps.forEach((step, index) => {
    console.log(`  ${String(index + 1).padStart(2)}. ${describeStep(step)}`);
  });
  for (const note of notes) console.log(`\nNote: ${note}`);
}

function describeStep(step: JourneyStep): string {
  switch (step.action) {
    case 'navigate':
      return `navigate  ${step.url}`;
    case 'click':
      return `click     ${describeTarget(step.target)}`;
    case 'hover':
      return `hover     ${describeTarget(step.target)}`;
    case 'scroll':
      return `scroll    ${describeTarget(step.target)}`;
    case 'type':
      return `type      "${step.text.slice(0, 40)}" into ${describeTarget(step.target)}`;
    case 'select':
      return `select    "${step.value}" in ${describeTarget(step.target)}`;
    case 'wait':
      return `wait      ${step.durationMs} ms`;
    case 'focus':
      return `focus     ${describeTarget(step.target)}`;
    case 'assert':
      return `assert    ${describeTarget(step.target)}${step.state ? ` is ${step.state}` : ''}`;
    default:
      return assertNever(step);
  }
}

function assertNever(_value: never): never {
  throw new Error('Unhandled variant.');
}

function parsePlannerMode(value: string): PlannerMode {
  if (value === 'automatic' || value === 'ai' || value === 'manual') return value;
  return fail(`Unknown planner "${value}". Use automatic, ai or manual.`);
}

function parseTheme(value: string | undefined): ThemeName | undefined {
  if (value === undefined) return undefined;
  if (value === 'light' || value === 'dark') return value;
  return fail(`Unknown theme "${value}". Use light or dark.`);
}

function parsePace(value: string | undefined): Pace | undefined {
  if (value === undefined) return undefined;
  if (value === 'fast' || value === 'normal' || value === 'slow') return value;
  return fail(`Unknown pace "${value}". Use fast, normal or slow.`);
}

function parseVideoFormat(value: string | undefined): VideoFormat | undefined {
  if (value === undefined) return undefined;
  if (value === 'mp4' || value === 'webm' || value === 'gif') return value;
  return fail(`Unknown format "${value}". Use mp4, webm or gif.`);
}

function parseQuality(value: string | undefined): ExportQuality | undefined {
  if (value === undefined) return undefined;
  if (value === 'draft' || value === 'balanced' || value === 'high') return value;
  return fail(`Unknown quality "${value}". Use draft, balanced or high.`);
}

function parseGifPalette(
  value: string | undefined,
): 'auto' | 'single-pass' | 'two-pass' | undefined {
  if (value === undefined) return undefined;
  if (value === 'auto' || value === 'single-pass' || value === 'two-pass') return value;
  return fail(`Unknown GIF palette mode "${value}". Use auto, single-pass or two-pass.`);
}

function parseStageSize(value: string): { width: number; height: number } {
  const match = /^(\d{2,5})x(\d{2,5})$/i.exec(value.trim());
  if (!match) return fail(`--size must look like 1280x720, got "${value}".`);
  return { width: Number(match[1]), height: Number(match[2]) };
}

function parseInteger(value: string, option: string, min: number): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < min) {
    return fail(`--${option} must be an integer >= ${min}, got "${value}".`);
  }
  return parsed;
}

/**
 * Tell the user what leaves the machine before AI planning runs. The request
 * carries the objective and the application map (URLs, titles, headings,
 * landmarks, control labels with roles, states and select options) - never
 * typed field values, cookies or screenshots.
 */
function discloseAi(ai: AiProviderConfig | undefined): void {
  if (!ai) {
    console.log('AI planner: no provider configured; using deterministic planning.');
    return;
  }
  const what =
    'the demonstration objective and the discovered application map (page URLs, titles, headings, landmarks, control labels with roles, states and select options; sensitive URL parameters and values are redacted - no typed values, cookies or screenshots)';
  const { origin, local } = describeAiEndpoint(ai.baseUrl);
  if (origin === null) {
    console.log(
      `AI planner: sending ${what} to the configured AI provider (JOURNEY_AI_BASE_URL is not a valid URL).`,
    );
    return;
  }
  const issue = aiEndpointIssue(ai.baseUrl);
  if (issue) {
    console.log(`AI planner: ${issue}`);
    return;
  }
  console.log(
    `AI planner: sending ${what} to ${origin} (${local ? 'local model endpoint' : 'remote AI provider'}).`,
  );
  // The API key travels in the same request: say so when it is not encrypted.
  if (!local && origin.startsWith('http://')) {
    console.log(
      'AI planner: WARNING: plaintext HTTP was explicitly allowed - the application map and the API key are sent unencrypted.',
    );
  }
}

function progress(message: string, fraction?: number): void {
  if (fraction === undefined) {
    console.log(message);
    return;
  }
  const percent = String(Math.round(fraction * 100)).padStart(3);
  process.stderr.write(`\r${message} ${percent}%`);
  if (fraction >= 1) process.stderr.write('\n');
}

async function confirm(question: string): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await rl.question(`${question} [y/N] `);
    return /^y(es)?$/i.test(answer.trim());
  } finally {
    rl.close();
  }
}

function runDoctor(projectFile?: string): void {
  const checks: Array<{ name: string; ok: boolean; hint?: string }> = [
    {
      name: `Node.js >= ${MINIMUM_NODE_VERSION} (found ${process.versions.node})`,
      ok: supportsNodeVersion(process.versions.node),
      hint: `Install Node.js ${MINIMUM_NODE_VERSION}+, 24 or 26 LTS (26 recommended) from https://nodejs.org.`,
    },
    {
      name: 'FFmpeg available on PATH',
      ok: hasCommand('ffmpeg'),
      hint: 'Install FFmpeg and add it to PATH: https://ffmpeg.org/download.html',
    },
    {
      name: 'ffprobe available on PATH',
      ok: hasCommand('ffprobe'),
      hint: 'ffprobe ships with FFmpeg; add the same bin directory to PATH.',
    },
  ];

  const chromium = checkChromium();
  checks.push({
    name: `Chromium for Playwright (${chromium.detail})`,
    ok: chromium.ok,
    hint: chromium.hint,
  });

  // Optional AI configuration: unset is fine, a malformed or insecure endpoint is not.
  const ai = aiProviderFromEnv();
  if (ai) {
    const { origin } = describeAiEndpoint(ai.baseUrl);
    const issue = aiEndpointIssue(ai.baseUrl);
    checks.push({
      name: `AI planner endpoint ${origin ?? `(invalid URL: ${ai.baseUrl})`}`,
      ok: origin !== null && issue === null,
      hint:
        issue ?? 'Set JOURNEY_AI_BASE_URL to a valid http(s) endpoint, or unset the AI variables.',
    });
  }

  if (projectFile) {
    try {
      const project = readProject(projectFile);
      const issues = validateProject(project);
      for (const issue of issues) {
        console.log(
          `${issue.severity === 'error' ? 'FAIL' : 'WARN'}  ${issue.stepId ? `[${issue.stepId}] ` : ''}${issue.message}`,
        );
      }
      checks.push({
        name: `Project ${projectFile} (${project.steps.length} steps)`,
        ok: issues.every((issue) => issue.severity !== 'error'),
        hint: 'Fix the reported project errors, then run: journey validate <file>',
      });
    } catch (error) {
      checks.push({
        name: `Project ${projectFile}`,
        ok: false,
        hint: formatError(error),
      });
    }
  }

  for (const check of checks) {
    console.log(`${check.ok ? 'PASS' : 'FAIL'}  ${check.name}`);
    if (!check.ok && check.hint) console.log(`      fix: ${check.hint}`);
  }

  if (checks.some((check) => !check.ok)) {
    process.exitCode = 1;
  }
}

function hasCommand(name: string): boolean {
  const result = spawnSync(name, ['-version'], { stdio: 'ignore' });
  return result.status === 0;
}

function formatError(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'issues' in error) {
    const issues = (error as { issues: Array<{ path: Array<string | number>; message: string }> })
      .issues;
    return issues
      .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('; ');
  }
  return error instanceof Error ? error.message : String(error);
}

interface AgentCommandOptions {
  maxActions: string;
  script?: string | undefined;
  fake?: boolean | undefined;
  /** False only when --no-frames was passed. */
  frames?: boolean | undefined;
  out?: string | undefined;
  json?: boolean | undefined;
}

/** How much of the action JSON the confirmation line shows before cutting it. */
const CONFIRMATION_ACTION_LIMIT = 200;

/**
 * One-line confirmation prompt: the policy's reasons, then the exact action as
 * compact JSON. The action is untrusted model output, so the JSON is bounded
 * and the kind is read defensively instead of assumed.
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

/**
 * Run one bounded session from the CLI. With `--script` it replays a JSON array
 * of proposed actions, so the loop and the policy can be exercised without a
 * model; otherwise it uses the configured OpenAI-compatible endpoint, sending
 * one screenshot per proposal unless `--no-frames` is passed.
 */
export async function runAgentCommand(instruction: string, options: AgentCommandOptions) {
  let planner: AgentPlanner;
  let model = { provider: 'script', name: 'scripted' };
  let runner: PersistentHelperRunner | undefined;
  const platform = process.platform;
  const surface = options.fake
    ? new FakeDesktop()
    : await createDesktopSurface(platform, (created) => (runner = created));

  if (options.script) {
    const proposed = JSON.parse(readFileSync(resolve(options.script), 'utf8')) as unknown;
    if (!Array.isArray(proposed)) fail('The script must be a JSON array of actions.');
    const queue = [...proposed];
    planner = { propose: async () => queue.shift() };
  } else {
    const ai = aiProviderFromEnv();
    if (!ai) {
      fail(
        'The agent needs a model. Configure an OpenAI-compatible endpoint (JOURNEY_AI_*) or pass --script.',
      );
    }
    discloseAi(ai);
    const provider = createOpenAiCompatibleProvider({
      id: 'agent',
      ai,
      capabilities: { vision: true },
    });
    model = { provider: 'agent', name: ai.model };
    planner = createModelPlanner(
      provider,
      options.frames === false ? {} : { capture: () => surface.capture() },
    );
  }

  const readline = process.stdin.isTTY
    ? createInterface({ input: process.stdin, output: process.stdout })
    : undefined;

  try {
    return await runAgentSession({
      sessionId: `session-${Date.now().toString(36)}`,
      instruction,
      surface,
      planner,
      model,
      platform: agentPlatform(platform),
      maxActions: parseInteger(options.maxActions, 'max-actions', 1),
      ...(readline
        ? {
            confirm: async (action: AgentAction, reasons: string[]) => {
              const answer = await readline.question(
                `${formatConfirmation(action, reasons)} [y/N] `,
              );
              return /^y(es)?$/i.test(answer.trim());
            },
          }
        : {}),
    });
  } finally {
    readline?.close();
    runner?.dispose();
  }
}

/**
 * Report a user-facing failure by throwing. The executable entry point prints
 * the message without a stack trace and sets a non-zero exit code, which also
 * keeps commands testable in-process.
 */
function fail(message: string): never {
  throw new Error(message);
}
