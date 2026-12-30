/** Shared fixtures, verification and statistics for selective-regeneration benchmarks. */

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { join, resolve } from 'node:path';
import {
  alignRun,
  canonicalJson,
  computeMediaCacheIdentity,
  framePresentationMs,
  projectDigest,
  readRun,
  type RegenerationPlan,
  type RegenerationRecord,
} from '@journey/core';
import { projectSchema, type JourneyProject } from '@journey/protocol';

export type BenchmarkScene = 'overview' | 'catalog' | 'gallery' | 'settings';
export type BenchmarkLayout = 'landscape' | 'portrait' | 'square';

export const BENCHMARK_SCENES: readonly BenchmarkScene[] = [
  'overview',
  'catalog',
  'gallery',
  'settings',
];

export const BENCHMARK_LAYOUTS: Record<
  BenchmarkLayout,
  { width: number; height: number; fps: number; captureViewport: { width: number; height: number } }
> = {
  landscape: {
    width: 1280,
    height: 720,
    fps: 24,
    captureViewport: { width: 1280, height: 720 },
  },
  portrait: {
    width: 720,
    height: 1280,
    fps: 24,
    captureViewport: { width: 720, height: 1280 },
  },
  square: {
    width: 720,
    height: 720,
    fps: 24,
    captureViewport: { width: 720, height: 720 },
  },
};

export interface BenchmarkProjectOptions {
  layout?: BenchmarkLayout;
  changedScenes?: readonly BenchmarkScene[];
  navigationVersion?: boolean;
  scrollOffsetY?: number;
  motion?: 'smooth' | 'none';
  reorderScenes?: boolean;
}

export const BENCHMARK_APP_REVISION_SOURCE = 'benchmark-v1';
export const BENCHMARK_APP_REVISION_TARGET = 'benchmark-v2';
export const BENCHMARK_FIXTURE_SEED = 'selective-benchmark';

/** Four independently navigable scenes; only the final scene contains a click. */
export function makeBenchmarkProject(
  origin: string,
  options: BenchmarkProjectOptions = {},
): JourneyProject {
  const layout = BENCHMARK_LAYOUTS[options.layout ?? 'landscape'];
  const changed = new Set(options.changedScenes ?? []);
  const overview = [
    { id: 'overview-nav', action: 'navigate', url: `${origin}/bench/overview`, scene: 'overview' },
    {
      id: 'overview-assert',
      action: 'assert',
      target: { strategy: 'css', selector: 'h1' },
      text: changed.has('overview') ? 'Overview v2' : 'Overview',
      scene: 'overview',
    },
    { id: 'overview-wait', action: 'wait', durationMs: 120, scene: 'overview' },
  ];
  const catalog = [
    {
      id: 'catalog-nav',
      action: 'navigate',
      url: `${origin}/bench/catalog${options.navigationVersion ? '?rev=2' : ''}`,
      scene: 'catalog',
    },
    {
      id: 'catalog-assert',
      action: 'assert',
      target: { strategy: 'css', selector: 'h1' },
      text: changed.has('catalog') ? 'Catalog v2' : 'Catalog',
      scene: 'catalog',
    },
    { id: 'catalog-wait', action: 'wait', durationMs: 120, scene: 'catalog' },
  ];
  const gallery = [
    { id: 'gallery-nav', action: 'navigate', url: `${origin}/bench/gallery`, scene: 'gallery' },
    {
      id: 'gallery-assert',
      action: 'assert',
      target: { strategy: 'css', selector: 'h1' },
      text: changed.has('gallery') ? 'Gallery v2' : 'Gallery',
      scene: 'gallery',
    },
    {
      id: 'gallery-scroll',
      action: 'scroll',
      target: { strategy: 'css', selector: '#gallery-list' },
      offsetY: options.scrollOffsetY ?? 0,
      scene: 'gallery',
    },
    { id: 'gallery-wait', action: 'wait', durationMs: 120, scene: 'gallery' },
  ];
  const settings = [
    { id: 'settings-nav', action: 'navigate', url: `${origin}/bench/settings`, scene: 'settings' },
    {
      id: 'settings-click',
      action: 'click',
      target: {
        strategy: 'role',
        role: 'button',
        name: changed.has('settings') ? 'Apply settings' : 'Save settings',
      },
      scene: 'settings',
    },
    {
      id: 'settings-assert',
      action: 'assert',
      target: { strategy: 'css', selector: '#result' },
      text: 'Settings saved',
      scene: 'settings',
    },
    { id: 'settings-wait', action: 'wait', durationMs: 120, scene: 'settings' },
  ];
  const steps = options.reorderScenes
    ? [...catalog, ...overview, ...gallery, ...settings]
    : [...overview, ...catalog, ...gallery, ...settings];
  return projectSchema.parse({
    schemaVersion: 1,
    name: 'Selective regeneration benchmark',
    target: { url: `${origin}/bench/overview` },
    presentation: {
      width: layout.width,
      height: layout.height,
      fps: layout.fps,
      captureViewport: { ...layout.captureViewport },
      theme: 'dark',
      motion: options.motion ?? 'smooth',
    },
    steps,
  });
}

export interface BenchmarkFixtureServer {
  origin: string;
  setLivePages(pages: Iterable<BenchmarkScene>): void;
  close(): Promise<void>;
}

/** Serve four benchmark pages; changed scenes switch from v1 to v2 HTML. */
export async function startBenchmarkFixtureServer(): Promise<BenchmarkFixtureServer> {
  const fixtureRoot = resolve(process.cwd(), 'tests/fixtures/drifting');
  const livePages = new Set<BenchmarkScene>();
  const server: Server = createServer((request, response) => {
    const pathname = new URL(request.url ?? '/', 'http://127.0.0.1').pathname;
    const match = /^\/bench\/(overview|catalog|gallery|settings)$/.exec(pathname);
    if (match === null) {
      response.writeHead(404).end('Not found');
      return;
    }
    const page = match[1] as BenchmarkScene;
    const v2Path = join(fixtureRoot, 'benchmark-v2', `${page}.html`);
    const v1Path = join(fixtureRoot, 'benchmark-v1', `${page}.html`);
    const file = livePages.has(page) && existsSync(v2Path) ? v2Path : v1Path;
    try {
      const body = readFileSync(file);
      response.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
      });
      response.end(body);
    } catch {
      response.writeHead(404).end('Not found');
    }
  });
  await new Promise<void>((resolveListening) => server.listen(0, '127.0.0.1', resolveListening));
  const address = server.address();
  if (address === null || typeof address === 'string')
    throw new Error('No benchmark server address.');
  return {
    origin: `http://127.0.0.1:${address.port}`,
    setLivePages(pages) {
      livePages.clear();
      for (const page of pages) livePages.add(page);
    },
    close() {
      return new Promise((resolveClose) => server.close(() => resolveClose()));
    },
  };
}

export interface VideoInfo {
  codec: string;
  width: number;
  height: number;
  frameRate: string;
  frames: number;
  durationMs: number;
}

export function probeVideo(path: string): VideoInfo {
  const raw = spawnSync(
    'ffprobe',
    [
      '-v',
      'error',
      '-select_streams',
      'v:0',
      '-show_entries',
      'stream=codec_name,width,height,r_frame_rate,nb_frames,duration',
      '-of',
      'json',
      path,
    ],
    { encoding: 'utf8', timeout: 30_000 },
  );
  if (raw.status !== 0) {
    throw new Error(`ffprobe failed for ${path}: ${raw.stderr || raw.stdout}`);
  }
  const parsed = JSON.parse(raw.stdout) as {
    streams?: Array<{
      codec_name: string;
      width: number;
      height: number;
      r_frame_rate: string;
      nb_frames?: string;
      duration?: string;
    }>;
  };
  const stream = parsed.streams?.[0];
  if (stream === undefined) throw new Error(`ffprobe found no video stream in ${path}.`);
  return {
    codec: stream.codec_name,
    width: stream.width,
    height: stream.height,
    frameRate: stream.r_frame_rate,
    frames: Number(stream.nb_frames ?? '0'),
    durationMs: Math.round(Number(stream.duration ?? '0') * 1000),
  };
}

export function decodeVideo(path: string): void {
  const result = spawnSync('ffmpeg', ['-v', 'error', '-i', path, '-f', 'null', '-'], {
    encoding: 'utf8',
    timeout: 120_000,
  });
  if (result.status !== 0 || result.stderr.trim() !== '') {
    throw new Error(
      `Full decode failed for ${path}: ${result.stderr || 'exit ' + String(result.status)}`,
    );
  }
}

export function sha256File(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

export function frameDigests(runDir: string): Map<string, string> {
  const frames = JSON.parse(readFileSync(join(runDir, 'frames.json'), 'utf8')) as Array<{
    file: string;
  }>;
  const result = new Map<string, string>();
  for (const frame of frames)
    result.set(frame.file, sha256File(join(runDir, 'frames', frame.file)));
  return result;
}

export interface Stats {
  n: number;
  min: number;
  median: number;
  mean: number;
  max: number;
  mad: number;
}

export function computeStats(values: readonly number[]): Stats {
  if (values.length === 0) return { n: 0, min: 0, median: 0, mean: 0, max: 0, mad: 0 };
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 === 0 ? (sorted[mid - 1]! + sorted[mid]!) / 2 : sorted[mid]!;
  const mean = sorted.reduce((sum, value) => sum + value, 0) / sorted.length;
  const deviations = sorted.map((value) => Math.abs(value - median)).sort((a, b) => a - b);
  const devMid = Math.floor(deviations.length / 2);
  const mad =
    deviations.length % 2 === 0
      ? (deviations[devMid - 1]! + deviations[devMid]!) / 2
      : deviations[devMid]!;
  const round = (value: number) => Math.round(value * 100) / 100;
  return {
    n: sorted.length,
    min: round(sorted[0]!),
    median: round(median),
    mean: round(mean),
    max: round(sorted[sorted.length - 1]!),
    mad: round(mad),
  };
}

export interface OutputVerification {
  runId: string | null;
  media: VideoInfo;
  decoded: true;
  rawFrameCount: number;
  videoFrameCount: number;
  projectDigest: string;
  expectedProjectDigest: string;
  environment: {
    appRevision: string | null;
    fixtureSeed: string | null;
    recordingSkipExport: boolean | null;
    captureFormat: string | null;
    captureWidth: number | null;
    captureHeight: number | null;
    browserVersion: string | null;
  };
  timeline: {
    endedAtMs: number;
    eventCount: number;
    navigateUrls: string[];
    clickLabels: string[];
  };
  frames: {
    count: number;
    minTimeMs: number;
    maxTimeMs: number;
    bytes: number;
  };
  outcomes: { total: number; passed: number };
  checks: Record<string, boolean>;
}

export interface VerifyOutputInput {
  runDir: string;
  targetProject: JourneyProject;
  layout: BenchmarkLayout;
  appRevision: string;
  fixtureSeed: string;
  /** Source digests for selective reuse evidence. */
  sourceDigests?: Map<string, string>;
  /** Require the regeneration record (selective/full-replay fallback). */
  expectRegeneration?: boolean;
}

/**
 * Verify a regenerated or full-replay output run. Throws a detailed error when
 * any structural, semantic, media or provenance check fails. Decoding runs
 * outside measured wall time.
 */
export function verifyOutputRun(input: VerifyOutputInput): OutputVerification {
  const { runDir, targetProject, layout, appRevision, fixtureSeed } = input;
  const expectedLayout = BENCHMARK_LAYOUTS[layout];
  const failures: string[] = [];
  const checks: Record<string, boolean> = {};
  const check = (name: string, condition: boolean, detail: string) => {
    checks[name] = condition;
    if (!condition) failures.push(`${name}: ${detail}`);
  };

  const run = readRun(runDir);
  const manifestRaw = JSON.parse(readFileSync(join(runDir, 'run.json'), 'utf8')) as Record<
    string,
    unknown
  >;
  const manifestOutput =
    typeof manifestRaw['output'] === 'object' && manifestRaw['output'] !== null
      ? (manifestRaw['output'] as Record<string, unknown>)
      : null;
  const environmentRaw =
    typeof manifestRaw['environment'] === 'object' && manifestRaw['environment'] !== null
      ? (manifestRaw['environment'] as Record<string, unknown>)
      : {};
  const recordingRaw =
    typeof environmentRaw['recording'] === 'object' && environmentRaw['recording'] !== null
      ? (environmentRaw['recording'] as Record<string, unknown>)
      : {};
  const captureRaw =
    typeof environmentRaw['capture'] === 'object' && environmentRaw['capture'] !== null
      ? (environmentRaw['capture'] as Record<string, unknown>)
      : {};

  check('manifest-completed', run.manifest.status === 'completed', String(run.manifest.status));
  check('manifest-video', manifestRaw['video'] === 'demo.mp4', String(manifestRaw['video']));
  const videoPath = join(runDir, 'demo.mp4');
  check('video-exists', existsSync(videoPath), videoPath);
  if (!existsSync(videoPath))
    throw new Error(`Output verification failed:\n${failures.join('\n')}`);

  const media = probeVideo(videoPath);
  decodeVideo(videoPath);
  check('video-codec', media.codec === 'h264', media.codec);
  check(
    'video-dimensions',
    media.width === expectedLayout.width && media.height === expectedLayout.height,
    `${media.width}x${media.height} expected ${expectedLayout.width}x${expectedLayout.height}`,
  );
  check('video-fps', media.frameRate === `${expectedLayout.fps}/1`, media.frameRate);
  check('video-has-frames', media.frames > 0, String(media.frames));
  if (manifestOutput !== null) {
    check(
      'manifest-output-dimensions',
      manifestOutput['width'] === media.width && manifestOutput['height'] === media.height,
      JSON.stringify(manifestOutput),
    );
    check(
      'manifest-output-fps',
      manifestOutput['fps'] === expectedLayout.fps,
      JSON.stringify(manifestOutput),
    );
    const outputFrames = Number(manifestOutput['frames'] ?? 0);
    check(
      'manifest-output-frames',
      outputFrames > 0 && Math.abs(outputFrames - media.frames) <= 2,
      `output.frames=${outputFrames} probe=${media.frames}`,
    );
  } else {
    check('manifest-output-present', false, 'run.json has no output object');
  }

  const frames = run.frames;
  check('frames-count', frames.length > 0, String(frames.length));
  check(
    'manifest-raw-frames',
    run.manifest.frames === frames.length,
    `${run.manifest.frames} vs ${frames.length}`,
  );
  const frameTimes = frames.map((frame) => framePresentationMs(frame));
  const sortedTimes = frameTimes.every(
    (time, index) =>
      Number.isFinite(time) && time >= 0 && (index === 0 || time >= frameTimes[index - 1]!),
  );
  check('frames-sorted-positive', sortedTimes, JSON.stringify(frameTimes.slice(0, 8)));
  const endedAtMs = run.timeline.endedAtMs;
  const maxFrameTimeMs = frameTimes.length === 0 ? 0 : Math.max(...frameTimes);
  const minFrameTimeMs = frameTimes.length === 0 ? 0 : Math.min(...frameTimes);
  check(
    'frames-within-timeline',
    maxFrameTimeMs <= endedAtMs + 100,
    `max=${maxFrameTimeMs} endedAtMs=${endedAtMs}`,
  );
  let framesBytes = 0;
  let allFrameFilesPresent = true;
  const digests = new Map<string, string>();
  for (const frame of frames) {
    const path = join(runDir, 'frames', frame.file);
    if (!existsSync(path)) {
      allFrameFilesPresent = false;
      continue;
    }
    const stats = statSync(path);
    framesBytes += stats.size;
    digests.set(frame.file, sha256File(path));
  }
  check(
    'frame-files-present',
    allFrameFilesPresent && digests.size === frames.length,
    `${digests.size}/${frames.length}`,
  );

  const events = run.timeline.events;
  const eventTimes = events.map((event) => event.tMs);
  const eventsSorted = eventTimes.every(
    (time, index) =>
      Number.isFinite(time) && time >= 0 && (index === 0 || time >= eventTimes[index - 1]!),
  );
  check('events-sorted-positive', eventsSorted, JSON.stringify(eventTimes.slice(0, 8)));
  const maxEventTimeMs = eventTimes.length === 0 ? 0 : Math.max(...eventTimes);
  check(
    'events-within-timeline',
    maxEventTimeMs <= endedAtMs,
    `max=${maxEventTimeMs} endedAt=${endedAtMs}`,
  );
  const expectedViewport = expectedLayout.captureViewport;
  check(
    'timeline-viewport',
    run.timeline.viewport?.width === expectedViewport.width &&
      run.timeline.viewport?.height === expectedViewport.height,
    JSON.stringify(run.timeline.viewport),
  );

  const navigateUrls = events
    .filter((event) => event.type === 'navigate')
    .map((event) => {
      const url = (event as unknown as Record<string, unknown>)['url'];
      return typeof url === 'string' ? url : '';
    });
  const expectedNavigateUrls = targetProject.steps
    .filter((step) => step.action === 'navigate')
    .map((step) => (step as unknown as Record<string, unknown>)['url'] as string);
  check(
    'navigate-sequence',
    canonicalJson(navigateUrls) === canonicalJson(expectedNavigateUrls),
    `${JSON.stringify(navigateUrls)} expected ${JSON.stringify(expectedNavigateUrls)}`,
  );
  const clickLabels = events
    .filter((event) => event.type === 'click')
    .map((event) => {
      const label = (event as unknown as Record<string, unknown>)['label'];
      return typeof label === 'string' ? label : '';
    });
  const expectedClickLabels = targetProject.steps
    .filter((step) => step.action === 'click')
    .map((step) => {
      const target = step.target as unknown as Record<string, unknown>;
      return typeof target['name'] === 'string' ? target['name'] : '';
    });
  check(
    'click-sequence',
    canonicalJson(clickLabels) === canonicalJson(expectedClickLabels),
    `${JSON.stringify(clickLabels)} expected ${JSON.stringify(expectedClickLabels)}`,
  );

  const outcomesPassed = run.outcomes.filter((outcome) => outcome.status === 'passed').length;
  check(
    'outcomes-all-passed',
    run.outcomes.length === targetProject.steps.length &&
      outcomesPassed === targetProject.steps.length,
    `${outcomesPassed}/${targetProject.steps.length} outcomes, ${run.outcomes.length} recorded`,
  );
  const expectedDigest = projectDigest(targetProject);
  check(
    'project-digest',
    run.projectDigest === expectedDigest,
    `${run.projectDigest} vs ${expectedDigest}`,
  );

  check(
    'env-app-revision',
    run.manifest.appRevision === appRevision,
    String(run.manifest.appRevision),
  );
  check(
    'env-fixture-seed',
    run.manifest.fixtureSeed === fixtureSeed,
    String(run.manifest.fixtureSeed),
  );
  check(
    'env-recording-skip-export',
    recordingRaw['skipExport'] === false,
    JSON.stringify(recordingRaw),
  );
  check('env-capture-format', captureRaw['format'] === 'mp4', JSON.stringify(captureRaw));
  check(
    'env-capture-dimensions',
    captureRaw['width'] === expectedViewport.width &&
      captureRaw['height'] === expectedViewport.height,
    JSON.stringify(captureRaw),
  );
  check(
    'env-browser-version',
    typeof run.manifest.browserVersion === 'string' && run.manifest.browserVersion.length > 0,
    String(run.manifest.browserVersion),
  );

  if (input.sourceDigests !== undefined) {
    const sourceDigests = [...input.sourceDigests.values()];
    const matched = [...digests.values()].filter((digest) => sourceDigests.includes(digest)).length;
    check('frame-digests-match', matched > 0, `matched=${matched}`);
  }

  if (input.expectRegeneration === true) {
    const regenPath = join(runDir, 'regeneration.json');
    check('regeneration-record-presence', existsSync(regenPath), regenPath);
    if (existsSync(regenPath)) {
      const yieldedRecord = JSON.parse(readFileSync(regenPath, 'utf8')) as RegenerationRecord;
      check(
        'regeneration-kind',
        yieldedRecord.kind === 'journey.drift.regeneration',
        yieldedRecord.kind,
      );
      const output = yieldedRecord.output;
      check(
        'regeneration-output-dimensions',
        output.output?.width === media.width && output.output?.height === media.height,
        JSON.stringify(output),
      );
      check(
        'regeneration-output-fps',
        output.output?.fps === expectedLayout.fps,
        JSON.stringify(output),
      );
    }
  }

  if (failures.length > 0) {
    throw new Error(`Output verification failed for ${runDir}:\n- ${failures.join('\n- ')}`);
  }
  return {
    runId: run.runId,
    media,
    decoded: true,
    rawFrameCount: frames.length,
    videoFrameCount: media.frames,
    projectDigest: run.projectDigest,
    expectedProjectDigest: expectedDigest,
    environment: {
      appRevision: run.manifest.appRevision,
      fixtureSeed: run.manifest.fixtureSeed,
      recordingSkipExport:
        typeof recordingRaw['skipExport'] === 'boolean' ? recordingRaw['skipExport'] : null,
      captureFormat: typeof captureRaw['format'] === 'string' ? captureRaw['format'] : null,
      captureWidth: typeof captureRaw['width'] === 'number' ? captureRaw['width'] : null,
      captureHeight: typeof captureRaw['height'] === 'number' ? captureRaw['height'] : null,
      browserVersion: run.manifest.browserVersion,
    },
    timeline: {
      endedAtMs,
      eventCount: events.length,
      navigateUrls,
      clickLabels,
    },
    frames: {
      count: frames.length,
      minTimeMs: Math.round(minFrameTimeMs),
      maxTimeMs: Math.round(maxFrameTimeMs),
      bytes: framesBytes,
    },
    outcomes: { total: run.outcomes.length, passed: outcomesPassed },
    checks,
  };
}

export interface SelectiveContinuityInput {
  outputDir: string;
  sourceRunDir: string;
  targetProject: JourneyProject;
  regeneration: RegenerationRecord;
  sourceDigests: Map<string, string>;
  outputMedia: VideoInfo;
}

/**
 * Verify selective-specific invariants: plan/cache identity, reuse counts,
 * raw-frame and event conservation, and scene boundary navigation placement.
 */
export function verifySelectiveContinuity(
  input: SelectiveContinuityInput,
): Record<string, boolean> {
  const { outputDir, sourceRunDir, targetProject, regeneration, sourceDigests } = input;
  const failures: string[] = [];
  const checks: Record<string, boolean> = {};
  const check = (name: string, condition: boolean, detail: string) => {
    checks[name] = condition;
    if (!condition) failures.push(`${name}: ${detail}`);
  };

  const output = readRun(outputDir);
  const source = readRun(sourceRunDir);
  const plan: RegenerationPlan = regeneration.plan;
  check(
    'mode-selective',
    regeneration.mode === 'selective' && plan.mode === 'selective',
    `${regeneration.mode}/${plan.mode}`,
  );
  check(
    'plan-schema',
    plan.schemaVersion === 1 && plan.kind === 'journey.drift.regeneration-plan',
    `${plan.schemaVersion}`,
  );
  check(
    'cache-identity',
    plan.mediaCacheIdentity === computeMediaCacheIdentity(sourceRunDir, targetProject),
    plan.mediaCacheIdentity,
  );
  check(
    'source-run-id',
    regeneration.source.runId === source.runId,
    `${regeneration.source.runId} vs ${source.runId}`,
  );

  const timings = regeneration.timings;
  check(
    'frame-conservation',
    output.frames.length === timings.reusedFrames + timings.recapturedFrames,
    `${output.frames.length} vs ${timings.reusedFrames}+${timings.recapturedFrames}`,
  );
  check(
    'event-conservation',
    output.timeline.events.length === timings.reusedEvents + timings.recapturedEvents,
    `${output.timeline.events.length} vs ${timings.reusedEvents}+${timings.recapturedEvents}`,
  );
  check(
    'reused-scenes-recorded',
    canonicalJson(timings.recapturedScenes) === canonicalJson(plan.recapturedSceneIds),
    JSON.stringify(timings.recapturedScenes),
  );

  // Reused frames must match source digests byte for byte.
  const outputDigests = frameDigests(outputDir);
  const sourceValues = [...sourceDigests.values()];
  const matched = [...outputDigests.values()].filter((digest) =>
    sourceValues.includes(digest),
  ).length;
  check(
    'reused-frame-digests',
    matched >= timings.reusedFrames,
    `matched=${matched} reused=${timings.reusedFrames}`,
  );

  // Scene navigation events must stay attached to their source scene
  // boundaries: reused scenes keep the source start time (shifted by earlier
  // recapture deltas), and a recapture range must open at its boundary.
  const alignedSource = alignRun({
    steps: source.project.steps,
    timeline: source.timeline,
    frames: [],
    outcomes: [],
  });
  const sceneStarts: number[] = [];
  let sourceStepIndex = 0;
  for (const scene of plan.scenes) {
    sceneStarts.push(alignedSource.steps[sourceStepIndex]?.startMs ?? Number.NaN);
    sourceStepIndex += scene.stepIds.length;
  }
  const outputNavEvents = output.timeline.events
    .filter((event) => event.type === 'navigate')
    .map((event) => ({
      tMs: event.tMs,
      url: ((event as unknown as Record<string, unknown>)['url'] as string) ?? '',
    }));
  const navTimeForScene = (sceneIndex: number): number | null => {
    const scene = plan.scenes[sceneIndex];
    if (scene === undefined) return null;
    const firstStep = targetProject.steps.find((step) => step.id === scene.stepIds[0]);
    const url =
      firstStep !== undefined
        ? ((firstStep as unknown as Record<string, unknown>)['url'] as string)
        : undefined;
    if (typeof url !== 'string') return null;
    return outputNavEvents.find((event) => event.url === url)?.tMs ?? null;
  };
  let cumulativeShift = 0;
  let previousAction: string | null = null;
  let alignmentChecked = 0;
  let alignmentMismatches = 0;
  const alignmentDetails: string[] = [];
  for (const range of plan.ranges) {
    const firstScene = range.sceneIndexes[0]!;
    const startAnchor = sceneStarts[firstScene] ?? Number.NaN;
    if (range.action === 'reuse') {
      if (previousAction === 'recapture') {
        const observed = navTimeForScene(firstScene);
        if (observed === null || !Number.isFinite(startAnchor)) {
          alignmentMismatches += 1;
          alignmentDetails.push(`scene ${firstScene}: missing reused navigation event`);
          continue;
        }
        cumulativeShift = observed - startAnchor;
      }
      for (const sceneIndex of range.sceneIndexes) {
        const anchor = sceneStarts[sceneIndex] ?? Number.NaN;
        const observed = navTimeForScene(sceneIndex);
        alignmentChecked += 1;
        if (
          observed === null ||
          !Number.isFinite(anchor) ||
          observed !== anchor + cumulativeShift
        ) {
          alignmentMismatches += 1;
          alignmentDetails.push(
            `scene ${sceneIndex}: reuse nav ${String(observed)} expected ${anchor + cumulativeShift}`,
          );
        }
      }
    } else if (range.action === 'recapture') {
      if (previousAction !== 'recapture') {
        const observed = navTimeForScene(firstScene);
        alignmentChecked += 1;
        if (
          observed === null ||
          !Number.isFinite(startAnchor) ||
          Math.abs(observed - (startAnchor + cumulativeShift)) > 1
        ) {
          alignmentMismatches += 1;
          alignmentDetails.push(
            `scene ${firstScene}: recapture nav ${String(observed)} expected ${startAnchor + cumulativeShift}`,
          );
        }
      }
    }
    previousAction = range.action;
  }
  check(
    'scene-boundary-navigation-alignment',
    alignmentChecked > 0 && alignmentMismatches === 0,
    `${alignmentChecked - alignmentMismatches}/${alignmentChecked} aligned${alignmentDetails.length > 0 ? ` (${alignmentDetails.join('; ')})` : ''}`,
  );

  if (failures.length > 0) {
    throw new Error(
      `Selective continuity verification failed for ${outputDir}:\n- ${failures.join('\n- ')}`,
    );
  }
  return checks;
}

export function readRegenerationRecord(runDir: string): RegenerationRecord {
  return JSON.parse(readFileSync(join(runDir, 'regeneration.json'), 'utf8')) as RegenerationRecord;
}

export function listPartialStaging(parentDir: string): string[] {
  return readdirSync(parentDir).filter((entry) => entry.includes('.partial-'));
}
