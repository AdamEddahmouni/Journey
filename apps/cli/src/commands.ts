import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import {
  agentPlatform,
  aiEndpointIssue,
  analyzePresentationDiagnostics,
  aiProviderFromEnv,
  assessProject,
  buildRegenerationPlan,
  executeRegeneration,
  loadProvenanceFromRun,
  validateRegenerationPlan,
  checkChromium,
  clearDiscoveryCache,
  createDesktopRuntime,
  createModelPlanner,
  createOpenAiCompatibleProvider,
  DEFAULT_EXPLORER_OPTIONS,
  defaultBloodCdpUrl,
  DesktopRecorder,
  ENGINE_CAPABILITIES,
  probeBloodEngine,
  describeAiEndpoint,
  discover,
  experimentalCompose,
  exportRun,
  FakeDesktop,
  MAX_DISCOVERY_CONCURRENCY,
  MINIMUM_NODE_VERSION,
  parseBrowserEngineSelection,
  parseRequestAllowlist,
  plan,
  PlanValidationError,
  probeEngineCapabilities,
  presentProject,
  previewProject,
  recordProject,
  resolveObjectiveProfile,
  resolvePresentationVariant,
  runAgentSession,
  saveAuthorizedSession,
  supportsNodeVersion,
  validateProject,
  type AgentPlanner,
  type AiProviderConfig,
  type BrowserEngineSelection,
  type ComposeStats,
  type ComposeWorkers,
  type AxSource,
  type DesktopRuntime,
  type DesktopSurface,
  type ExportEncoder,
  type ExportQuality,
  type ModelProvider,
  type PlannerMode,
  type Pace,
  type PlanResult,
  type RecordResult,
  type ResolvedBrowserEngine,
  type ThemeName,
  type VideoFormat,
  writeDesktopProjection,
} from '@journey/core';
import {
  DEFAULT_PRESENTATION,
  describeTarget,
  parseAgentSession,
  parseProject,
  projectSchema,
  stepSchema,
  type AgentAction,
  type JourneyProject,
  type JourneyStep,
} from '@journey/protocol';
import type { Command } from 'commander';
import { registerBatchCommand } from './batch-command.js';
import { askConfirmation, CliUsageError, createRuntime, type CliRuntime } from './ci.js';
import { runMcpServer } from './mcp.js';

/**
 * The CLI contract from the MVP specification (section 7.4). Commands are
 * thin shells over the shared core engine.
 */
export function registerCommands(program: Command): void {
  // --ci is a global option; read it lazily because it is parsed after registration.
  const runtime = createRuntime(() => program.opts().ci === true);

  registerBatchCommand(program, runtime);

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

  addEngineOptions(
    program
      .command('discover <url>')
      .description('Inspect an application')
      .option('--goal <goal>', 'application objective for discovery ordering')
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
        '--concurrency <count>',
        'parallel read-only pages to read at once: 1-4 (sequential fallback for probing, sessions, headed or non-Chromium)',
        '1',
      )
      .option('--navigation-timeout <seconds>', 'per-page navigation timeout in seconds', '15')
      .option(
        '--storage-state <file>',
        'authorized browser session state for a logged-in application',
      )
      .option(
        '--discovery-cache <dir>',
        'reuse fresh discovered page maps from this local directory',
      )
      .option(
        '--refresh-discovery',
        'ignore cached pages for this run (fresh pages are still cached)',
      )
      .option('--clear-discovery-cache', 'delete the --discovery-cache directory before this run'),
  ).action(
    async (
      url: string,
      options: SideEffectOptions &
        EngineOptions & {
          goal?: string;
          json?: boolean;
          probeStates?: boolean;
          storageState?: string;
          discoveryCache?: string;
          refreshDiscovery?: boolean;
          clearDiscoveryCache?: boolean;
          maxPages: string;
          maxDepth: string;
          discoveryTimeout: string;
          concurrency: string;
          navigationTimeout: string;
        },
    ) => {
      // --json promises machine-readable output: the progress line would
      // corrupt it, so it is only printed for the human-readable form.
      if (!options.json) runtime.progress(`Discovering ${url}`);
      const sideEffects = sideEffectSettings(options);
      prepareDiscoveryCache(options);
      const concurrency = parseInteger(options.concurrency, 'concurrency', 1);
      if (concurrency > MAX_DISCOVERY_CONCURRENCY) {
        fail(
          `--concurrency must be an integer from 1 to ${MAX_DISCOVERY_CONCURRENCY}, got "${options.concurrency}".`,
        );
      }
      const navigationTimeoutSeconds = parseInteger(
        options.navigationTimeout,
        'navigation-timeout',
        1,
      );
      if (navigationTimeoutSeconds > 120) {
        fail(`--navigation-timeout must be 1 to 120 seconds, got "${options.navigationTimeout}".`);
      }
      const result = await discover(url, {
        ...DEFAULT_EXPLORER_OPTIONS,
        maxPages: parseInteger(options.maxPages, 'max-pages', 1),
        maxDepth: parseInteger(options.maxDepth, 'max-depth', 0),
        timeoutMs: parseInteger(options.discoveryTimeout, 'discovery-timeout', 1) * 1_000,
        ...(concurrency > 1 ? { maxConcurrency: concurrency } : {}),
        navigationTimeoutMs: navigationTimeoutSeconds * 1_000,
        ...(options.probeStates ? { maxProbesPerPage: 4 } : {}),
        ...(options.goal?.trim() ? { objective: options.goal } : {}),
        storageState: options.storageState,
        browserEngine: parseEngine(options.engine),
        bloodCdpUrl: options.bloodCdpUrl,
        ...(options.discoveryCache
          ? { discoveryCache: { dir: resolve(options.discoveryCache) } }
          : {}),
        ...(options.refreshDiscovery ? { refreshDiscovery: true } : {}),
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
          if (diagnostics.cache) {
            const cache = diagnostics.cache;
            runtime.info(
              `  cache: ${cache.hits} hit(s), ${cache.misses} miss(es), ${cache.writes} written${cache.stale > 0 ? `, ${cache.stale} stale` : ''}${cache.invalid > 0 ? `, ${cache.invalid} invalid` : ''}${cache.refreshed > 0 ? `, ${cache.refreshed} refreshed` : ''}`,
            );
          }
          if (diagnostics.parallel) {
            const parallel = diagnostics.parallel;
            runtime.info(
              `  parallel: requested ${parallel.requested}, used ${parallel.concurrency} (per-origin ${parallel.perOriginConcurrency}), ${parallel.workersOpened} worker(s), ${parallel.maxActive} active${parallel.fallbackReason ? `, fallback: ${parallel.fallbackReason}` : ''}`,
            );
          }
          if (diagnostics.objective) {
            const objective = diagnostics.objective;
            runtime.info(
              `  objective: coverage ${Math.round(objective.coverage * 100)}% (${objective.matchedTerms.length}/${objective.terms.length} terms)${objective.missingTerms.length > 0 ? `, missing: ${objective.missingTerms.join(', ')}` : ''}`,
            );
          }
          if (diagnostics.duplicateContent && diagnostics.duplicateContent.length > 0) {
            runtime.info(`  duplicate content: ${diagnostics.duplicateContent.length} group(s)`);
          }
          for (const message of diagnostics.unsupportedInteractions.slice(0, 8)) {
            runtime.info(`  unsupported: ${message}`);
          }
        }
        if (result.engine) {
          runtime.info(`\nEngine: ${result.engine.engine} (${result.engine.reason})`);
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
              workflow: result.workflow ?? null,
              engine: result.engine ?? null,
              objectiveProfile: result.objectiveProfile ?? null,
              outcome: result.outcome ?? null,
            },
            null,
            2,
          ),
        );
        console.error(`Wrote ${options.out}`);
        return;
      }
      printPlan(runtime, result.steps, result.notes, result.engine);
      runtime.info(`\nWrote ${options.out}`);
      runtime.report('plan', {
        ok: true,
        result: {
          out: resolve(options.out),
          planner: result.planner,
          steps: result.steps,
          notes: result.notes,
          browserEngine: result.engine?.engine ?? null,
          browserEngineRequested: result.engine?.requested ?? null,
          browserEngineReason: result.engine?.reason ?? null,
          workflow: result.workflow ?? null,
          objectiveProfile: result.objectiveProfile ?? null,
          outcome: result.outcome ?? null,
        },
      });
    },
  );

  program
    .command('diagnose <project>')
    .description('Analyze presentation geometry, pacing and framing for measurable problems')
    .option('--run <dir>', 'recorded run directory for timeline and frame evidence')
    .option('--json', 'print the diagnostics report as one JSON document')
    .action(async (file: string, options: { run?: string; json?: boolean }) => {
      const project = readProject(file);
      let timeline: unknown;
      let frames: unknown;
      if (options.run !== undefined) {
        const runDir = resolve(options.run);
        const timelinePath = join(runDir, 'timeline.json');
        const framesPath = join(runDir, 'frames.json');
        if (!existsSync(timelinePath) || !existsSync(framesPath)) {
          return fail(`Run directory ${runDir} is missing timeline.json or frames.json.`);
        }
        try {
          timeline = JSON.parse(readFileSync(timelinePath, 'utf8'));
          frames = JSON.parse(readFileSync(framesPath, 'utf8'));
        } catch (error) {
          return fail(`Run ${runDir} has invalid JSON: ${formatError(error)}`);
        }
        if (typeof timeline !== 'object' || timeline === null || !Array.isArray(frames)) {
          return fail(`Run ${runDir} has an invalid timeline or frame manifest shape.`);
        }
      }
      const report = analyzePresentationDiagnostics({
        project,
        ...(timeline === undefined ? {} : { timeline: timeline as never }),
        ...(frames === undefined ? {} : { frames: frames as never }),
      });
      if (options.json && !runtime.ci) {
        console.log(JSON.stringify(report, null, 2));
      } else {
        runtime.info(
          `\nDiagnostics for ${report.project.name}: ${report.summary.total} finding(s) (${report.summary.errors} error, ${report.summary.warnings} warning, ${report.summary.infos} info)`,
        );
        runtime.info(
          `  ${report.summary.deterministicDefects} deterministic defect(s), ${report.summary.heuristicRecommendations} heuristic recommendation(s); evidence: ${report.evaluationStatus}`,
        );
        for (const item of report.diagnostics) {
          const at = item.timestampMs === null ? 'time unknown' : `${item.timestampMs} ms`;
          runtime.info(
            `  [${item.severity}] ${item.kind} (${item.classification}) at ${at}${item.scene ? `, scene ${item.scene}` : ''}: ${item.message}`,
          );
          runtime.info(`    fix: ${item.correctiveAction}`);
        }
        for (const skipped of report.notEvaluated) {
          runtime.info(`  not evaluated: ${skipped.check} - ${skipped.reason}`);
        }
      }
      runtime.report('diagnose', { ok: true, result: report });
    });

  program
    .command('assess <project>')
    .description('Assess scene freshness and regeneration scope without changing recordings')
    .option('--run <dir>', 'recorded run directory (default: the project file directory)')
    .option('--out <file>', 'write the assessment JSON report to this file')
    .option('--plan-out <file>', 'write a read-only regeneration plan for this assessment')
    .option('--json', 'print the assessment report as JSON')
    .option('--no-live', 'skip live application inspection (application checks become unknown)')
    .option('--max-pages <count>', 'live discovery page limit', '10')
    .option('--max-depth <count>', 'live discovery depth limit', '2')
    .option('--timeout <seconds>', 'live discovery timeout in seconds', '60')
    .option('--app-version <version>', 'current application version, when known')
    .action(
      async (
        file: string,
        options: {
          run?: string;
          out?: string;
          planOut?: string;
          json?: boolean;
          live?: boolean;
          maxPages?: string;
          maxDepth?: string;
          timeout?: string;
          appVersion?: string;
        },
      ) => {
        let projectPath = resolve(file);
        if (existsSync(projectPath) && statSync(projectPath).isDirectory()) {
          projectPath = join(projectPath, 'demo.journey.json');
        }
        const project = readProject(projectPath);
        let runDir: string | undefined = options.run ? resolve(options.run) : undefined;
        if (runDir === undefined) {
          const candidate = dirname(projectPath);
          if (
            existsSync(join(candidate, 'run.json')) ||
            existsSync(join(candidate, 'provenance.json')) ||
            existsSync(join(candidate, 'timeline.json'))
          ) {
            runDir = candidate;
          }
        }
        let freshDiscovery: Awaited<ReturnType<typeof discover>> | undefined;
        let discoveryError: string | undefined;
        if (options.live !== false) {
          runtime.progress(`Assessing ${project.name} against ${project.target.url}`);
          try {
            freshDiscovery = await discover(project.target.url, {
              ...DEFAULT_EXPLORER_OPTIONS,
              maxPages: parseInteger(options.maxPages ?? '10', 'max-pages', 1),
              maxDepth: parseInteger(options.maxDepth ?? '2', 'max-depth', 0),
              timeoutMs: parseInteger(options.timeout ?? '60', 'timeout', 1) * 1_000,
              headless: true,
              browserEngine: 'chromium',
            });
          } catch (error) {
            discoveryError = error instanceof Error ? error.message : String(error);
          }
        }
        const assessment = assessProject(project, {
          ...(runDir === undefined ? {} : { runDir }),
          ...(freshDiscovery === undefined ? {} : { freshDiscovery }),
          ...(discoveryError === undefined ? {} : { discoveryError }),
          ...(options.appVersion === undefined ? {} : { applicationVersion: options.appVersion }),
          ...(options.live === false
            ? { noLiveReason: 'live application check skipped (--no-live)' }
            : {}),
        });
        const serialized = `${JSON.stringify(assessment, null, 2)}\n`;
        if (options.out) {
          writeFileSync(resolve(options.out), serialized);
        }
        if (options.planOut) {
          if (runDir === undefined) {
            throw new CliUsageError(
              '--plan-out needs the recorded run (--run <dir> or a project file inside the run folder).',
            );
          }
          const loaded = loadProvenanceFromRun(runDir);
          if (!loaded.document) {
            throw new CliUsageError(
              `Cannot write a regeneration plan: ${loaded.error ?? 'missing provenance.json'}.`,
            );
          }
          const plan = buildRegenerationPlan(project, assessment, loaded.document);
          writeFileSync(
            resolve(options.planOut),
            `${JSON.stringify(plan, null, 2)}
`,
          );
          runtime.info(
            `
Regeneration plan: ${plan.summary.reuseScenes} reuse, ${plan.summary.recaptureScenes} recapture, ${plan.summary.reviewScenes} review, ${plan.summary.blockedScenes} blocked; executable: ${plan.summary.executable ? 'yes' : 'no'}`,
          );
          runtime.info(`Wrote ${options.planOut}`);
        }
        if (options.json && !runtime.ci) {
          console.log(JSON.stringify(assessment, null, 2));
        } else {
          runtime.info(`\nAssessment for ${project.name} (read-only)`);
          runtime.info(
            assessment.provenance.found
              ? `  provenance: run ${assessment.provenance.runId ?? '?'}, version ${assessment.provenance.version}`
              : `  provenance: unavailable (${assessment.provenance.error ?? 'missing'})`,
          );
          runtime.info(
            assessment.application.checked
              ? `  live application: observed ${assessment.application.discovery?.pages ?? 0} page(s)`
              : `  live application: ${assessment.application.error ?? 'not observed'}`,
          );
          if (assessment.presentationOnlyChanges.length > 0) {
            runtime.info(
              `  presentation-only changes (re-render, not recapture): ${assessment.presentationOnlyChanges.join(', ')}`,
            );
          }
          if (!assessment.captureDependencies.ok) {
            runtime.info(
              `  capture dependencies: ${assessment.captureDependencies.issues.join('; ')}`,
            );
          }
          runtime.info('  scenes:');
          for (const scene of assessment.scenes) {
            const flags = [
              scene.reusable ? 'reusable' : 'not reusable',
              scene.requiresRender ? 're-render' : '',
            ]
              .filter(Boolean)
              .join(', ');
            runtime.info(`    ${scene.name}: ${scene.status} (${flags})`);
            for (const reason of scene.reasons) runtime.info(`      - ${reason}`);
          }
          const summary = assessment.summary;
          runtime.info(
            `\n  reuse: ${summary.reusableScenes}/${summary.totalScenes} scene(s), ${summary.reusableMs} ms of ${summary.fullRecaptureMs} ms reusable`,
          );
          runtime.info(
            `  recapture required: ${summary.recaptureRequiredScenes}; review required: ${summary.reviewRequiredScenes}; re-render: ${summary.requiresRenderScenes}; estimated recapture: ${summary.estimatedRecaptureMs} ms`,
          );
          if (options.out) runtime.info(`\nWrote ${options.out}`);
        }
        runtime.report('assess', { ok: true, result: assessment });
      },
    );

  program
    .command('regenerate <plan>')
    .description('Execute an approved regeneration plan into a new run folder')
    .requiredOption('--project <file>', 'original Journey project file')
    .requiredOption('--run <dir>', 'original recorded run directory')
    .requiredOption('--out <dir>', 'new destination directory for the regenerated run')
    .option('--approve', 'confirm the validated plan may recapture and export')
    .option('--format <format>', 'output format: mp4, webm or gif', 'mp4')
    .option('--quality <quality>', 'encoding effort: draft, balanced or high', 'balanced')
    .option('--app-version <version>', 'current application version, when known')
    .option('--json', 'print the regeneration result as JSON')
    .action(
      async (
        planFile: string,
        options: {
          project: string;
          run: string;
          out: string;
          approve?: boolean;
          format?: string;
          quality?: string;
          appVersion?: string;
          json?: boolean;
        },
      ) => {
        const planPath = resolve(planFile);
        if (!existsSync(planPath)) throw new CliUsageError(`Plan file not found: ${planFile}`);
        let rawPlan: unknown;
        try {
          rawPlan = JSON.parse(readFileSync(planPath, 'utf8'));
        } catch (error) {
          throw new CliUsageError(
            `Cannot read plan ${planFile}: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
        const validated = validateRegenerationPlan(rawPlan);
        if (!validated.ok) throw new CliUsageError(`Invalid regeneration plan: ${validated.error}`);
        if (options.approve !== true) {
          throw new CliUsageError(
            'Regeneration needs explicit approval: review the plan, then pass --approve.',
          );
        }
        const format = options.format ?? 'mp4';
        if (!['mp4', 'webm', 'gif'].includes(format)) {
          throw new CliUsageError(`Unknown format "${format}". Use mp4, webm or gif.`);
        }
        const quality = options.quality ?? 'balanced';
        if (!['draft', 'balanced', 'high'].includes(quality)) {
          throw new CliUsageError(`Unknown quality "${quality}". Use draft, balanced or high.`);
        }
        const project = readProject(resolve(options.project));
        runtime.progress(`Regenerating ${project.name} into ${resolve(options.out)}`);
        const result = await executeRegeneration(validated.plan, {
          project,
          runDir: resolve(options.run),
          outputDir: resolve(options.out),
          approve: true,
          format: format as VideoFormat,
          quality: quality as ExportQuality,
          ...(options.appVersion === undefined ? {} : { applicationVersion: options.appVersion }),
          onProgress: (message: string, fraction?: number) => runtime.progress(message, fraction),
        });
        if (options.json && !runtime.ci) {
          console.log(JSON.stringify(result, null, 2));
        } else {
          runtime.info(`
Regenerated ${project.name}`);
          runtime.info(`  reused scenes: ${result.reusedScenes.join(', ') || 'none'}`);
          runtime.info(`  recaptured scenes: ${result.recapturedScenes.join(', ') || 'none'}`);
          runtime.info(
            `  timeline: ${result.timeline.durationMs} ms, ${result.timeline.frames} frames, ${result.timeline.events} events`,
          );
          if (result.outputPath) runtime.info(`  output: ${result.outputPath}`);
          runtime.info(`  run folder: ${result.outputRunDir}`);
          runtime.info('  source recording verified unchanged');
        }
        runtime.report('regenerate', { ok: true, result });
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

  addEngineOptions(
    addSideEffectOptions(
      program
        .command('preview <file>')
        .description('Execute a visible preview')
        .option('--headless', 'run without a visible browser')
        .option(
          '--allow-consequential-actions',
          'permit clicks the safety policy blocks by default',
        )
        .option(
          '--storage-state <file>',
          'authorized browser session state for a logged-in application',
        ),
    ),
  ).action(
    async (
      file: string,
      options: SideEffectOptions &
        EngineOptions & {
          headless?: boolean;
          allowConsequentialActions?: boolean;
          storageState?: string;
        },
    ) => {
      const project = readProject(file);
      const sideEffects = sideEffectSettings(options);
      runtime.progress(`Previewing ${project.name}`);
      const result = await withInterruptCancellation((signal) =>
        previewProject(project, {
          headed: !options.headless,
          allowConsequentialActions: Boolean(options.allowConsequentialActions),
          storageState: options.storageState,
          browserEngine: parseEngine(options.engine),
          bloodCdpUrl: options.bloodCdpUrl,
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
          browserEngine: result.browserEngine ?? null,
          browserEngineRequested: result.browserEngineRequested ?? null,
          browserEngineReason: result.browserEngineReason ?? null,
          browserEngineProbe: result.browserEngineProbe ?? null,
          browserEngineProbeError: result.browserEngineProbeError ?? null,
          ...(result.guard === undefined ? {} : { guard: result.guard }),
        },
      });
    },
  );

  addEngineOptions(
    addSessionOption(
      addSideEffectOptions(
        addRecordingOptions(
          program
            .command('record <file>')
            .description('Execute and capture the demonstration')
            .option('-o, --out <dir>', 'runs directory', 'artifacts/runs')
            .option('--no-export', 'capture only; do not compose a video')
            .option(
              '--capture-viewport <WxH>',
              'browser viewport for recording, e.g. 450x800 for native portrait (default 1920x1080)',
            )
            .option('--device-scale-factor <n>', 'browser device scale factor 1-4 (default 2)'),
        ),
      ),
    ),
  ).action(async (file: string, options: RecordOptions & { out: string; export?: boolean }) => {
    const project = readProject(file);
    const run = await recordFromOptions(runtime, project, options, options.export === false);
    runtime.report('record', { ok: true, result: run });
  });

  program
    .command('export <run>')
    .description('Render an existing recording into MP4, WebM or GIF')
    .option('--theme <theme>', 'light | dark')
    .option('--pace <pace>', 'fast | normal | slow')
    .option('--size <WxH>', 'output size override, e.g. 1280x720')
    .option(
      '--presentation-variant <variant>',
      'presentation preset: apply look and pacing without recapture',
    )
    .option('--format <format>', 'mp4 | webm | gif; a variant default applies when omitted')
    .option('--fps <fps>', 'output frame rate override')
    .option(
      '--quality <quality>',
      'draft | balanced | high; a variant default applies when omitted',
    )
    .option('--encoder <encoder>', 'video encoder: software | qsv | nvenc | auto', 'software')
    .option('--gif-palette <mode>', 'GIF palette: auto | single-pass | two-pass')
    .option('--workers <n>', 'composition threads: auto (default) or 1-8')
    .option('--no-cache', 're-encode instead of reusing an identical cached export')
    .option('-o, --out <file>', 'output video file')
    .action(
      async (
        run: string,
        options: {
          theme?: string;
          pace?: string;
          size?: string;
          presentationVariant?: string;
          format?: string;
          fps?: string;
          quality?: string;
          encoder?: string;
          gifPalette?: string;
          workers?: string;
          cache?: boolean;
          out?: string;
        },
      ) => {
        // Parse every option before touching the run, so a bad value is the error reported.
        let variant: ReturnType<typeof resolvePresentationVariant> | undefined;
        if (options.presentationVariant !== undefined) {
          try {
            variant = resolvePresentationVariant({ variant: options.presentationVariant });
          } catch (error) {
            return fail(error instanceof Error ? error.message : String(error));
          }
        }
        // Precedence: explicit CLI flags > variant defaults > CLI defaults.
        const stage = options.size ? parseStageSize(options.size) : variant?.exportOptions.stage;
        const theme = parseTheme(options.theme) ?? variant?.exportOptions.theme;
        const pace = parsePace(options.pace) ?? variant?.exportOptions.pace;
        const format = parseVideoFormat(options.format) ?? variant?.exportOptions.format ?? 'mp4';
        const quality =
          parseQuality(options.quality) ?? variant?.exportOptions.quality ?? 'balanced';
        const fps = options.fps === undefined ? undefined : parseInteger(options.fps, 'fps', 1);
        const workers = parseComposeWorkers(options.workers);
        const encoder = parseExportEncoder(options.encoder);
        const runDir = resolve(run);
        if (!existsSync(runDir)) fail(`Run directory not found: ${runDir}.`);
        runtime.progress('Composing video', 0);
        let compose: ComposeStats | undefined;
        const output = await withInterruptCancellation((signal) =>
          exportRun(runDir, {
            theme,
            pace,
            stage,
            format,
            fps: fps ?? variant?.exportOptions.fps,
            motion: variant?.exportOptions.motion,
            quality,
            encoder,
            gifPalette: parseGifPalette(options.gifPalette),
            workers,
            cache: options.cache === false ? false : undefined,
            outputPath: options.out ? resolve(options.out) : undefined,
            signal,
            onCache: (hit) => {
              if (hit) runtime.info('Reused a cached export for identical inputs.');
            },
            onStats: (stats) => {
              compose = stats;
            },
            onProgress: (fraction) => runtime.progress('Composing video', fraction),
          }),
        );
        runtime.info(`\nExported ${output}`);
        runtime.report('export', {
          ok: true,
          result: {
            output,
            format,
            quality,
            ...(variant
              ? {
                  presentationVariant: {
                    id: variant.variantId,
                    width: variant.presentation.width,
                    height: variant.presentation.height,
                    theme: variant.presentation.theme,
                    motion: variant.presentation.motion,
                  },
                }
              : {}),
            ...(compose ? { compose } : {}),
          },
        });
      },
    );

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
      runtime.progress(`Planning demonstration for ${url}`);
      const result = await planFromOptions(runtime, url, options);
      printPlan(runtime, result.steps, result.notes, result.engine);
      const planned = {
        planner: result.planner,
        steps: result.steps,
        notes: result.notes,
        browserEngine: result.engine?.engine ?? null,
        browserEngineRequested: result.engine?.requested ?? null,
        browserEngineReason: result.engine?.reason ?? null,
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
            console.error(`Step ${info.index} failed: ${error.message}`);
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
    .option('--engines', 'also probe the Blood Browser CDP endpoint and report engine capabilities')
    .action(async (project: string | undefined, options: { engines?: boolean }) =>
      runDoctor(runtime, project, options?.engines === true),
    );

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

/** Browser-engine selection shared by discovery, planning, preview and recording. */
interface EngineOptions {
  engine?: string | undefined;
  bloodCdpUrl?: string | undefined;
}

function addEngineOptions(command: Command): Command {
  return command
    .option(
      '--engine <engine>',
      'browser engine: chromium (default) | blood (experimental CDP) | auto (Blood for headless discovery/preview when reachable)',
    )
    .option(
      '--blood-cdp-url <url>',
      'Blood Browser CDP discovery URL (default: JOURNEY_BLOOD_CDP_URL or http://127.0.0.1:9222)',
    );
}

function parseEngine(value: string | undefined): BrowserEngineSelection {
  try {
    return parseBrowserEngineSelection(value, '--engine');
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error));
  }
}

/** `--clear-discovery-cache` deletes the configured cache directory first. */
function prepareDiscoveryCache(options: {
  discoveryCache?: string | undefined;
  clearDiscoveryCache?: boolean | undefined;
}): void {
  if (options.clearDiscoveryCache !== true) return;
  const dir = options.discoveryCache;
  if (dir === undefined) {
    return fail('--clear-discovery-cache requires --discovery-cache <dir>.');
  }
  clearDiscoveryCache(resolve(dir));
}

interface PlanOptions extends SideEffectOptions, EngineOptions {
  goal?: string | undefined;
  planner: string;
  maxSteps: string;
  /** Rough demonstration length in seconds. */
  targetDuration?: string | undefined;
  /** Versioned objective profile id (lane B1). */
  objectiveProfile?: string | undefined;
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
  /** Local discovery page cache directory; unset disables the cache. */
  discoveryCache?: string | undefined;
  /** Ignore cached pages for this run. */
  refreshDiscovery?: boolean | undefined;
  /** Delete the `--discovery-cache` directory before planning. */
  clearDiscoveryCache?: boolean | undefined;
}

interface RecordOptions extends SideEffectOptions, EngineOptions {
  theme?: string | undefined;
  pace?: string | undefined;
  headed?: boolean | undefined;
  allowConsequentialActions?: boolean | undefined;
  /** Browser viewport for capture, e.g. 450x800 for native portrait. */
  captureViewport?: string | undefined;
  /** Browser device scale factor 1-4 (default 2). */
  deviceScaleFactor?: string | undefined;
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
  return addEngineOptions(addSideEffectOptions(command))
    .option('--goal <goal>', 'demonstration objective')
    .option(
      '--objective-profile <profile>',
      'objective profile: product-overview, feature-introduction, onboarding-walkthrough, technical-demo, developer-documentation, release-announcement, support-tutorial, sales-demo or short-form-social',
    )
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
    )
    .option('--discovery-cache <dir>', 'reuse fresh discovered page maps from this local directory')
    .option(
      '--refresh-discovery',
      'ignore cached pages for this run (fresh pages are still cached)',
    )
    .option('--clear-discovery-cache', 'delete the --discovery-cache directory before this run');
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

async function planFromOptions(
  runtime: CliRuntime,
  url: string,
  options: PlanOptions,
): Promise<PlanResult> {
  const sideEffects = sideEffectSettings(options);
  prepareDiscoveryCache(options);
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

  if (options.objectiveProfile !== undefined) {
    try {
      resolveObjectiveProfile(options.objectiveProfile);
    } catch (error) {
      return fail(error instanceof Error ? error.message : String(error));
    }
  }
  return plan({
    url,
    goal: options.goal,
    ...(options.objectiveProfile === undefined
      ? {}
      : { objectiveProfile: options.objectiveProfile }),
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
    browserEngine: parseEngine(options.engine),
    bloodCdpUrl: options.bloodCdpUrl,
    ...(options.discoveryCache ? { discoveryCache: { dir: resolve(options.discoveryCache) } } : {}),
    ...(options.refreshDiscovery ? { refreshDiscovery: true } : {}),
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
  project: JourneyProject,
  options: RecordOptions & { out: string },
  skipExport = false,
): Promise<RecordResult> {
  const sideEffects = sideEffectSettings(options);
  const captureViewport = parseCaptureViewport(options.captureViewport);
  const deviceScaleFactor = parseDeviceScaleFactor(options.deviceScaleFactor);
  const capture =
    captureViewport !== undefined || deviceScaleFactor !== undefined
      ? {
          ...(captureViewport !== undefined ? { viewport: captureViewport } : {}),
          ...(deviceScaleFactor !== undefined ? { deviceScaleFactor } : {}),
        }
      : undefined;
  const run = await withInterruptCancellation((signal) =>
    recordProject(project, {
      outputDir: resolve(options.out),
      headed: Boolean(options.headed),
      ...(capture ? { capture } : {}),
      theme: parseTheme(options.theme),
      pace: parsePace(options.pace),
      allowConsequentialActions: Boolean(options.allowConsequentialActions),
      storageState: options.storageState,
      browserEngine: parseEngine(options.engine),
      bloodCdpUrl: options.bloodCdpUrl,
      ...sideEffects,
      skipExport,
      signal,
      onProgress: (message, fraction) => runtime.progress(message, fraction),
    }),
  );
  runtime.info(`\nRun:   ${run.runDir}`);
  if (run.videoPath) runtime.info(`Video: ${run.videoPath}`);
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

function printPlan(
  runtime: CliRuntime,
  steps: JourneyStep[],
  notes: string[],
  engine?: ResolvedBrowserEngine,
): void {
  if (engine) runtime.info(`Engine: ${engine.engine} (${engine.reason})`);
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

function parseComposeWorkers(value: string | undefined): ComposeWorkers | undefined {
  if (value === undefined) return undefined;
  if (value === 'auto') return 'auto';
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 8) {
    return fail(`--workers must be auto or an integer between 1 and 8, got "${value}".`);
  }
  return parsed;
}

function parseExportEncoder(value: string | undefined): ExportEncoder | undefined {
  if (value === undefined) return undefined;
  if (value === 'software' || value === 'qsv' || value === 'nvenc' || value === 'auto') {
    return value;
  }
  return fail(`--encoder must be software, qsv, nvenc or auto, got "${value}".`);
}

function parseStageSize(value: string): { width: number; height: number } {
  const match = /^(\d{2,5})x(\d{2,5})$/i.exec(value.trim());
  if (!match) return fail(`--size must look like 1280x720, got "${value}".`);
  return { width: Number(match[1]), height: Number(match[2]) };
}

function parseCaptureViewport(
  value: string | undefined,
): { width: number; height: number } | undefined {
  if (value === undefined) return undefined;
  const match = /^(\d{2,5})x(\d{2,5})$/i.exec(value.trim());
  if (!match) return fail(`--capture-viewport must look like 450x800, got "${value}".`);
  return { width: Number(match[1]), height: Number(match[2]) };
}

function parseDeviceScaleFactor(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 1 || parsed > 4) {
    return fail(`--device-scale-factor must be a number between 1 and 4, got "${value}".`);
  }
  return parsed;
}

function parseInteger(value: string, option: string, min: number): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < min) {
    return fail(`--${option} must be an integer >= ${min}, got "${value}".`);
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
    `${disclosure.flow}: sending ${disclosure.payload} to ${origin} (${local ? 'local model endpoint' : 'remote AI provider'}).`,
  );
  // The API key travels in the same request: say so when it is not encrypted.
  if (!local && origin.startsWith('http://')) {
    runtime.info(
      `${disclosure.flow}: WARNING: plaintext HTTP was explicitly allowed - ${disclosure.unencrypted} are sent unencrypted.`,
    );
  }
}

async function runDoctor(
  runtime: CliRuntime,
  projectFile?: string,
  engines = false,
): Promise<void> {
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

  // Optional engine report: probing a loopback CDP endpoint is inert, and
  // unreachable Blood is a failed check only because --engines asked for it.
  let engineReport: unknown;
  if (engines) {
    const configuredCdpUrl = defaultBloodCdpUrl();
    const blood = await probeBloodEngine(configuredCdpUrl);
    const bloodDetail = blood.reachable
      ? `${blood.browserVersion ?? 'reachable'}${blood.userAgent ? `; ${blood.userAgent}` : ''}`
      : `unreachable${blood.error ? `: ${blood.error}` : ''}`;
    checks.push({
      name: `Blood Browser over CDP (${blood.cdpUrl}, ${bloodDetail})`,
      ok: blood.reachable,
      hint: 'Start it on loopback in WSL2 or Docker: blood-browser serve --cdp --port=9222 (set JOURNEY_BLOOD_CDP_URL to a loopback URL to override).',
    });

    // Live capability probes run once per engine version (cached locally).
    const probeChromium = chromium.ok
      ? await probeEngineCapabilities({ engine: 'chromium' }).catch((error: unknown) => ({
          error: formatError(error),
        }))
      : null;
    const probeBlood = blood.reachable
      ? await probeEngineCapabilities({ engine: 'blood', cdpUrl: configuredCdpUrl }).catch(
          (error: unknown) => ({ error: formatError(error) }),
        )
      : null;
    for (const [label, probe] of [
      ['Chromium', probeChromium],
      ['Blood', probeBlood],
    ] as const) {
      if (probe === null) continue;
      if ('error' in probe) {
        checks.push({
          name: `${label} capability probe failed`,
          ok: false,
          hint: probe.error,
        });
        continue;
      }
      const failed = probe.checks.filter((check) => !check.ok);
      checks.push({
        name: `${label} capability probe (${probe.checks.length - failed.length}/${probe.checks.length} checks passed${probe.source === 'cache' ? ', cached' : ''}${failed.length > 0 ? `; failed: ${failed.map((check) => check.name).join(', ')}` : ''})`,
        ok: probe.supported,
        hint: 'Run node scripts/probe-capabilities.mjs --refresh for details; results are cached per engine version in JOURNEY_CAPABILITY_CACHE_DIR or the temp dir.',
      });
    }

    engineReport = ENGINE_CAPABILITIES.map((capabilities) => ({
      ...capabilities,
      reachable: capabilities.engine === 'chromium' ? chromium.ok : blood.reachable,
      ...(capabilities.engine === 'chromium'
        ? {
            version:
              probeChromium !== null && !('error' in probeChromium) ? probeChromium.version : null,
            probe: probeChromium,
          }
        : {
            cdpUrl: blood.cdpUrl,
            browserVersion: blood.browserVersion ?? null,
            userAgent: blood.userAgent ?? null,
            version: blood.browserVersion ?? null,
            ...(blood.reachable ? {} : { error: blood.error ?? 'Blood Browser is not reachable.' }),
            probe: probeBlood,
          }),
    }));
    for (const engine of engineReport as Array<{ engine: string; note: string }>) {
      runtime.info(`Engine ${engine.engine}: ${engine.note}`);
    }
  }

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
  const doctorResult = {
    ...(failing > 0 ? { ok: false } : { ok: true }),
    checks,
    ...(engineReport === undefined ? {} : { engines: engineReport }),
  };
  if (failing > 0) {
    runtime.report('doctor', {
      ok: false,
      error: new Error(`${failing} check(s) failed.`),
      result: doctorResult,
    });
  } else {
    runtime.report('doctor', { ok: true, result: doctorResult });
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
      fail(
        'The agent needs a model. Configure an OpenAI-compatible endpoint (JOURNEY_AI_*) or pass --script.',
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
