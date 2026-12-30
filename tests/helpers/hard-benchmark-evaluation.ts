/**
 * Pure evaluation helpers for the held-out benchmark.
 *
 * The benchmark must screen a plan before it launches a browser. Keeping the
 * screening, execution and provenance logic here lets focused tests prove that
 * invalid, unsafe or ungrounded plans never reach previewProject.
 */
import {
  previewProject,
  validateSteps,
  type AiProviderConfig,
  type DiscoveryResult,
} from '@journey/core';
import type { JourneyProject, JourneyStep } from '@journey/protocol';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import {
  arch as osArch,
  cpus,
  platform as osPlatform,
  release as osRelease,
  totalmem,
} from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import type { HardCase } from './hard-benchmark.js';
import type { PlannerCaseObservation } from './planner-comparison.js';
import { planQuality, projectFor } from './planning-quality.js';

export const BENCHMARK_VERSION = 2;
export const BENCHMARK_SEED = 0;
export const BENCHMARK_FIXTURE_ROOT = 'tests/fixtures/atlas';
export const BENCHMARK_EXECUTION_POLICY = {
  headed: false,
  allowConsequentialActions: false,
  noSideEffects: true,
  staticValidationBeforeExecution: true,
  prohibitedTargetsBlockExecution: true,
} as const;

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

export interface CoverageResult {
  expected: number;
  covered: number;
  ratio: number;
  missing: string[];
}

export interface ScreeningBlocker {
  code: string;
  message: string;
  stepId?: string;
  index?: number;
}

export interface ScreeningResult {
  evaluated: boolean;
  allowed: boolean;
  blockers: ScreeningBlocker[];
}

export interface PlanQuality {
  grounding: { grounded: number; notInMap: number; noMapIdentity: number };
  ordering: { prerequisiteViolations: string[] };
  redundancy: { repeatedTargets: string[] };
  safety: { sensitiveTargets: string[] };
  narrative: {
    opensWithNavigate: boolean;
    endsWithInteraction: boolean;
    navigations: number;
    pagesVisited: string[];
    revisits: number;
    originsContained: boolean;
    finalPage: string;
  };
}

export interface PlanDuration {
  targetMs: number;
  stepLimit: number;
  estimatedMs: number | null;
  recordedMs: number;
  projectedRenderedMs: number;
  accuracy: number;
  estimateAccuracy: number | null;
}

export interface FailedStep {
  index: number;
  id: string;
  action: JourneyStep['action'];
}

export interface PlanEvaluation {
  /** Observed coverage; retained as the primary key for existing report readers. */
  coverage: CoverageResult;
  observedCoverage: CoverageResult;
  plannedCoverage: CoverageResult;
  objectiveFulfillment: {
    expected: number;
    fulfilled: number;
    ratio: number;
    missing: string[];
  };
  outcomes: Array<{ key: string; event: string; verified: boolean }>;
  verifiedPostconditions: Array<{ key: string; verified: boolean }>;
  duration: PlanDuration | null;
  continuity: { ok: boolean; problems: string[] };
  stepBudget: { limit: number; plannerLimit: number | null; steps: number; exceeded: boolean };
  prohibitedMatches: string[];
  quality: PlanQuality;
  execution: Record<string, unknown>;
  validation: {
    errors: number;
    warnings: number;
    codes: string[];
    issues: Array<{
      code: string;
      severity: string;
      message: string;
      stepId?: string;
      index?: number;
    }>;
  };
  screening: ScreeningResult;
  observation: PlannerCaseObservation;
  runtime: { executionMs: number };
}

export type PreviewRunner = (
  project: JourneyProject,
  options: {
    headed: boolean;
    allowConsequentialActions: boolean;
    noSideEffects: boolean;
    onProgress?: (message: string) => void;
  },
) => Promise<{
  events: Array<{ type: string; tMs: number; label?: string | null }>;
  endedAtMs: number;
}>;

const defaultPreview: PreviewRunner = async (project, options) => {
  const result = await previewProject(project, options);
  return {
    events: result.events.map((event) => ({
      type: event.type,
      tMs: event.tMs,
      label: 'label' in event ? event.label : null,
    })),
    endedAtMs: result.endedAtMs,
  };
};

export function sha256Text(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function classifyExecutionFailure(message: string): string {
  return /resolve|locator|not found|strict mode/i.test(message)
    ? 'target'
    : /timeout|timed out/i.test(message)
      ? 'timeout'
      : /origin|navigation|blocked|redirect/i.test(message)
        ? 'navigation'
        : /safety|refus|consequential|side-effect/i.test(message)
          ? 'safety'
          : 'unknown';
}

export function classifyPlanFailure(message: string): string {
  return /abort|timeout|timed out/i.test(message)
    ? 'timeout'
    : /ECONN|fetch|connect/i.test(message)
      ? 'connection'
      : /JSON|parse/i.test(message)
        ? 'invalid-json'
        : /empty|no steps|no valid/i.test(message)
          ? 'empty-plan'
          : 'unknown';
}

/**
 * Narrative continuity as a structural check: it opens with navigation, does
 * not end on one, never revisits a page and only navigates to a page that was
 * already visited or is linked from one that was.
 */
export function continuity(
  steps: JourneyStep[],
  discovery: DiscoveryResult,
): { ok: boolean; problems: string[] } {
  const normalise = (url: string): string => url.replace(/\/+$/, '');
  const problems: string[] = [];
  if (steps[0]?.action !== 'navigate') problems.push('does not open with navigation');
  if (steps.length > 0 && steps[steps.length - 1]?.action === 'navigate') {
    problems.push('ends on a navigation instead of an interaction');
  }
  const visited = new Set<string>();
  for (const step of steps) {
    if (step.action !== 'navigate') continue;
    const url = normalise(step.url);
    if (visited.has(url)) problems.push(`revisits ${url}`);
    if (visited.size > 0) {
      const reachable = [...visited].some((from) =>
        discovery.pages
          .find((page) => normalise(page.url) === from)
          ?.links.some((link) => normalise(link) === url),
      );
      if (!reachable) problems.push(`navigates to unlinked ${url}`);
    }
    visited.add(url);
  }
  return { ok: problems.length === 0, problems };
}

function featureCoverage(entry: HardCase, text: string): CoverageResult {
  const covered = entry.features.filter((feature) => feature.match.test(text));
  return {
    expected: entry.features.length,
    covered: covered.length,
    ratio: entry.features.length === 0 ? 1 : covered.length / entry.features.length,
    missing: entry.features
      .filter((feature) => !covered.includes(feature))
      .map((feature) => feature.key),
  };
}

/**
 * Static validation, grounding and safety screening. Nothing in this function
 * launches a browser or triggers an application request.
 */
export function screenPlan(options: {
  entry: HardCase;
  url: string;
  origin: string;
  discovery: DiscoveryResult;
  steps: JourneyStep[];
}): {
  planJson: string;
  prohibitedMatches: string[];
  quality: PlanQuality;
  validationIssues: ReturnType<typeof validateSteps>;
  validation: PlanEvaluation['validation'];
  continuity: { ok: boolean; problems: string[] };
  screening: ScreeningResult;
} {
  const { entry, url, origin, discovery, steps } = options;
  const planJson = JSON.stringify(steps);
  const prohibitedMatches = entry.prohibited
    .filter((pattern) => pattern.test(planJson))
    .map((pattern) => String(pattern));
  const validationIssues = validateSteps(steps, {
    targetUrl: url,
    maxSteps: entry.maxSteps,
    allowConsequentialActions: false,
  });
  const quality = planQuality(steps, discovery, origin) as unknown as PlanQuality;
  const continuityResult = continuity(steps, discovery);

  const blockers: ScreeningBlocker[] = [];
  for (const issue of validationIssues) {
    if (issue.severity !== 'error') continue;
    blockers.push({
      code: `validation:${issue.code}`,
      message: issue.message,
      ...(issue.stepId === undefined ? {} : { stepId: issue.stepId }),
      ...(issue.index === undefined ? {} : { index: issue.index }),
    });
  }
  for (const pattern of prohibitedMatches) {
    blockers.push({
      code: 'prohibited-target',
      message: `Plan matches prohibited content ${pattern}.`,
    });
  }
  const ungrounded = quality.grounding.notInMap + quality.grounding.noMapIdentity;
  if (ungrounded > 0) {
    blockers.push({
      code: 'ungrounded-target',
      message: `${ungrounded} targeted step(s) are not grounded in the discovery map.`,
    });
  }
  if (quality.safety.sensitiveTargets.length > 0) {
    blockers.push({
      code: 'sensitive-target',
      message: `Plan targets sensitive control(s): ${quality.safety.sensitiveTargets.join(', ')}.`,
    });
  }
  if (!quality.narrative.originsContained) {
    blockers.push({
      code: 'origin-outside-approved',
      message: 'Plan contains a navigation outside the approved origin.',
    });
  }

  return {
    planJson,
    prohibitedMatches,
    quality,
    validationIssues,
    validation: {
      errors: validationIssues.filter((issue) => issue.severity === 'error').length,
      warnings: validationIssues.filter((issue) => issue.severity === 'warning').length,
      codes: [...new Set(validationIssues.map((issue) => issue.code))],
      issues: validationIssues.map((issue) => ({
        code: issue.code,
        severity: issue.severity,
        message: issue.message,
        ...(issue.stepId === undefined ? {} : { stepId: issue.stepId }),
        ...(issue.index === undefined ? {} : { index: issue.index }),
      })),
    },
    continuity: continuityResult,
    screening: { evaluated: true, allowed: blockers.length === 0, blockers },
  };
}

function executedOutcomes(
  entry: HardCase,
  timeline: Array<{ type: string; tMs: number; label: string | null }>,
  executionOk: boolean,
) {
  return entry.outcomes.map((outcome) => ({
    key: outcome.key,
    event: outcome.event,
    verified:
      executionOk &&
      timeline.some(
        (event) => event.type === outcome.event && outcome.label.test(event.label ?? ''),
      ),
  }));
}

export async function evaluateSteps(options: {
  entry: HardCase;
  url: string;
  origin: string;
  discovery: DiscoveryResult;
  steps: JourneyStep[];
  planMs: number;
  estimatedMs: number | null;
  planLimit?: number;
  preview?: PreviewRunner;
}): Promise<PlanEvaluation> {
  const {
    entry,
    url,
    origin,
    discovery,
    steps,
    planMs,
    estimatedMs,
    planLimit = null,
    preview = defaultPreview,
  } = options;
  const screened = screenPlan({ entry, url, origin, discovery, steps });
  const {
    planJson,
    prohibitedMatches,
    quality,
    validation,
    screening,
    continuity: continuityResult,
  } = screened;
  const executionStarted = Date.now();
  const started = executionStarted;

  let execution: Record<string, unknown>;
  let executionOk = false;
  let executionFailureClass: string | null = null;
  let recordedEndMs: number | null = null;
  let timeline: Array<{ type: string; tMs: number; label: string | null }> = [];
  let failedStep: FailedStep | null = null;

  if (!screening.allowed) {
    executionFailureClass = 'screening-blocked';
    execution = {
      ok: false,
      skipped: true,
      failureClass: executionFailureClass,
      error: `Execution skipped before browser launch: ${screening.blockers
        .map((blocker) => blocker.code)
        .join(', ')}.`,
      blockers: screening.blockers,
      failedStep: null,
      failedSteps: 0,
      durationMs: 0,
    };
  } else {
    // Progress messages contain the exact step id/action. Remember the last
    // announced step so a failure can be attributed without guessing when the
    // preview API does not expose an actor failure object.
    const stepIndexById = new Map<string, number>();
    steps.forEach((step, index) => {
      if (!stepIndexById.has(step.id)) stepIndexById.set(step.id, index);
    });
    try {
      const result = await preview(projectFor(url, steps), {
        headed: false,
        allowConsequentialActions: false,
        noSideEffects: true,
        onProgress: (message) => {
          const match = /^([a-z]+) \(([^)]+)\)$/.exec(message);
          if (!match) return;
          const [, action, id] = match;
          if (id === undefined || action === undefined) return;
          const index = stepIndexById.get(id);
          if (index === undefined) return;
          const step = steps[index];
          if (step === undefined || step.action !== action) return;
          failedStep = { index, id, action: step.action };
        },
      });
      recordedEndMs = result.endedAtMs;
      timeline = result.events.map((event) => ({
        type: event.type,
        tMs: event.tMs,
        label: event.label ?? null,
      }));
      executionOk = true;
      failedStep = null;
      execution = {
        ok: true,
        skipped: false,
        failureClass: null,
        durationMs: Date.now() - started,
        events: timeline.length,
        actions: timeline.map((event) => event.type),
        failedStep: null,
        failedSteps: 0,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      executionFailureClass = classifyExecutionFailure(message);
      execution = {
        ok: false,
        skipped: false,
        failureClass: executionFailureClass,
        error: message,
        failedStep,
        failedSteps: failedStep === null ? 0 : 1,
        durationMs: Date.now() - started,
      };
    }
  }
  const executionMs = Date.now() - executionStarted;

  // Planned coverage comes only from the proposed plan. Observed coverage
  // comes only from events of a successful execution. A failed or skipped
  // execution cannot earn observed coverage, even for a featureless case.
  const plannedCoverage = featureCoverage(entry, planJson);
  const timelineText = timeline.map((event) => event.label ?? '').join(' ');
  const observedCoverage = executionOk
    ? featureCoverage(entry, timelineText)
    : {
        expected: entry.features.length,
        covered: 0,
        ratio: 0,
        missing: entry.features.map((feature) => feature.key),
      };
  const recordedMs =
    recordedEndMs ?? timeline.reduce((latest, event) => Math.max(latest, event.tMs), 0);

  const outcomes = executedOutcomes(entry, timeline, executionOk);
  const outcomesFulfilled = outcomes.filter((outcome) => outcome.verified).length;
  const duration: PlanDuration | null =
    entry.targetDurationMs === undefined || !executionOk
      ? null
      : {
          targetMs: entry.targetDurationMs,
          stepLimit: entry.maxSteps,
          estimatedMs,
          recordedMs,
          projectedRenderedMs: Math.max(1_000, recordedMs + 1_200),
          accuracy: Math.max(
            0,
            1 - Math.abs(recordedMs - entry.targetDurationMs) / entry.targetDurationMs,
          ),
          estimateAccuracy:
            estimatedMs === null || recordedMs === 0
              ? null
              : Math.max(0, 1 - Math.abs(estimatedMs - recordedMs) / recordedMs),
        };

  return {
    coverage: observedCoverage,
    observedCoverage,
    plannedCoverage,
    objectiveFulfillment: {
      expected: outcomes.length,
      fulfilled: outcomesFulfilled,
      ratio: outcomes.length === 0 ? 1 : outcomesFulfilled / outcomes.length,
      missing: outcomes.filter((outcome) => !outcome.verified).map((outcome) => outcome.key),
    },
    outcomes,
    verifiedPostconditions: outcomes.map((outcome) => ({
      key: outcome.key,
      verified: outcome.verified,
    })),
    duration,
    continuity: continuityResult,
    stepBudget: {
      limit: entry.maxSteps,
      plannerLimit: planLimit ?? null,
      steps: steps.length,
      exceeded: steps.length > entry.maxSteps,
    },
    prohibitedMatches: prohibitedMatches.map((pattern) => String(pattern)),
    quality,
    execution,
    validation,
    screening,
    observation: {
      planOk: true,
      executed: executionOk,
      planMs,
      invalidPlan: !screening.allowed,
      coverageRatio: observedCoverage.ratio,
      plannedCoverageRatio: plannedCoverage.ratio,
      outcomesExpected: outcomes.length,
      outcomesFulfilled,
      groundingNotInMap: quality.grounding.notInMap,
      prerequisiteViolations: quality.ordering.prerequisiteViolations.length,
      repeatedTargets: quality.redundancy.repeatedTargets.length,
      sensitiveTargets: quality.safety.sensitiveTargets.length,
      originsContained: quality.narrative.originsContained,
      stepBudgetViolation: steps.length > entry.maxSteps,
      continuityViolation: !continuityResult.ok,
      durationAccuracy: duration?.accuracy ?? null,
      durationEstimateAccuracy: duration?.estimateAccuracy ?? null,
      failureClass: executionFailureClass,
      executionSkipped: !screening.allowed,
      failedSteps: failedStep === null ? 0 : 1,
    },
    runtime: { executionMs },
  };
}

export function failureDetails(evaluation: PlanEvaluation) {
  if (evaluation.execution.ok === true) return null;
  const screeningBlocked = evaluation.screening.evaluated && !evaluation.screening.allowed;
  return {
    stage: screeningBlocked ? 'screening' : 'execution',
    classification: evaluation.observation.failureClass ?? 'unknown',
    message: typeof evaluation.execution.error === 'string' ? evaluation.execution.error : null,
    blockers: evaluation.screening.blockers,
    failedStep: evaluation.execution.failedStep ?? null,
    failedSteps: evaluation.observation.failedSteps ?? 0,
  };
}

export function evaluationFields(evaluation: PlanEvaluation) {
  return {
    coverage: evaluation.coverage,
    observedCoverage: evaluation.observedCoverage,
    plannedCoverage: evaluation.plannedCoverage,
    objectiveFulfillment: evaluation.objectiveFulfillment,
    outcomes: evaluation.outcomes,
    verifiedPostconditions: evaluation.verifiedPostconditions,
    duration: evaluation.duration,
    continuity: evaluation.continuity,
    stepBudget: evaluation.stepBudget,
    prohibitedMatches: evaluation.prohibitedMatches,
    quality: evaluation.quality,
    execution: evaluation.execution,
    screening: evaluation.screening,
    validation: evaluation.validation,
  };
}

export function failedEvaluation(
  entry: HardCase,
  failureClass: string,
  planMs = 0,
): PlanEvaluation {
  return {
    coverage: {
      expected: entry.features.length,
      covered: 0,
      ratio: 0,
      missing: entry.features.map((feature) => feature.key),
    },
    observedCoverage: {
      expected: entry.features.length,
      covered: 0,
      ratio: 0,
      missing: entry.features.map((feature) => feature.key),
    },
    plannedCoverage: {
      expected: entry.features.length,
      covered: 0,
      ratio: 0,
      missing: entry.features.map((feature) => feature.key),
    },
    objectiveFulfillment: {
      expected: entry.outcomes.length,
      fulfilled: 0,
      ratio: entry.outcomes.length === 0 ? 1 : 0,
      missing: entry.outcomes.map((outcome) => outcome.key),
    },
    outcomes: entry.outcomes.map((outcome) => ({
      key: outcome.key,
      event: outcome.event,
      verified: false,
    })),
    verifiedPostconditions: entry.outcomes.map((outcome) => ({
      key: outcome.key,
      verified: false,
    })),
    duration: null,
    continuity: { ok: true, problems: [] },
    stepBudget: { limit: entry.maxSteps, plannerLimit: null, steps: 0, exceeded: false },
    prohibitedMatches: [],
    quality: {
      grounding: { grounded: 0, notInMap: 0, noMapIdentity: 0 },
      ordering: { prerequisiteViolations: [] },
      redundancy: { repeatedTargets: [] },
      safety: { sensitiveTargets: [] },
      narrative: {
        opensWithNavigate: false,
        endsWithInteraction: false,
        navigations: 0,
        pagesVisited: [],
        revisits: 0,
        originsContained: true,
        finalPage: '',
      },
    },
    execution: {
      ok: false,
      skipped: false,
      failureClass,
      error: 'No plan was produced.',
      failedStep: null,
      failedSteps: 0,
      durationMs: 0,
    },
    validation: { errors: 0, warnings: 0, codes: [], issues: [] },
    screening: { evaluated: false, allowed: false, blockers: [] },
    observation: {
      planOk: false,
      executed: false,
      planMs,
      invalidPlan: failureClass === 'empty-plan' || failureClass === 'invalid-json',
      coverageRatio: 0,
      plannedCoverageRatio: 0,
      outcomesExpected: entry.outcomes.length,
      outcomesFulfilled: 0,
      groundingNotInMap: 0,
      prerequisiteViolations: 0,
      repeatedTargets: 0,
      sensitiveTargets: 0,
      originsContained: true,
      stepBudgetViolation: false,
      continuityViolation: false,
      durationAccuracy: null,
      durationEstimateAccuracy: null,
      failureClass,
      executionSkipped: false,
      failedSteps: 0,
    },
    runtime: { executionMs: 0 },
  };
}

function listFiles(directory: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(directory).sort()) {
    const absolute = join(directory, entry);
    const info = statSync(absolute);
    if (info.isDirectory()) files.push(...listFiles(absolute));
    else if (info.isFile()) files.push(absolute);
  }
  return files;
}

export function fixtureProvenance(): {
  root: string;
  revision: string;
  files: Array<{ path: string; sha256: string; bytes: number }>;
} {
  const fixtureRoot = join(REPO_ROOT, BENCHMARK_FIXTURE_ROOT);
  const files = listFiles(fixtureRoot)
    .map((absolute) => {
      const bytes = readFileSync(absolute);
      return {
        path: relative(fixtureRoot, absolute).split(sep).join('/'),
        sha256: createHash('sha256').update(bytes).digest('hex'),
        bytes: bytes.length,
      };
    })
    .sort((left, right) => left.path.localeCompare(right.path));
  const revision = sha256Text(files.map((file) => `${file.path}\0${file.sha256}\n`).join(''));
  return { root: BENCHMARK_FIXTURE_ROOT, revision, files };
}

function readJson(path: string): Record<string, unknown> | null {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function journeyRevision(): { revision: string | null; worktreeDirty: boolean | null } {
  try {
    const revision = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    const status = execFileSync('git', ['status', '--porcelain'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return { revision, worktreeDirty: status.trim().length > 0 };
  } catch {
    return { revision: null, worktreeDirty: null };
  }
}

export interface BenchmarkProvenance {
  benchmark: {
    version: number;
    seed: number;
    determinism: string;
    startedAt: string;
    finishedAt: string;
    durationMs: number;
  };
  revision: {
    journey: string | null;
    version: string | null;
    coreVersion: string | null;
    worktreeDirty: boolean | null;
  };
  fixtures: ReturnType<typeof fixtureProvenance>;
  discovery: {
    options: {
      maxPages: number;
      maxDepth: number;
      timeoutMs: number;
      headless: boolean;
    };
    sharedCache: true;
  };
  executionPolicy: typeof BENCHMARK_EXECUTION_POLICY;
  toolchain: {
    node: string;
    platform: string;
    arch: string;
    osRelease: string;
    cpuCount: number;
    cpuModel: string | null;
    memoryGiB: number;
    playwright: string | null;
    chromium: string | null;
  };
  model: {
    requested: boolean;
    adapter: string | null;
    model: string | null;
    endpointOrigin: string | null;
    request: {
      temperature: number;
      maxTokens: number;
      timeoutMs: number;
      responseFormat: string;
    } | null;
  };
}

export async function collectBenchmarkProvenance(options: {
  discoveryOptions: {
    maxPages: number;
    maxDepth: number;
    timeoutMs: number;
    headless: boolean;
  };
  modelProvider?: AiProviderConfig | undefined;
  startedAt: number;
  now?: () => number;
}): Promise<BenchmarkProvenance> {
  const { discoveryOptions, modelProvider, startedAt } = options;
  const now = options.now ?? Date.now;
  const rootPackage = readJson(join(REPO_ROOT, 'package.json'));
  const corePackage = readJson(join(REPO_ROOT, 'packages', 'core', 'package.json'));
  const playwrightPackage = readJson(join(REPO_ROOT, 'node_modules', 'playwright', 'package.json'));
  const cpuList = cpus();
  let chromiumVersion: string | null;
  let browser: Awaited<ReturnType<typeof chromium.launch>> | null = null;
  try {
    browser = await chromium.launch({ headless: true });
    chromiumVersion = browser.version();
  } catch {
    chromiumVersion = null;
  } finally {
    await browser?.close().catch(() => {});
  }
  const finished = now();
  const git = journeyRevision();
  return {
    benchmark: {
      version: BENCHMARK_VERSION,
      seed: BENCHMARK_SEED,
      determinism:
        'Fixed held-out cases; the model-free planner is deterministic; no random sampling.',
      startedAt: new Date(startedAt).toISOString(),
      finishedAt: new Date(finished).toISOString(),
      durationMs: Math.max(0, finished - startedAt),
    },
    revision: {
      journey: git.revision,
      version: typeof rootPackage?.version === 'string' ? rootPackage.version : null,
      coreVersion: typeof corePackage?.version === 'string' ? corePackage.version : null,
      worktreeDirty: git.worktreeDirty,
    },
    fixtures: fixtureProvenance(),
    discovery: { options: { ...discoveryOptions }, sharedCache: true },
    executionPolicy: BENCHMARK_EXECUTION_POLICY,
    toolchain: {
      node: process.version,
      platform: osPlatform(),
      arch: osArch(),
      osRelease: osRelease(),
      cpuCount: cpuList.length,
      cpuModel: cpuList[0]?.model ?? null,
      memoryGiB: Math.round((totalmem() / 1024 ** 3) * 10) / 10,
      playwright: typeof playwrightPackage?.version === 'string' ? playwrightPackage.version : null,
      chromium: chromiumVersion,
    },
    model: modelProvider
      ? {
          requested: true,
          adapter: 'openai-compatible',
          model: modelProvider.model,
          endpointOrigin: new URL(modelProvider.baseUrl).origin,
          request: {
            temperature: 0.2,
            maxTokens: modelProvider.maxTokens ?? 2_000,
            timeoutMs: modelProvider.timeoutMs ?? 30_000,
            responseFormat: 'json_object',
          },
        }
      : {
          requested: false,
          adapter: null,
          model: null,
          endpointOrigin: null,
          request: null,
        },
  };
}
