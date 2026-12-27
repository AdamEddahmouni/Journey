/**
 * Replay - repeatable demonstrations.
 *
 * Orchestrates a full run: execute a validated project in a real browser,
 * capture frames and the interaction timeline, then compose and encode the
 * final video. Also re-exports an existing run without touching the browser.
 */

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import {
  desktopProjectSchema,
  projectSchema,
  slug,
  type JourneyProject,
  type Presentation,
  type RedactionReport,
} from '@journey/protocol';
import { z } from 'zod';
import { Actor, ActorAbortError, type RecoveryDecision } from '../actor/index.js';
import type { RequestGuardHandle } from '../actor/containment.js';
import { createRunClock } from '../capture/clock.js';
import {
  DEFAULT_CAPTURE_SETTINGS,
  startFrameCapture,
  type CapturedFrame,
} from '../capture/index.js';
import { MAX_FRAME_TIME_MS } from '../capture/frames.js';
import {
  composeVideo,
  encoderCodecName,
  selectExportEncoder,
  validateComposeWorkers,
  validateExportEncoder,
  THEMES,
  videoFormatFromPath,
  type ComposeResult,
  type ComposeStats,
  type ComposeWorkers,
  type EncoderProbe,
  type ExportEncoder,
  type ExportQuality,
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
import {
  assertBloodAllowed,
  launchJourneyBrowser,
  launchResolvedBrowser,
  resolveBrowserEngine,
  type BrowserEngineName,
  type BrowserEngineSelection,
} from '../browser-engine.js';
import { probeEngineForRun, type EngineCapabilityReport } from '../engine-capabilities.js';
import {
  APPLICATION_VIEWPORT,
  type Timeline,
  type TimelineEvent,
  type ViewportSize,
} from '../timeline.js';
import { assertValidProject } from '../validation/index.js';
import { ExportCache, exportCacheKey, type ExportCacheOptions } from './cache.js';
import { buildSceneProvenance, PROVENANCE_FILE } from '../regeneration/index.js';

export {
  CAPTURE_FORMAT_IDS,
  CAPTURE_FORMATS,
  LANDSCAPE_CAPTURE_FORMAT,
  aspectsMatch,
  assertNativeCaptureForStage,
  captureFormat,
  captureFormatForPresentation,
  isCaptureFormatId,
  type CaptureFormat,
  type CaptureFormatId,
} from './capture-formats.js';

export interface RecordOptions {
  /** Directory that receives one subdirectory per run. */
  outputDir: string;
  headed?: boolean | undefined;
  theme?: ThemeName | undefined;
  /** Demonstration pacing: fast, normal or slow. */
  pace?: Pace | undefined;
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
  /** Browser engine (ADR 0011); Blood recording is explicit-only. */
  browserEngine?: BrowserEngineSelection | undefined;
  /** Blood CDP discovery URL when the Blood engine is selected. */
  bloodCdpUrl?: string | undefined;
  /** Optional application version recorded in additive scene provenance. */
  applicationVersion?: string | undefined;
  /**
   * Browser capture geometry. Omitting it keeps the 1920x1080 Chromium
   * viewport at device scale 2 (the qualified default). A smaller portrait
   * viewport such as 450x800 records the application's responsive layout so
   * the same workflow stays readable in a 9:16 presentation.
   */
  capture?: CaptureGeometryInput | undefined;
}

export interface CaptureGeometryInput {
  viewport?: ViewportSize | undefined;
  deviceScaleFactor?: number | undefined;
}

export interface CaptureGeometry {
  viewport: ViewportSize;
  deviceScaleFactor: number;
}

/** Browser device scale factor used when the caller does not override it. */
export const DEFAULT_CAPTURE_DEVICE_SCALE_FACTOR = 2;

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
  /** Engine that produced this run, when launched through the engine seam. */
  browserEngine?: BrowserEngineName | undefined;
  /** Engine requested by the caller (chromium, blood or auto). */
  browserEngineRequested?: string | undefined;
  /** Why that engine was selected, including any auto fallback. */
  browserEngineReason?: string | undefined;
  /** Cached live capability probe for the selected engine at run time. */
  browserEngineProbe?: EngineCapabilityReport | undefined;
  /** Why the capability probe produced no report, when it failed. */
  browserEngineProbeError?: string | undefined;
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
  /** Browser device scale factor used for the capture; absent on legacy runs. */
  deviceScaleFactor?: number | undefined;
  /** Encoded output properties, present once a video exists. */
  output?: { width: number; height: number; fps: number; frames: number } | undefined;
  /** Where a failed run stopped, so a later successful export is unambiguous. */
  failureStage?: 'capture' | 'export' | 'guard' | undefined;
  error?: string | undefined;
  /** Redacted report of the opt-in no-side-effects guard, when enabled. */
  guard?: SideEffectGuardReport | undefined;
  /**
   * Where the run came from. Browser runs omit it for compatibility; desktop
   * projections set `desktop` and the original session id (ADR 0009).
   */
  source?: 'browser' | 'desktop' | undefined;
  sessionId?: string | undefined;
  /** Browser engine that captured the run (ADR 0011); absent on legacy runs. */
  browserEngine?: string | undefined;
  /** Engine requested by the caller (chromium, blood or auto); absent on legacy runs. */
  browserEngineRequested?: string | undefined;
  /** Why that engine was selected, including any auto fallback (ADR 0011). */
  browserEngineReason?: string | undefined;
  /** Live capability probe result for the engine, recorded at run time (ADR 0011). */
  browserEngineProbe?: EngineCapabilityReport | undefined;
  /** Why the capability probe produced no report, when it failed (ADR 0011). */
  browserEngineProbeError?: string | undefined;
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
  /** Conservative target recoveries the Actor made, reported for inspection. */
  recoveries?:
    | Array<{
        action: string;
        reason: 'delayed' | 'equivalent-identity';
        requested: string;
        recovered: string;
      }>
    | undefined;
}

export const CAPTURE_VIEWPORT = APPLICATION_VIEWPORT;

/**
 * Resolve and validate the browser capture geometry. The viewport is in CSS
 * pixels; the presentation stage is separate (project.presentation), so a
 * small responsive capture can be exported at a larger portrait resolution.
 * Chromium's screencast captures the CSS viewport size, so the viewport also
 * sets the stored frame resolution.
 */
export function resolveCaptureGeometry(
  capture?: CaptureGeometryInput | undefined,
): CaptureGeometry {
  const viewport = capture?.viewport ?? CAPTURE_VIEWPORT;
  const { width, height } = viewport;
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < 320 ||
    height < 320 ||
    width > 3_840 ||
    height > 3_840
  ) {
    throw new Error(
      `Unsupported capture viewport ${width}x${height}: width and height must be whole numbers between 320 and 3840.`,
    );
  }
  const deviceScaleFactor = capture?.deviceScaleFactor ?? DEFAULT_CAPTURE_DEVICE_SCALE_FACTOR;
  if (!Number.isFinite(deviceScaleFactor) || deviceScaleFactor < 1 || deviceScaleFactor > 4) {
    throw new Error(
      `Unsupported capture device scale factor ${deviceScaleFactor}: it must be between 1 and 4.`,
    );
  }
  return { viewport: { width, height }, deviceScaleFactor };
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
  // Refuse unqualified Blood combinations before a run directory exists.
  if (options.browserEngine === 'blood') {
    assertBloodAllowed({
      engine: 'blood',
      operation: 'record',
      headed: options.headed,
      storageState: options.storageState,
      noSideEffects: options.noSideEffects,
      allowRequests: options.allowRequests,
    });
  }
  // Fail before a browser starts if the requested output cannot be produced.
  assertSupportedStage({ width: project.presentation.width, height: project.presentation.height });
  const captureGeometry = resolveCaptureGeometry(options.capture);
  const captureViewport = captureGeometry.viewport;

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
    deviceScaleFactor: captureGeometry.deviceScaleFactor,
  };
  let manifestWritten = false;
  let guard: RequestGuardHandle | undefined;
  const writeManifest = (): void => {
    const report = guard?.report();
    if (report !== undefined) manifest.guard = report;
    writeFileSync(join(runDir, 'run.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    manifestWritten = true;
  };

  options.onProgress?.('Launching browser');
  const launched = await launchJourneyBrowser({
    headless: !options.headed,
    request: {
      engine: options.browserEngine,
      bloodCdpUrl: options.bloodCdpUrl,
      operation: 'record',
      headed: options.headed,
      storageState: options.storageState,
      noSideEffects: options.noSideEffects,
      allowRequests: options.allowRequests,
    },
  }).catch((error: unknown) => {
    // The run directory already exists: record why nothing will be in it.
    manifest.status = 'failed';
    manifest.error = error instanceof Error ? error.message : String(error);
    writeManifest();
    throw error;
  });
  const browser = launched.browser;
  manifest.browserEngine = launched.engine.engine;
  manifest.browserEngineRequested = launched.engine.requested;
  manifest.browserEngineReason = launched.engine.reason;
  // Probe before capture starts so the evidence travels with the run and does
  // not touch the recording clock. A probe failure is recorded, not thrown.
  const probe = await probeEngineForRun(launched.engine);
  if (probe.report !== undefined) manifest.browserEngineProbe = probe.report;
  if (probe.error !== undefined) manifest.browserEngineProbeError = probe.error;

  try {
    const policy = createSafetyPolicy(project.target.url, {
      allowConsequentialActions: options.allowConsequentialActions,
    });
    const context = await newJourneyContext(browser, {
      viewport: captureViewport,
      deviceScaleFactor: captureGeometry.deviceScaleFactor,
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
    const presentationTheme = options.theme ?? project.presentation.theme;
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
    const actor = new Actor(page, {
      now,
      policy,
      pace: options.pace,
      signal: actorSignal,
      onProgress: (message) => options.onProgress?.(`Executing: ${message}`),
      onStepComplete: (step) => {
        if (step.action !== 'navigate') return;
        // The first navigation in the project sets the floor even when earlier
        // steps were waits/asserts (captureReady already true): loading paints
        // between navigation start and completion are not application state.
        // Later navigations are real content changes; frames from the page
        // before them are legitimate.
        if (captureFloorMs !== null) return;
        captureReady = true;
        captureFloorMs = Math.round(now());
      },
    });

    let status: RunManifest['status'] = 'completed';
    let failure: unknown;
    try {
      await actor.run(project.steps);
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
    if (actor.recoveries.length > 0) manifest.recoveries = [...actor.recoveries];
    const timeline: Timeline = {
      viewport: captureViewport,
      endedAtMs,
      events: [...actor.recordedEvents],
    };
    const timelineRaw = `${JSON.stringify(timeline, null, 2)}\n`;
    const framesRaw = `${JSON.stringify(capture.frames, null, 2)}\n`;
    writeFileSync(join(runDir, 'timeline.json'), timelineRaw);
    writeFileSync(join(runDir, 'frames.json'), framesRaw);
    const writeRunProvenance = (): void => {
      const provenance = buildSceneProvenance(
        project,
        {
          runId,
          projectFile: manifest.project,
          videoFile: manifest.video,
          timeline,
          frames: capture.frames,
          browserEngine: manifest.browserEngine ?? null,
          browserEngineRequested: manifest.browserEngineRequested ?? null,
          viewport: manifest.viewport,
          timelineDigest: sha256(timelineRaw),
          framesManifestDigest: sha256(framesRaw),
        },
        {
          createdAt: manifest.createdAt,
          ...(options.applicationVersion !== undefined
            ? { applicationVersion: options.applicationVersion }
            : {}),
        },
      );
      writeFileSync(join(runDir, PROVENANCE_FILE), `${JSON.stringify(provenance, null, 2)}\n`);
    };
    manifest.frames = capture.frames.length;
    manifest.framesBytes = capture.bytes();
    manifest.captureDurationMs = endedAtMs;

    if (failure !== undefined) {
      manifest.status = status;
      manifest.failureStage = failure instanceof SideEffectBlockedError ? 'guard' : 'capture';
      manifest.error = failure instanceof Error ? failure.message : String(failure);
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
        writeManifest();
        throw error;
      }
      try {
        options.onProgress?.('Composing video', 0);
        videoPath = join(runDir, 'demo.mp4');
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
          profile: motionProfileForMode(options.pace ?? 'normal', project.presentation.motion),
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
      } catch (error) {
        manifest.status = options.signal?.aborted ? 'cancelled' : 'failed';
        manifest.failureStage = 'export';
        manifest.error = error instanceof Error ? error.message : String(error);
        writeManifest();
        writeRunProvenance();
        throw error;
      }
    }

    // `captured` is an honest terminal state for a recording that was never
    // meant to produce a video; `completed` always means the video exists.
    manifest.status = options.skipExport ? 'captured' : 'completed';
    writeManifest();
    writeRunProvenance();
    options.onProgress?.('Run complete', 1);

    return {
      runDir,
      videoPath,
      durationMs: manifest.durationMs ?? endedAtMs,
      frameCount: capture.frames.length,
      output: manifest.output ?? null,
      recoveries: [...actor.recoveries],
      browserEngine: launched.engine.engine,
      browserEngineRequested: launched.engine.requested,
      browserEngineReason: launched.engine.reason,
      ...(manifest.browserEngineProbe === undefined
        ? {}
        : { browserEngineProbe: manifest.browserEngineProbe }),
      ...(manifest.browserEngineProbeError === undefined
        ? {}
        : { browserEngineProbeError: manifest.browserEngineProbeError }),
      ...(manifest.guard === undefined ? {} : { guard: manifest.guard }),
    };
  } catch (error) {
    // Setup failures (context, navigation guard, capture start) have no
    // manifest yet: record them so the run directory is not an invisible
    // half-run. Later failures already wrote their own terminal manifest.
    if (!manifestWritten) {
      manifest.status = options.signal?.aborted ? 'cancelled' : 'failed';
      manifest.error = error instanceof Error ? error.message : String(error);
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
  /** Browser engine (ADR 0011); headed previews stay on Chromium. */
  browserEngine?: BrowserEngineSelection | undefined;
  /** Blood CDP discovery URL when the Blood engine is selected. */
  bloodCdpUrl?: string | undefined;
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
  browserEngine?: BrowserEngineName | undefined;
  browserEngineRequested?: string | undefined;
  browserEngineReason?: string | undefined;
  browserEngineProbe?: EngineCapabilityReport | undefined;
  browserEngineProbeError?: string | undefined;
}> {
  const project = projectSchema.parse(projectInput);
  assertValidProject(project, {
    allowConsequentialActions: options.allowConsequentialActions,
  });
  parseRequestAllowlist(options.allowRequests ?? []);
  const policy = createSafetyPolicy(project.target.url, {
    allowConsequentialActions: options.allowConsequentialActions,
  });
  const launchedEngine = await resolveBrowserEngine({
    engine: options.browserEngine,
    bloodCdpUrl: options.bloodCdpUrl,
    operation: 'preview',
    headed: options.headed === true,
    storageState: options.storageState,
    noSideEffects: options.noSideEffects,
    allowRequests: options.allowRequests,
  });
  // Probe before the run clock starts so engine diagnostics are not part of
  // the recorded interaction span; a probe failure is recorded, not thrown.
  const probe = await probeEngineForRun(launchedEngine);
  const clock = createRunClock();
  const browser = await launchResolvedBrowser(launchedEngine, options.headed !== true);

  try {
    const context = await newJourneyContext(browser, {
      viewport: CAPTURE_VIEWPORT,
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
      browserEngine: launchedEngine.engine,
      browserEngineRequested: launchedEngine.requested,
      browserEngineReason: launchedEngine.reason,
      ...(probe.report === undefined ? {} : { browserEngineProbe: probe.report }),
      ...(probe.error === undefined ? {} : { browserEngineProbeError: probe.error }),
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
  /** Video encoder: software (default), qsv, nvenc or opt-in auto with fallback. */
  encoder?: ExportEncoder | undefined;
  /** Test and qualification seam: override the hardware encoder probe. */
  encoderProbe?: EncoderProbe | undefined;
  /**
   * Produce a preview artifact for the stored run without changing the
   * canonical run manifest (`video`, `durationMs`, `output`) or status. The
   * default preview path is `<runDir>/previews/preview-<time>.<format>`.
   */
  preview?: boolean | undefined;
  /** Report the resolved output metadata, including on cache hits and previews. */
  onResult?: ((info: ExportResultInfo) => void) | undefined;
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
   * Reuse a verified encoded artifact for identical inputs. `true`/omitted
   * uses the bounded per-run cache; `false` disables it; an object tunes the
   * directory and limits. A cache never changes the produced video.
   */
  cache?: boolean | ExportCacheOptions | undefined;
  /** Reports whether this export came from the cache, for CLI/Studio display. */
  onCache?: ((hit: boolean) => void) | undefined;
  /**
   * Worker threads for composition. Omitted or `auto` follows the engine's
   * bounded policy; `1`..`8` requests an exact count. Output is unchanged.
   */
  workers?: ComposeWorkers | undefined;
  /**
   * Composition timing and frame-reuse counts. Not called on a cache hit,
   * because no frames are composed then.
   */
  onStats?: ((stats: ComposeStats) => void) | undefined;
  onProgress?: ((fraction: number) => void) | undefined;
  signal?: AbortSignal | undefined;
}

export interface ExportResultInfo {
  outputPath: string;
  durationMs: number;
  width: number;
  height: number;
  fps: number;
  frames: number;
  /** True when this file is a preview artifact and run.json was not changed. */
  preview: boolean;
}

/** Re-compose an existing run from its stored frames and timeline. */
export async function exportRun(runDirInput: string, options: ExportOptions = {}): Promise<string> {
  // A cancelled export is cancelled even when a cached artifact exists: the
  // caller asked to stop, not to be handed a result.
  if (options.signal?.aborted) throw new Error('Export cancelled.');
  // Validate worker settings before any cache lookup: an invalid request must
  // fail the same way on a cache hit as on a cache miss.
  validateComposeWorkers(options.workers);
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
  const theme = options.theme ?? stored?.theme ?? 'dark';
  const fps = options.fps ?? stored?.fps ?? 30;
  const motion = options.motion ?? stored?.motion ?? 'smooth';
  const stage = options.stage ?? {
    width: stored?.width ?? REFERENCE_STAGE.width,
    height: stored?.height ?? REFERENCE_STAGE.height,
  };
  const fromPath = options.outputPath ? videoFormatFromPath(options.outputPath) : null;
  if (options.format && fromPath && options.format !== fromPath) {
    throw new Error(
      `Output "${options.outputPath}" has a ${fromPath} extension but the requested format is ${options.format}.`,
    );
  }
  const format = options.format ?? fromPath ?? 'mp4';
  const preview = options.preview === true;
  const outputPath =
    options.outputPath ??
    (preview
      ? join(runDir, 'previews', `preview-${timestampId()}.${format}`)
      : join(runDir, `export-${timestampId()}.${format}`));
  // Preview artifacts are separate from final exports; make their directory
  // before a cache hit can copy directly into it.
  if (preview) mkdirSync(dirname(outputPath), { recursive: true });
  // Fail before hashing frames or starting an encoder if the requested output
  // cannot be produced at all.
  assertSupportedStage(stage);
  validateExportEncoder(options.encoder, format);
  // Resolve the encoder before the cache lookup: `auto` may pick hardware, and
  // different encoders produce different bytes, so the resolved codec is part
  // of the cache key. A cache hit still probes once for `auto` to know it.
  const encoderSelection = selectExportEncoder(options.encoder, format, {
    ...(options.encoderProbe ? { probe: options.encoderProbe } : {}),
  });
  const appearance = {
    ...(stored?.stage?.background ? { background: stored.stage.background } : {}),
    ...(stored?.stage?.radius !== undefined ? { radius: stored.stage.radius } : {}),
    ...(stored?.cursor ? { cursor: stored.cursor } : {}),
  };
  const pace = options.pace ?? 'normal';

  // Content-addressed reuse. Every input that can change the bytes is in the
  // key; the artifact is verified before it is used (see cache.ts).
  const cacheOption = options.cache;
  const cacheConfig = typeof cacheOption === 'object' ? cacheOption : {};
  const cache =
    cacheOption === false || cacheConfig.enabled === false
      ? null
      : new ExportCache(runDir, cacheConfig);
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
  const cacheKey = cache
    ? exportCacheKey({
        format,
        quality: options.quality ?? 'balanced',
        encoder: encoderCodecName(format, encoderSelection.encoder),
        gifPalette: options.gifPalette ?? 'auto',
        theme,
        fps,
        stage,
        motion,
        pace,
        appearance,
        elements: stored?.elements ?? [],
        brand: stored?.brand ?? null,
        timelineDigest: sha256(timelineRaw),
        framesDigest,
      })
    : null;
  const cached = cache && cacheKey ? cache.get(cacheKey, format, outputPath) : null;

  let composed: ComposeResult;
  if (cached?.media) {
    composed = cached.media;
    options.onCache?.(true);
    options.onProgress?.(1);
  } else {
    composed = await composeVideo({
      runDir,
      frames,
      timeline,
      outputPath,
      format,
      ...(options.quality ? { quality: options.quality } : {}),
      ...(options.encoder ? { encoder: options.encoder } : {}),
      // The selection was resolved above; composing again must not re-probe.
      resolvedEncoder: encoderSelection,
      ...(options.gifPalette ? { gifPalette: options.gifPalette } : {}),
      theme,
      fps,
      stage,
      appearance,
      ...(stored?.elements ? { elements: stored.elements } : {}),
      ...(stored?.brand ? { brand: stored.brand } : {}),
      profile: motionProfileForMode(pace, motion),
      ...(options.workers === undefined ? {} : { workers: options.workers }),
      ...(options.onStats === undefined ? {} : { onStats: options.onStats }),
      signal: options.signal,
      onProgress: options.onProgress,
    });
    options.onCache?.(false);
    if (cache && cacheKey) {
      cache.put(cacheKey, format, outputPath, composed);
    }
  }

  if (manifest && !preview) {
    // Record only videos that live inside the run directory: the Studio serves
    // them from there, and a manifest must never point at arbitrary files.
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
      };
      if (recovered) {
        delete updated.error;
        delete updated.failureStage;
      }
      writeFileSync(manifestPath, `${JSON.stringify(updated, null, 2)}\n`);
    }
  }

  options.onResult?.({
    outputPath,
    durationMs: composed.durationMs,
    width: composed.width,
    height: composed.height,
    fps: composed.fps,
    frames: composed.renderedFrames,
    preview,
  });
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
  // Recorded capture geometry must survive list/export rewrites. A missing
  // value is a legacy run; a corrupt value is dropped rather than hiding the run.
  deviceScaleFactor: z.number().finite().min(1).max(4).optional().catch(undefined),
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
  source: z.enum(['browser', 'desktop']).optional(),
  sessionId: z.string().optional(),
  browserEngine: z.string().optional(),
  browserEngineRequested: z.string().optional(),
  browserEngineReason: z.string().optional(),
  // Probe metadata is diagnostic only: a malformed probe must not hide a run.
  browserEngineProbe: z
    .object({
      engine: z.enum(['chromium', 'blood']),
      version: z.string().nullable(),
      userAgent: z.string().nullable(),
      cdpUrl: z.string().nullable(),
      probeVersion: z.number().int().positive(),
      // Reject an unparseable timestamp so diagnostics never render `Invalid
      // Date`; the whole probe object is treated as absent by `.catch` below.
      probedAt: z
        .string()
        .refine((value) => Number.isFinite(Date.parse(value)), 'expected an ISO timestamp'),
      source: z.enum(['live', 'cache']),
      checks: z.array(
        z.object({
          name: z.string(),
          ok: z.boolean(),
          status: z
            .enum([
              'passed',
              'unsupported',
              'timeout',
              'initialization',
              'disconnected',
              'transient',
              'skipped',
              'unknown',
            ])
            .optional(),
          detail: z.string().optional(),
          attempts: z.number().int().positive().optional(),
        }),
      ),
      supported: z.boolean(),
      outcome: z.enum(['supported', 'unsupported', 'inconclusive']).optional(),
      cacheable: z.boolean().optional(),
    })
    .optional()
    .catch(undefined),
  browserEngineProbeError: z.string().optional().catch(undefined),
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
  recoveries: z
    .array(
      z.object({
        action: z.string(),
        reason: z.enum(['delayed', 'equivalent-identity']),
        requested: z.string(),
        recovered: z.string(),
      }),
    )
    .optional(),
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
  .regex(/^(?!.*\.\.)[A-Za-z0-9][A-Za-z0-9._-]*$/, 'expected a plain frame file name');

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
