/**
 * Replay - repeatable demonstrations.
 *
 * Orchestrates a full run: execute a validated project in a real browser,
 * capture frames and the interaction timeline, then compose and encode the
 * final video. Also re-exports an existing run without touching the browser.
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import {
  captureViewportForPresentation,
  desktopProjectSchema,
  presentationSchema,
  projectSchema,
  slug,
  type JourneyProject,
  type Presentation,
  type RedactionReport,
} from '@journey/protocol';
import { chromium } from 'playwright';
import { z } from 'zod';
import { Actor, ActorAbortError, type RecoveryDecision } from '../actor/index.js';
import type { RequestGuardHandle } from '../actor/containment.js';
import { createRunClock } from '../capture/clock.js';
import {
  DEFAULT_CAPTURE_SETTINGS,
  startFrameCapture,
  type CapturedFrame,
} from '../capture/index.js';
import { isSafeFrameFileName, MAX_FRAME_TIME_MS } from '../capture/frames.js';
import {
  composeVideo,
  renderComposedFrames,
  THEMES,
  videoFormatFromPath,
  type ComposeResult,
  type ExportQuality,
  type RenderedCompositionFrame,
  type StageAppearance,
  type ThemeName,
  type VideoFormat,
} from '../capture/compositor.js';
import { assertSupportedStage, REFERENCE_STAGE } from '../capture/layout.js';
import { motionProfileForMode, type Pace } from '../motion/index.js';
import {
  createSafetyPolicy,
  parseRequestAllowlist,
  SideEffectBlockedError,
  type SideEffectGuardReport,
} from '../safety/index.js';
import { newJourneyContext, requestGuardFor } from '../browser.js';
import { elapsedMs, runTimingsSchema, type ExportTimings, type RunTimings } from '../timings.js';
import { APPLICATION_VIEWPORT, type Timeline, type TimelineEvent } from '../timeline.js';
import { assertValidProject } from '../validation/index.js';
import { ExportCache, exportCacheKey, canonicalJson, type ExportCacheOptions } from './cache.js';
import {
  describeRunFailure,
  runFailureSchema,
  type RunFailure,
  type RunFailureStage,
} from './failure.js';
import {
  createRecordingOptionsSnapshot,
  DEFAULT_RECORDING_DEVICE_SCALE_FACTOR,
  MAX_RECORDING_DEVICE_SCALE_FACTOR,
  MAX_RECORDING_VIEWPORT_HEIGHT,
  MAX_RECORDING_VIEWPORT_WIDTH,
  MIN_RECORDING_DEVICE_SCALE_FACTOR,
  MIN_RECORDING_VIEWPORT_HEIGHT,
  MIN_RECORDING_VIEWPORT_WIDTH,
  recordingDeviceScaleFactorSchema,
  recordingOptionsSnapshotSchema,
  recordingViewportSchema,
  type RecordingOptionsSnapshot,
  type RecordingViewport,
} from './options.js';

export * from './failure.js';
export * from './options.js';

export interface RecordOptions {
  /** Directory that receives one subdirectory per run. */
  outputDir: string;
  headed?: boolean | undefined;
  theme?: ThemeName | undefined;
  /** Demonstration pacing: fast, normal or slow. */
  pace?: Pace | undefined;
  /** Browser viewport for capture; defaults to the 1920x1080 application viewport. */
  viewport?: RecordingViewport | undefined;
  /** Capture device scale factor; defaults to 2 for crisp rendering. */
  deviceScaleFactor?: number | undefined;
  allowConsequentialActions?: boolean | undefined;
  /** Opt-in no-side-effects guard: block state-changing requests and stop. */
  noSideEffects?: boolean | undefined;
  /** Explicit `METHOD origin/path` allowlist entries for the guard. */
  allowRequests?: readonly string[] | undefined;
  /** Authorized session state file; stays local and out of the project. */
  storageState?: string | undefined;
  signal?: AbortSignal | undefined;
  onProgress?: ((message: string, fraction?: number) => void) | undefined;
  /** Capture only; skip composition and encoding. */
  skipExport?: boolean | undefined;
  /** Application revision the demonstration targets, when the caller knows it. */
  appRevision?: string | undefined;
  /** Synthetic fixture seed, when the application uses deterministic data. */
  fixtureSeed?: string | undefined;
}

export interface RunEnvironment {
  engine: string | null;
  browserVersion: string | null;
  deviceScaleFactor: number | null;
  fonts: string[] | null;
  appRevision: string | null;
  fixtureSeed: string | null;
  recording: {
    theme: string | null;
    pace: string | null;
    headed: boolean | null;
    skipExport: boolean | null;
  } | null;
  capture: {
    width: number | null;
    height: number | null;
    deviceScaleFactor: number | null;
    fps: number | null;
    format: string | null;
    quality: string | null;
  } | null;
}

export interface RecordResult {
  runDir: string;
  videoPath: string | null;
  durationMs: number;
  frameCount: number;
  /** Encoded output properties, null when no video was produced. */
  output: { width: number; height: number; fps: number; frames: number } | null;
  /** Conservative target recoveries made during the run. */
  recoveries: RecoveryDecision[];
  /** The guard report, present when no-side-effects mode was enabled. */
  guard?: SideEffectGuardReport | undefined;
  /** Local wall-clock phase durations for the capture and export. */
  timings?: RunTimings | undefined;
}

export interface RunManifest {
  schemaVersion: 1;
  /** Run identity. Always equal to the run's directory name. */
  id: string;
  createdAt: string;
  /**
   * Terminal outcome: `completed` means every requested artifact exists,
   * `captured` means the browser recording finished and no export was
   * requested, `failed` and `cancelled` are errors.
   */
  status: 'completed' | 'failed' | 'cancelled' | 'captured';
  /** Project file name stored inside the run directory. */
  project: string;
  /**
   * Exported video, relative to the run directory with POSIX separators, or
   * null when the run has not produced one. Never an absolute path.
   */
  video: string | null;
  /**
   * Encoded media length when a video was exported, null otherwise. This is
   * the composed output, not the browser interaction span.
   */
  durationMs: number | null;
  /** Wall-clock length of the recorded interactions (run clock). */
  captureDurationMs?: number | undefined;
  /** Raw browser frames captured; the encoded video has one frame per 1/fps. */
  frames: number;
  /** Bytes of JPEG frame storage for this run, when measured. */
  framesBytes?: number | undefined;
  viewport: { width: number; height: number };
  /** Encoded output properties, present once a video exists. */
  output?: { width: number; height: number; fps: number; frames: number } | undefined;
  /** Where a failed run stopped, so a later successful export is unambiguous. */
  failureStage?: 'capture' | 'export' | 'guard' | undefined;
  error?: string | undefined;
  /**
   * Bounded, structured failure for a failed or cancelled run: a classified
   * code, the failed step and (for an ambiguous target) its candidates. Older
   * manifests omit it; `status`, `failureStage` and `error` stay for
   * compatibility.
   */
  failure?: RunFailure | undefined;
  /** Redacted report of the opt-in no-side-effects guard, when enabled. */
  guard?: SideEffectGuardReport | undefined;
  /** Local wall-clock phase durations; absent on runs from older versions. */
  timings?: RunTimings | undefined;
  /**
   * Where the run came from. Browser runs omit it for compatibility; desktop
   * projections set `desktop` and the original session id (ADR 0009).
   */
  source?: 'browser' | 'desktop' | undefined;
  sessionId?: string | undefined;
  desktop?:
    | {
        platform: 'windows' | 'macos' | 'linux';
        app?: string | undefined;
        redaction: RedactionReport;
        geometry?:
          | {
              bounds: { x: number; y: number; width: number; height: number };
              frame: { width: number; height: number };
              scale: number;
            }
          | undefined;
      }
    | undefined;
  /** Recording environment captured for deterministic replay and drift. */
  environment?: RunEnvironment | undefined;
  /** Conservative target recoveries the Actor made, reported for inspection. */
  recoveries?:
    | Array<{
        action: string;
        reason: 'delayed' | 'equivalent-identity' | 'region-context';
        requested: string;
        recovered: string;
      }>
    | undefined;
  /**
   * Effective safe recording options, stored so a later replay keeps the same
   * presentation settings. Sensitive permissions are boolean markers only and
   * are never inherited automatically. Absent on older manifests.
   */
  recording?: RecordingOptionsSnapshot | undefined;
  /**
   * Settings used for the most recent full export, so Studio can show edits
   * that are not exported yet and offer a one-click re-export. Absent on runs
   * from older versions and on capture-only runs.
   */
  lastExport?: RunExportRecord | undefined;
}

/** Parts of an export Studio can name when they differ from the last export. */
export type ExportSettingArea =
  | 'format'
  | 'theme'
  | 'pace'
  | 'size'
  | 'fps'
  | 'motion'
  | 'appearance'
  | 'transition'
  | 'captions'
  | 'brand'
  | 'pacing';

export interface RunExportRecordSignatures {
  format: string;
  theme: string;
  pace: string;
  size: string;
  fps: string;
  motion: string;
  appearance: string;
  transition: string;
  captions: string;
  brand: string;
  pacing: string;
}

/** Resolved settings of the most recent full export of a run. */
export interface RunExportRecord {
  exportedAt: string;
  format: VideoFormat;
  theme: ThemeName;
  pace: Pace;
  fps: number;
  motion: 'smooth' | 'none';
  width: number;
  height: number;
  signatures: RunExportRecordSignatures;
  /** Combined signature of every resolved input, for a quick equality check. */
  signature: string;
}

export const CAPTURE_VIEWPORT = APPLICATION_VIEWPORT;

/**
 * Map a project's presentation direction to the initial compositor options
 * used by recording. Shared with tests so the record-time path covers scene
 * transition and pacing wiring without starting a browser.
 */
export function recordComposeDirection(
  presentation: Presentation,
  pace: Pace = 'normal',
): {
  transition?: Presentation['sceneTransition'] | undefined;
  profile: ReturnType<typeof motionProfileForMode>;
} {
  return {
    ...(presentation.sceneTransition ? { transition: presentation.sceneTransition } : {}),
    profile: motionProfileForMode(pace, presentation.motion, presentation.pacing),
  };
}

export async function recordProject(
  projectInput: JourneyProject,
  options: RecordOptions,
): Promise<RecordResult> {
  const project = projectSchema.parse(projectInput);
  assertValidProject(project, {
    allowConsequentialActions: options.allowConsequentialActions,
  });
  // Validate the allowlist before a browser or run directory starts.
  parseRequestAllowlist(options.allowRequests ?? []);
  // Fail before a browser starts if the requested output cannot be produced.
  assertSupportedStage({ width: project.presentation.width, height: project.presentation.height });
  const parsedViewport = recordingViewportSchema.safeParse(
    options.viewport ?? captureViewportForPresentation(project.presentation),
  );
  if (!parsedViewport.success) {
    throw new Error(
      `Capture viewport must be integers from ${MIN_RECORDING_VIEWPORT_WIDTH}×${MIN_RECORDING_VIEWPORT_HEIGHT} to ${MAX_RECORDING_VIEWPORT_WIDTH}×${MAX_RECORDING_VIEWPORT_HEIGHT}.`,
    );
  }
  const parsedDeviceScale = recordingDeviceScaleFactorSchema.safeParse(
    options.deviceScaleFactor ?? DEFAULT_RECORDING_DEVICE_SCALE_FACTOR,
  );
  if (!parsedDeviceScale.success) {
    throw new Error(
      `Device scale factor must be a finite number between ${MIN_RECORDING_DEVICE_SCALE_FACTOR} and ${MAX_RECORDING_DEVICE_SCALE_FACTOR}.`,
    );
  }
  const captureViewport = parsedViewport.data;
  const deviceScaleFactor = parsedDeviceScale.data;
  const presentationTheme = options.theme ?? project.presentation.theme;
  const recording = createRecordingOptionsSnapshot(
    {
      ...(options.pace === undefined ? {} : { pace: options.pace }),
      headed: options.headed,
      viewport: captureViewport,
      deviceScaleFactor,
      noSideEffects: options.noSideEffects,
      ...(options.allowRequests === undefined ? {} : { allowRequests: options.allowRequests }),
      allowConsequentialActions: options.allowConsequentialActions,
      ...(options.storageState === undefined ? {} : { storageState: options.storageState }),
      skipExport: options.skipExport,
    },
    presentationTheme,
  );

  // One run directory per run, never shared: a same-millisecond pair of runs
  // gets a numeric suffix instead of overwriting frames and manifests.
  const runDir = createRunDirectory(
    options.outputDir,
    `${timestampId()}-${slug(project.name, 'demo')}`,
  );
  const runId = basename(runDir);
  const framesDir = join(runDir, 'frames');
  mkdirSync(framesDir);
  writeFileSync(join(runDir, 'demo.journey.json'), `${JSON.stringify(project, null, 2)}\n`);

  const requestedTheme = options.theme ?? project.presentation.theme;
  const requestedPace = options.pace ?? 'normal';
  // One monotonic clock for interactions and browser frames (see clock.ts).
  // It starts with the capture below, not with process or browser setup.
  const manifest: RunManifest = {
    schemaVersion: 1,
    id: runId,
    createdAt: new Date().toISOString(),
    status: 'failed',
    project: 'demo.journey.json',
    video: null,
    durationMs: null,
    frames: 0,
    viewport: captureViewport,
    recording,
    environment: {
      engine: null,
      browserVersion: null,
      deviceScaleFactor,
      fonts: collectSystemFonts(),
      appRevision:
        normalizeEnvironmentString(options.appRevision) ??
        normalizeEnvironmentString(process.env['JOURNEY_APP_REVISION']),
      fixtureSeed:
        normalizeEnvironmentString(options.fixtureSeed) ??
        normalizeEnvironmentString(process.env['JOURNEY_FIXTURE_SEED']),
      recording: {
        theme: requestedTheme,
        pace: requestedPace,
        headed: Boolean(options.headed),
        skipExport: Boolean(options.skipExport),
      },
      capture: {
        width: captureViewport.width,
        height: captureViewport.height,
        deviceScaleFactor,
        fps: project.presentation.fps,
        format: options.skipExport ? null : 'mp4',
        quality: 'balanced',
      },
    },
  };
  let manifestWritten = false;
  let guard: RequestGuardHandle | undefined;
  /** The Actor, once created, so failures can report the step and dispatch state. */
  let actor: Actor | undefined;
  const writeManifest = (): void => {
    const report = guard?.report();
    if (report !== undefined) manifest.guard = report;
    writeFileSync(join(runDir, 'run.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    manifestWritten = true;
  };
  const recordFailure = (
    target: RunManifest,
    error: unknown,
    stage: RunFailureStage,
    cancelled = false,
  ): void => {
    const failure = describeRunFailure(error, {
      stage,
      step: actor?.failureStep ?? null,
      dispatchUncertain: actor?.hasUncertainDispatch ?? false,
      priorInteractions: actor?.hasCompletedInteractions ?? false,
      cancelled,
    });
    target.failure = failure;
    // The legacy `error` field is a diagnostic too: store its bounded, redacted
    // form instead of the raw exception text.
    target.error = failure.message;
  };

  options.onProgress?.('Launching browser');
  const launchStartedAt = performance.now();
  const browser = await chromium.launch({ headless: !options.headed }).catch((error: unknown) => {
    // The run directory already exists: record why nothing will be in it.
    manifest.status = 'failed';
    manifest.error = error instanceof Error ? error.message : String(error);
    recordFailure(manifest, error, 'setup');
    manifest.timings = { launchMs: elapsedMs(launchStartedAt) };
    writeManifest();
    throw error;
  });
  const captureStartedAt = performance.now();
  manifest.timings = { launchMs: elapsedMs(launchStartedAt) };
  const browserVersion = browser.version();
  if (manifest.environment !== undefined) {
    manifest.environment = {
      ...manifest.environment,
      browserVersion,
      engine: `chromium ${browserVersion}`,
    };
  }

  try {
    const policy = createSafetyPolicy(project.target.url, {
      allowConsequentialActions: options.allowConsequentialActions,
    });
    const context = await newJourneyContext(browser, {
      viewport: captureViewport,
      deviceScaleFactor,
      storageState: options.storageState,
      guard: {
        approvedOrigins: policy.approvedOrigins,
        noSideEffects: options.noSideEffects,
        allowRequests: options.allowRequests,
        onBlocked: (url) =>
          options.onProgress?.(`Blocked navigation outside approved origins: ${url}`),
      },
    });
    guard = requestGuardFor(context);
    const actorSignal =
      guard !== undefined && options.signal !== undefined
        ? AbortSignal.any([options.signal, guard.signal])
        : (guard?.signal ?? options.signal);
    // The browser paints a white default canvas before the application's own
    // styles load. Seed every document with the stage backdrop so the opening
    // is an intentional neutral transition instead of a white flash. This is
    // a low-priority author style: the application's own CSS overrides it.
    await context.addInitScript((background) => {
      const style = document.createElement('style');
      style.setAttribute('data-journey-stage', '');
      style.textContent = `html, body { background-color: ${background}; }`;
      (document.head ?? document.documentElement).appendChild(style);
    }, THEMES[presentationTheme].pageBackdrop);
    const page = await context.newPage();
    await page.goto('about:blank');

    options.onProgress?.('Starting capture');
    // The recording clock starts with the capture, not with process setup:
    // browser launch time is not part of the demonstration.
    const clock = createRunClock();
    const now = clock.now;
    // When the demonstration opens with a navigation, do not store frames
    // until that navigation has completed: the browser's blank and pre-CSS
    // paints are not part of the application state being demonstrated.
    const startsWithNavigate = project.steps[0]?.action === 'navigate';
    let captureReady = !startsWithNavigate;
    // Run-clock time before which frames belong to the blank or pre-application
    // stage. Gating on the frame's own presentation time (not on the URL at
    // delivery) matters: Chromium can deliver a queued blank frame after the
    // navigation has already changed the URL.
    let captureFloorMs: number | null = null;
    const capture = await startFrameCapture(page, framesDir, clock, {
      ...DEFAULT_CAPTURE_SETTINGS,
      // Do not store the pre-navigation blank document either: the composed
      // opening uses the stage backdrop until the first real application frame.
      shouldStoreFrame: (presentedAtMs) =>
        captureReady &&
        page.url() !== 'about:blank' &&
        (captureFloorMs === null || presentedAtMs === undefined || presentedAtMs >= captureFloorMs),
    });
    // Let the first frame arrive before interactions start so the timeline
    // and footage share an origin.
    await page.waitForTimeout(300);
    const actorInstance = new Actor(page, {
      now,
      policy,
      pace: options.pace,
      signal: actorSignal,
      onProgress: (message) => options.onProgress?.(`Executing: ${message}`),
      onStepComplete: (step) => {
        if (step.action !== 'navigate') return;
        // Only the opening navigation sets the floor: later navigations are
        // real content changes, and frames from the page before them are
        // legitimate. Everything presented before the application first
        // finished loading is the blank or pre-application stage.
        if (captureReady) return;
        captureReady = true;
        captureFloorMs = Math.round(now());
      },
    });
    actor = actorInstance;

    let status: RunManifest['status'] = 'completed';
    let failure: unknown;
    try {
      await actorInstance.run(project.steps);
      guard?.throwIfBlocked();
    } catch (error) {
      // A guard block is always a safety failure, even when its abort signal
      // also cancels the actor or the user pressed Ctrl+C.
      const guardError = guard?.error();
      if (guardError !== undefined) {
        status = 'failed';
        failure = guardError;
      } else {
        // An abort can surface as a browser error rather than ActorAbortError;
        // the signal is the authority on whether the user cancelled.
        status =
          error instanceof ActorAbortError || options.signal?.aborted ? 'cancelled' : 'failed';
        failure = error;
      }
    } finally {
      // A crashed page can make stop fail; the frames already on disk and the
      // original failure are more useful than a secondary error.
      await capture.stop().catch(() => {});
    }
    // A frame that could not be stored is a capture failure even when the
    // browser interactions themselves succeeded.
    const captureFailure = capture.error();
    if (failure === undefined && captureFailure) {
      status = 'failed';
      failure = captureFailure;
    }
    if (failure === undefined) {
      const guardError = guard?.error();
      if (guardError !== undefined) {
        status = 'failed';
        failure = guardError;
      }
    }

    const endedAtMs = Math.round(now());
    if (actorInstance.recoveries.length > 0) manifest.recoveries = [...actorInstance.recoveries];
    const timeline: Timeline = {
      viewport: captureViewport,
      endedAtMs,
      events: [...actorInstance.recordedEvents],
    };
    writeFileSync(join(runDir, 'timeline.json'), `${JSON.stringify(timeline, null, 2)}\n`);
    writeFileSync(join(runDir, 'frames.json'), `${JSON.stringify(capture.frames, null, 2)}\n`);
    manifest.frames = capture.frames.length;
    manifest.framesBytes = capture.bytes();
    manifest.captureDurationMs = endedAtMs;
    manifest.timings = { ...manifest.timings, captureMs: elapsedMs(captureStartedAt) };

    if (failure !== undefined) {
      manifest.status = status;
      manifest.failureStage = failure instanceof SideEffectBlockedError ? 'guard' : 'capture';
      manifest.error = failure instanceof Error ? failure.message : String(failure);
      recordFailure(manifest, failure, manifest.failureStage, status === 'cancelled');
      writeManifest();
      throw failure;
    }

    await context.close();

    let videoPath: string | null = null;
    if (!options.skipExport) {
      if (capture.frames.length === 0) {
        // Export was requested and there is nothing to encode: reporting a
        // completed run here would hand back a manifest with no video.
        const error = new Error('No browser frames were captured; nothing to export.');
        manifest.status = 'failed';
        manifest.error = error.message;
        recordFailure(manifest, error, 'export');
        writeManifest();
        throw error;
      }
      try {
        options.onProgress?.('Composing video', 0);
        videoPath = join(runDir, 'demo.mp4');
        const composeStartedAt = performance.now();
        const composed = await composeVideo({
          runDir,
          frames: capture.frames,
          timeline,
          outputPath: videoPath,
          theme: presentationTheme,
          fps: project.presentation.fps,
          stage: { width: project.presentation.width, height: project.presentation.height },
          appearance: {
            ...(project.presentation.stage?.background
              ? { background: project.presentation.stage.background }
              : {}),
            ...(project.presentation.stage?.radius !== undefined
              ? { radius: project.presentation.stage.radius }
              : {}),
            ...(project.presentation.cursor ? { cursor: project.presentation.cursor } : {}),
          },
          ...(project.presentation.elements ? { elements: project.presentation.elements } : {}),
          ...(project.presentation.brand ? { brand: project.presentation.brand } : {}),
          ...recordComposeDirection(project.presentation, options.pace ?? 'normal'),
          signal: options.signal,
          onProgress: (fraction) =>
            options.onProgress?.('Composing video', Math.min(0.99, fraction)),
        });
        manifest.durationMs = composed.durationMs;
        manifest.video = 'demo.mp4';
        manifest.output = {
          width: composed.width,
          height: composed.height,
          fps: composed.fps,
          frames: composed.renderedFrames,
        };
        manifest.lastExport = buildRunExportRecord(
          resolveExportPresentation(project.presentation, {
            theme: presentationTheme,
            fps: project.presentation.fps,
            stage: { width: project.presentation.width, height: project.presentation.height },
          }),
          requestedPace,
          'mp4',
        );
        manifest.timings = {
          ...manifest.timings,
          ...(composed.timings ?? {}),
          exportMs: elapsedMs(composeStartedAt),
        };
      } catch (error) {
        manifest.status = options.signal?.aborted ? 'cancelled' : 'failed';
        manifest.failureStage = 'export';
        manifest.error = error instanceof Error ? error.message : String(error);
        recordFailure(manifest, error, 'export', options.signal?.aborted === true);
        writeManifest();
        throw error;
      }
    }

    // `captured` is an honest terminal state for a recording that was never
    // meant to produce a video; `completed` always means the video exists.
    manifest.status = options.skipExport ? 'captured' : 'completed';
    writeManifest();
    options.onProgress?.('Run complete', 1);

    return {
      runDir,
      videoPath,
      durationMs: manifest.durationMs ?? endedAtMs,
      frameCount: capture.frames.length,
      output: manifest.output ?? null,
      recoveries: [...actorInstance.recoveries],
      ...(manifest.guard === undefined ? {} : { guard: manifest.guard }),
      ...(manifest.timings === undefined ? {} : { timings: manifest.timings }),
    };
  } catch (error) {
    // Setup failures (context, navigation guard, capture start) have no
    // manifest yet: record them so the run directory is not an invisible
    // half-run. Later failures already wrote their own terminal manifest.
    if (!manifestWritten) {
      manifest.status = options.signal?.aborted ? 'cancelled' : 'failed';
      manifest.error = error instanceof Error ? error.message : String(error);
      recordFailure(manifest, error, 'setup', options.signal?.aborted === true);
      writeManifest();
    }
    throw error;
  } finally {
    // A close failure must not replace the run's real outcome.
    await browser.close().catch(() => {});
  }
}

/**
 * Create a run directory that no other run shares. The base id already has
 * millisecond precision; the suffix covers two runs starting in the same
 * millisecond (concurrent CLI/Studio jobs) instead of silently overwriting.
 */
export function createRunDirectory(outputDir: string, baseId: string): string {
  mkdirSync(outputDir, { recursive: true });
  for (let attempt = 1; attempt <= 100; attempt += 1) {
    const directory = join(outputDir, attempt === 1 ? baseId : `${baseId}-${attempt}`);
    try {
      mkdirSync(directory);
      return directory;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
  throw new Error(`Could not create a unique run directory for "${baseId}".`);
}

export interface PreviewOptions {
  headed?: boolean | undefined;
  pace?: Pace | undefined;
  allowConsequentialActions?: boolean | undefined;
  /** Opt-in no-side-effects guard: block state-changing requests and stop. */
  noSideEffects?: boolean | undefined;
  /** Explicit `METHOD origin/path` allowlist entries for the guard. */
  allowRequests?: readonly string[] | undefined;
  /** Authorized session state file; stays local and out of the project. */
  storageState?: string | undefined;
  signal?: AbortSignal | undefined;
  onProgress?: ((message: string) => void) | undefined;
  /** How long a missing target may be retried before recovery gives up. */
  recoveryBudgetMs?: number | undefined;
}

/** Execute a project visibly without capturing, for a quick review. */
export async function previewProject(
  projectInput: JourneyProject,
  options: PreviewOptions = {},
): Promise<{
  events: TimelineEvent[];
  recoveries: RecoveryDecision[];
  endedAtMs: number;
  guard?: SideEffectGuardReport | undefined;
}> {
  const project = projectSchema.parse(projectInput);
  assertValidProject(project, {
    allowConsequentialActions: options.allowConsequentialActions,
  });
  parseRequestAllowlist(options.allowRequests ?? []);
  const clock = createRunClock();
  const captureViewport = captureViewportForPresentation(project.presentation);
  const policy = createSafetyPolicy(project.target.url, {
    allowConsequentialActions: options.allowConsequentialActions,
  });
  const browser = await chromium.launch({ headless: options.headed !== true });

  try {
    const context = await newJourneyContext(browser, {
      viewport: captureViewport,
      storageState: options.storageState,
      guard: {
        approvedOrigins: policy.approvedOrigins,
        noSideEffects: options.noSideEffects,
        allowRequests: options.allowRequests,
        onBlocked: (url) =>
          options.onProgress?.(`Blocked navigation outside approved origins: ${url}`),
      },
    });
    const guard = requestGuardFor(context);
    const actorSignal =
      guard !== undefined && options.signal !== undefined
        ? AbortSignal.any([options.signal, guard.signal])
        : (guard?.signal ?? options.signal);
    const page = await context.newPage();
    const actor = new Actor(page, {
      now: clock.now,
      policy,
      pace: options.pace,
      recoveryBudgetMs: options.recoveryBudgetMs,
      signal: actorSignal,
      onProgress: options.onProgress,
    });
    try {
      await actor.run(project.steps);
    } catch (error) {
      const guardError = guard?.error();
      if (guardError !== undefined) throw guardError;
      throw error;
    }
    guard?.throwIfBlocked();
    const guardReport = guard?.report();
    return {
      events: [...actor.recordedEvents],
      recoveries: [...actor.recoveries],
      // The recorded span, including the final action and its hold: the last
      // event's timestamp alone would end before the run did.
      endedAtMs: Math.round(clock.now()),
      ...(guardReport === undefined ? {} : { guard: guardReport }),
    };
  } finally {
    await browser.close();
  }
}

export interface ExportOptions {
  /** Output file; defaults to a timestamped file inside the run directory. */
  outputPath?: string | undefined;
  /** Container to encode. Defaults to the output path's extension, then MP4. */
  format?: VideoFormat | undefined;
  /** Encoding effort: draft, balanced (default) or high. */
  quality?: ExportQuality | undefined;
  /** GIF palette strategy; `auto` (default) bounds memory by clip length. */
  gifPalette?: 'auto' | 'single-pass' | 'two-pass' | undefined;
  theme?: ThemeName | undefined;
  fps?: number | undefined;
  /** Override the stored presentation size (for example a legacy run). */
  stage?: { width: number; height: number } | undefined;
  pace?: Pace | undefined;
  /** Override the project's `presentation.motion` setting. */
  motion?: 'smooth' | 'none' | undefined;
  /**
   * A complete presentation override (for example an edited presentation
   * applied to existing recorded evidence). When present it replaces the
   * stored project's presentation; explicit theme/fps/motion/stage options
   * still win over it.
   */
  presentation?: Presentation | undefined;
  /**
   * Encode only this span of the composition (run clock). A short clip keeps
   * the same overlays, transitions and pacing as a full export, but never
   * replaces the run's main video or its export record.
   */
  clip?: { startMs: number; endMs: number } | undefined;
  /**
   * Reuse a verified encoded artifact for identical inputs. `true`/omitted
   * uses the bounded per-run cache; `false` disables it; an object tunes the
   * directory and limits. A cache never changes the produced video.
   */
  cache?: boolean | ExportCacheOptions | undefined;
  /** Reports whether this export came from the cache, for CLI/Studio display. */
  onCache?: ((hit: boolean) => void) | undefined;
  /** Reports the local export phase timings once the export succeeds. */
  onTimings?: ((timings: ExportTimings) => void) | undefined;
  onProgress?: ((fraction: number) => void) | undefined;
  signal?: AbortSignal | undefined;
}

/** Presentation values resolved for one export, after stored values and overrides. */
export interface ResolvedExportPresentation {
  theme: ThemeName;
  fps: number;
  motion: 'smooth' | 'none';
  stage: { width: number; height: number };
  appearance: StageAppearance;
  elements?: Presentation['elements'] | undefined;
  brand?: Presentation['brand'] | undefined;
  sceneTransition?: Presentation['sceneTransition'] | undefined;
  pacing?: Presentation['pacing'] | undefined;
}

/**
 * Resolve every presentation value an export draws from. A complete
 * presentation override replaces the stored project presentation, while an
 * explicit single-field option (theme, fps, motion, stage) still wins. This is
 * pure so the precedence and the cache-key inputs can be tested without
 * starting an encoder.
 */
export function resolveExportPresentation(
  stored: Presentation | null,
  options: Pick<ExportOptions, 'theme' | 'fps' | 'stage' | 'motion' | 'presentation'> = {},
): ResolvedExportPresentation {
  let override: Presentation | undefined;
  if (options.presentation !== undefined) {
    const parsed = presentationSchema.safeParse(options.presentation);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new Error(
        `Presentation override is invalid${issue ? ` at ${issue.path.join('.') || 'root'}: ${issue.message}` : '.'}`,
      );
    }
    override = parsed.data;
  }
  const source = override ?? stored;
  const stage = options.stage ?? {
    width: source?.width ?? REFERENCE_STAGE.width,
    height: source?.height ?? REFERENCE_STAGE.height,
  };
  return {
    theme: options.theme ?? source?.theme ?? 'dark',
    fps: options.fps ?? source?.fps ?? 30,
    motion: options.motion ?? source?.motion ?? 'smooth',
    stage: { width: stage.width, height: stage.height },
    appearance: {
      ...(source?.stage?.background ? { background: source.stage.background } : {}),
      ...(source?.stage?.radius !== undefined ? { radius: source.stage.radius } : {}),
      ...(source?.cursor ? { cursor: source.cursor } : {}),
    },
    elements: source?.elements,
    brand: source?.brand,
    ...(source?.sceneTransition ? { sceneTransition: source.sceneTransition } : {}),
    ...(source?.pacing ? { pacing: source.pacing } : {}),
  };
}

/** Section signatures for one resolved export setting set. */
function exportSettingSignatures(
  resolved: ResolvedExportPresentation,
  pace: Pace,
  format: VideoFormat,
): RunExportRecordSignatures {
  const digest = (value: unknown): string => sha256(canonicalJson(value));
  return {
    format: digest(format),
    theme: digest(resolved.theme),
    pace: digest(pace),
    size: digest(resolved.stage),
    fps: digest(resolved.fps),
    motion: digest(resolved.motion),
    appearance: digest(resolved.appearance),
    transition: digest(resolved.sceneTransition ?? null),
    captions: digest(resolved.elements ?? []),
    brand: digest(resolved.brand ?? null),
    pacing: digest(resolved.pacing ?? null),
  };
}

/** Build the manifest record for a completed full export. */
function buildRunExportRecord(
  resolved: ResolvedExportPresentation,
  pace: Pace,
  format: VideoFormat,
  exportedAt = new Date().toISOString(),
): RunExportRecord {
  const signatures = exportSettingSignatures(resolved, pace, format);
  return {
    exportedAt,
    format,
    theme: resolved.theme,
    pace,
    fps: resolved.fps,
    motion: resolved.motion,
    width: resolved.stage.width,
    height: resolved.stage.height,
    signatures,
    signature: sha256(canonicalJson(signatures)),
  };
}

/** Summary of the last full export stored in a run manifest. */
export interface RunExportStateSummary {
  exportedAt: string;
  format: VideoFormat;
  theme: ThemeName;
  pace: Pace;
  fps: number;
  motion: 'smooth' | 'none';
  width: number;
  height: number;
}

/** Whether the current settings match the run's last full export. */
export interface RunExportSettingsComparison {
  lastExport: RunExportStateSummary | null;
  matches: boolean;
  /** Areas that differ from the last export, in a stable order. */
  changes: ExportSettingArea[];
}

const EXPORT_SETTING_AREAS: readonly ExportSettingArea[] = [
  'format',
  'theme',
  'pace',
  'size',
  'fps',
  'motion',
  'appearance',
  'transition',
  'captions',
  'brand',
  'pacing',
];

/**
 * Compare current Studio export settings with the run's recorded last export.
 * Uses the same resolution as `exportRun`, so the answer names exactly the
 * edits that a re-export would apply. Legacy runs without a record report an
 * unknown state rather than a false match.
 */
export function compareRunExportSettings(
  runDirInput: string,
  options: Pick<ExportOptions, 'presentation' | 'theme' | 'pace' | 'format'> = {},
): RunExportSettingsComparison {
  const runDir = resolve(runDirInput);
  const manifest = readManifest(join(runDir, 'run.json'));
  const record = manifest?.lastExport;
  if (!record) return { lastExport: null, matches: false, changes: [] };
  const stored = readStoredPresentation(runDir);
  const resolved = resolveExportPresentation(stored, options);
  const pace = options.pace ?? 'normal';
  const format = options.format ?? 'mp4';
  const current = exportSettingSignatures(resolved, pace, format);
  const changes = EXPORT_SETTING_AREAS.filter((area) => current[area] !== record.signatures[area]);
  return {
    lastExport: {
      exportedAt: record.exportedAt,
      format: record.format,
      theme: record.theme,
      pace: record.pace,
      fps: record.fps,
      motion: record.motion,
      width: record.width,
      height: record.height,
    },
    matches: changes.length === 0,
    changes,
  };
}

/**
 * Options for rendering one composed preview frame. They mirror the export
 * options Studio sends on re-export, so the preview shows the same result.
 */
export interface ExportPreviewFrameOptions {
  /** Run-clock time to draw, in milliseconds. */
  tMs: number;
  presentation?: Presentation | undefined;
  theme?: ThemeName | undefined;
  pace?: Pace | undefined;
  /** Longest side of the encoded preview; defaults to 960 px. */
  previewMaxSide?: number | undefined;
}

/** A batch of run-clock times rendered with one shared composition pipeline. */
export interface ExportPreviewFramesOptions extends Omit<ExportPreviewFrameOptions, 'tMs'> {
  timesMs: number[];
}

function assertPreviewTime(tMs: number): void {
  if (!Number.isFinite(tMs) || tMs < 0 || tMs > MAX_FRAME_TIME_MS) {
    throw new Error('Preview time is outside the run bound.');
  }
}

/** Load the same inputs and resolved presentation for single and batch previews. */
function preparePreviewComposition(
  runDirInput: string,
  options: Omit<ExportPreviewFrameOptions, 'tMs'>,
) {
  const runDir = resolve(runDirInput);
  const timelinePath = join(runDir, 'timeline.json');
  const framesPath = join(runDir, 'frames.json');
  if (!existsSync(timelinePath) || !existsSync(framesPath)) {
    throw new Error('This run has no recorded timeline or frames to preview.');
  }
  const timeline = JSON.parse(readFileSync(timelinePath, 'utf8')) as Timeline;
  timelineSchema.parse(timeline);
  const frames = parseFrameList(JSON.parse(readFileSync(framesPath, 'utf8')));
  const stored = readStoredPresentation(runDir);
  const resolved = resolveExportPresentation(stored, {
    ...(options.presentation === undefined ? {} : { presentation: options.presentation }),
    ...(options.theme === undefined ? {} : { theme: options.theme }),
  });
  assertSupportedStage(resolved.stage);
  return { runDir, frames, timeline, resolved };
}

/**
 * Render one frame of an existing run with the same presentation resolution,
 * layout, motion plan, transition, overlays and brand drawing as a re-export.
 * This is the single-frame preview behind Studio's in-editor playback preview;
 * it reads run artifacts only and never starts a browser or an encoder.
 */
export async function renderExportPreviewFrame(
  runDirInput: string,
  options: ExportPreviewFrameOptions,
): Promise<RenderedCompositionFrame> {
  assertPreviewTime(options.tMs);
  const { runDir, frames, timeline, resolved } = preparePreviewComposition(runDirInput, options);
  const { theme, motion, stage, appearance, elements, brand, sceneTransition, pacing } = resolved;
  const [frame] = await renderComposedFrames({
    runDir,
    frames,
    timeline,
    timesMs: [options.tMs],
    theme,
    stage,
    appearance,
    ...(elements ? { elements } : {}),
    ...(brand ? { brand } : {}),
    ...(sceneTransition ? { transition: sceneTransition } : {}),
    ...(options.previewMaxSide === undefined ? {} : { previewMaxSide: options.previewMaxSide }),
    profile: motionProfileForMode(options.pace ?? 'normal', motion, pacing),
  });
  return frame!;
}

/**
 * Render several frames of one run in a single request. Studio prefetches a
 * short window on the same composition clock for smooth composed playback;
 * one renderer serves the batch, so decoding and planning happen once.
 */
export async function renderExportPreviewFrames(
  runDirInput: string,
  options: ExportPreviewFramesOptions,
): Promise<RenderedCompositionFrame[]> {
  if (!Array.isArray(options.timesMs) || options.timesMs.length === 0) {
    throw new Error('At least one preview time is required.');
  }
  for (const time of options.timesMs) assertPreviewTime(time);
  const { runDir, frames, timeline, resolved } = preparePreviewComposition(runDirInput, options);
  const { theme, motion, stage, appearance, elements, brand, sceneTransition, pacing } = resolved;
  return renderComposedFrames({
    runDir,
    frames,
    timeline,
    timesMs: options.timesMs,
    theme,
    stage,
    appearance,
    ...(elements ? { elements } : {}),
    ...(brand ? { brand } : {}),
    ...(sceneTransition ? { transition: sceneTransition } : {}),
    ...(options.previewMaxSide === undefined ? {} : { previewMaxSide: options.previewMaxSide }),
    profile: motionProfileForMode(options.pace ?? 'normal', motion, pacing),
  });
}

/** Re-compose an existing run from its stored frames and timeline. */
export async function exportRun(runDirInput: string, options: ExportOptions = {}): Promise<string> {
  // A cancelled export is cancelled even when a cached artifact exists: the
  // caller asked to stop, not to be handed a result.
  if (options.signal?.aborted) throw new Error('Export cancelled.');
  const exportStartedAt = performance.now();
  const runDir = resolve(runDirInput);
  const timelinePath = join(runDir, 'timeline.json');
  const framesPath = join(runDir, 'frames.json');
  if (!existsSync(timelinePath) || !existsSync(framesPath)) {
    throw new Error(`"${runDir}" is not a Journey run (missing timeline.json or frames.json).`);
  }

  // Run artifacts are untrusted input: validate the shape and bounds before
  // the timeline drives the render loop, and never trust run.json blindly.
  const timelineRaw = readFileSync(timelinePath, 'utf8');
  const timeline = JSON.parse(timelineRaw) as Timeline;
  timelineSchema.parse(timeline);
  const framesRaw = readFileSync(framesPath, 'utf8');
  const frames = parseFrameList(JSON.parse(framesRaw));
  const manifestPath = join(runDir, 'run.json');
  // A manifest is metadata: a corrupt one must not block re-export.
  const manifest = readManifest(manifestPath);
  // A run directory is untrusted input: only a valid stored project may
  // influence presentation, and an explicit option always wins.
  const stored = readStoredPresentation(runDir);
  const resolved = resolveExportPresentation(stored, options);
  const { theme, fps, motion, stage, appearance, elements, brand, sceneTransition, pacing } =
    resolved;
  const fromPath = options.outputPath ? videoFormatFromPath(options.outputPath) : null;
  if (options.format && fromPath && options.format !== fromPath) {
    throw new Error(
      `Output "${options.outputPath}" has a ${fromPath} extension but the requested format is ${options.format}.`,
    );
  }
  const format = options.format ?? fromPath ?? 'mp4';
  const outputPath =
    options.outputPath ??
    join(runDir, `${options.clip ? 'clip' : 'export'}-${timestampId()}.${format}`);
  // Fail before hashing frames or starting an encoder if the requested output
  // cannot be produced at all.
  assertSupportedStage(stage);
  const pace = options.pace ?? 'normal';

  // Content-addressed reuse. Every input that can change the bytes is in the
  // key; the artifact is verified before it is used (see cache.ts).
  const cacheOption = options.cache;
  const cacheConfig = typeof cacheOption === 'object' ? cacheOption : {};
  const cache =
    cacheOption === false || cacheConfig.enabled === false
      ? null
      : new ExportCache(runDir, cacheConfig);
  const cacheStartedAt = performance.now();
  let cacheKey: string | null = null;
  let cached: ReturnType<ExportCache['get']> = null;
  if (cache) {
    const framesDigest = sha256(
      [
        framesRaw,
        ...frames.map(
          (frame) =>
            `${frame.file}\u0000${frame.tMs}\u0000${sha256(
              readFileSync(join(runDir, 'frames', frame.file)),
            )}`,
        ),
      ].join('\n'),
    );
    cacheKey = exportCacheKey({
      format,
      clip: options.clip ?? null,
      quality: options.quality ?? 'balanced',
      gifPalette: options.gifPalette ?? 'auto',
      theme,
      fps,
      stage,
      motion,
      pace,
      appearance: { ...appearance },
      elements: elements ?? [],
      brand: brand ?? null,
      ...(sceneTransition ? { sceneTransition } : {}),
      ...(pacing ? { pacing } : {}),
      timelineDigest: sha256(timelineRaw),
      framesDigest,
    });
    cached = cache.get(cacheKey, format, outputPath);
  }
  const cacheMs = cache ? elapsedMs(cacheStartedAt) : 0;

  // A cache hit performs no compositor rebuild, render or encode work, so
  // those phases stay 0.
  const timings: ExportTimings = {
    cacheMs,
    cacheHit: false,
    rebuildMs: 0,
    renderMs: 0,
    encodeMs: 0,
    exportMs: 0,
  };
  let composed: ComposeResult;
  if (cached?.media) {
    composed = cached.media;
    timings.cacheHit = true;
    options.onCache?.(true);
    options.onProgress?.(1);
  } else {
    composed = await composeVideo({
      runDir,
      frames,
      timeline,
      outputPath,
      format,
      ...(options.clip ? { clip: options.clip } : {}),
      ...(options.quality ? { quality: options.quality } : {}),
      ...(options.gifPalette ? { gifPalette: options.gifPalette } : {}),
      theme,
      fps,
      stage,
      appearance,
      ...(elements ? { elements } : {}),
      ...(brand ? { brand } : {}),
      ...(sceneTransition ? { transition: sceneTransition } : {}),
      profile: motionProfileForMode(pace, motion, pacing),
      signal: options.signal,
      onProgress: options.onProgress,
    });
    options.onCache?.(false);
    if (composed.timings) {
      timings.rebuildMs = composed.timings.rebuildMs;
      timings.renderMs = composed.timings.renderMs;
      timings.encodeMs = composed.timings.encodeMs;
    }
    if (cache && cacheKey) {
      // Cache only the media description: timings describe this call, not the artifact.
      cache.put(cacheKey, format, outputPath, {
        durationMs: composed.durationMs,
        renderedFrames: composed.renderedFrames,
        width: composed.width,
        height: composed.height,
        fps: composed.fps,
      });
    }
  }
  timings.exportMs = elapsedMs(exportStartedAt);

  if (manifest && !options.clip) {
    // A clip is an extra artifact, not the run's main export: keep the run's
    // video, duration and export record untouched. Record only videos that
    // live inside the run directory: the Studio serves them from there, and a
    // manifest must never point at arbitrary files.
    const relativeVideo = relative(runDir, resolve(outputPath));
    const insideRun =
      relativeVideo !== '' && !relativeVideo.startsWith('..') && !isAbsolute(relativeVideo);
    if (insideRun) {
      // A capture-only run, or one whose only failure was the export itself,
      // now has a valid video: reconcile the outcome instead of leaving a
      // stale failure next to a playable file.
      const recovered = manifest.status === 'captured' || manifest.failureStage === 'export';
      const updated: RunManifest = {
        ...manifest,
        status: recovered ? 'completed' : manifest.status,
        video: relativeVideo.split(sep).join('/'),
        durationMs: composed.durationMs,
        output: {
          width: composed.width,
          height: composed.height,
          fps: composed.fps,
          frames: composed.renderedFrames,
        },
        lastExport: buildRunExportRecord(resolved, pace, format),
        timings: { ...manifest.timings, ...timings },
      };
      if (recovered) {
        delete updated.error;
        delete updated.failureStage;
        delete updated.failure;
      }
      writeFileSync(manifestPath, `${JSON.stringify(updated, null, 2)}\n`);
    }
  }
  options.onTimings?.(timings);

  return outputPath;
}

export function listRuns(outputDir: string): RunManifest[] {
  if (!existsSync(outputDir)) return [];
  const runs: RunManifest[] = [];
  for (const entry of readdirSync(outputDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const manifestPath = join(outputDir, entry.name, 'run.json');
    if (!existsSync(manifestPath)) continue;
    try {
      const parsed = runManifestSchema.safeParse(JSON.parse(readFileSync(manifestPath, 'utf8')));
      if (!parsed.success) continue; // Ignore corrupt manifests.
      // The directory name is the run's identity. A manifest is data on disk,
      // so it must not be able to point the Studio at another directory.
      runs.push({ ...parsed.data, id: entry.name });
    } catch {
      // Ignore unreadable manifests.
    }
  }
  return runs.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

const runExportSignaturesSchema = z.object({
  format: z.string(),
  theme: z.string(),
  pace: z.string(),
  size: z.string(),
  fps: z.string(),
  motion: z.string(),
  appearance: z.string(),
  transition: z.string(),
  captions: z.string(),
  brand: z.string(),
  pacing: z.string(),
});

const runExportRecordSchema = z.object({
  exportedAt: z.string(),
  format: z.enum(['mp4', 'webm', 'gif']),
  theme: z.enum(['light', 'dark']),
  pace: z.enum(['fast', 'normal', 'slow']),
  fps: z.number().positive(),
  motion: z.enum(['smooth', 'none']),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  signatures: runExportSignaturesSchema,
  signature: z.string(),
});

/** Fields a manifest must provide before any of its paths are used. */
const runManifestSchema = z.object({
  schemaVersion: z.literal(1),
  id: z.string(),
  createdAt: z.string(),
  status: z.enum(['completed', 'failed', 'cancelled', 'captured']),
  project: z.string(),
  video: z.string().nullable(),
  durationMs: z.number().nullable(),
  captureDurationMs: z.number().nonnegative().optional(),
  framesBytes: z.number().int().nonnegative().optional(),
  frames: z.number(),
  viewport: z.object({ width: z.number(), height: z.number() }),
  // An invalid/malformed snapshot is ignored (legacy defaults apply) instead
  // of hiding the whole run or trusting partial values.
  recording: recordingOptionsSnapshotSchema.optional().catch(undefined),
  output: z
    .object({
      width: z.number().int().positive(),
      height: z.number().int().positive(),
      fps: z.number().positive(),
      frames: z.number().int().nonnegative(),
    })
    .optional(),
  failureStage: z.enum(['capture', 'export', 'guard']).optional(),
  error: z.string().optional(),
  failure: runFailureSchema.optional(),
  source: z.enum(['browser', 'desktop']).optional(),
  sessionId: z.string().optional(),
  desktop: z
    .object({
      platform: z.enum(['windows', 'macos', 'linux']),
      app: z.string().optional(),
      redaction: z.object({
        totalEntries: z.number().int().nonnegative(),
        executedEntries: z.number().int().nonnegative(),
        redactedEntries: z.number().int().nonnegative(),
        redactedActionIds: z.array(z.string()),
      }),
      geometry: z
        .object({
          bounds: z.object({
            x: z.number(),
            y: z.number(),
            width: z.number(),
            height: z.number(),
          }),
          frame: z.object({ width: z.number(), height: z.number() }),
          scale: z.number(),
        })
        .optional(),
    })
    .optional(),
  guard: z
    .object({
      policy: z.literal('no-side-effects'),
      outcome: z.enum(['passed', 'blocked']),
      blockedRequests: z.array(
        z.object({ method: z.string(), origin: z.string(), path: z.string() }),
      ),
      allowlistedRequests: z.array(
        z.object({ method: z.string(), origin: z.string(), path: z.string() }),
      ),
    })
    .optional(),
  environment: z
    .object({
      engine: z.string().nullable(),
      browserVersion: z.string().nullable(),
      deviceScaleFactor: z.number().positive().nullable(),
      fonts: z.array(z.string()).nullable(),
      appRevision: z.string().nullable(),
      fixtureSeed: z.string().nullable(),
      recording: z
        .object({
          theme: z.string().nullable(),
          pace: z.string().nullable(),
          headed: z.boolean().nullable(),
          skipExport: z.boolean().nullable(),
        })
        .nullable(),
      capture: z
        .object({
          width: z.number().positive().nullable(),
          height: z.number().positive().nullable(),
          deviceScaleFactor: z.number().positive().nullable(),
          fps: z.number().positive().nullable(),
          format: z.string().nullable(),
          quality: z.string().nullable(),
        })
        .nullable(),
    })
    .optional(),
  recoveries: z
    .array(
      z.object({
        action: z.string(),
        reason: z.enum(['delayed', 'equivalent-identity', 'region-context']),
        requested: z.string(),
        recovered: z.string(),
      }),
    )
    .optional(),
  timings: runTimingsSchema.optional(),
  lastExport: runExportRecordSchema.optional().catch(undefined),
});

/**
 * Structural bounds for a persisted timeline. The event payloads are consumed
 * defensively downstream, but an unbounded `endedAtMs` would make the export
 * loop effectively infinite.
 */
const timelineSchema = z.object({
  viewport: z.object({ width: z.number().positive(), height: z.number().positive() }),
  endedAtMs: z
    .number()
    .nonnegative()
    .max(60 * 60 * 1_000),
  events: z.array(z.record(z.string(), z.unknown())),
});

/**
 * A frame file name safe to join under the run's frames directory: one path
 * segment, no traversal, no separators.
 */
const frameFileSchema = z
  .string()
  .refine((file) => isSafeFrameFileName(file), 'expected a plain frame file name');

/**
 * Run artifacts are untrusted input: `frames.json` could name a file outside
 * the run directory, and the compositor would read it. Only plain file names
 * with a plausible timestamp are accepted.
 */
function parseFrameList(value: unknown): CapturedFrame[] {
  const frameTime = z.number().finite().nonnegative().max(MAX_FRAME_TIME_MS);
  // Presentation time may precede the run origin (documented in frames.ts)
  // but stays within a bounded window.
  const presentationTime = z.number().finite().min(-60_000).max(MAX_FRAME_TIME_MS);
  const parsed = z
    .array(
      z
        .object({
          file: frameFileSchema,
          tMs: frameTime,
          presentedAtMs: presentationTime.optional(),
        })
        .loose(),
    )
    .safeParse(value);
  if (!parsed.success) {
    throw new Error(
      'frames.json is invalid: every frame needs a plain file name and a timestamp inside the run bound.',
    );
  }
  return value as CapturedFrame[];
}

/**
 * The stored project's presentation settings, if the file is present and
 * valid. Anything unreadable falls back to the documented defaults rather
 * than failing an export.
 */
function readStoredPresentation(runDir: string): Presentation | null {
  const projectPath = join(runDir, 'demo.journey.json');
  if (!existsSync(projectPath)) return null;
  try {
    const raw = JSON.parse(readFileSync(projectPath, 'utf8')) as { schemaVersion?: unknown };
    const parsed =
      raw.schemaVersion === 2 ? desktopProjectSchema.safeParse(raw) : projectSchema.safeParse(raw);
    return parsed.success ? parsed.data.presentation : null;
  } catch {
    return null;
  }
}

/** A valid stored manifest, or null for a missing or corrupt one. */
function readManifest(path: string): RunManifest | null {
  if (!existsSync(path)) return null;
  try {
    return runManifestSchema.safeParse(JSON.parse(readFileSync(path, 'utf8'))).data ?? null;
  } catch {
    return null;
  }
}

function normalizeEnvironmentString(value: string | undefined): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

/**
 * Capture the installed font families when fontconfig is available. The
 * command is fixed, has a short timeout and never fails a recording when the
 * platform has no fc-list binary. Null means "not recorded", not "no fonts".
 */
function collectSystemFonts(): string[] | null {
  const override = process.env['JOURNEY_FONTS'];
  if (typeof override === 'string') {
    const parts = override
      .split(',')
      .map((part) => part.trim())
      .filter((part) => part !== '');
    return [...new Set(parts)].sort((a, b) => a.localeCompare(b));
  }
  const candidates = ['fc-list'];
  const fontConfigPath = process.env['FONTCONFIG_PATH'];
  if (typeof fontConfigPath === 'string' && fontConfigPath.trim() !== '') {
    // A relocatable user-local sysroot sets FONTCONFIG_PATH to <root>/etc/fonts.
    const root = dirname(dirname(resolve(fontConfigPath)));
    const sibling = join(root, 'usr', 'bin', 'fc-list');
    if (existsSync(sibling)) candidates.push(sibling);
  }
  if (existsSync('/usr/bin/fc-list')) candidates.push('/usr/bin/fc-list');
  for (const binary of candidates) {
    try {
      const output = execFileSync(binary, ['--format=%{family}\n'], {
        encoding: 'utf8',
        timeout: 2_000,
        maxBuffer: 1024 * 1024,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      const families = new Set<string>();
      for (const line of output.split(/\r?\n/)) {
        for (const family of line.split(',')) {
          const trimmed = family.trim();
          if (trimmed !== '') families.add(trimmed);
        }
      }
      if (families.size > 0) return [...families].sort((a, b) => a.localeCompare(b));
    } catch {
      // Try the next known location; a missing fontconfig binary means unknown.
    }
  }
  return null;
}

/**
 * Filesystem-safe timestamp with millisecond precision. Second precision
 * would let two runs of the same project in the same second share a directory
 * (and overwrite each other's frames and manifest).
 */
function timestampId(): string {
  return new Date().toISOString().replace(/[:.]/g, '-').slice(0, 23);
}

/** Content digest for cache identity: never a timestamp or a path. */
function sha256(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}
