import { spawnSync } from 'node:child_process';
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { arch, cpus, platform, release, tmpdir, totalmem } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { computeMediaCacheIdentity, regenerateSelectively, recordProject } from '@journey/core';
import {
  BENCHMARK_APP_REVISION_SOURCE,
  BENCHMARK_APP_REVISION_TARGET,
  BENCHMARK_FIXTURE_SEED,
  computeStats,
  frameDigests,
  makeBenchmarkProject,
  readRegenerationRecord,
  startBenchmarkFixtureServer,
  verifyOutputRun,
  verifySelectiveContinuity,
  type BenchmarkFixtureServer,
  type BenchmarkLayout,
  type BenchmarkScene,
  type BenchmarkProjectOptions,
  type OutputVerification,
  type SelectiveContinuityInput,
  type Stats,
  type VideoInfo,
} from '../helpers/selective-regeneration-benchmark.js';

/**
 * Opt-in paired selective-regeneration benchmark. Runs real Chromium and
 * FFmpeg for paired workloads; skips in the ordinary unit suite. Use the
 * runner for reproducible labels:
 *   pnpm benchmark:selective --label <name> --reps 3 --scenarios small,multiple
 */
const enabled = process.env.JOURNEY_SELECTIVE_BENCH === '1';

type PairedScenarioId =
  | 'small'
  | 'multiple'
  | 'large'
  | 'navigation'
  | 'scroll'
  | 'presentation-fallback'
  | 'viewport-fallback'
  | 'session-fallback'
  | 'reorder-fallback'
  | 'portrait-selective'
  | 'square-selective';
type UtilityScenarioId = 'cancellation' | 'missing-artifacts' | 'cache-invalidation';
type ScenarioId = PairedScenarioId | UtilityScenarioId;

interface PairedScenarioDefinition {
  title: string;
  workload: string;
  sourceLayout: BenchmarkLayout;
  targetLayout: BenchmarkLayout;
  changedScenes: readonly BenchmarkScene[];
  navigationVersion?: boolean;
  scrollOffsetY?: number;
  motion?: 'smooth' | 'none';
  reorderScenes?: boolean;
  sessionState?: boolean;
  expectedMode: 'selective' | 'full-replay';
  expectedRecapturedSceneIds: string[];
  expectedReusedSceneIds: string[];
  expectedFallbackReason?: string;
  performanceClaimEligible: boolean;
}

const PAIRED_SCENARIOS: Record<PairedScenarioId, PairedScenarioDefinition> = {
  small: {
    title: 'Small single-scene change',
    workload: 'Rename one button in the final scene of a four-scene landscape project.',
    sourceLayout: 'landscape',
    targetLayout: 'landscape',
    changedScenes: ['settings'],
    expectedMode: 'selective',
    expectedRecapturedSceneIds: ['settings'],
    expectedReusedSceneIds: ['overview', 'catalog', 'gallery'],
    performanceClaimEligible: true,
  },
  multiple: {
    title: 'Multiple independent changed scenes',
    workload:
      'Update a catalogue heading and rename the settings button; recapture two non-adjacent scenes.',
    sourceLayout: 'landscape',
    targetLayout: 'landscape',
    changedScenes: ['catalog', 'settings'],
    expectedMode: 'selective',
    expectedRecapturedSceneIds: ['catalog', 'settings'],
    expectedReusedSceneIds: ['overview', 'gallery'],
    performanceClaimEligible: true,
  },
  large: {
    title: 'Large all-scene change set',
    workload: 'Change every scene and recapture the whole project; no unaffected scene remains.',
    sourceLayout: 'landscape',
    targetLayout: 'landscape',
    changedScenes: ['overview', 'catalog', 'gallery', 'settings'],
    scrollOffsetY: 180,
    expectedMode: 'selective',
    expectedRecapturedSceneIds: ['overview', 'catalog', 'gallery', 'settings'],
    expectedReusedSceneIds: [],
    performanceClaimEligible: false,
  },
  navigation: {
    title: 'Navigation URL change',
    workload: 'Add a query parameter to the catalogue scene navigation URL only.',
    sourceLayout: 'landscape',
    targetLayout: 'landscape',
    changedScenes: [],
    navigationVersion: true,
    expectedMode: 'selective',
    expectedRecapturedSceneIds: ['catalog'],
    expectedReusedSceneIds: ['overview', 'gallery', 'settings'],
    performanceClaimEligible: true,
  },
  scroll: {
    title: 'Scroll offset change',
    workload: 'Change only the gallery scroll offset; recapture the scroll-dependent scene.',
    sourceLayout: 'landscape',
    targetLayout: 'landscape',
    changedScenes: [],
    scrollOffsetY: 180,
    expectedMode: 'selective',
    expectedRecapturedSceneIds: ['gallery'],
    expectedReusedSceneIds: ['overview', 'catalog', 'settings'],
    performanceClaimEligible: true,
  },
  'presentation-fallback': {
    title: 'Presentation change fallback',
    workload: 'Change motion mode in the target project; the plan must require a full replay.',
    sourceLayout: 'landscape',
    targetLayout: 'landscape',
    changedScenes: ['settings'],
    motion: 'none',
    expectedMode: 'full-replay',
    expectedRecapturedSceneIds: [],
    expectedReusedSceneIds: [],
    expectedFallbackReason: 'project-configuration-changed',
    performanceClaimEligible: false,
  },
  'viewport-fallback': {
    title: 'Viewport change fallback',
    workload:
      'Change the target presentation and capture viewport to portrait 720x1280; the plan must require a full replay.',
    sourceLayout: 'landscape',
    targetLayout: 'portrait',
    changedScenes: ['settings'],
    expectedMode: 'full-replay',
    expectedRecapturedSceneIds: [],
    expectedReusedSceneIds: [],
    expectedFallbackReason: 'project-configuration-changed',
    performanceClaimEligible: false,
  },
  'session-fallback': {
    title: 'Session-state fallback',
    workload:
      'Request regeneration with session state declared; the plan must require a full replay.',
    sourceLayout: 'landscape',
    targetLayout: 'landscape',
    changedScenes: ['settings'],
    sessionState: true,
    expectedMode: 'full-replay',
    expectedRecapturedSceneIds: [],
    expectedReusedSceneIds: [],
    expectedFallbackReason: 'session-state',
    performanceClaimEligible: false,
  },
  'reorder-fallback': {
    title: 'Project reordering fallback',
    workload:
      'Reorder the opening scenes in the target project; structure changes require full replay.',
    sourceLayout: 'landscape',
    targetLayout: 'landscape',
    changedScenes: ['settings'],
    reorderScenes: true,
    expectedMode: 'full-replay',
    expectedRecapturedSceneIds: [],
    expectedReusedSceneIds: [],
    expectedFallbackReason: 'project-structure-changed',
    performanceClaimEligible: false,
  },
  'portrait-selective': {
    title: 'Native portrait selective regeneration',
    workload:
      'Record a 720x1280 portrait source, rename one settings button, recapture only that scene.',
    sourceLayout: 'portrait',
    targetLayout: 'portrait',
    changedScenes: ['settings'],
    expectedMode: 'selective',
    expectedRecapturedSceneIds: ['settings'],
    expectedReusedSceneIds: ['overview', 'catalog', 'gallery'],
    performanceClaimEligible: true,
  },
  'square-selective': {
    title: 'Native square selective regeneration',
    workload:
      'Record a 720x720 square source, rename one settings button, recapture only that scene.',
    sourceLayout: 'square',
    targetLayout: 'square',
    changedScenes: ['settings'],
    expectedMode: 'selective',
    expectedRecapturedSceneIds: ['settings'],
    expectedReusedSceneIds: ['overview', 'catalog', 'gallery'],
    performanceClaimEligible: true,
  },
};

const ALL_SCENARIO_IDS: readonly ScenarioId[] = [
  'small',
  'multiple',
  'large',
  'navigation',
  'scroll',
  'presentation-fallback',
  'viewport-fallback',
  'session-fallback',
  'reorder-fallback',
  'portrait-selective',
  'square-selective',
  'cancellation',
  'missing-artifacts',
  'cache-invalidation',
];
const DEFAULT_SCENARIO_IDS: readonly ScenarioId[] = ['small', 'multiple'];

function parseScenarioSelection(raw: string | undefined): ScenarioId[] {
  const value = (raw ?? '').trim();
  if (value === '' || value === 'default') return [...DEFAULT_SCENARIO_IDS];
  const requested =
    value === 'all' ? [...ALL_SCENARIO_IDS] : value.split(',').map((entry) => entry.trim());
  const invalid = requested.filter((entry) => !ALL_SCENARIO_IDS.includes(entry as ScenarioId));
  if (invalid.length > 0 || requested.length === 0) {
    throw new Error(
      `Unknown benchmark scenario(s): ${invalid.join(', ') || '(empty)'}. Allowed: ${ALL_SCENARIO_IDS.join(', ')} or all.`,
    );
  }
  return requested as ScenarioId[];
}

function parseReps(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === '') return 3;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > 20) {
    throw new Error(`--reps must be an integer from 1 to 20, got "${raw}".`);
  }
  return value;
}

function toolVersion(binary: string): string | null {
  const result = spawnSync(binary, ['-version'], { encoding: 'utf8', timeout: 10_000 });
  if (result.status !== 0) return null;
  return result.stdout.split(/\r?\n/, 1)[0]?.trim() ?? null;
}

interface SourceRecording {
  layout: BenchmarkLayout;
  project: ReturnType<typeof makeBenchmarkProject>;
  runDir: string;
  digests: Map<string, string>;
  wallMs: number;
  media: VideoInfo;
  rawFrames: number;
  videoFrames: number;
}

interface RepRecord {
  rep: number;
  order: ['selective', 'full'] | ['full', 'selective'];
  selective: {
    wallMs: number;
    totalMs: number;
    captureMs: number;
    exportMs: number;
    renderMs: number;
    encodeMs: number;
    reusedFrames: number;
    recapturedFrames: number;
    reusedEvents: number;
    recapturedEvents: number;
    rawFrames: number;
    matchedSourceDigests: number;
    video: VideoInfo;
  };
  full: {
    wallMs: number;
    captureMs: number;
    exportMs: number;
    renderMs: number;
    encodeMs: number;
    rawFrames: number;
    video: VideoInfo;
  };
}

function roundOrZero(value: number | undefined): number {
  return Math.round(value ?? 0);
}

function countMatchedDigests(runDir: string, sourceDigests: Map<string, string>): number {
  const sourceValues = [...sourceDigests.values()];
  return [...frameDigests(runDir).values()].filter((digest) => sourceValues.includes(digest))
    .length;
}

describe.skipIf(!enabled)('selective regeneration paired benchmark', () => {
  let workspace = '';
  let server: BenchmarkFixtureServer;
  const sourceRecordings = new Map<BenchmarkLayout, SourceRecording>();

  beforeAll(async () => {
    server = await startBenchmarkFixtureServer();
    workspace = mkdtempSync(join(tmpdir(), 'journey-selective-bench-'));
  });

  afterAll(async () => {
    await server.close();
    if (process.env.JOURNEY_SELECTIVE_BENCH_KEEP !== '1' && workspace !== '') {
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  async function ensureSource(layout: BenchmarkLayout): Promise<SourceRecording> {
    const existing = sourceRecordings.get(layout);
    if (existing !== undefined) return existing;
    server.setLivePages([]);
    const project = makeBenchmarkProject(server.origin, { layout });
    const outputDir = join(workspace, 'sources', layout);
    const started = performance.now();
    const recorded = await recordProject(project, {
      outputDir,
      pace: 'fast',
      theme: 'dark',
      appRevision: BENCHMARK_APP_REVISION_SOURCE,
      fixtureSeed: BENCHMARK_FIXTURE_SEED,
    });
    const wallMs = Math.round(performance.now() - started);
    const verified = verifyOutputRun({
      runDir: recorded.runDir,
      targetProject: project,
      layout,
      appRevision: BENCHMARK_APP_REVISION_SOURCE,
      fixtureSeed: BENCHMARK_FIXTURE_SEED,
    });
    const source: SourceRecording = {
      layout,
      project,
      runDir: recorded.runDir,
      digests: frameDigests(recorded.runDir),
      wallMs,
      media: verified.media,
      rawFrames: verified.rawFrameCount,
      videoFrames: verified.videoFrameCount,
    };
    sourceRecordings.set(layout, source);
    return source;
  }

  function buildTarget(
    scenario: PairedScenarioDefinition,
  ): ReturnType<typeof makeBenchmarkProject> {
    const options: BenchmarkProjectOptions = {
      layout: scenario.targetLayout,
      changedScenes: scenario.changedScenes,
      ...(scenario.navigationVersion === undefined
        ? {}
        : { navigationVersion: scenario.navigationVersion }),
      ...(scenario.scrollOffsetY === undefined ? {} : { scrollOffsetY: scenario.scrollOffsetY }),
      ...(scenario.motion === undefined ? {} : { motion: scenario.motion }),
      ...(scenario.reorderScenes === undefined ? {} : { reorderScenes: scenario.reorderScenes }),
    };
    return makeBenchmarkProject(server.origin, options);
  }

  async function runPairedScenario(
    scenarioId: PairedScenarioId,
    reps: number,
    scenariosReport: Record<string, unknown>[],
    summary: string[],
    failures: string[],
  ): Promise<void> {
    const scenario = PAIRED_SCENARIOS[scenarioId];
    const source = await ensureSource(scenario.sourceLayout);
    server.setLivePages(scenario.changedScenes);
    const scenarioDir = join(workspace, 'paired', scenarioId);
    mkdirSync(scenarioDir, { recursive: true });
    const records: RepRecord[] = [];
    let failed = false;
    let lastVerification: OutputVerification | null = null;
    let lastChecks: Record<string, boolean> = {};

    for (let rep = 0; rep < reps; rep += 1) {
      if (failed) break;
      const target = buildTarget(scenario);
      const selectiveOut = join(scenarioDir, `rep-${rep}-selective`);
      const fullOutputRoot = join(scenarioDir, `full-rep-${rep}`);
      const selectiveFirst = rep % 2 === 0;
      try {
        const runSelective = async () => {
          const started = performance.now();
          const result = await regenerateSelectively({
            sourceRunDir: source.runDir,
            project: target,
            outDir: selectiveOut,
            appRevision: BENCHMARK_APP_REVISION_TARGET,
            ...(scenario.sessionState === true ? { sessionState: true } : {}),
          });
          return { result, wallMs: Math.round(performance.now() - started) };
        };
        const runFull = async () => {
          const started = performance.now();
          const result = await recordProject(target, {
            outputDir: fullOutputRoot,
            pace: 'fast',
            theme: 'dark',
            appRevision: BENCHMARK_APP_REVISION_TARGET,
            fixtureSeed: BENCHMARK_FIXTURE_SEED,
          });
          return { result, wallMs: Math.round(performance.now() - started) };
        };
        let selectiveRun: {
          result: Awaited<ReturnType<typeof regenerateSelectively>>;
          wallMs: number;
        };
        let fullRun: { result: Awaited<ReturnType<typeof recordProject>>; wallMs: number };
        if (selectiveFirst) {
          selectiveRun = await runSelective();
          fullRun = await runFull();
        } else {
          fullRun = await runFull();
          selectiveRun = await runSelective();
        }
        const selectiveResult = selectiveRun.result;
        const selectiveWallMs = selectiveRun.wallMs;
        const fullResult = fullRun.result;
        const fullWallMs = fullRun.wallMs;

        const regeneration = readRegenerationRecord(selectiveOut);
        const plan = regeneration.plan;
        if (regeneration.mode !== scenario.expectedMode) {
          throw new Error(
            `Expected ${scenario.expectedMode} regeneration, got ${regeneration.mode} (reasons: ${plan.reasons.join(', ')})`,
          );
        }
        if (scenario.expectedMode === 'full-replay') {
          if (plan.mode !== 'full-replay') throw new Error(`Plan mode was ${plan.mode}`);
          if (scenario.expectedFallbackReason !== undefined) {
            if (!plan.reasons.includes(scenario.expectedFallbackReason)) {
              throw new Error(
                `Plan reasons missing ${scenario.expectedFallbackReason}: ${plan.reasons.join(', ')}`,
              );
            }
            if (!(regeneration.fallbackReason ?? '').includes(scenario.expectedFallbackReason)) {
              throw new Error(
                `Fallback reason missing ${scenario.expectedFallbackReason}: ${String(regeneration.fallbackReason)}`,
              );
            }
          }
          if (regeneration.timings.reusedFrames !== 0) {
            throw new Error(
              `Fallback reused ${regeneration.timings.reusedFrames} frames; expected 0.`,
            );
          }
          if (regeneration.timings.recapturedFrames <= 0) {
            throw new Error('Fallback recaptured no frames.');
          }
        } else {
          if (plan.mode !== 'selective') throw new Error(`Plan mode was ${plan.mode}`);
          expect(plan.recapturedSceneIds).toEqual(scenario.expectedRecapturedSceneIds);
          expect(plan.reusedSceneIds).toEqual(scenario.expectedReusedSceneIds);
          expect(regeneration.timings.recapturedScenes).toEqual(plan.recapturedSceneIds);
          if (plan.mediaCacheIdentity !== computeMediaCacheIdentity(source.runDir, target)) {
            throw new Error('Plan media cache identity does not match the recomputed identity.');
          }
          if (scenario.expectedReusedSceneIds.length > 0) {
            if (regeneration.timings.reusedFrames <= 0) {
              throw new Error('Selective regeneration reused no recorded frames.');
            }
            if (regeneration.timings.recapturedFrames <= 0) {
              throw new Error('Selective regeneration recaptured no frames.');
            }
          } else if (regeneration.timings.reusedFrames !== 0) {
            throw new Error(
              `All-scene change reused ${regeneration.timings.reusedFrames} frames; expected 0.`,
            );
          }
        }

        const selVerification = verifyOutputRun({
          runDir: selectiveOut,
          targetProject: target,
          layout: scenario.targetLayout,
          appRevision: BENCHMARK_APP_REVISION_TARGET,
          fixtureSeed: BENCHMARK_FIXTURE_SEED,
          ...(scenario.expectedMode === 'selective' && scenario.expectedReusedSceneIds.length > 0
            ? { sourceDigests: source.digests }
            : {}),
          expectRegeneration: true,
        });
        if (scenario.expectedMode === 'selective') {
          const continuityInput: SelectiveContinuityInput = {
            outputDir: selectiveOut,
            sourceRunDir: source.runDir,
            targetProject: target,
            regeneration,
            sourceDigests: source.digests,
            outputMedia: selVerification.media,
          };
          lastChecks = verifySelectiveContinuity(continuityInput);
        }
        lastVerification = selVerification;

        const fullVerification = verifyOutputRun({
          runDir: fullResult.runDir,
          targetProject: target,
          layout: scenario.targetLayout,
          appRevision: BENCHMARK_APP_REVISION_TARGET,
          fixtureSeed: BENCHMARK_FIXTURE_SEED,
        });

        const partials = readdirSync(scenarioDir).filter((entry) => entry.includes('.partial-'));
        if (partials.length > 0) throw new Error(`Staging leftovers: ${partials.join(', ')}`);

        records.push({
          rep,
          order: selectiveFirst ? ['selective', 'full'] : ['full', 'selective'],
          selective: {
            wallMs: selectiveWallMs,
            totalMs: selectiveResult.timings.totalMs,
            captureMs: selectiveResult.timings.captureMs,
            exportMs: selectiveResult.timings.exportMs,
            renderMs: selectiveResult.timings.renderMs,
            encodeMs: selectiveResult.timings.encodeMs,
            reusedFrames: selectiveResult.timings.reusedFrames,
            recapturedFrames: selectiveResult.timings.recapturedFrames,
            reusedEvents: selectiveResult.timings.reusedEvents,
            recapturedEvents: selectiveResult.timings.recapturedEvents,
            rawFrames: selVerification.rawFrameCount,
            matchedSourceDigests:
              scenario.expectedMode === 'selective'
                ? countMatchedDigests(selectiveOut, source.digests)
                : 0,
            video: selVerification.media,
          },
          full: {
            wallMs: fullWallMs,
            captureMs: roundOrZero(fullResult.timings?.captureMs),
            exportMs: roundOrZero(fullResult.timings?.exportMs),
            renderMs: roundOrZero(fullResult.timings?.renderMs),
            encodeMs: roundOrZero(fullResult.timings?.encodeMs),
            rawFrames: fullVerification.rawFrameCount,
            video: fullVerification.media,
          },
        });
      } catch (error) {
        failed = true;
        failures.push(
          `[${scenarioId} rep ${rep}] ${error instanceof Error ? error.message : String(error)}`,
        );
        break;
      } finally {
        if (process.env.JOURNEY_SELECTIVE_BENCH_KEEP !== '1') {
          rmSync(selectiveOut, { recursive: true, force: true });
          rmSync(fullOutputRoot, { recursive: true, force: true });
        }
      }
    }

    if (failed || records.length === 0) return;

    const selectiveWalls = records.map((record) => record.selective.wallMs);
    const fullWalls = records.map((record) => record.full.wallMs);
    const deltas = records.map((record) => record.full.wallMs - record.selective.wallMs);
    const cold = records[0]!;
    const warm = records.length > 1 ? records.slice(1) : [];
    const stat = (values: number[]): Stats => computeStats(values);
    const phaseStats = (pick: (record: RepRecord) => number, useWarm: boolean) => {
      const subset = useWarm && warm.length > 0 ? warm : records;
      return stat(subset.map(pick));
    };
    const selectiveCapture = phaseStats((record) => record.selective.captureMs, false);
    const fullCapture = phaseStats((record) => record.full.captureMs, false);
    const selectiveExport = phaseStats((record) => record.selective.exportMs, false);
    const fullExport = phaseStats((record) => record.full.exportMs, false);
    const selectiveRender = phaseStats((record) => record.selective.renderMs, false);
    const fullRender = phaseStats((record) => record.full.renderMs, false);
    const selectiveEncode = phaseStats((record) => record.selective.encodeMs, false);
    const fullEncode = phaseStats((record) => record.full.encodeMs, false);
    const medianSelective = computeStats(selectiveWalls).median;
    const medianFull = computeStats(fullWalls).median;
    const observedLower = medianSelective < medianFull;
    const MIN_CLAIM_REPETITIONS = 3;
    const claimEligible =
      scenario.performanceClaimEligible && records.length >= MIN_CLAIM_REPETITIONS;
    const claimNote = !scenario.performanceClaimEligible
      ? 'No performance claim: this workload has no reused scene or is a full-replay fallback.'
      : records.length < MIN_CLAIM_REPETITIONS
        ? `Directional evidence only (${records.length} paired repetition${records.length === 1 ? '' : 's'}); at least ${MIN_CLAIM_REPETITIONS} paired repetitions are required for a performance claim.`
        : observedLower
          ? 'Observed median selective wall time is lower for this paired workload on this machine; see workload limits and variability.'
          : 'Observed median selective wall time is not lower for this workload in this run; make no speedup claim.';
    const medianDelta = computeStats(deltas).median;
    const wallDifferencePercentOfFull =
      medianFull === 0 ? 0 : Math.round((medianDelta / medianFull) * 1000) / 10;
    const lastSelective = records[records.length - 1]!.selective;
    const lastFull = records[records.length - 1]!.full;
    const scenarioReport: Record<string, unknown> = {
      id: scenarioId,
      kind: 'paired',
      title: scenario.title,
      workload: scenario.workload,
      expectedMode: scenario.expectedMode,
      expectedFallbackReason: scenario.expectedFallbackReason ?? null,
      expectedRecapturedSceneIds: scenario.expectedRecapturedSceneIds,
      expectedReusedSceneIds: scenario.expectedReusedSceneIds,
      performanceClaimEligible: claimEligible,
      observedMedianSelectiveLower: observedLower,
      claimNote,
      reps: records.length,
      sourceLayout: scenario.sourceLayout,
      targetLayout: scenario.targetLayout,
      cold: {
        selectiveWallMs: cold.selective.wallMs,
        fullWallMs: cold.full.wallMs,
        selectiveCaptureMs: cold.selective.captureMs,
        fullCaptureMs: cold.full.captureMs,
        selectiveExportMs: cold.selective.exportMs,
        fullExportMs: cold.full.exportMs,
      },
      warm:
        warm.length === 0
          ? null
          : {
              selectiveWallMs: computeStats(warm.map((record) => record.selective.wallMs)),
              fullWallMs: computeStats(warm.map((record) => record.full.wallMs)),
              wallDifferenceMs: computeStats(
                warm.map((record) => record.full.wallMs - record.selective.wallMs),
              ),
            },
      all: {
        selectiveWallMs: computeStats(selectiveWalls),
        fullWallMs: computeStats(fullWalls),
        wallDifferenceMs: computeStats(deltas),
        wallDifferencePercentOfFull,
        selectiveCaptureMs: selectiveCapture,
        fullCaptureMs: fullCapture,
        selectiveExportMs: selectiveExport,
        fullExportMs: fullExport,
        selectiveRenderMs: selectiveRender,
        fullRenderMs: fullRender,
        selectiveEncodeMs: selectiveEncode,
        fullEncodeMs: fullEncode,
        selectiveReusedFrames: computeStats(records.map((record) => record.selective.reusedFrames)),
        selectiveRecapturedFrames: computeStats(
          records.map((record) => record.selective.recapturedFrames),
        ),
        selectiveReusedEvents: computeStats(records.map((record) => record.selective.reusedEvents)),
        selectiveRecapturedEvents: computeStats(
          records.map((record) => record.selective.recapturedEvents),
        ),
      },
      output: {
        selective: {
          codec: lastSelective.video.codec,
          width: lastSelective.video.width,
          height: lastSelective.video.height,
          frameRate: lastSelective.video.frameRate,
          videoFrames: lastSelective.video.frames,
          durationMs: lastSelective.video.durationMs,
          decoded: true,
          rawFrames: lastSelective.rawFrames,
          matchedSourceDigests: lastSelective.matchedSourceDigests,
        },
        full: {
          codec: lastFull.video.codec,
          width: lastFull.video.width,
          height: lastFull.video.height,
          frameRate: lastFull.video.frameRate,
          videoFrames: lastFull.video.frames,
          durationMs: lastFull.video.durationMs,
          decoded: true,
          rawFrames: lastFull.rawFrames,
        },
        verificationChecks: Object.keys(lastChecks).filter((key) => lastChecks[key] === true),
        verificationPassed: lastVerification !== null,
      },
      repetitions: records,
    };
    scenariosReport.push(scenarioReport);

    const allSel = scenarioReport['all'] as Record<string, Stats>;
    summary.push(
      `| ${scenarioId} | ${scenario.expectedMode} | ${records.length} | ${allSel.selectiveWallMs!.median} (${allSel.selectiveWallMs!.min}–${allSel.selectiveWallMs!.max}, MAD ${allSel.selectiveWallMs!.mad}) | ${allSel.fullWallMs!.median} (${allSel.fullWallMs!.min}–${allSel.fullWallMs!.max}, MAD ${allSel.fullWallMs!.mad}) | ${allSel.wallDifferenceMs!.median} | ${cold.selective.wallMs}/${cold.full.wallMs} | ${warm.length === 0 ? 'n/a' : `${computeStats(warm.map((record) => record.selective.wallMs)).median}/${computeStats(warm.map((record) => record.full.wallMs)).median}`} | ${allSel.selectiveCaptureMs!.median}/${allSel.fullCaptureMs!.median} | ${allSel.selectiveExportMs!.median}/${allSel.fullExportMs!.median} | ${lastSelective.reusedFrames}/${lastSelective.recapturedFrames} | ${lastSelective.video.width}x${lastSelective.video.height} decoded |`,
    );
  }

  async function runUtilityScenario(
    scenarioId: UtilityScenarioId,
    scenariosReport: Record<string, unknown>[],
    failures: string[],
  ): Promise<void> {
    try {
      if (scenarioId === 'cancellation') {
        const source = await ensureSource('landscape');
        server.setLivePages(['settings']);
        const target = makeBenchmarkProject(server.origin, { changedScenes: ['settings'] });
        const outDir = join(workspace, 'utility', 'cancellation', 'cancelled-run');
        mkdirSync(join(workspace, 'utility', 'cancellation'), { recursive: true });
        const controller = new AbortController();
        const started = performance.now();
        const pending = regenerateSelectively({
          sourceRunDir: source.runDir,
          project: target,
          outDir,
          appRevision: BENCHMARK_APP_REVISION_TARGET,
          signal: controller.signal,
        });
        setTimeout(() => controller.abort(), 300);
        let rejected = false;
        let message = '';
        try {
          await pending;
        } catch (error) {
          rejected = true;
          message = error instanceof Error ? error.message : String(error);
        }
        const elapsedMs = Math.round(performance.now() - started);
        const staging = readdirSync(join(workspace, 'utility', 'cancellation')).filter((entry) =>
          entry.includes('.partial-'),
        );
        const outputCreated = existsSync(outDir);
        if (!rejected || !/cancel|abort/i.test(message)) {
          throw new Error(
            `Cancellation did not reject with a cancellation error: ${message || 'resolved'}`,
          );
        }
        if (outputCreated) throw new Error('Cancellation created an output directory.');
        if (staging.length > 0) throw new Error(`Cancellation left staging: ${staging.join(', ')}`);
        scenariosReport.push({
          id: 'cancellation',
          kind: 'check',
          title: 'Cancellation during recapture',
          status: 'passed',
          abortAfterMs: 300,
          elapsedMs,
          outputCreated,
          stagingLeftovers: staging.length,
          error: message,
        });
      } else if (scenarioId === 'missing-artifacts') {
        const source = await ensureSource('landscape');
        server.setLivePages(['settings']);
        const target = makeBenchmarkProject(server.origin, { changedScenes: ['settings'] });
        const utilityRoot = join(workspace, 'utility', 'missing-artifacts');
        mkdirSync(utilityRoot, { recursive: true });
        const checks: Array<Record<string, unknown>> = [];
        const runMissing = async (
          name: string,
          prepare: (copyDir: string) => void,
          pattern: RegExp,
        ) => {
          const copyDir = join(utilityRoot, `${name}-source`);
          cpSync(source.runDir, copyDir, { recursive: true });
          prepare(copyDir);
          const outDir = join(utilityRoot, `${name}-out`);
          let message = '';
          let rejected = false;
          try {
            await regenerateSelectively({
              sourceRunDir: copyDir,
              project: target,
              outDir,
              appRevision: BENCHMARK_APP_REVISION_TARGET,
            });
          } catch (error) {
            rejected = true;
            message = error instanceof Error ? error.message : String(error);
          }
          const staging = readdirSync(utilityRoot).filter((entry) => entry.includes('.partial-'));
          const outputCreated = existsSync(outDir);
          if (!rejected || !pattern.test(message)) {
            throw new Error(`${name} did not reject as expected: ${message || 'resolved'}`);
          }
          if (outputCreated || staging.length > 0) {
            throw new Error(
              `${name} created output or staging: ${String(outputCreated)}/${staging.length}`,
            );
          }
          checks.push({ name, rejected, message, outputCreated, stagingLeftovers: staging.length });
        };
        const frames = JSON.parse(
          readFileSync(join(source.runDir, 'frames.json'), 'utf8'),
        ) as Array<{
          file: string;
        }>;
        await runMissing(
          'missing-frame-file',
          (copyDir) => unlinkSync(join(copyDir, 'frames', frames[0]!.file)),
          /Frame file not found/,
        );
        await runMissing(
          'missing-timeline',
          (copyDir) => unlinkSync(join(copyDir, 'timeline.json')),
          /missing timeline\.json/,
        );
        scenariosReport.push({
          id: 'missing-artifacts',
          kind: 'check',
          title: 'Missing source artifacts',
          status: 'passed',
          checks,
        });
      } else {
        const source = await ensureSource('landscape');
        const target = makeBenchmarkProject(server.origin, { changedScenes: ['settings'] });
        const coldStarted = performance.now();
        const identityCold = computeMediaCacheIdentity(source.runDir, target);
        const coldMicroseconds = Math.round((performance.now() - coldStarted) * 1000);
        const warmMicroseconds: number[] = [];
        let stable = true;
        for (let index = 0; index < 25; index += 1) {
          const started = performance.now();
          const identity = computeMediaCacheIdentity(source.runDir, target);
          warmMicroseconds.push(Math.round((performance.now() - started) * 1000));
          if (identity !== identityCold) stable = false;
        }
        const changedTargetIdentity = computeMediaCacheIdentity(
          source.runDir,
          makeBenchmarkProject(server.origin, { changedScenes: ['catalog', 'settings'] }),
        );
        const copyRoot = join(workspace, 'utility', 'cache-invalidation');
        mkdirSync(copyRoot, { recursive: true });
        const frameCopy = join(copyRoot, 'frame-source');
        cpSync(source.runDir, frameCopy, { recursive: true });
        const frames = JSON.parse(readFileSync(join(frameCopy, 'frames.json'), 'utf8')) as Array<{
          file: string;
        }>;
        appendFileSync(join(frameCopy, 'frames', frames[0]!.file), Buffer.from([0]));
        const changedFrameIdentity = computeMediaCacheIdentity(frameCopy, target);
        const timelinePath = join(frameCopy, 'timeline.json');
        const timeline = JSON.parse(readFileSync(timelinePath, 'utf8')) as { endedAtMs: number };
        writeFileSync(
          timelinePath,
          `${JSON.stringify({ ...timeline, endedAtMs: timeline.endedAtMs + 1 })}\n`,
        );
        const changedTimelineIdentity = computeMediaCacheIdentity(frameCopy, target);
        const planStarted = performance.now();
        const planOnly = await regenerateSelectively({
          sourceRunDir: source.runDir,
          project: target,
          outDir: join(copyRoot, 'never-written'),
          planOnly: true,
        });
        const planColdMicroseconds = Math.round((performance.now() - planStarted) * 1000);
        const planWarmMicroseconds: number[] = [];
        for (let index = 0; index < 5; index += 1) {
          const started = performance.now();
          await regenerateSelectively({
            sourceRunDir: source.runDir,
            project: target,
            outDir: join(copyRoot, 'never-written'),
            planOnly: true,
          });
          planWarmMicroseconds.push(Math.round((performance.now() - started) * 1000));
        }
        const checks = {
          stableRepeatedIdentity: stable,
          targetChangeInvalidates: changedTargetIdentity !== identityCold,
          frameChangeInvalidates: changedFrameIdentity !== identityCold,
          timelineChangeInvalidates: changedTimelineIdentity !== changedFrameIdentity,
          planIdentityMatches: planOnly.plan.mediaCacheIdentity === identityCold,
          planOnlyWroteNothing: !existsSync(join(copyRoot, 'never-written')),
        };
        const failedChecks = Object.entries(checks)
          .filter(([, value]) => !value)
          .map(([key]) => key);
        if (failedChecks.length > 0) {
          throw new Error(`Cache invalidation checks failed: ${failedChecks.join(', ')}`);
        }
        scenariosReport.push({
          id: 'cache-invalidation',
          kind: 'check',
          title: 'Cache identity warm/cold and invalidation',
          status: 'passed',
          checks,
          metrics: {
            identityColdMicroseconds: coldMicroseconds,
            identityWarmMicroseconds: computeStats(warmMicroseconds),
            planColdMicroseconds,
            planWarmMicroseconds: computeStats(planWarmMicroseconds),
            identityDigest: identityCold,
          },
        });
      }
    } catch (error) {
      failures.push(`[${scenarioId}] ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  it('measures paired selective regeneration workloads and verifies every output', async () => {
    const scenarioIds = parseScenarioSelection(process.env.JOURNEY_SELECTIVE_BENCH_SCENARIOS);
    const reps = parseReps(process.env.JOURNEY_SELECTIVE_BENCH_REPS);
    const rawLabel =
      (process.env.JOURNEY_SELECTIVE_BENCH_LABEL ?? '').trim() ||
      new Date().toISOString().replace(/[:.]/g, '-');
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(rawLabel) || rawLabel.includes('..')) {
      throw new Error('JOURNEY_SELECTIVE_BENCH_LABEL must be a safe 1-80 character label.');
    }
    const label = rawLabel;
    const outputDir = join(process.cwd(), 'artifacts/benchmarks/selective-regeneration', label);
    mkdirSync(outputDir, { recursive: true });
    const scenariosReport: Record<string, unknown>[] = [];
    const failures: string[] = [];
    const summary: string[] = [];
    const startedAt = new Date().toISOString();

    try {
      for (const scenarioId of scenarioIds) {
        if (scenarioId in PAIRED_SCENARIOS) {
          await runPairedScenario(
            scenarioId as PairedScenarioId,
            reps,
            scenariosReport,
            summary,
            failures,
          );
        } else {
          await runUtilityScenario(scenarioId as UtilityScenarioId, scenariosReport, failures);
        }
      }
    } finally {
      const sourcesReport = [...sourceRecordings.values()].map((source) => ({
        layout: source.layout,
        wallMs: source.wallMs,
        media: source.media,
        rawFrames: source.rawFrames,
        videoFrames: source.videoFrames,
      }));
      const report = {
        schemaVersion: 1,
        kind: 'journey.selective-regeneration-benchmark',
        label,
        createdAt: startedAt,
        finishedAt: new Date().toISOString(),
        environment: {
          node: process.version,
          platform: platform(),
          release: release(),
          arch: arch(),
          cpuCount: cpus().length,
          totalMemoryGiB: Math.round((totalmem() / 1024 ** 3) * 10) / 10,
          ffmpeg: toolVersion('ffmpeg'),
          ffprobe: toolVersion('ffprobe'),
          commit: process.env.JOURNEY_SELECTIVE_BENCH_COMMIT ?? null,
          branch: process.env.JOURNEY_SELECTIVE_BENCH_BRANCH ?? null,
        },
        methodology: {
          sourceRecording:
            'One unmeasured source recording per layout warms Chromium and FFmpeg before measured pairs; source recording wall time is reported separately.',
          cold: 'First measured execution of each mode in this harness process (repetition 0). This is not an OS-cold page-cache measurement.',
          warm: 'Subsequent measured repetitions after the first pair, with order counterbalanced across repetitions (selective first on even reps, full replay first on odd reps).',
          verification:
            'Every output is verified outside the timed region: ffprobe metadata, full ffmpeg decode, frame files and digests, timeline ordering/boundaries, semantic navigation/click sequences, all-passed outcomes, project digest, provenance, cache identity and selective frame/event conservation.',
          metrics:
            'Wall time is measured around regenerateSelectively/recordProject only. Medians, min/max and median absolute deviation (MAD) are reported. No performance claim is made for full-replay fallback or all-scene recapture workloads.',
        },
        scenariosRequested: scenarioIds,
        plannedReps: reps,
        sourceRecordings: sourcesReport,
        scenarios: scenariosReport,
        failures,
      };
      const summaryLines = [
        `# Selective regeneration benchmark — ${label}`,
        '',
        `Generated: ${startedAt}`,
        '',
        '## Environment',
        '',
        `- Node ${process.version}; ${platform()} ${release()} ${arch()}; ${cpus().length} CPUs; ${Math.round((totalmem() / 1024 ** 3) * 10) / 10} GiB RAM`,
        `- FFmpeg: ${toolVersion('ffmpeg') ?? 'unavailable'}`,
        `- FFprobe: ${toolVersion('ffprobe') ?? 'unavailable'}`,
        `- Revision: ${process.env.JOURNEY_SELECTIVE_BENCH_COMMIT ?? 'unrecorded'} (${process.env.JOURNEY_SELECTIVE_BENCH_BRANCH ?? 'unrecorded branch'})`,
        '',
        '## Methodology',
        '',
        '- One unmeasured source recording per layout warms Chromium and FFmpeg before measured pairs; its wall time is reported separately.',
        '- Cold = first measured execution of each mode in this harness process (repetition 0). This is not an OS-cold page-cache measurement.',
        '- Warm = subsequent repetitions with order counterbalanced (selective first on even reps, full replay first on odd reps).',
        '- Verification runs outside the timed region: ffprobe, full ffmpeg decode, frame files/digests, timeline ordering and navigate/click sequences, all-passed outcomes, project digest, provenance, cache identity and selective frame/event conservation.',
        '- Medians, min/max and median absolute deviation (MAD) are reported; no performance claim is made for full-replay fallback or all-scene recapture workloads.',
        '',
        '## Source recordings (warm-up, not timed in pairs)',
        '',
        '| Layout | Wall ms | Video | Raw frames | Video frames |',
        '| --- | ---: | --- | ---: | ---: |',
        ...(sourceRecordings.size === 0
          ? ['| (none recorded) | — | — | — | — |']
          : [...sourceRecordings.values()].map(
              (source) =>
                `| ${source.layout} | ${source.wallMs} | ${source.media.codec} ${source.media.width}x${source.media.height} ${source.media.frameRate} | ${source.rawFrames} | ${source.videoFrames} |`,
            )),
        '',
        '## Paired workloads',
        '',
        '| Scenario | Mode | Reps | Selective wall median (ms) | Full wall median (ms) | Median delta full−selective (ms) | Cold sel/full (ms) | Warm sel/full median (ms) | Capture median sel/full (ms) | Export median sel/full (ms) | Reused/recaptured raw frames | Output |',
        '| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |',
        ...(summary.length === 0
          ? ['| (no paired workloads requested) | — | — | — | — | — | — | — | — | — | — | — |']
          : summary),
        '',
        '## Utility checks',
        '',
      ];
      for (const scenario of scenariosReport) {
        if (scenario['kind'] !== 'check') continue;
        summaryLines.push(
          `- **${String(scenario['id'])}**: ${String(scenario['status'])}${scenario['elapsedMs'] === undefined ? '' : ` (${String(scenario['elapsedMs'])} ms)`}${scenario['checks'] === undefined ? '' : ` — ${JSON.stringify(scenario['checks'])}`}${scenario['metrics'] === undefined ? '' : ` — ${JSON.stringify(scenario['metrics'])}`}`,
        );
      }
      if (!scenariosReport.some((scenario) => scenario['kind'] === 'check')) {
        summaryLines.push('- (no utility checks requested)');
      }
      summaryLines.push('', '## Failures', '');
      if (failures.length === 0) summaryLines.push('None.');
      else for (const failure of failures) summaryLines.push(`- ${failure}`);
      summaryLines.push(
        '',
        '## Limits',
        '',
        '- Warm-up and cold/warm labels describe process-level ordering only; OS page-cache state and host load are not controlled.',
        '- Raw screencast frames are damage-driven, so reuse counts depend on visual activity; static pages can store very few frames.',
        '- Selective regeneration still re-composes and re-encodes the whole video; only browser capture of unaffected scenes is skipped.',
        '- Results are single-machine paired measurements for the stated fixture workload and are not a general speedup guarantee.',
        '- Presentation/viewport/session/reorder changes intentionally fall back to full replay, so those rows compare fallback overhead against direct full replay and make no benefit claim.',
      );
      writeFileSync(join(outputDir, 'benchmark.json'), `${JSON.stringify(report, null, 2)}\n`);
      writeFileSync(join(outputDir, 'summary.md'), `${summaryLines.join('\n')}\n`);
    }

    expect(failures).toEqual([]);
  }, 1_800_000);
});
