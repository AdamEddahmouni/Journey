/**
 * Visual regression comparison against a recorded baseline.
 *
 * Frames are sampled on a shared clock and mapped through the same causal
 * frame selection the compositor uses. Both frames are decoded to a bounded
 * RGB comparison size with FFmpeg, scored with the existing normalized frame
 * drift metric, and the most changed samples are rendered as baseline/current/
 * difference PNG panels. The report itself contains no timestamps, absolute
 * paths or run ids, so identical inputs produce identical JSON.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { sourceFrameAt } from '../capture/frames.js';
import { frameDrift } from '../replay/fidelity.js';
import type { CapturedFrame } from '../capture/index.js';
import type { Timeline, TimelineEvent } from '../timeline.js';
import { readDriftBaseline } from './baseline.js';
import { encodeRgbPng } from './png.js';
import { DriftInputError, loadDriftRun, type LoadedDriftRun } from './run.js';

export const DEFAULT_DRIFT_THRESHOLD = 0.005;
export const DEFAULT_MAX_CHANGED_FRAMES = 0;
export const DEFAULT_DRIFT_SAMPLES = 12;
export const DEFAULT_MAX_DRIFT_IMAGES = 5;
export const MAX_DRIFT_SAMPLES = 60;
export const MAX_DRIFT_IMAGES = 20;
/** Longest side of the RGB comparison image, in pixels. */
export const MAX_COMPARE_DIMENSION = 640;
const MAX_DECODE_TIMEOUT_MS = 30_000;
const DIFF_GAP_PX = 2;

export interface CompareRunOptions {
  /** Maximum mean normalized channel difference for an unchanged sample. */
  threshold?: number | undefined;
  /** Changed samples allowed before the check fails. */
  maxChangedFrames?: number | undefined;
  /** Timed frame samples across the common duration. */
  samples?: number | undefined;
  /** Maximum diff PNGs to write. */
  maxImages?: number | undefined;
  /** FFmpeg executable name or path. */
  ffmpegPath?: string | undefined;
}

export interface DriftSampleReport {
  /** Zero-based sample index in time order. */
  index: number;
  tMs: number;
  baselineFrame: string;
  currentFrame: string;
  /** Mean absolute channel difference, normalized to 0..1. */
  meanAbsDiff: number;
  /** Share of pixels with a channel difference above the changed threshold. */
  changedPixels: number;
  changed: boolean;
  /** Relative file name of the diff PNG for this sample, when one was written. */
  diffImage: string | null;
}

export interface DriftReport {
  schemaVersion: 1;
  drifted: boolean;
  threshold: number;
  maxChangedFrames: number;
  framesCompared: number;
  changedFrames: number;
  meanDifference: number;
  maxDifference: number;
  maxDifferenceAtMs: number | null;
  issues: string[];
  samples: DriftSampleReport[];
  images: string[];
}

export interface DriftImage {
  name: string;
  png: Buffer;
}

export interface DriftComparison {
  report: DriftReport;
  images: DriftImage[];
}

interface NormalizedDriftOptions {
  threshold: number;
  maxChangedFrames: number;
  samples: number;
  maxImages: number;
  ffmpegPath: string;
}

function normalizeOptions(options: CompareRunOptions): NormalizedDriftOptions {
  const threshold = options.threshold ?? DEFAULT_DRIFT_THRESHOLD;
  if (!Number.isFinite(threshold) || threshold < 0 || threshold > 1) {
    throw new DriftInputError(`Drift threshold must be between 0 and 1, got ${threshold}.`);
  }
  const maxChangedFrames = options.maxChangedFrames ?? DEFAULT_MAX_CHANGED_FRAMES;
  if (!Number.isInteger(maxChangedFrames) || maxChangedFrames < 0) {
    throw new DriftInputError(`maxChangedFrames must be an integer >= 0, got ${maxChangedFrames}.`);
  }
  const samples = options.samples ?? DEFAULT_DRIFT_SAMPLES;
  if (!Number.isInteger(samples) || samples < 2 || samples > MAX_DRIFT_SAMPLES) {
    throw new DriftInputError(
      `samples must be an integer between 2 and ${MAX_DRIFT_SAMPLES}, got ${samples}.`,
    );
  }
  const maxImages = options.maxImages ?? DEFAULT_MAX_DRIFT_IMAGES;
  if (!Number.isInteger(maxImages) || maxImages < 0 || maxImages > MAX_DRIFT_IMAGES) {
    throw new DriftInputError(
      `maxImages must be an integer between 0 and ${MAX_DRIFT_IMAGES}, got ${maxImages}.`,
    );
  }
  const ffmpegPath = options.ffmpegPath ?? 'ffmpeg';
  if (ffmpegPath.length === 0) throw new DriftInputError('ffmpegPath cannot be empty.');
  return { threshold, maxChangedFrames, samples, maxImages, ffmpegPath };
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => canonical(item));
  if (typeof value === 'object' && value !== null) {
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      sorted[key] = canonical(record[key]);
    }
    return sorted;
  }
  return value;
}

function stableJson(value: unknown): string {
  return JSON.stringify(canonical(value ?? null));
}

function presentationSlice(project: LoadedDriftRun['project']): Record<string, unknown> {
  const presentation = project.presentation;
  return {
    width: presentation.width,
    height: presentation.height,
    fps: presentation.fps,
    theme: presentation.theme,
    motion: presentation.motion,
    stage: presentation.stage ?? null,
    cursor: presentation.cursor ?? null,
    device: presentation.device ?? null,
    elements: presentation.elements ?? [],
    brand: presentation.brand ?? null,
  };
}

function eventIdentity(event: TimelineEvent): string {
  switch (event.type) {
    case 'navigate':
      return `navigate ${event.url}`;
    case 'wait':
      return `wait ${event.durationMs}`;
    case 'scroll':
      return `scroll ${event.fromY}->${event.toY}`;
    default:
      return `${event.type} ${event.label ?? ''}`.trim();
  }
}

function motionSignature(timeline: Timeline): string {
  return stableJson(
    timeline.events
      .filter(
        (event) => event.type !== 'navigate' && event.type !== 'scroll' && event.type !== 'wait',
      )
      .map((event) => ({
        type: event.type,
        motion:
          event.type === 'click' ||
          event.type === 'hover' ||
          event.type === 'type' ||
          event.type === 'select' ||
          event.type === 'focus'
            ? (event.motion ?? null)
            : null,
      })),
  );
}

/**
 * Structural differences between two runs: viewport, presentation/motion
 * settings, event sequence and duration. Small timing jitter within the
 * duration tolerance is ignored so two recordings of the same UI compare clean.
 */
export function compareTimelinesForDrift(
  baseline: { project: LoadedDriftRun['project']; timeline: Timeline },
  current: { project: LoadedDriftRun['project']; timeline: Timeline },
): string[] {
  const issues: string[] = [];
  const baseViewport = baseline.timeline.viewport;
  const currentViewport = current.timeline.viewport;
  if (
    baseViewport.width !== currentViewport.width ||
    baseViewport.height !== currentViewport.height
  ) {
    issues.push(
      `Viewport changed from ${baseViewport.width}x${baseViewport.height} to ${currentViewport.width}x${currentViewport.height}.`,
    );
  }

  const basePresentation = presentationSlice(baseline.project);
  const currentPresentation = presentationSlice(current.project);
  const changedSettings = Object.keys(basePresentation).filter(
    (key) => stableJson(basePresentation[key]) !== stableJson(currentPresentation[key]),
  );
  if (changedSettings.length > 0) {
    issues.push(`Presentation settings changed: ${changedSettings.join(', ')}.`);
  }

  const baseActions = baseline.timeline.events.map(eventIdentity);
  const currentActions = current.timeline.events.map(eventIdentity);
  if (stableJson(baseActions) !== stableJson(currentActions)) {
    const length = Math.max(baseActions.length, currentActions.length);
    let firstDifference = -1;
    for (let index = 0; index < length; index += 1) {
      if (baseActions[index] !== currentActions[index]) {
        firstDifference = index;
        break;
      }
    }
    const detail =
      firstDifference >= 0
        ? ` at event ${firstDifference + 1}: baseline "${baseActions[firstDifference] ?? '(missing)'}", current "${currentActions[firstDifference] ?? '(missing)'}"`
        : '';
    issues.push(
      `Timeline actions changed (baseline ${baseActions.length}, current ${currentActions.length})${detail}.`,
    );
  }

  if (motionSignature(baseline.timeline) !== motionSignature(current.timeline)) {
    issues.push('Timeline motion settings changed.');
  }

  const baseDuration = baseline.timeline.endedAtMs;
  const currentDuration = current.timeline.endedAtMs;
  const tolerance = Math.max(500, Math.round(Math.max(baseDuration, currentDuration) * 0.05));
  if (Math.abs(baseDuration - currentDuration) > tolerance) {
    issues.push(
      `Timeline duration changed from ${baseDuration} ms to ${currentDuration} ms (tolerance ${tolerance} ms).`,
    );
  }
  return issues;
}

/** Even comparison dimensions bounded by MAX_COMPARE_DIMENSION on the long side. */
export function comparisonSize(viewport: { width: number; height: number }): {
  width: number;
  height: number;
} {
  const longest = Math.max(viewport.width, viewport.height);
  const scale = Math.min(1, MAX_COMPARE_DIMENSION / longest);
  const even = (value: number): number => Math.max(2, Math.floor(value / 2) * 2);
  return {
    width: even(viewport.width * scale),
    height: even(viewport.height * scale),
  };
}

/** Timed sample points across a duration, rounded to whole milliseconds. */
export function buildDriftSampleTimes(durationMs: number, count: number): number[] {
  const clamped = Math.max(2, Math.min(MAX_DRIFT_SAMPLES, Math.trunc(count)));
  if (!(durationMs > 0)) return [0];
  const times = new Set<number>();
  for (let index = 0; index < clamped; index += 1) {
    times.add(Math.round((durationMs * index) / (clamped - 1)));
  }
  return [...times].sort((a, b) => a - b);
}

function round6(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

function decodeFrameRgb(file: string, width: number, height: number, ffmpegPath: string): Buffer {
  const expected = width * height * 3;
  const result = spawnSync(
    ffmpegPath,
    [
      '-v',
      'error',
      '-i',
      file,
      '-vf',
      `scale=${width}:${height}:flags=bilinear`,
      '-frames:v',
      '1',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgb24',
      '-',
    ],
    { maxBuffer: expected + 4096, timeout: MAX_DECODE_TIMEOUT_MS },
  );
  if (result.error) {
    const code = (result.error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') {
      throw new Error(
        `FFmpeg is required for visual drift comparison but "${ffmpegPath}" was not found. Install FFmpeg and ensure ffmpeg is on PATH.`,
      );
    }
    throw new Error(
      `Could not run FFmpeg ("${ffmpegPath}") for drift comparison: ${result.error.message}`,
    );
  }
  if (result.status !== 0) {
    const stderr = result.stderr?.toString().trim().slice(0, 300) ?? '';
    throw new DriftInputError(
      `Could not decode frame ${file} for drift comparison${stderr ? `: ${stderr}` : '.'}`,
    );
  }
  const output = result.stdout;
  if (!Buffer.isBuffer(output) || output.length !== expected) {
    throw new DriftInputError(
      `Frame ${file} did not decode to the expected ${width}x${height} RGB image.`,
    );
  }
  return output;
}

function composeDiffPanel(
  baseline: Buffer,
  current: Buffer,
  width: number,
  height: number,
): Buffer {
  const outWidth = width * 3 + DIFF_GAP_PX * 2;
  const output = Buffer.alloc(outWidth * height * 3);
  const separator = 0x80;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const source = (y * width + x) * 3;
      const baseX = x;
      const currentX = width + DIFF_GAP_PX + x;
      const diffX = (width + DIFF_GAP_PX) * 2 + x;
      const writePixel = (targetX: number, red: number, green: number, blue: number): void => {
        const target = (y * outWidth + targetX) * 3;
        output[target] = red;
        output[target + 1] = green;
        output[target + 2] = blue;
      };
      writePixel(baseX, baseline[source]!, baseline[source + 1]!, baseline[source + 2]!);
      writePixel(currentX, current[source]!, current[source + 1]!, current[source + 2]!);
      // Amplify small channel differences so codec noise is visible but a
      // one-value rounding difference does not dominate the image.
      const diffRed = Math.min(255, Math.abs(baseline[source]! - current[source]!) * 4);
      const diffGreen = Math.min(255, Math.abs(baseline[source + 1]! - current[source + 1]!) * 4);
      const diffBlue = Math.min(255, Math.abs(baseline[source + 2]! - current[source + 2]!) * 4);
      writePixel(diffX, diffRed, diffGreen, diffBlue);
    }
    for (let gap = 0; gap < DIFF_GAP_PX; gap += 1) {
      for (const gapX of [width + gap, width * 2 + DIFF_GAP_PX + gap]) {
        const target = (y * outWidth + gapX) * 3;
        output[target] = separator;
        output[target + 1] = separator;
        output[target + 2] = separator;
      }
    }
  }
  return encodeRgbPng(outWidth, height, output);
}

interface RawSample {
  baseline: Buffer;
  current: Buffer;
}

function frameForTime(run: LoadedDriftRun, tMs: number): CapturedFrame {
  return sourceFrameAt(run.orderedFrames, tMs) ?? run.orderedFrames[0]!;
}

function findActualPixels(
  run: LoadedDriftRun,
  frame: CapturedFrame,
  cache: Map<string, Buffer>,
  size: { width: number; height: number },
  ffmpegPath: string,
): Buffer {
  const path = join(run.framesDir, frame.file);
  const cached = cache.get(path);
  if (cached !== undefined) return cached;
  const decoded = decodeFrameRgb(path, size.width, size.height, ffmpegPath);
  cache.set(path, decoded);
  return decoded;
}

/**
 * Compare a fresh (or existing) run against a saved baseline. FFmpeg decodes
 * the sampled frames; a missing FFmpeg is a runtime error, while invalid run
 * or baseline inputs are `DriftInputError`.
 */
export function compareRunsForDrift(
  baselineDirInput: string,
  currentRunDirInput: string,
  options: CompareRunOptions = {},
): DriftComparison {
  const normalized = normalizeOptions(options);
  const baseline = readDriftBaseline(baselineDirInput);
  const current = loadDriftRun(currentRunDirInput);
  const baselineRun = baseline.run;

  const structuralIssues = compareTimelinesForDrift(
    { project: baselineRun.project, timeline: baselineRun.timeline },
    { project: current.project, timeline: current.timeline },
  );

  const size = comparisonSize(baselineRun.timeline.viewport);
  const commonDuration = Math.min(baselineRun.timeline.endedAtMs, current.timeline.endedAtMs);
  const times = buildDriftSampleTimes(commonDuration, normalized.samples);
  const cache = new Map<string, Buffer>();
  const rawSamples: RawSample[] = [];
  const samples: DriftSampleReport[] = [];

  times.forEach((tMs, index) => {
    const baselineFrame = frameForTime(baselineRun, tMs);
    const currentFrame = frameForTime(current, tMs);
    const baselinePixels = findActualPixels(
      baselineRun,
      baselineFrame,
      cache,
      size,
      normalized.ffmpegPath,
    );
    const currentPixels = findActualPixels(
      current,
      currentFrame,
      cache,
      size,
      normalized.ffmpegPath,
    );
    const drift = frameDrift(baselinePixels, currentPixels);
    const changed = drift.meanAbsDiff > normalized.threshold;
    rawSamples.push({ baseline: baselinePixels, current: currentPixels });
    samples.push({
      index,
      tMs,
      baselineFrame: baselineFrame.file,
      currentFrame: currentFrame.file,
      meanAbsDiff: round6(drift.meanAbsDiff),
      changedPixels: round6(drift.changedPixels),
      changed,
      diffImage: null,
    });
  });

  const changedSamples = samples.filter((sample) => sample.changed);
  const changedFrames = changedSamples.length;
  const images: DriftImage[] = [];
  if (normalized.maxImages > 0 && changedSamples.length > 0) {
    const ranked = [...changedSamples]
      .sort((a, b) => b.meanAbsDiff - a.meanAbsDiff || a.index - b.index)
      .slice(0, normalized.maxImages);
    ranked.forEach((sample, rank) => {
      const name = `diff-${String(rank + 1).padStart(3, '0')}.png`;
      const raw = rawSamples[sample.index]!;
      images.push({
        name,
        png: composeDiffPanel(raw.baseline, raw.current, size.width, size.height),
      });
      sample.diffImage = name;
    });
  }

  const scores = samples.map((sample) => sample.meanAbsDiff);
  const meanDifference = scores.reduce((sum, score) => sum + score, 0) / scores.length;
  const maxDifference = Math.max(...scores);
  const maxSample = samples.find((sample) => sample.meanAbsDiff === maxDifference) ?? null;

  const issues = [...structuralIssues];
  const drifted = structuralIssues.length > 0 || changedFrames > normalized.maxChangedFrames;
  if (changedFrames > normalized.maxChangedFrames) {
    issues.push(
      `${changedFrames} of ${samples.length} sampled frame(s) exceeded the drift threshold ${normalized.threshold} (allowed ${normalized.maxChangedFrames}).`,
    );
    for (const sample of changedSamples) {
      issues.push(
        `Frame at ${sample.tMs} ms: mean difference ${sample.meanAbsDiff} exceeds ${normalized.threshold} (${sample.baselineFrame} vs ${sample.currentFrame}).`,
      );
    }
  }

  return {
    report: {
      schemaVersion: 1,
      drifted,
      threshold: normalized.threshold,
      maxChangedFrames: normalized.maxChangedFrames,
      framesCompared: samples.length,
      changedFrames,
      meanDifference: round6(meanDifference),
      maxDifference: round6(maxDifference),
      maxDifferenceAtMs: maxSample === null ? null : maxSample.tMs,
      issues,
      samples,
      images: images.map((image) => image.name),
    },
    images,
  };
}

/**
 * Write the deterministic report and its diff PNGs into a report directory.
 * Stale `diff-NNN.png` files from an earlier run in that directory are removed.
 */
export function writeDriftReport(
  comparison: DriftComparison,
  reportDirInput: string,
): { reportPath: string; images: string[] } {
  const reportDir = resolve(reportDirInput);
  mkdirSync(reportDir, { recursive: true });
  for (const entry of readdirSync(reportDir)) {
    if (/^diff-\d{3,}\.png$/.test(entry)) unlinkSync(join(reportDir, entry));
  }
  for (const image of comparison.images) {
    writeFileSync(join(reportDir, image.name), image.png);
  }
  const reportPath = join(reportDir, 'drift-report.json');
  writeFileSync(reportPath, `${JSON.stringify(comparison.report, null, 2)}\n`);
  return {
    reportPath,
    images: comparison.images.map((image) => join(reportDir, image.name)),
  };
}

/** Compare two runs and write the report + images in one call. */
export function runDriftCheck(
  baselineDirInput: string,
  currentRunDirInput: string,
  options: CompareRunOptions & { reportDir: string },
): { report: DriftReport; reportPath: string; images: string[] } {
  const { reportDir, ...compareOptions } = options;
  const comparison = compareRunsForDrift(baselineDirInput, currentRunDirInput, compareOptions);
  const written = writeDriftReport(comparison, reportDir);
  return { report: comparison.report, ...written };
}
