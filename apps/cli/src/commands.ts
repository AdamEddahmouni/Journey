import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import {
  aiProviderFromEnv,
  discover,
  exportRun,
  plan,
  previewProject,
  recordProject,
  type AiProviderConfig,
  type PlannerMode,
  type Pace,
  type ThemeName,
} from '@journey/core';
import {
  parseProject,
  projectSchema,
  type ElementTarget,
  type JourneyProject,
  type JourneyStep,
} from '@journey/protocol';
import type { Command } from 'commander';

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
        presentation: {
          width: 1920,
          height: 1080,
          fps: 30,
          theme: 'dark',
          motion: 'smooth',
        },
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
    .action(async (url: string, options: { json?: boolean }) => {
      progress(`Discovering ${url}`);
      const result = await discover(url, {
        maxPages: 10,
        maxDepth: 2,
        timeoutMs: 60_000,
        headless: true,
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
      }
    });

  program
    .command('plan <url>')
    .description('Generate a demonstration sequence')
    .option('--goal <goal>', 'demonstration objective')
    .option('--planner <mode>', 'automatic | ai | manual', 'automatic')
    .option('--max-steps <count>', 'maximum steps', '12')
    .option('-o, --out <file>', 'output project file', 'demo.journey.json')
    .option('--name <name>', 'project name', 'Product demonstration')
    .action(
      async (
        url: string,
        options: { goal?: string; planner: string; maxSteps: string; out: string; name: string },
      ) => {
        const mode = parsePlannerMode(options.planner);
        const ai = aiFromEnv();
        if (mode === 'ai') discloseAi(ai);
        const result = await plan({
          url,
          goal: options.goal,
          mode,
          maxSteps: Number(options.maxSteps),
          ai,
        });
        const project = buildProject(url, options.name, result.steps);
        writeFileSync(resolve(options.out), `${JSON.stringify(project, null, 2)}\n`);
        printPlan(result.steps, result.notes);
        console.log(`\nWrote ${options.out}`);
      },
    );

  program
    .command('validate <file>')
    .description('Validate a project')
    .action((file: string) => {
      const project = readProject(file);
      console.log(
        `Valid project: ${project.name} (${project.steps.length} steps, target ${project.target.url})`,
      );
    });

  program
    .command('preview <file>')
    .description('Execute a visible preview')
    .option('--headless', 'run without a visible browser')
    .option('--allow-consequential-actions', 'permit clicks the safety policy blocks by default')
    .action(
      async (
        file: string,
        options: { headless?: boolean; allowConsequentialActions?: boolean },
      ) => {
        const project = readProject(file);
        progress(`Previewing ${project.name}`);
        await previewProject(project, {
          headed: !options.headless,
          allowConsequentialActions: Boolean(options.allowConsequentialActions),
          onProgress: (message) => console.log(`  ${message}`),
        });
        console.log('Preview complete.');
      },
    );

  program
    .command('record <file>')
    .description('Execute and capture the demonstration')
    .option('-o, --out <dir>', 'runs directory', 'artifacts/runs')
    .option('--theme <theme>', 'light | dark')
    .option('--pace <pace>', 'fast | normal | slow')
    .option('--headed', 'show the browser while recording')
    .option('--allow-consequential-actions', 'permit clicks the safety policy blocks by default')
    .option('--no-export', 'capture only; do not compose a video')
    .action(
      async (
        file: string,
        options: {
          out: string;
          theme?: string;
          pace?: string;
          headed?: boolean;
          allowConsequentialActions?: boolean;
          export?: boolean;
        },
      ) => {
        const project = readProject(file);
        const result = await recordProject(project, {
          outputDir: resolve(options.out),
          headed: Boolean(options.headed),
          theme: parseTheme(options.theme),
          pace: parsePace(options.pace),
          allowConsequentialActions: Boolean(options.allowConsequentialActions),
          skipExport: options.export === false,
          onProgress: progress,
        });
        console.log(`\nRun:   ${result.runDir}`);
        if (result.videoPath) console.log(`Video: ${result.videoPath}`);
      },
    );

  program
    .command('export <run>')
    .description('Render an existing recording into MP4')
    .option('--theme <theme>', 'light | dark')
    .option('--pace <pace>', 'fast | normal | slow')
    .option('-o, --out <file>', 'output video file')
    .action(async (run: string, options: { theme?: string; pace?: string; out?: string }) => {
      progress('Composing video', 0);
      const output = await exportRun(resolve(run), {
        theme: parseTheme(options.theme),
        pace: parsePace(options.pace),
        outputPath: options.out ? resolve(options.out) : undefined,
        onProgress: (fraction) => progress('Composing video', fraction),
      });
      console.log(`\nExported ${output}`);
    });

  program
    .command('generate <url>')
    .description('Generate a plan and, after approval, export a demonstration')
    .option('--goal <goal>', 'demonstration objective')
    .option('--planner <mode>', 'automatic | ai | manual', 'automatic')
    .option('--max-steps <count>', 'maximum steps', '12')
    .option('--name <name>', 'project name', 'Generated demonstration')
    .option('-o, --out <dir>', 'runs directory', 'artifacts/runs')
    .option('--yes', 'record without asking for confirmation')
    .option('--headed', 'show the browser while recording')
    .option('--theme <theme>', 'light | dark')
    .option('--pace <pace>', 'fast | normal | slow')
    .option('--allow-consequential-actions', 'permit clicks the safety policy blocks by default')
    .action(
      async (
        url: string,
        options: {
          goal?: string;
          planner: string;
          maxSteps: string;
          name: string;
          out: string;
          yes?: boolean;
          headed?: boolean;
          theme?: string;
          pace?: string;
          allowConsequentialActions?: boolean;
        },
      ) => {
        progress(`Planning demonstration for ${url}`);
        const mode = parsePlannerMode(options.planner);
        const ai = aiFromEnv();
        if (mode === 'ai') discloseAi(ai);
        const result = await plan({
          url,
          goal: options.goal,
          mode,
          maxSteps: Number(options.maxSteps),
          ai,
        });
        printPlan(result.steps, result.notes);

        if (!options.yes && !(await confirm('Record this demonstration?'))) {
          console.log('Not recorded. Adjust --goal or --planner and try again.');
          return;
        }

        const project = buildProject(url, options.name, result.steps);
        const run = await recordProject(project, {
          outputDir: resolve(options.out),
          headed: Boolean(options.headed),
          theme: parseTheme(options.theme),
          pace: parsePace(options.pace),
          allowConsequentialActions: Boolean(options.allowConsequentialActions),
          onProgress: progress,
        });
        console.log(`\nRun:   ${run.runDir}`);
        if (run.videoPath) console.log(`Video: ${run.videoPath}`);
      },
    );

  program
    .command('studio')
    .description('Launch Studio Lite')
    .option('--port <port>', 'local Studio port', '4317')
    .option('--no-open', 'do not open the browser')
    .action(async (options: { port: string; open?: boolean }) => {
      const { startStudioServer } = await import('@journey/studio/server');
      const handle = await startStudioServer({
        port: Number(options.port),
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
    .command('doctor')
    .description('Diagnose installation and dependency problems')
    .action(runDoctor);
}

function buildProject(url: string, name: string, steps: JourneyStep[]): JourneyProject {
  return projectSchema.parse({
    schemaVersion: 1,
    name,
    target: { url },
    presentation: { width: 1920, height: 1080, fps: 30, theme: 'dark', motion: 'smooth' },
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

function describeTarget(target: ElementTarget): string {
  switch (target.strategy) {
    case 'role':
      return `${target.role} "${target.name}"`;
    case 'label':
      return `label "${target.name}"`;
    case 'heading':
      return `heading "${target.name}"`;
    case 'testId':
      return `test id "${target.value}"`;
    case 'text':
      return `text "${target.text}"`;
    case 'css':
      return `css "${target.selector}"`;
    default:
      return assertNever(target);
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

function aiFromEnv() {
  return aiProviderFromEnv();
}

/**
 * Tell the user what leaves the machine before AI planning runs. The
 * application map contains URLs, titles, headings and control labels - never
 * typed field values, cookies or screenshots.
 */
function discloseAi(ai: AiProviderConfig | undefined): void {
  if (!ai) {
    console.log('AI planner: no provider configured; using deterministic planning.');
    return;
  }
  let endpoint: string | null = null;
  try {
    endpoint = new URL(ai.baseUrl).origin;
  } catch {
    // Malformed JOURNEY_AI_BASE_URL: planning will fall back, but say so.
  }
  if (endpoint === null) {
    console.log(
      'AI planner: sending the discovered application map (page URLs, titles, headings and control labels - no typed values, cookies or screenshots) to the configured AI provider (JOURNEY_AI_BASE_URL is not a valid URL).',
    );
    return;
  }
  const local = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(endpoint);
  console.log(
    `AI planner: sending the discovered application map (page URLs, titles, headings and control labels - no typed values, cookies or screenshots) to ${endpoint} (${local ? 'local model endpoint' : 'remote AI provider'}).`,
  );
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

function runDoctor(): void {
  const checks: Array<{ name: string; ok: boolean }> = [
    {
      name: `Node.js >= 22 (found ${process.versions.node})`,
      ok: Number.parseInt(process.versions.node, 10) >= 22,
    },
    { name: 'FFmpeg available on PATH', ok: hasFfmpeg() },
  ];

  for (const check of checks) {
    console.log(`${check.ok ? 'PASS' : 'FAIL'}  ${check.name}`);
  }

  if (checks.some((check) => !check.ok)) {
    process.exitCode = 1;
  }
}

function hasFfmpeg(): boolean {
  const result = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' });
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

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}
