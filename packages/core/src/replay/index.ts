/**
 * Replay - repeatable demonstrations.
 *
 * Orchestrates a full run: execute a validated project in a real browser,
 * capture frames and the interaction timeline, then compose and encode the
 * final video. Also re-exports an existing run without touching the browser.
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { projectSchema, type JourneyProject } from '@journey/protocol';
import { chromium } from 'playwright';
import { Actor, ActorAbortError } from '../actor/index.js';
import { startFrameCapture, type CapturedFrame } from '../capture/index.js';
import { composeVideo, type ThemeName } from '../capture/compositor.js';
import { motionProfileForPace, type Pace } from '../motion/index.js';
import { createSafetyPolicy } from '../safety/index.js';
import type { Timeline, TimelineEvent } from '../timeline.js';

export interface RecordOptions {
  /** Directory that receives one subdirectory per run. */
  outputDir: string;
  headed?: boolean | undefined;
  theme?: ThemeName | undefined;
  /** Demonstration pacing: fast, normal or slow. */
  pace?: Pace | undefined;
  allowConsequentialActions?: boolean | undefined;
  signal?: AbortSignal | undefined;
  onProgress?: ((message: string, fraction?: number) => void) | undefined;
  /** Capture only; skip composition and encoding. */
  skipExport?: boolean | undefined;
}

export interface RecordResult {
  runDir: string;
  videoPath: string | null;
  durationMs: number;
  frameCount: number;
}

export interface RunManifest {
  schemaVersion: 1;
  id: string;
  createdAt: string;
  status: 'completed' | 'failed' | 'cancelled';
  project: string;
  video: string | null;
  durationMs: number | null;
  frames: number;
  viewport: { width: number; height: number };
  error?: string;
}

export const CAPTURE_VIEWPORT = { width: 1_920, height: 1_080 } as const;

export async function recordProject(
  projectInput: JourneyProject,
  options: RecordOptions,
): Promise<RecordResult> {
  const project = projectSchema.parse(projectInput);
  const runId = `${timestampId()}-${slug(project.name)}`;
  const runDir = join(options.outputDir, runId);
  const framesDir = join(runDir, 'frames');
  mkdirSync(framesDir, { recursive: true });
  writeFileSync(join(runDir, 'demo.journey.json'), `${JSON.stringify(project, null, 2)}\n`);

  const startMs = Date.now();
  const now = () => Date.now() - startMs;
  const manifest: RunManifest = {
    schemaVersion: 1,
    id: runId,
    createdAt: new Date().toISOString(),
    status: 'failed',
    project: 'demo.journey.json',
    video: null,
    durationMs: null,
    frames: 0,
    viewport: CAPTURE_VIEWPORT,
  };

  options.onProgress?.('Launching browser');
  const browser = await chromium.launch({ headless: !options.headed });

  try {
    const context = await browser.newContext({
      viewport: CAPTURE_VIEWPORT,
      deviceScaleFactor: 2,
      acceptDownloads: false,
    });
    const page = await context.newPage();
    await page.goto('about:blank');

    const policy = createSafetyPolicy(project.target.url, {
      allowConsequentialActions: options.allowConsequentialActions,
    });

    options.onProgress?.('Starting capture');
    const capture = await startFrameCapture(page, framesDir, now);
    // Let the first frame arrive before interactions start so the timeline
    // and footage share an origin.
    await page.waitForTimeout(300);
    const actor = new Actor(page, {
      now,
      policy,
      pace: options.pace,
      signal: options.signal,
      onProgress: (message) => options.onProgress?.(`Executing: ${message}`),
    });

    let status: RunManifest['status'] = 'completed';
    let failure: unknown;
    try {
      await actor.run(project.steps);
    } catch (error) {
      status = error instanceof ActorAbortError ? 'cancelled' : 'failed';
      failure = error;
    } finally {
      await capture.stop();
    }

    const endedAtMs = now();
    const timeline: Timeline = {
      viewport: CAPTURE_VIEWPORT,
      startedAtMs: 0,
      endedAtMs,
      events: [...actor.recordedEvents],
    };
    writeFileSync(join(runDir, 'timeline.json'), `${JSON.stringify(timeline, null, 2)}\n`);
    writeFileSync(join(runDir, 'frames.json'), `${JSON.stringify(capture.frames, null, 2)}\n`);
    manifest.frames = capture.frames.length;

    if (failure !== undefined) {
      manifest.status = status;
      manifest.error = failure instanceof Error ? failure.message : String(failure);
      writeFileSync(join(runDir, 'run.json'), `${JSON.stringify(manifest, null, 2)}\n`);
      throw failure;
    }

    await context.close();

    let videoPath: string | null = null;
    if (!options.skipExport && capture.frames.length > 0) {
      options.onProgress?.('Composing video', 0);
      videoPath = join(runDir, 'demo.mp4');
      const composed = await composeVideo({
        runDir,
        frames: capture.frames,
        timeline,
        outputPath: videoPath,
        theme: options.theme ?? project.presentation.theme,
        fps: project.presentation.fps,
        profile: motionProfileForPace(options.pace ?? 'normal'),
        signal: options.signal,
        onProgress: (fraction) => options.onProgress?.('Composing video', Math.min(0.99, fraction)),
      });
      manifest.durationMs = composed.durationMs;
      manifest.video = 'demo.mp4';
    }

    manifest.status = 'completed';
    writeFileSync(join(runDir, 'run.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    options.onProgress?.('Run complete', 1);

    return {
      runDir,
      videoPath,
      durationMs: manifest.durationMs ?? endedAtMs,
      frameCount: capture.frames.length,
    };
  } finally {
    await browser.close();
  }
}

export interface PreviewOptions {
  headed?: boolean | undefined;
  pace?: Pace | undefined;
  allowConsequentialActions?: boolean | undefined;
  signal?: AbortSignal | undefined;
  onProgress?: ((message: string) => void) | undefined;
}

/** Execute a project visibly without capturing, for a quick review. */
export async function previewProject(
  projectInput: JourneyProject,
  options: PreviewOptions = {},
): Promise<{ events: TimelineEvent[] }> {
  const project = projectSchema.parse(projectInput);
  const startMs = Date.now();
  const browser = await chromium.launch({ headless: !(options.headed ?? true) });

  try {
    const context = await browser.newContext({
      viewport: CAPTURE_VIEWPORT,
      acceptDownloads: false,
    });
    const page = await context.newPage();
    const actor = new Actor(page, {
      now: () => Date.now() - startMs,
      policy: createSafetyPolicy(project.target.url, {
        allowConsequentialActions: options.allowConsequentialActions,
      }),
      pace: options.pace,
      signal: options.signal,
      onProgress: options.onProgress,
    });
    await actor.run(project.steps);
    return { events: [...actor.recordedEvents] };
  } finally {
    await browser.close();
  }
}

export interface ExportOptions {
  /** Output file; defaults to a timestamped file inside the run directory. */
  outputPath?: string | undefined;
  theme?: ThemeName | undefined;
  fps?: number | undefined;
  pace?: Pace | undefined;
  onProgress?: ((fraction: number) => void) | undefined;
  signal?: AbortSignal | undefined;
}

/** Re-compose an existing run from its stored frames and timeline. */
export async function exportRun(runDirInput: string, options: ExportOptions = {}): Promise<string> {
  const runDir = resolve(runDirInput);
  const timelinePath = join(runDir, 'timeline.json');
  const framesPath = join(runDir, 'frames.json');
  if (!existsSync(timelinePath) || !existsSync(framesPath)) {
    throw new Error(`"${runDir}" is not a Journey run (missing timeline.json or frames.json).`);
  }

  const timeline = JSON.parse(readFileSync(timelinePath, 'utf8')) as Timeline;
  const frames = JSON.parse(readFileSync(framesPath, 'utf8')) as CapturedFrame[];
  const manifestPath = join(runDir, 'run.json');
  const manifest = existsSync(manifestPath)
    ? (JSON.parse(readFileSync(manifestPath, 'utf8')) as RunManifest)
    : null;
  const theme = options.theme ?? 'dark';
  const outputPath = options.outputPath ?? join(runDir, `export-${timestampId()}.mp4`);

  await composeVideo({
    runDir,
    frames,
    timeline,
    outputPath,
    theme,
    fps: options.fps ?? 30,
    profile: motionProfileForPace(options.pace ?? 'normal'),
    signal: options.signal,
    onProgress: options.onProgress,
  });

  if (manifest) {
    writeFileSync(manifestPath, `${JSON.stringify({ ...manifest, video: outputPath }, null, 2)}\n`);
  }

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
      runs.push(JSON.parse(readFileSync(manifestPath, 'utf8')) as RunManifest);
    } catch {
      // Ignore corrupt manifests.
    }
  }
  return runs.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

function timestampId(): string {
  return new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
}

function slug(value: string): string {
  return (
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'demo'
  );
}
