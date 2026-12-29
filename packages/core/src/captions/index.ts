/**
 * Caption sidecars (SRT and WebVTT) from the final composition timing.
 *
 * Captions are ordinary presentation elements of kind `caption`. Their windows
 * are resolved on the same clock the compositor uses: the recorded timeline
 * plus the final hold for a run, and clip trims, transitions and card lengths
 * for a composition. This module writes the sidecar; it never burns captions
 * into the video (the compositor already draws them when the project asks).
 */

import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, resolve } from 'node:path';
import {
  desktopProjectSchema,
  projectSchema,
  resolvePresentationElements,
  type PresentationElement,
} from '@journey/protocol';
import { TAIL_MS } from '../capture/compositor.js';
import {
  applicationFrames,
  framePresentationMs,
  MAX_FRAME_TIME_MS,
  orderFramesForComposition,
} from '../capture/frames.js';
import type { CapturedFrame } from '../capture/index.js';
import { readComposition, resolveComposition } from '../compose/index.js';
import type { Timeline } from '../timeline.js';

export type CaptionFormat = 'srt' | 'vtt';

export interface CaptionCue {
  startMs: number;
  endMs: number;
  text: string;
  /** Stable element id from the project, when present. */
  id?: string;
}

export interface CaptionSidecarResult {
  format: CaptionFormat;
  /** Absolute path of the written sidecar. */
  output: string;
  cues: CaptionCue[];
  count: number;
}

/** Parse a caption format name, accepting upper-case input. */
export function parseCaptionFormat(value: string): CaptionFormat {
  const normalized = value.trim().toLowerCase();
  if (normalized === 'srt' || normalized === 'vtt') return normalized;
  throw new Error(`Unsupported caption format "${value}". Use srt or vtt.`);
}

/** Caption cues from project elements on a resolved composition clock. */
export function captionCuesFromElements(
  elements: readonly PresentationElement[],
  compositionMs: number,
): CaptionCue[] {
  const duration = Math.max(0, compositionMs);
  const resolved = resolvePresentationElements([...elements], duration);
  const cues: CaptionCue[] = [];
  for (const element of resolved) {
    if (element.kind !== 'caption') continue;
    const startMs = Math.max(0, Math.min(duration, element.startMs));
    const endMs = Math.max(0, Math.min(duration, element.endMs));
    if (endMs <= startMs) continue;
    cues.push({
      startMs,
      endMs,
      text: element.text,
      ...(element.id ? { id: element.id } : {}),
    });
  }
  return sortCues(cues);
}

function sortCues(cues: CaptionCue[]): CaptionCue[] {
  return cues.sort(
    (a, b) =>
      a.startMs - b.startMs ||
      a.endMs - b.endMs ||
      (a.id ?? '').localeCompare(b.id ?? '') ||
      a.text.localeCompare(b.text),
  );
}

function readStoredCaptionElements(runDir: string): PresentationElement[] {
  const projectPath = join(runDir, 'demo.journey.json');
  if (!existsSync(projectPath)) return [];
  try {
    const raw = JSON.parse(readFileSync(projectPath, 'utf8')) as { schemaVersion?: unknown };
    const parsed =
      raw !== null && typeof raw === 'object' && raw.schemaVersion === 2
        ? desktopProjectSchema.safeParse(raw)
        : projectSchema.safeParse(raw);
    if (!parsed.success) return [];
    const elements = parsed.data.presentation.elements;
    return Array.isArray(elements) ? elements : [];
  } catch {
    return [];
  }
}

interface RunTiming {
  timeline: Timeline;
  frames: CapturedFrame[];
}

function readRunTiming(runDir: string): RunTiming {
  const timelinePath = join(runDir, 'timeline.json');
  const framesPath = join(runDir, 'frames.json');
  if (!existsSync(timelinePath) || !existsSync(framesPath)) {
    throw new Error(`"${runDir}" is not a Journey run (missing timeline.json or frames.json).`);
  }
  let timeline: unknown;
  let frames: unknown;
  try {
    timeline = JSON.parse(readFileSync(timelinePath, 'utf8'));
  } catch {
    throw new Error(`timeline.json is not valid JSON in ${runDir}.`);
  }
  try {
    frames = JSON.parse(readFileSync(framesPath, 'utf8'));
  } catch {
    throw new Error(`frames.json is not valid JSON in ${runDir}.`);
  }
  if (
    timeline === null ||
    typeof timeline !== 'object' ||
    typeof (timeline as { endedAtMs?: unknown }).endedAtMs !== 'number' ||
    !Number.isFinite((timeline as { endedAtMs: number }).endedAtMs) ||
    (timeline as { endedAtMs: number }).endedAtMs < 0 ||
    !Array.isArray((timeline as { events?: unknown }).events) ||
    !(timeline as { viewport?: unknown }).viewport
  ) {
    throw new Error(`timeline.json is invalid in ${runDir}.`);
  }
  if (!Array.isArray(frames)) {
    throw new Error(`frames.json is invalid in ${runDir}: expected an array of frames.`);
  }
  const parsedFrames: CapturedFrame[] = [];
  for (const item of frames) {
    if (item === null || typeof item !== 'object') {
      throw new Error(`frames.json is invalid in ${runDir}: every frame needs a file and time.`);
    }
    const frame = item as { file?: unknown; tMs?: unknown; presentedAtMs?: unknown };
    const presented = frame.presentedAtMs;
    if (
      typeof frame.file !== 'string' ||
      typeof frame.tMs !== 'number' ||
      !Number.isFinite(frame.tMs) ||
      frame.tMs < 0 ||
      frame.tMs > MAX_FRAME_TIME_MS ||
      (presented !== undefined &&
        (typeof presented !== 'number' ||
          !Number.isFinite(presented) ||
          presented < -60_000 ||
          presented > MAX_FRAME_TIME_MS))
    ) {
      throw new Error(`frames.json is invalid in ${runDir}: every frame needs a file and time.`);
    }
    parsedFrames.push(item as CapturedFrame);
  }
  return { timeline: timeline as Timeline, frames: parsedFrames };
}

/** Final composition length of a run, matching the compositor's run clock. */
function runDurationMs(timeline: Timeline, frames: readonly CapturedFrame[]): number {
  const ordered = applicationFrames(orderFramesForComposition(frames), timeline);
  const last = ordered[ordered.length - 1];
  const lastFrameMs = last === undefined ? 0 : framePresentationMs(last);
  const safeLastFrame = Number.isFinite(lastFrameMs) ? lastFrameMs : 0;
  return Math.max(
    1_000,
    Math.round(timeline.endedAtMs + TAIL_MS),
    Math.round(safeLastFrame + TAIL_MS),
  );
}

/** Read caption cues from a recorded run directory. */
export function readRunCaptionCues(runDirInput: string): CaptionCue[] {
  const runDir = resolve(runDirInput);
  const { timeline, frames } = readRunTiming(runDir);
  const elements = readStoredCaptionElements(runDir);
  return captionCuesFromElements(elements, runDurationMs(timeline, frames));
}

/**
 * Read caption cues from a composition document. Run clips contribute their
 * own project captions, mapped through the clip's source trim, start offset
 * and transitions, and clamped to the clip's composition range. Card clips
 * carry titles, not captions.
 */
export function readCompositionCaptionCues(compositionPathInput: string): CaptionCue[] {
  const compositionPath = resolve(compositionPathInput);
  const composition = readComposition(compositionPath);
  const resolved = resolveComposition(composition, dirname(compositionPath));
  const cues: CaptionCue[] = [];
  for (const resolvedClip of resolved.clips) {
    if (resolvedClip.clip.kind !== 'run' || resolvedClip.runDir === undefined) continue;
    const elements = readStoredCaptionElements(resolvedClip.runDir);
    if (elements.length === 0) continue;
    const sourceDuration =
      resolvedClip.run === undefined
        ? resolvedClip.sourceOutMs
        : runDurationMs(resolvedClip.run.timeline, resolvedClip.run.frames);
    const sourceCues = captionCuesFromElements(elements, sourceDuration);
    const offset = resolvedClip.startMs - resolvedClip.sourceInMs;
    for (const cue of sourceCues) {
      const startMs = Math.max(resolvedClip.startMs, cue.startMs + offset);
      const endMs = Math.min(resolvedClip.endMs, cue.endMs + offset);
      if (endMs <= startMs) continue;
      cues.push({
        startMs,
        endMs,
        text: cue.text,
        ...(cue.id === undefined ? {} : { id: `${resolvedClip.clip.id}:${cue.id}` }),
      });
    }
  }
  return sortCues(cues);
}

function timestamp(ms: number, separator: ',' | '.'): string {
  const total = Math.max(0, Math.round(ms));
  const hours = Math.floor(total / 3_600_000);
  const minutes = Math.floor((total % 3_600_000) / 60_000);
  const seconds = Math.floor((total % 60_000) / 1_000);
  const millis = total % 1_000;
  const pad = (value: number, width = 2): string => String(value).padStart(width, '0');
  return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}${separator}${pad(millis, 3)}`;
}

function captionLines(text: string): string {
  const normalized = text.replace(/\r\n?/g, '\n').trim();
  return normalized.length > 0 ? normalized : '—';
}

/** Format cues as SubRip (SRT). Empty cue lists produce an empty file. */
export function formatSrt(cues: readonly CaptionCue[]): string {
  if (cues.length === 0) return '';
  return cues
    .map(
      (cue, index) =>
        `${index + 1}\n${timestamp(cue.startMs, ',')} --> ${timestamp(cue.endMs, ',')}\n${captionLines(cue.text)}\n`,
    )
    .join('\n');
}

function escapeVttText(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Format cues as WebVTT. An empty cue list still produces a valid header. */
export function formatVtt(cues: readonly CaptionCue[]): string {
  const header = 'WEBVTT\n';
  if (cues.length === 0) return header;
  const body = cues
    .map(
      (cue, index) =>
        `${cue.id === undefined ? index + 1 : `${index + 1}\n${cue.id.replace(/\r?\n/g, ' ')}`}\n${timestamp(cue.startMs, '.')} --> ${timestamp(cue.endMs, '.')}\n${escapeVttText(captionLines(cue.text))}`,
    )
    .join('\n\n');
  return `${header}\n${body}\n`;
}

function isCompositionInput(inputPath: string): boolean {
  const extension = extname(inputPath).toLowerCase();
  if (extension !== '.json') return false;
  try {
    const parsed = JSON.parse(readFileSync(inputPath, 'utf8')) as unknown;
    return (
      parsed !== null &&
      typeof parsed === 'object' &&
      (parsed as { schemaVersion?: unknown }).schemaVersion === 2 &&
      Array.isArray((parsed as { clips?: unknown }).clips)
    );
  } catch {
    return false;
  }
}

/**
 * Write a caption sidecar for a run directory or a composition document.
 * The format comes from `format`, the output extension, or defaults to SRT.
 */
export function writeCaptionSidecar(
  inputPathInput: string,
  options: { format?: CaptionFormat | string; outputPath?: string } = {},
): CaptionSidecarResult {
  const inputPath = resolve(inputPathInput);
  const isRun = existsSync(inputPath) && statSync(inputPath).isDirectory();
  const isComposition = !isRun && existsSync(inputPath) && isCompositionInput(inputPath);
  if (!isRun && !isComposition) {
    throw new Error(
      `"${inputPath}" is not a Journey run directory or composition file. Captions come from a run's project or a composition's run clips.`,
    );
  }

  const outputExtension = options.outputPath
    ? extname(options.outputPath).toLowerCase().replace(/^\./, '')
    : '';
  const extensionFormat =
    outputExtension === 'srt' || outputExtension === 'vtt' ? outputExtension : undefined;
  const requested = options.format === undefined ? undefined : parseCaptionFormat(options.format);
  if (requested !== undefined && extensionFormat !== undefined && requested !== extensionFormat) {
    throw new Error(
      `Output "${options.outputPath}" has a .${extensionFormat} extension but the requested format is ${requested}.`,
    );
  }
  const format = requested ?? extensionFormat ?? 'srt';
  const output = options.outputPath
    ? resolve(options.outputPath)
    : isRun
      ? join(inputPath, `captions.${format}`)
      : join(
          dirname(inputPath),
          `${basename(inputPath, extname(inputPath)) || 'composition'}.${format}`,
        );

  const cues = isRun ? readRunCaptionCues(inputPath) : readCompositionCaptionCues(inputPath);
  const content = format === 'srt' ? formatSrt(cues) : formatVtt(cues);
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, content);
  return { format, output, cues, count: cues.length };
}
