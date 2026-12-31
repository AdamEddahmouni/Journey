import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import {
  agentPlatform,
  aiEndpointIssue,
  aiProviderConfigProblem,
  aiProviderFromEnv,
  aiProviderName,
  loadBatchConfig,
  MAX_BATCH_CONCURRENCY,
  runBatch,
  runWatchDriftOnce,
  watchBatchFiles,
  watchDriftBatch,
  type BatchReport,
  type BatchWatcher,
  type LoadedBatchConfig,
  type WatchDriftBatchHandle,
  type WatchDriftCycleReport,
  checkChromium,
  createDesktopRuntime,
  createModelPlanner,
  createOpenAiCompatibleProvider,
  DEFAULT_EXPLORER_OPTIONS,
  DesktopRecorder,
  describeAiEndpoint,
  discover,
  discoveryTruncationMessage,
  experimentalCompose,
  exportRun,
  regeneratePresentationOnly,
  writeCaptionSidecar,
  FakeDesktop,
  MINIMUM_NODE_VERSION,
  parseCaptionFormat,
  parseRequestAllowlist,
  plan,
  PlanValidationError,
  presentProject,
  previewProject,
  recordProject,
  runAgentSession,
  saveAuthorizedSession,
  supportsNodeVersion,
  validateProject,
  type AgentPlanner,
  type AiProviderConfig,
  type AxSource,
  type DesktopRuntime,
  type DesktopSurface,
  type CaptionFormat,
  type ExportQuality,
  type ExportTimings,
  type ModelProvider,
  type PlannerMode,
  type Pace,
  type PlanResult,
  type PlanTimings,
  type RecordResult,
  redactDiagnosticText,
  type RunTimings,
  type ThemeName,
  type VideoFormat,
  writeDesktopProjection,
} from '@journey/core';
import {
  DEFAULT_PRESENTATION,
  PRESENTATION_PRESETS,
  describeTarget,
  parseAgentSession,
  parseProject,
  projectSchema,
  serializeProjectJsonSchema,
  stepSchema,
  type PresentationPreset,
  type ProjectSchemaVersion,
  type AgentAction,
  type JourneyProject,
  type JourneyStep,
} from '@journey/protocol';
import type { Command } from 'commander';
import { askConfirmation, CliUsageError, createRuntime, type CliRuntime } from './ci.js';
import {
  buildCompletionModel,
  generateCompletion,
  parseCompletionShell,
  type CompletionShell,
} from './completions.js';
import { buildDemoProject, loadDemoTemplate, openInBrowser, startDemoServer } from './demo.js';
import { runMcpServer } from './mcp.js';
import { registerDriftCommands } from './drift.js';
import { registerVerifyCommands } from './verify.js';

/**
 * The CLI contract from the MVP specification (section 7.4). Commands are
 * thin shells over the shared core engine.
 */
export function registerCommands(program: Command): void {
  // --ci is a global option; read it lazily because it is parsed after registration.
  const runtime = createRuntime(() => program.opts().ci === true);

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
      runtime.info(`Created ${options.out}`);
      runtime.report('init', {
        ok: true,
        result: { out: resolve(options.out), name: project.name, steps: project.steps.length },
      });
    });

  program
    .command('demo')
    .description('Record and export the bundled Signal sample demonstration in one command')
    .option('-o, --out <dir>', 'runs directory', 'artifacts/runs')
    .option('--pace <pace>', 'fast | normal | slow', 'fast')
    .option('--theme <theme>', 'light | dark')
    .option('--preset <preset>', 'landscape | portrait | square native capture and stage')
    .option('--headed', 'show the browser while recording')
    .option('--no-export', 'capture only; do not compose a video')
    .option('--port <port>', 'local port for the sample app (default: a free port)')
    .option('--serve', 'serve the bundled sample only and keep running until Ctrl+C')
    .option('--no-open', 'with --serve, do not open the browser')
    .action(
      async (options: {
        out: string;
        pace?: string;
        theme?: string;
        preset?: string;
        headed?: boolean;
        export?: boolean;
        port?: string;
        serve?: boolean;
        open?: boolean;
      }) => {
        // Parse every option before starting the server so a bad value fails fast.
        const port = options.port === undefined ? 0 : parsePort(options.port);
        const preset = parsePreset(options.preset);
        if (options.serve) {
          // A long-running server never reaches the single CI document.
          if (runtime.ci) {
            throw new CliUsageError(
              '"journey demo --serve" is a long-running server; --ci does not apply to it.',
            );
          }
          const server = await startDemoServer({ port });
          runtime.info(`Journey demo running at ${server.url}`);
          runtime.info('Serving the bundled Signal sample on 127.0.0.1 only.');
          runtime.info('Press Ctrl+C to stop.');
          if (options.open !== false) openInBrowser(server.url);
          try {
            await new Promise<void>((resolve) => {
              process.once('SIGINT', resolve);
              process.once('SIGTERM', resolve);
            });
          } finally {
            await server.close();
          }
          return;
        }
        const pace = parsePace(options.pace);
        const theme = parseTheme(options.theme);
        let template: JourneyProject;
        try {
          template = loadDemoTemplate();
        } catch (error) {
          return fail(error instanceof Error ? error.message : String(error));
        }
        const server = await startDemoServer({ port });
        try {
          const project = applyPresentationPreset(buildDemoProject(template, server.url), preset);
          runtime.info(`Serving the bundled Signal sample at ${server.url}`);
          const run = await recordFromOptions(
            runtime,
            project,
            { out: options.out, pace, theme, headed: options.headed },
            options.export === false,
          );
          runtime.info(`Project: ${join(run.runDir, 'demo.journey.json')}`);
          runtime.info(`To reopen the sample later: journey demo --serve --port ${server.port}`);
          runtime.info('The bundled Signal sample is complete. The temporary server is stopped.');
          runtime.report('demo', {
            ok: true,
            result: {
              ...run,
              demo: { fixture: 'signal', url: server.url, port: server.port },
            },
          });
        } finally {
          await server.close();
        }
      },
    );

  program
    .command('discover <url>')
    .description('Inspect an application')
    .option('--json', 'print the raw discovery result')
    .option(
      '--no-side-effects',
      'block state-changing requests to the application and stop the run',
    )
    .option(
      '--allow-request <request>',
      'allow one state-changing request: "METHOD origin/path" (repeatable; * wildcard in path)',
      collectRepeated,
      [],
    )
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
        options: SideEffectOptions & {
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
        if (!options.json) runtime.progress(`Discovering ${url}`);
        const sideEffects = sideEffectSettings(options);
        const result = await discover(url, {
          ...DEFAULT_EXPLORER_OPTIONS,
          maxPages: parseInteger(options.maxPages, 'max-pages', 1),
          maxDepth: parseInteger(options.maxDepth, 'max-depth', 0),
          timeoutMs: parseInteger(options.discoveryTimeout, 'discovery-timeout', 1) * 1_000,
          ...(options.probeStates ? { maxProbesPerPage: 4 } : {}),
          storageState: options.storageState,
          ...sideEffects,
        });
        if (options.json) {
          // In CI mode the envelope is the only document on stdout.
          if (!runtime.ci) {
            console.log(JSON.stringify(result, null, 2));
            return;
          }
        } else {
          runtime.info(`\nDiscovered ${result.pages.length} page(s):`);
          for (const page of result.pages) {
            runtime.info(`\n  ${page.url}`);
            runtime.info(`    title:    ${page.title}`);
            if (page.headings.length > 0) {
              runtime.info(`    headings: ${page.headings.slice(0, 5).join(' | ')}`);
            }
            const sensitive = page.elements.filter((element) => element.sensitive).length;
            runtime.info(`    elements: ${page.elements.length} (${sensitive} sensitive)`);
            if (page.views?.length) {
              runtime.info(
                `    views:    ${page.views.length} (${page.views.filter((view) => view.active).length} active)`,
              );
            }
            if (page.transitions?.length) {
              const observed = page.transitions.filter((entry) => entry.observed).length;
              runtime.info(`    transitions: ${page.transitions.length} (${observed} observed)`);
            }
            if (page.featureGroups?.length) {
              runtime.info(`    feature groups: ${page.featureGroups.length}`);
            }
          }
          const diagnostics = result.diagnostics;
          if (diagnostics) {
            runtime.info(
              `\nDiscovery: ${diagnostics.pagesVisited} page(s), ${diagnostics.pagesSkipped} skipped, ${(diagnostics.elapsedMs / 1_000).toFixed(1)}s, stopped: ${diagnostics.stopReason}`,
            );
            const truncation = discoveryTruncationMessage(diagnostics);
            if (truncation) runtime.info(`  ${truncation}`);
            if (diagnostics.probes) {
              const probes = diagnostics.probes;
              runtime.info(
                `  probes: ${probes.attempted} attempted, ${probes.observed} observed, ${probes.restored} restored${probes.failedRestore > 0 ? `, ${probes.failedRestore} NOT restored` : ''}`,
              );
            }
            if (
              diagnostics.inaccessible.viewsWithoutControl > 0 ||
              diagnostics.inaccessible.hiddenElementsWithoutPrerequisite > 0
            ) {
              runtime.info(
                `  inaccessible: ${diagnostics.inaccessible.viewsWithoutControl} view(s) without a control, ${diagnostics.inaccessible.hiddenElementsWithoutPrerequisite} hidden control(s) without a prerequisite`,
              );
            }
            for (const message of diagnostics.unsupportedInteractions.slice(0, 8)) {
              runtime.info(`  unsupported: ${message}`);
            }
          }
        }
        runtime.report('discover', { ok: true, result });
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
      const result = await planFromOptions(runtime, url, options);
      const project = buildProject(url, options.name, result.steps);
      writeFileSync(resolve(options.out), `${JSON.stringify(project, null, 2)}\n`);
      if (options.json && !runtime.ci) {
        // One JSON document on stdout; the file note goes to stderr so a pipe
        // stays machine-readable.
        console.log(
          JSON.stringify(
            {
              planner: result.planner,
              steps: result.steps,
              notes: result.notes,
              narrative: result.narrative ?? null,
              timings: result.timings,
            },
            null,
            2,
          ),
        );
        console.error(`Wrote ${options.out}`);
        return;
      }
      printPlan(runtime, result.steps, result.notes);
      const timingLine = formatTimings(result.timings);
      if (timingLine) runtime.info(`\nTimings: ${timingLine}`);
      runtime.info(`\nWrote ${options.out}`);
      runtime.report('plan', {
        ok: true,
        result: {
          out: resolve(options.out),
          planner: result.planner,
          steps: result.steps,
          notes: result.notes,
          timings: result.timings,
        },
      });
    },
  );

  program
    .command('validate <file>')
    .description('Validate a project')
    .action((file: string) => {
      const project = readProject(file);
      const issues = validateProject(project);
      const errors = issues.filter((issue) => issue.severity === 'error');
      const summary = {
        name: project.name,
        target: project.target.url,
        steps: project.steps.length,
      };
      for (const issue of issues) {
        const location = issue.stepId ? `[${issue.stepId}] ` : '';
        runtime.info(
          `${issue.severity === 'error' ? 'FAIL' : 'WARN'}  ${location}${issue.message}`,
        );
      }
      if (errors.length > 0) {
        console.error(`\nInvalid project: ${errors.length} error(s).`);
        runtime.report('validate', {
          ok: false,
          error: new PlanValidationError(errors),
          result: { valid: false, issues, project: summary },
        });
        return;
      }
      runtime.info(
        `\nValid project: ${project.name} (${project.steps.length} steps, target ${project.target.url})`,
      );
      runtime.report('validate', { ok: true, result: { valid: true, issues, project: summary } });
    });

  program
    .command('schema')
    .description('Print the JSON Schema for a Journey project format')
    .option('--schema-version <version>', 'project schema version: 1 or 2', '1')
    .option('-o, --out <file>', 'write the schema to a file instead of stdout')
    .action((options: { schemaVersion: string; out?: string }) => {
      const version = parseProjectSchemaVersion(options.schemaVersion);
      const document = serializeProjectJsonSchema(version);
      if (options.out !== undefined) {
        const output = resolve(options.out);
        mkdirSync(dirname(output), { recursive: true });
        writeFileSync(output, document);
        runtime.info(`Wrote project JSON Schema v${version} to ${output}`);
        runtime.report('schema', {
          ok: true,
          result: { output, version, bytes: Buffer.byteLength(document) },
        });
        return;
      }
      if (runtime.ci) {
        fail('Use --out <file> to write the project schema in --ci mode.');
      }
      process.stdout.write(document);
      runtime.report('schema', {
        ok: true,
        result: { version, bytes: Buffer.byteLength(document) },
      });
    });

  addSideEffectOptions(
    program
      .command('preview <file>')
      .description('Execute a visible preview')
      .option('--headless', 'run without a visible browser')
      .option('--preset <preset>', 'landscape | portrait | square native capture viewport')
      .option('--allow-consequential-actions', 'permit clicks the safety policy blocks by default')
      .option(
        '--storage-state <file>',
        'authorized browser session state for a logged-in application',
      ),
  ).action(
    async (
      file: string,
      options: SideEffectOptions & {
        headless?: boolean;
        preset?: string;
        allowConsequentialActions?: boolean;
        storageState?: string;
      },
    ) => {
      const project = applyPresentationPreset(readProject(file), parsePreset(options.preset));
      const sideEffects = sideEffectSettings(options);
      runtime.progress(`Previewing ${project.name}`);
      const result = await withInterruptCancellation((signal) =>
        previewProject(project, {
          headed: !options.headless,
          allowConsequentialActions: Boolean(options.allowConsequentialActions),
          storageState: options.storageState,
          ...sideEffects,
          signal,
          onProgress: (message) => runtime.info(`  ${message}`),
        }),
      );
      runtime.info('Preview complete.');
      runtime.report('preview', {
        ok: true,
        result: {
          events: result.events.length,
          recoveries: result.recoveries,
          ...(result.guard === undefined ? {} : { guard: result.guard }),
        },
      });
    },
  );

  addSessionOption(
    addSideEffectOptions(
      addRecordingOptions(
        program
          .command('record <file>')
          .description('Execute and capture the demonstration')
          .option('-o, --out <dir>', 'runs directory', 'artifacts/runs')
          .option('--no-export', 'capture only; do not compose a video'),
      ),
    ),
  ).action(
    async (
      file: string,
      options: RecordOptions & { out: string; export?: boolean; preset?: string },
    ) => {
      const project = readProject(file);
      const run = await recordFromOptions(runtime, project, options, options.export === false);
      runtime.report('record', { ok: true, result: run });
    },
  );

  program
    .command('batch <config>')
    .description('Record several projects from a batch config')
    .option('--concurrency <n>', `maximum parallel recordings (1-${MAX_BATCH_CONCURRENCY})`)
    .option('--report <file>', 'write the JSON batch report')
    .option('--no-export', 'capture only; do not compose videos')
    .option('--plan', 'print the resolved batch plan without recording')
    .option('--watch', 'watch config and project files; re-record after debounced changes')
    .option(
      '--drift',
      'use drift-aware comparison and selective regeneration (with --watch or --drift-once)',
    )
    .option(
      '--drift-once',
      'run one deterministic drift-aware cycle and exit (CI-compatible single pass)',
    )
    .option('--full-replay', 'force a full recording instead of selective project regeneration')
    .option(
      '--watch-path <path>',
      'extra application file or directory to watch (repeatable; requires --watch)',
      (value: string, previous: string[] = []) => [...previous, value],
    )
    .action(
      async (
        config: string,
        options: {
          concurrency?: string;
          report?: string;
          export?: boolean;
          plan?: boolean;
          watch?: boolean;
          drift?: boolean;
          driftOnce?: boolean;
          fullReplay?: boolean;
          watchPath?: string[];
        },
      ) => {
        const configPath = resolve(config);
        if (!existsSync(configPath)) fail(`Batch config not found: ${configPath}.`);
        let loaded: ReturnType<typeof loadBatchConfig>;
        try {
          loaded = loadBatchConfig(configPath);
        } catch (error) {
          return fail(error instanceof Error ? error.message : String(error));
        }
        const concurrency = parseBatchConcurrency(options.concurrency, loaded.concurrency);
        const driftMode = options.drift === true || options.driftOnce === true;
        if (options.plan && (options.watch || driftMode)) {
          fail('--plan cannot be combined with --watch or drift mode.');
        }
        if (options.watch && options.driftOnce) {
          fail('--drift-once cannot be combined with --watch.');
        }
        if (!options.watch && (options.watchPath?.length ?? 0) > 0) {
          fail('--watch-path requires --watch.');
        }
        if (options.watch && runtime.ci) {
          fail('--watch cannot be combined with --ci; run it in a terminal.');
        }
        if (options.fullReplay && !driftMode) {
          fail('--full-replay requires --drift or --drift-once.');
        }
        if (driftMode && options.export === false) {
          fail('--no-export cannot be combined with --drift or --drift-once.');
        }
        if (options.drift && !options.watch && !options.driftOnce) {
          fail('--drift requires --watch or --drift-once.');
        }
        if (options.plan) {
          runtime.info(
            `Batch plan: ${loaded.items.length} project(s), concurrency ${concurrency}.`,
          );
          for (const item of loaded.items) {
            runtime.info(`${item.id}: ${item.projectPath} -> ${item.outputDir}`);
          }
          runtime.report('batch', {
            ok: true,
            result: { plan: loaded.items, concurrency, total: loaded.items.length },
          });
          return;
        }
        if (options.driftOnce) {
          await runBatchDriftOnce(runtime, loaded, options);
          return;
        }
        if (options.watch) {
          if (options.drift) {
            await runBatchDriftWatch(runtime, configPath, options);
            return;
          }
          await runBatchWatch(
            runtime,
            configPath,
            options,
            options.concurrency === undefined ? undefined : concurrency,
          );
          return;
        }
        runtime.info(
          `Recording ${loaded.items.length} project(s) with concurrency ${concurrency}.`,
        );
        const report = await withInterruptCancellation((signal) =>
          executeBatch({
            loaded,
            concurrency,
            skipExport: options.export === false,
            reportFile: options.report,
            signal,
            info: (message) => runtime.info(message),
          }),
        );
        if (options.report !== undefined) {
          runtime.info(`Wrote batch report to ${resolve(options.report)}`);
        }
        runtime.info(
          `\nBatch complete: ${report.completed} completed, ${report.failed} failed, ${report.skipped} skipped in ${(report.elapsedMs / 1_000).toFixed(1)} s.`,
        );
        if (report.failed > 0 || report.skipped > 0) {
          runtime.report('batch', {
            ok: false,
            error: new Error(
              `Batch finished with ${report.failed} failed and ${report.skipped} skipped project(s).`,
            ),
            result: report,
          });
        } else {
          runtime.report('batch', { ok: true, result: report });
        }
      },
    );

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
        // Parse every option before touching the run, so a bad value is the error reported.
        const stage = options.size ? parseStageSize(options.size) : undefined;
        const theme = parseTheme(options.theme);
        const pace = parsePace(options.pace);
        const format = parseVideoFormat(options.format);
        const fps = options.fps === undefined ? undefined : parseInteger(options.fps, 'fps', 1);
        const runDir = resolve(run);
        if (!existsSync(runDir)) fail(`Run directory not found: ${runDir}.`);
        runtime.progress('Composing video', 0);
        let timings: ExportTimings | undefined;
        const output = await withInterruptCancellation((signal) =>
          exportRun(runDir, {
            theme,
            pace,
            stage,
            format,
            fps,
            quality: parseQuality(options.quality),
            gifPalette: parseGifPalette(options.gifPalette),
            cache: options.cache === false ? false : undefined,
            outputPath: options.out ? resolve(options.out) : undefined,
            signal,
            onCache: (hit) => {
              if (hit) runtime.info('Reused a cached export for identical inputs.');
            },
            onTimings: (value) => {
              timings = value;
            },
            onProgress: (fraction) => runtime.progress('Composing video', fraction),
          }),
        );
        const timingLine = formatTimings(timings);
        if (timingLine) runtime.info(`\nTimings: ${timingLine}`);
        runtime.info(`\nExported ${output}`);
        runtime.report('export', {
          ok: true,
          result: { output, ...(timings === undefined ? {} : { timings }) },
        });
      },
    );

  program
    .command('regenerate-presentation <run>')
    .description('Re-render a run with edited presentation settings without recapturing')
    .requiredOption('--project <file>', 'edited project file; its steps must match the source run')
    .requiredOption('--out <dir>', 'exact output run directory')
    .option('--replace', 'atomically replace an existing output directory')
    .option('--format <format>', 'mp4 | webm | gif', 'mp4')
    .option('--quality <quality>', 'draft | balanced | high', 'balanced')
    .option('--json', 'print the regeneration result as JSON')
    .action(
      async (
        run: string,
        options: {
          project: string;
          out: string;
          replace?: boolean;
          format?: string;
          quality?: string;
          json?: boolean;
        },
      ) => {
        const runDir = resolve(run);
        if (!existsSync(runDir)) fail(`Run directory not found: ${runDir}.`);
        const projectPath = resolve(options.project);
        if (!existsSync(projectPath)) fail(`Project file not found: ${projectPath}.`);
        const format = parseVideoFormat(options.format ?? 'mp4') ?? 'mp4';
        const quality = parseQuality(options.quality ?? 'balanced') ?? 'balanced';
        const result = await withInterruptCancellation((signal) =>
          regeneratePresentationOnly(runDir, {
            projectPath,
            outDir: resolve(options.out),
            format,
            quality,
            ...(options.replace === true ? { replace: true } : {}),
            signal,
            onProgress: (message, fraction) => {
              if (fraction !== undefined) runtime.progress(message, fraction);
              else if (options.json !== true) runtime.info(message);
            },
          }),
        );
        if (options.json === true) {
          // In CI mode the envelope is the only document on stdout.
          if (!runtime.ci) console.log(JSON.stringify(result, null, 2));
        } else {
          runtime.info(`Reused ${result.reusedFrames} recorded frame(s) without browser capture.`);
          runtime.info(`Run: ${result.runDir}`);
          runtime.info(`Video: ${result.videoPath}`);
          runtime.info(`Provenance: ${result.provenancePath}`);
        }
        runtime.report('regenerate-presentation', { ok: true, result });
      },
    );

  program
    .command('captions <input>')
    .description('Export an SRT or WebVTT caption sidecar from a run or composition')
    .option('--format <format>', 'caption format: srt | vtt')
    .option('-o, --out <file>', 'output caption file')
    .action((input: string, options: { format?: string; out?: string }) => {
      const format = parseCaptionFormatOption(options.format);
      const result = writeCaptionSidecar(resolve(input), {
        ...(format === undefined ? {} : { format }),
        ...(options.out === undefined ? {} : { outputPath: resolve(options.out) }),
      });
      runtime.info(`\nWrote ${result.count} caption cue(s) to ${result.output}`);
      runtime.report('captions', {
        ok: true,
        result: { output: result.output, format: result.format, cues: result.count },
      });
    });

  program
    .command('compose <file>')
    .description('Render a multi-clip composition document (experimental, ADR 0006)')
    .option('-o, --out <file>', 'output video file', 'composition.mp4')
    .action(async (file: string, options: { out: string }) => {
      const composition = experimentalCompose.readComposition(resolve(file));
      runtime.progress('Composing clips', 0);
      const result = await withInterruptCancellation((signal) =>
        experimentalCompose.exportComposition(composition, {
          outputPath: resolve(options.out),
          signal,
          onProgress: (fraction) => runtime.progress('Composing clips', fraction),
        }),
      );
      runtime.info(
        `\nComposed ${result.frames} frames (${(result.durationMs / 1_000).toFixed(1)} s) into ${result.outputPath}`,
      );
      runtime.report('compose', { ok: true, result });
    });

  program
    .command('completions <shell>')
    .description('Print or write a shell completion script (bash, zsh or fish)')
    .option('-o, --out <file>', 'write the script to a file instead of stdout')
    .action((shell: string, options: { out?: string }) => {
      const completionShell: CompletionShell = (() => {
        try {
          return parseCompletionShell(shell);
        } catch (error) {
          return fail(error instanceof Error ? error.message : String(error));
        }
      })();
      const script = generateCompletion(completionShell, buildCompletionModel(program));
      if (options.out !== undefined) {
        const output = resolve(options.out);
        mkdirSync(dirname(output), { recursive: true });
        writeFileSync(output, script);
        runtime.info(`Wrote ${completionShell} completion script to ${output}`);
        runtime.report('completions', {
          ok: true,
          result: { output, shell: completionShell, bytes: Buffer.byteLength(script) },
        });
        return;
      }
      if (runtime.ci) {
        fail('Use --out <file> to write a shell completion script in --ci mode.');
      }
      process.stdout.write(script);
      runtime.report('completions', {
        ok: true,
        result: { shell: completionShell, bytes: Buffer.byteLength(script) },
      });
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
      options: PlanOptions &
        RecordOptions & { name: string; out: string; yes?: boolean; preset?: string },
    ) => {
      runtime.progress(`Planning demonstration for ${url}`);
      const result = await planFromOptions(runtime, url, options);
      printPlan(runtime, result.steps, result.notes);
      const planned = {
        planner: result.planner,
        steps: result.steps,
        notes: result.notes,
        timings: result.timings,
      };

      // CI never prompts: it proceeds like --yes. Without either, a "no" keeps
      // the planned project unwritten and the command successful.
      const approved =
        options.yes === true ||
        runtime.ci ||
        (await askConfirmation(runtime, 'Record this demonstration?'));
      if (!approved) {
        runtime.info('Not recorded. Adjust --goal or --planner and try again.');
        runtime.report('generate', { ok: true, result: { plan: planned, run: null } });
        return;
      }

      const project = buildProject(url, options.name, result.steps);
      const run = await recordFromOptions(runtime, project, options);
      runtime.report('generate', { ok: true, result: { plan: planned, run } });
    },
  );

  addSessionOption(
    addSideEffectOptions(
      program
        .command('present <file>')
        .description('Present a demonstration step by step in a real browser')
        .option('--headless', 'run without a visible browser')
        .option(
          '--allow-consequential-actions',
          'permit clicks the safety policy blocks by default',
        ),
    ),
  ).action(
    async (
      file: string,
      options: SideEffectOptions & {
        headless?: boolean;
        allowConsequentialActions?: boolean;
        storageState?: string;
      },
    ) => {
      const project = readProject(file);
      const sideEffects = sideEffectSettings(options);
      const readline = runtime.interactive
        ? createInterface({ input: process.stdin, output: process.stdout })
        : null;
      // Keep the original error so a safety refusal is classified, not flattened.
      let stepError: unknown;
      try {
        const outcome = await presentProject(project, {
          headed: !options.headless,
          allowConsequentialActions: Boolean(options.allowConsequentialActions),
          storageState: options.storageState,
          ...sideEffects,
          onProgress: (message) => runtime.info(`  ${message}`),
          requestAdvance: async (info) => {
            runtime.info(
              `\n[${info.index}/${info.total}]${info.scene ? ` (${info.scene})` : ''} ${describeStep(info.step)}`,
            );
            if (!readline) {
              // A piped presentation stays watchable; a CI run should not wait.
              if (!runtime.ci) {
                await new Promise((resolveDelay) => setTimeout(resolveDelay, 400));
              }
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
            stepError = error;
            console.error(`Step ${info.index} failed: ${redactDiagnosticText(error.message)}`);
            if (!readline) return false;
            const answer = await readline.question('Continue with the next step? [y/N] ');
            return /^y(es)?$/i.test(answer.trim());
          },
        });

        runtime.info(`\nPresented ${outcome.executed}/${outcome.total} step(s).`);
        if (outcome.stopped) runtime.info('Stopped by the viewer.');
        if (outcome.completed) runtime.info('Presentation complete.');
        if (outcome.failure) {
          console.error(`Failed at step ${outcome.failure.index}: ${outcome.failure.message}`);
          runtime.report('present', {
            ok: false,
            error: stepError ?? new Error(outcome.failure.message),
            result: outcome,
          });
        } else {
          runtime.report('present', { ok: true, result: outcome });
        }
      } finally {
        readline?.close();
      }
    },
  );

  program
    .command('mcp')
    .description('Serve Journey operations over the MCP stdio protocol (optional adapter)')
    .action(async () => {
      // Stdout belongs to the protocol and stdin is the request channel:
      // --ci's "never read stdin, one JSON document" contract cannot apply.
      if (runtime.ci) {
        throw new CliUsageError(
          '"journey mcp" serves the stdio protocol; --ci does not apply to it.',
        );
      }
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
      // A server never reaches the single final document CI mode promises.
      if (runtime.ci) {
        throw new CliUsageError(
          '"journey studio" is a long-running server; --ci does not apply to it.',
        );
      }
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
    .option('--no-frames', 'do not capture or send screen frames to the model')
    .option('--record <dir>', 'opt in: save session frames and timeline into a runs directory')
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
          record?: string;
          out?: string;
          json?: boolean;
        },
      ) => {
        const session = await runAgentCommand(runtime, instruction, options);
        if (options.json) {
          // In CI mode the envelope is the only document on stdout.
          if (!runtime.ci) console.log(JSON.stringify(session, null, 2));
        } else {
          runtime.info(
            `\nSession ${session.id}: ${session.outcome} (${session.entries.length} action(s))`,
          );
          for (const entry of session.entries) {
            if (!('action' in entry)) {
              const { gesture, query, refusal } = entry.refused;
              runtime.info(
                `  ${'grounding'.padEnd(13)} ${'refused'.padEnd(7)} ${entry.result.padEnd(10)} ${gesture} "${query.name}" (${refusal.kind})`,
              );
              continue;
            }
            runtime.info(
              `  ${entry.risk.padEnd(13)} ${entry.decision.padEnd(7)} ${entry.result.padEnd(10)} ${entry.action.kind}`,
            );
          }
        }
        if (options.out) {
          writeFileSync(resolve(options.out), `${JSON.stringify(session, null, 2)}\n`);
          runtime.info(`Wrote ${options.out}`);
        }
        const result = { session, out: options.out ? resolve(options.out) : null };
        if (session.outcome === 'failed') {
          runtime.report('agent', {
            ok: false,
            error: new Error(`Agent session ${session.id} failed.`),
            result,
          });
        } else {
          runtime.report('agent', { ok: true, result });
        }
      },
    );

  program
    .command('doctor [project]')
    .description('Diagnose installation and dependency problems, and validate a project file')
    .action((project?: string) => runDoctor(runtime, project));

  registerVerifyCommands(program, runtime);
  registerDriftCommands(program, runtime);

  const session = program
    .command('session')
    .description('Manage authorized browser sessions (stored locally, never in a project)');

  session
    .command('save <url>')
    .description('Open a browser, sign in, and save the session state')
    .option('-o, --out <file>', 'session file', 'artifacts/sessions/session.json')
    .action(async (url: string, options: { out: string }) => {
      if (runtime.ci) {
        throw new CliUsageError(
          '"journey session save" needs a human sign-in; in CI, reuse a saved session with --storage-state <file>.',
        );
      }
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
        runtime.info('A browser window will open. Sign in, then return here.');
        const saved = await saveAuthorizedSession(url, out, {
          headed: true,
          onOpened: (opened) => runtime.info(`Opened ${opened}`),
          waitForUser: async () => {
            await readline.question(
              'Press Enter when the application shows the signed-in state... ',
            );
          },
        });
        runtime.info(`\nSession saved to ${saved}`);
        runtime.info(
          "This file grants access like a password. Keep it local and never commit it. Deleting it revokes Journey's use; sign out of the application to revoke its session.",
        );
      } finally {
        readline.close();
      }
    });

  session
    .command('project <session>')
    .description('Project a recorded desktop session into a v2 Journey project and run directory')
    .option('--recording <dir>', 'recording directory (default: the session file folder)')
    .option(
      '-o, --out <file>',
      'project file to write (default: artifacts/projects/<session id>.journey.json)',
    )
    .option('--run-dir <dir>', 'runs directory for the projected run', 'artifacts/runs')
    .option('--name <name>', 'project name override')
    .action(
      (
        file: string,
        options: { recording?: string; out?: string; runDir: string; name?: string },
      ) => {
        const sessionPath = resolve(file);
        if (!existsSync(sessionPath)) return fail(`No session file at ${sessionPath}.`);
        let sessionRaw: unknown;
        try {
          sessionRaw = JSON.parse(readFileSync(sessionPath, 'utf8'));
        } catch (error) {
          return fail(`Session file ${sessionPath} is not valid JSON: ${formatError(error)}`);
        }
        let parsed;
        try {
          parsed = parseAgentSession(sessionRaw);
        } catch (error) {
          return fail(`Invalid agent session: ${formatError(error)}`);
        }
        const recordingDir = resolve(options.recording ?? dirname(sessionPath));
        if (
          options.recording === undefined &&
          !existsSync(join(recordingDir, 'recording.json')) &&
          !existsSync(join(recordingDir, 'frames.json'))
        ) {
          return fail(
            `No recording found in ${recordingDir}. Pass --recording <dir> from \`journey agent --record\`.`,
          );
        }
        const out = resolve(
          options.out ?? join('artifacts', 'projects', `${parsed.id}.journey.json`),
        );
        runtime.progress(`Projecting ${parsed.id}`);
        const result = writeDesktopProjection(sessionRaw, recordingDir, {
          outputDir: resolve(options.runDir),
          projectOut: out,
          ...(options.name === undefined ? {} : { name: options.name }),
        });
        runtime.info(
          `\nProjected ${result.frames.length} frame(s) and ${result.project.steps.length} step(s).`,
        );
        runtime.info(`Run: ${result.runDir}`);
        runtime.info(`Project: ${out}`);
        for (const warning of result.warnings) runtime.info(`Warning: ${warning}`);
        runtime.report('session project', {
          ok: true,
          result: {
            runDir: result.runDir,
            project: out,
            steps: result.project.steps.length,
            frames: result.frames.length,
            redaction: result.project.source?.redaction ?? null,
            warnings: result.warnings,
          },
        });
      },
    );

  session
    .command('clear <file>')
    .description('Delete a saved session file (does not sign out the application)')
    .action((file: string) => {
      const path = resolve(file);
      if (!existsSync(path)) return fail(`No session file at ${path}.`);
      unlinkSync(path);
      runtime.info(`Removed ${path}.`);
      runtime.info('Sign out of the application to revoke the session it issued.');
      runtime.report('session clear', { ok: true, result: { removed: path } });
    });
}

interface SideEffectOptions {
  /** Commander maps `--no-side-effects` to `sideEffects === false`. */
  sideEffects?: boolean | undefined;
  /** Repeatable `--allow-request` entries, parsed before any browser starts. */
  allowRequest?: string[] | undefined;
}

interface PlanOptions extends SideEffectOptions {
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

interface RecordOptions extends SideEffectOptions {
  theme?: string | undefined;
  pace?: string | undefined;
  headed?: boolean | undefined;
  allowConsequentialActions?: boolean | undefined;
  /** Authorized session state file for a logged-in application. */
  storageState?: string | undefined;
}

/** Options shared by every command that produces a plan. */
function collectRepeated(value: string, previous: string[] = []): string[] {
  return [...previous, value];
}

function addSideEffectOptions(command: Command): Command {
  return command
    .option(
      '--no-side-effects',
      'block state-changing requests to the application and stop the run (a request heuristic, not a sandbox)',
    )
    .option(
      '--allow-request <request>',
      'allow one state-changing request: "METHOD origin/path" (repeatable; * wildcard in path)',
      collectRepeated,
      [],
    );
}

function sideEffectSettings(options: SideEffectOptions): {
  noSideEffects: boolean;
  allowRequests: string[];
} {
  const allowRequests = options.allowRequest ?? [];
  try {
    parseRequestAllowlist(allowRequests);
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error));
  }
  return { noSideEffects: options.sideEffects === false, allowRequests };
}

function addPlanOptions(command: Command): Command {
  return addSideEffectOptions(command)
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
    .option('--preset <preset>', 'landscape | portrait | square native capture and stage')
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

async function planFromOptions(
  runtime: CliRuntime,
  url: string,
  options: PlanOptions,
): Promise<PlanResult> {
  const sideEffects = sideEffectSettings(options);
  const mode = parsePlannerMode(options.planner);
  const ai = aiProviderFromEnv();
  if (mode === 'ai') discloseAi(runtime, ai);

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
    ...sideEffects,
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
  runtime: CliRuntime,
  projectInput: JourneyProject,
  options: RecordOptions & { out: string; preset?: string },
  skipExport = false,
): Promise<RecordResult> {
  const project = applyPresentationPreset(projectInput, parsePreset(options.preset));
  const sideEffects = sideEffectSettings(options);
  const run = await withInterruptCancellation((signal) =>
    recordProject(project, {
      outputDir: resolve(options.out),
      headed: Boolean(options.headed),
      theme: parseTheme(options.theme),
      pace: parsePace(options.pace),
      allowConsequentialActions: Boolean(options.allowConsequentialActions),
      storageState: options.storageState,
      ...sideEffects,
      skipExport,
      signal,
      onProgress: (message, fraction) => runtime.progress(message, fraction),
    }),
  );
  runtime.info(`\nRun:   ${run.runDir}`);
  if (run.videoPath) runtime.info(`Video: ${run.videoPath}`);
  const timingLine = formatTimings(run.timings);
  if (timingLine) runtime.info(`Timings: ${timingLine}`);
  for (const recovery of run.recoveries) {
    runtime.info(`Recovered: ${recovery.requested} -> ${recovery.recovered} (${recovery.reason})`);
  }
  return run;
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

type TimingsInput = Partial<PlanTimings & RunTimings>;

function formatTimings(timings: TimingsInput | undefined): string {
  if (!timings) return '';
  const parts: string[] = [];
  const add = (label: string, value: number | undefined): void => {
    if (value !== undefined) parts.push(`${label} ${value}ms`);
  };
  add('launch', timings.launchMs);
  add('discovery', timings.discoveryMs);
  add('planning', timings.planningMs);
  add('plan total', timings.planTotalMs);
  add('capture', timings.captureMs);
  if (timings.cacheHit !== undefined) parts.push(`cache ${timings.cacheHit ? 'hit' : 'miss'}`);
  add('cache', timings.cacheMs);
  add('rebuild', timings.rebuildMs);
  add('render', timings.renderMs);
  add('encode', timings.encodeMs);
  add('export', timings.exportMs);
  return parts.join(', ');
}

function printPlan(runtime: CliRuntime, steps: JourneyStep[], notes: string[]): void {
  runtime.info(`\nDemonstration sequence (${steps.length} steps):`);
  steps.forEach((step, index) => {
    runtime.info(`  ${String(index + 1).padStart(2)}. ${describeStep(step)}`);
  });
  for (const note of notes) runtime.info(`\nNote: ${note}`);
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

interface ExecuteBatchOptions {
  loaded: LoadedBatchConfig;
  concurrency: number;
  skipExport: boolean;
  reportFile: string | undefined;
  signal: AbortSignal;
  info: (message: string) => void;
}

/**
 * Record every item of a loaded batch config and optionally write the JSON
 * report. The direct and watch commands share this worker, progress logging
 * and report writing so their recording behavior cannot diverge.
 */
async function executeBatch(options: ExecuteBatchOptions): Promise<BatchReport<RecordResult>> {
  const { loaded, concurrency, skipExport, reportFile, signal, info } = options;
  const report = await runBatch(
    loaded.items,
    (item, context) => {
      const project = readProject(item.projectPath);
      return recordProject(project, {
        outputDir: item.outputDir,
        skipExport,
        signal: context.signal,
        onProgress: (message) => info(`[${item.id}] ${message}`),
      });
    },
    {
      concurrency,
      signal,
      onEvent: (event) => {
        if (event.type === 'complete') {
          info(`Completed ${event.id} in ${(event.elapsedMs / 1_000).toFixed(1)} s`);
        } else if (event.type === 'fail') {
          info(`Failed ${event.id}: ${event.error}`);
        } else if (event.type === 'skip') {
          info(`Skipped ${event.id}: ${event.error}`);
        }
      },
    },
  );
  if (reportFile !== undefined) {
    const reportPath = resolve(reportFile);
    mkdirSync(dirname(reportPath), { recursive: true });
    writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  }
  return report;
}

/**
 * Watch a batch config and its referenced projects. Each debounced change
 * runs one recording cycle at a time through the same executeBatch worker as
 * the direct command. Ctrl+C aborts the active cycle and waits for its
 * browser/encoder cleanup before the command returns.
 */
async function runBatchDriftOnce(
  runtime: CliRuntime,
  loaded: LoadedBatchConfig,
  options: { report?: string; export?: boolean; fullReplay?: boolean },
): Promise<void> {
  const report = await withInterruptCancellation((signal) =>
    runWatchDriftOnce({
      items: loaded.items,
      skipExport: options.export === false,
      forceFullReplay: options.fullReplay === true,
      signal,
      ...(options.report === undefined ? {} : { reportPath: resolve(options.report) }),
      onProgress: (message) => runtime.info(message),
    }),
  );
  if (options.report !== undefined) {
    runtime.info(`Wrote drift cycle report to ${resolve(options.report)}`);
  }
  runtime.info(
    `Drift cycle: ${report.completed} completed, ${report.failed} failed, ${report.skipped} skipped, ${report.driftDetected} requiring review in ${(report.elapsedMs / 1_000).toFixed(1)} s.`,
  );
  for (const item of report.items) {
    if (item.status === 'failed') {
      runtime.info(`[${item.id}] failed: ${item.error ?? 'unknown error'}`);
    } else if (item.status === 'completed') {
      const detail =
        item.outcome === 'drift-detected'
          ? `drift requires review (${item.drift?.classification ?? 'changed'})`
          : item.outcome;
      runtime.info(`[${item.id}] ${item.action}: ${detail}`);
    }
  }
  const ok =
    report.failed === 0 && report.driftDetected === 0 && report.skipped === 0 && !report.cancelled;
  if (!ok) {
    runtime.report('batch', {
      ok: false,
      error: new Error(
        report.cancelled
          ? 'Drift cycle was cancelled.'
          : `Drift cycle finished with ${report.failed} failed, ${report.skipped} skipped and ${report.driftDetected} item(s) requiring review.`,
      ),
      result: report,
    });
  } else {
    runtime.report('batch', { ok: true, result: report });
  }
}

/**
 * Drift-aware watch: observe changes, debounce, compare against existing
 * baselines and regenerate affected media. Baselines are never accepted here;
 * use `journey drift accept` after review.
 */
async function runBatchDriftWatch(
  runtime: CliRuntime,
  configPath: string,
  options: { report?: string; export?: boolean; fullReplay?: boolean; watchPath?: string[] },
): Promise<void> {
  const abort = new AbortController();
  let stopped = false;
  let resolveStop: (() => void) | undefined;
  const stopPromise = new Promise<void>((resolve) => {
    resolveStop = resolve;
  });
  let handle: WatchDriftBatchHandle | undefined;
  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    abort.abort();
    handle?.close();
    resolveStop?.();
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    handle = watchDriftBatch({
      configPath,
      loadItems: () => loadBatchConfig(configPath).items,
      loadWatchPaths: () => loadBatchConfig(configPath).watchPaths,
      extraWatchPaths: (options.watchPath ?? []).map((watchPath) => resolve(watchPath)),
      skipExport: options.export === false,
      forceFullReplay: options.fullReplay === true,
      signal: abort.signal,
      ...(options.report === undefined ? {} : { reportPath: resolve(options.report) }),
      debounceMs: 300,
      onProgress: (message) => runtime.info(`[watch] ${message}`),
      onCycle: (report: WatchDriftCycleReport) => {
        const review = report.driftDetected > 0 ? `, ${report.driftDetected} requiring review` : '';
        const failure = report.error === undefined ? '' : `: ${report.error}`;
        runtime.info(
          `[watch] drift cycle ${report.cycle}: ${report.completed} completed, ${report.failed} failed, ${report.skipped} skipped${review} in ${(report.elapsedMs / 1_000).toFixed(1)} s${failure}`,
        );
        for (const item of report.items) {
          if (item.status === 'failed') {
            runtime.info(`[watch] ${item.id}: failed: ${item.error ?? 'unknown error'}`);
          } else if (item.status === 'completed' && item.action !== 'none') {
            const drift =
              item.outcome === 'drift-detected'
                ? ` (${item.drift?.classification ?? 'changed'}; review needed)`
                : '';
            runtime.info(`[watch] ${item.id}: ${item.action} ${item.outcome}${drift}`);
          }
        }
      },
      onError: (error) =>
        runtime.info(`[watch] ${error instanceof Error ? error.message : String(error)}`),
    });
    const watched = handle.watchedDirectories().length;
    runtime.info(
      `[watch] Watching ${watched} director${watched === 1 ? 'y' : 'ies'} with drift checks. Press Ctrl+C to stop.`,
    );
    await stopPromise;
  } finally {
    handle?.close();
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
    // Wait for browser, encoder and regeneration cleanup of an interrupted cycle.
    await handle?.idle().catch(() => {});
  }
}

async function runBatchWatch(
  runtime: CliRuntime,
  configPath: string,
  options: { report?: string; export?: boolean; watchPath?: string[] },
  concurrencyOverride: number | undefined,
): Promise<void> {
  const abort = new AbortController();
  let stopped = false;
  let resolveStop: (() => void) | undefined;
  const stopPromise = new Promise<void>((resolve) => {
    resolveStop = resolve;
  });
  let watcher: BatchWatcher | undefined;
  let activeCycle: Promise<void> | undefined;
  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    abort.abort();
    watcher?.close();
    resolveStop?.();
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  const cycle = async (label: string): Promise<void> => {
    if (stopped) return;
    let current: LoadedBatchConfig;
    try {
      current = loadBatchConfig(configPath);
    } catch (error) {
      runtime.info(`[watch] ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    const concurrency = concurrencyOverride ?? current.concurrency;
    runtime.info(
      `[watch] ${label}: recording ${current.items.length} project(s) with concurrency ${concurrency}.`,
    );
    const report = await executeBatch({
      loaded: current,
      concurrency,
      skipExport: options.export === false,
      reportFile: options.report,
      signal: abort.signal,
      info: (message) => runtime.info(message),
    });
    runtime.info(
      `[watch] batch complete: ${report.completed} completed, ${report.failed} failed, ${report.skipped} skipped in ${(report.elapsedMs / 1_000).toFixed(1)} s.`,
    );
  };
  const runCycle = (label: string): Promise<void> => {
    const current = cycle(label);
    const tracked = current.finally(() => {
      if (activeCycle === tracked) activeCycle = undefined;
    });
    activeCycle = tracked;
    return tracked;
  };
  try {
    watcher = watchBatchFiles({
      configPath,
      loadProjects: () => loadBatchConfig(configPath).items.map((item) => item.projectPath),
      loadWatchPaths: () => {
        const current = loadBatchConfig(configPath);
        const cliPaths = (options.watchPath ?? []).map((watchPath) => resolve(watchPath));
        return [...current.watchPaths, ...cliPaths];
      },
      debounceMs: 300,
      initialRun: () => runCycle('initial recording'),
      onChange: async (change) => {
        if (stopped) return;
        const changedParts: string[] = [];
        if (change.configChanged) changedParts.push('config');
        if (change.projectPaths.length > 0) changedParts.push('project');
        if (change.watchPaths.length > 0) changedParts.push('application');
        const reason = `${changedParts.length > 0 ? changedParts.join('/') : 'watched'} changed`;
        await runCycle(`${reason} (${change.paths.length} path(s))`);
      },
      onError: (error) =>
        runtime.info(`[watch] ${error instanceof Error ? error.message : String(error)}`),
    });
    const watched = watcher.watchedDirectories().length;
    runtime.info(
      `[watch] Watching ${watched} director${watched === 1 ? 'y' : 'ies'}. Press Ctrl+C to stop.`,
    );
    await stopPromise;
  } finally {
    watcher?.close();
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
    // Wait for browser and encoder cleanup of an interrupted cycle.
    await activeCycle?.catch(() => {});
  }
}

function parseBatchConcurrency(value: string | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_BATCH_CONCURRENCY) {
    return fail(
      `Batch concurrency must be an integer between 1 and ${MAX_BATCH_CONCURRENCY}, got "${value}".`,
    );
  }
  return parsed;
}

function parseProjectSchemaVersion(value: string): ProjectSchemaVersion {
  if (value === '1') return 1;
  if (value === '2') return 2;
  return fail(`Unknown project schema version "${value}". Use 1 or 2.`);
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

function parsePreset(value: string | undefined): PresentationPreset | undefined {
  if (value === undefined) return undefined;
  if (value === 'landscape' || value === 'portrait' || value === 'square') return value;
  return fail(`Unknown preset "${value}". Use landscape, portrait or square.`);
}

/** Apply a native stage + capture viewport preset without changing other settings. */
function applyPresentationPreset(
  project: JourneyProject,
  preset: PresentationPreset | undefined,
): JourneyProject {
  if (preset === undefined) return project;
  const selected = PRESENTATION_PRESETS[preset];
  return projectSchema.parse({
    ...project,
    presentation: {
      ...project.presentation,
      width: selected.width,
      height: selected.height,
      captureViewport: { ...selected.captureViewport },
    },
  });
}

function parseVideoFormat(value: string | undefined): VideoFormat | undefined {
  if (value === undefined) return undefined;
  if (value === 'mp4' || value === 'webm' || value === 'gif') return value;
  return fail(`Unknown format "${value}". Use mp4, webm or gif.`);
}

function parseCaptionFormatOption(value: string | undefined): CaptionFormat | undefined {
  if (value === undefined) return undefined;
  try {
    return parseCaptionFormat(value);
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error));
  }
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

/** Local port: 0 asks the system for a free port; 1-65535 pins one. */
function parsePort(value: string): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) {
    return fail(`--port must be an integer between 0 and 65535, got "${value}".`);
  }
  return parsed;
}

/** One flow's account of what leaves the machine through the AI endpoint. */
interface AiDisclosure {
  /** Short name of the flow, used as the message prefix. */
  flow: string;
  /** Plain description of the payload. */
  payload: string;
  /** What travels unencrypted when plaintext HTTP was explicitly allowed. */
  unencrypted: string;
}

const PLANNER_DISCLOSURE: AiDisclosure = {
  flow: 'AI planner',
  payload:
    'the demonstration objective and the discovered application map (page URLs, titles, headings, landmarks, control labels with roles, states and select options; sensitive URL parameters and values are redacted - no typed values, cookies or screenshots)',
  unencrypted: 'the application map and the API key',
};

const AGENT_DISCLOSURE: AiDisclosure = {
  flow: 'Desktop agent',
  payload:
    'the instruction, open window application names and titles, recent action outcomes and the element target, and a screenshot of the desktop for each proposal - or, when accessibility cannot resolve an element, one screenshot to locate it (typed text is not recorded, but anything visible on screen appears in the screenshot; --no-frames turns every screenshot off)',
  unencrypted: 'the agent context, any screenshot and the API key',
};

/**
 * Tell the user what leaves the machine before an AI request runs. Each flow
 * owns its description so the disclosure cannot drift from the code that sends
 * the payload.
 */
function discloseAi(
  runtime: CliRuntime,
  ai: AiProviderConfig | undefined,
  disclosure: AiDisclosure = PLANNER_DISCLOSURE,
): void {
  if (!ai) {
    const problem = aiProviderConfigProblem();
    if (problem) {
      runtime.info(`${disclosure.flow}: ${problem}`);
      return;
    }
    runtime.info(`${disclosure.flow}: no provider configured; using deterministic planning.`);
    return;
  }
  const { origin, local } = describeAiEndpoint(ai.baseUrl);
  if (origin === null) {
    runtime.info(
      `${disclosure.flow}: sending ${disclosure.payload} to the configured AI provider (JOURNEY_AI_BASE_URL is not a valid URL).`,
    );
    return;
  }
  const issue = aiEndpointIssue(ai.baseUrl);
  if (issue) {
    runtime.info(`${disclosure.flow}: ${issue}`);
    return;
  }
  runtime.info(
    `${disclosure.flow}: sending ${disclosure.payload} to ${origin} (${local ? 'local model endpoint' : 'remote AI provider'}; ${aiProviderName(ai)}).`,
  );
  // The API key travels in the same request: say so when it is not encrypted.
  if (!local && origin.startsWith('http://')) {
    runtime.info(
      `${disclosure.flow}: WARNING: plaintext HTTP was explicitly allowed - ${disclosure.unencrypted} are sent unencrypted.`,
    );
  }
}

function runDoctor(runtime: CliRuntime, projectFile?: string): void {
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

  // Optional AI configuration: unset is fine, a malformed or incomplete one is not.
  const ai = aiProviderFromEnv();
  if (ai) {
    const { origin } = describeAiEndpoint(ai.baseUrl);
    const issue = aiEndpointIssue(ai.baseUrl);
    checks.push({
      name: `AI planner endpoint ${origin ?? `(invalid URL: ${ai.baseUrl})`} (${aiProviderName(ai)})`,
      ok: origin !== null && issue === null,
      hint: issue ?? 'Set the provider endpoint to a valid http(s) URL, or unset the AI variables.',
    });
  } else {
    const problem = aiProviderConfigProblem();
    if (problem) {
      checks.push({
        name: 'AI planner configuration',
        ok: false,
        hint: problem,
      });
    }
  }

  if (projectFile) {
    try {
      const project = readProject(projectFile);
      const issues = validateProject(project);
      for (const issue of issues) {
        runtime.info(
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
    runtime.info(`${check.ok ? 'PASS' : 'FAIL'}  ${check.name}`);
    if (!check.ok && check.hint) runtime.info(`      fix: ${check.hint}`);
  }

  const failing = checks.filter((check) => !check.ok).length;
  if (failing > 0) {
    runtime.report('doctor', {
      ok: false,
      error: new Error(`${failing} check(s) failed.`),
      result: { ok: false, checks },
    });
  } else {
    runtime.report('doctor', { ok: true, result: { ok: true, checks } });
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
  /** Runs directory for opt-in desktop recording. */
  record?: string | undefined;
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
 * one screenshot per proposal unless `--no-frames` is passed. `--no-frames`
 * also disables the pixel fallback, because it sends a screenshot too.
 */
export async function runAgentCommand(
  runtime: CliRuntime,
  instruction: string,
  options: AgentCommandOptions,
) {
  let planner: AgentPlanner;
  let model = { provider: 'script', name: 'scripted' };
  let vision: ModelProvider | undefined;
  let desktopRuntime: DesktopRuntime | undefined;
  let recorder: DesktopRecorder | undefined;
  let surface: DesktopSurface;
  let ax: AxSource | undefined;
  const platform = process.platform;
  const sessionId = `session-${Date.now().toString(36)}`;
  if (options.fake) {
    const fake = new FakeDesktop();
    surface = fake;
    ax = fake;
  } else {
    desktopRuntime = await createDesktopRuntime(platform);
    surface = desktopRuntime.surface;
    ax = desktopRuntime.ax;
  }

  if (options.script) {
    const scriptPath = resolve(options.script);
    if (!existsSync(scriptPath)) fail(`Script file not found: ${scriptPath}.`);
    let proposed: unknown;
    try {
      proposed = JSON.parse(readFileSync(scriptPath, 'utf8')) as unknown;
    } catch (error) {
      return fail(`Script file ${scriptPath} is not valid JSON: ${formatError(error)}`);
    }
    if (!Array.isArray(proposed)) fail('The script must be a JSON array of actions.');
    const queue = [...proposed];
    planner = { propose: async () => queue.shift() };
  } else {
    const ai = aiProviderFromEnv();
    if (!ai) {
      const problem = aiProviderConfigProblem();
      fail(
        problem
          ? `The agent needs a model: ${problem}`
          : 'The agent needs a model. Configure an AI provider (JOURNEY_AI_PROVIDER or JOURNEY_AI_*) or pass --script.',
      );
    }
    discloseAi(runtime, ai, AGENT_DISCLOSURE);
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
    // The same endpoint answers the pixel fallback when accessibility refuses,
    // but only when frames are enabled: --no-frames must keep every screenshot
    // from leaving the machine.
    if (options.frames !== false) vision = provider;
  }

  if (options.record !== undefined) {
    recorder = new DesktopRecorder(surface, {
      outputDir: resolve(options.record),
      sessionId,
    });
  }

  // CI never prompts: without a confirmation callback the policy refuses
  // consequential actions instead (an unattended run).
  const readline = runtime.interactive
    ? createInterface({ input: process.stdin, output: process.stdout })
    : undefined;

  try {
    const session = await runAgentSession({
      sessionId,
      instruction,
      surface,
      planner,
      model,
      platform: agentPlatform(platform),
      ...(ax === undefined ? {} : { ax }),
      ...(vision ? { vision } : {}),
      ...(recorder === undefined ? {} : { recorder }),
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
    if (recorder?.error()) {
      fail(`Recording failed: ${recorder.error()?.message ?? 'unknown error'}`);
    }
    if (recorder?.runDir) runtime.info(`\nRecording saved to ${recorder.runDir}`);
    return session;
  } finally {
    readline?.close();
    desktopRuntime?.dispose();
  }
}

/**
 * Report a user-facing input failure by throwing a classified error. The
 * executable entry point prints the message without a stack trace, maps it to
 * the validation exit code and, in CI mode, writes the JSON error document -
 * which also keeps commands testable in-process.
 */
function fail(message: string): never {
  throw new CliUsageError(message);
}
