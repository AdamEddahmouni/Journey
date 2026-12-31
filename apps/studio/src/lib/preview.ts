/** Scene thumbnails, playhead preview and composed preview helpers (pure). */

import type { Presentation } from '@journey/protocol';
import type { PreviewFrameResponse } from '@shared/types';

export interface PreviewFrame {
  file: string;
  tMs: number;
}

export interface RecordedSceneSpan {
  scene: string | null;
  startMs: number;
  endMs: number;
}

export interface PreviewScene {
  label: string;
  /** Passed through for storyboard colour and thumbnail styling. */
  scene?: string | null | undefined;
  startMs: number;
  endMs: number;
  durationMs: number;
  /** Matching scene span from the recorded timeline, when it carries labels. */
  recordedSpan?: RecordedSceneSpan | undefined;
}

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

/**
 * Map a planning-timeline playhead onto the recorded run clock. The two clocks
 * differ (holds and real browser timing), so without scene labels the preview
 * matches them by overall fraction; the UI labels this as a recorded preview,
 * not frame-exact.
 */
export function previewTimeForPlayhead(
  playheadMs: number,
  totalMs: number,
  recordedDurationMs: number,
): number {
  if (!Number.isFinite(totalMs) || totalMs <= 0) return 0;
  if (!Number.isFinite(recordedDurationMs) || recordedDurationMs <= 0) return 0;
  const fraction = clamp(playheadMs / totalMs, 0, 1);
  return Math.round(fraction * recordedDurationMs);
}

/** Index of the frame nearest a recorded-clock time, preferring the earlier one on ties. */
export function nearestFrameIndex(frames: readonly PreviewFrame[], tMs: number): number {
  if (frames.length === 0) return -1;
  let low = 0;
  let high = frames.length - 1;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (frames[middle]!.tMs < tMs) low = middle + 1;
    else high = middle;
  }
  const after = frames[low]!;
  const before = frames[low - 1];
  if (!before) return low;
  return tMs - before.tMs <= after.tMs - tMs ? low - 1 : low;
}

export function nearestPreviewFrame(
  frames: readonly PreviewFrame[],
  tMs: number,
): PreviewFrame | null {
  const index = nearestFrameIndex(frames, tMs);
  return index >= 0 ? frames[index]! : null;
}

/**
 * Attach recorded scene spans to Studio scenes by matching their scene label.
 * The scene at the same index is preferred when labels match, so repeated
 * scene names still map to their own recorded span.
 */
export function linkRecordedScenes(
  scenes: readonly PreviewScene[],
  recordedScenes: readonly RecordedSceneSpan[],
): PreviewScene[] {
  return scenes.map((scene, index) => {
    const label = scene.scene ?? null;
    const byIndex = recordedScenes[index];
    const span =
      byIndex && byIndex.scene === label && byIndex.endMs > byIndex.startMs
        ? byIndex
        : recordedScenes.find((entry) => entry.scene === label && entry.endMs > entry.startMs);
    return span ? { ...scene, recordedSpan: span } : scene;
  });
}

/** Time on the recorded clock for a playhead inside a linked Studio scene. */
export function previewTimeForScene(
  playheadMs: number,
  scene: PreviewScene,
  totalMs: number,
  recordedDurationMs: number,
): number {
  const span = scene.recordedSpan;
  if (span && span.endMs > span.startMs && scene.durationMs > 0) {
    const local = clamp((playheadMs - scene.startMs) / scene.durationMs, 0, 1);
    return Math.round(span.startMs + local * (span.endMs - span.startMs));
  }
  return previewTimeForPlayhead(playheadMs, totalMs, recordedDurationMs);
}

/** A scene's representative frame: its recorded midpoint when a span exists. */
export function scenePreviewFrame(
  frames: readonly PreviewFrame[],
  scene: PreviewScene,
  totalMs: number,
  recordedDurationMs: number,
): PreviewFrame | null {
  const span = scene.recordedSpan;
  if (span && span.endMs > span.startMs) {
    return nearestPreviewFrame(frames, Math.round((span.startMs + span.endMs) / 2));
  }
  const midpoint = scene.startMs + scene.durationMs / 2;
  return nearestPreviewFrame(frames, previewTimeForPlayhead(midpoint, totalMs, recordedDurationMs));
}

/** Contained Studio URL for a recorded run frame. */
export function previewFrameUrl(runId: string, file: string): string {
  return `/api/runs/${encodeURIComponent(runId)}/frames/${encodeURIComponent(file)}`;
}

/** One applied edit shown under the preview, with its current value. */
export interface PreviewEffect {
  key: 'transition' | 'captions' | 'camera' | 'cursor';
  label: string;
  value: string;
}

const TRANSITION_LABELS: Record<'cut' | 'fade' | 'wipe' | 'dip', string> = {
  cut: 'Cut',
  fade: 'Fade',
  wipe: 'Wipe',
  dip: 'Dip to backdrop',
};
const DEFAULT_TRANSITION_MS = 500;
const CAMERA_LABELS: Record<'adaptive' | 'subject' | 'wide', string> = {
  adaptive: 'Adaptive',
  subject: 'Subject focus',
  wide: 'Wide context',
};
const CURSOR_LABELS: Record<'snappy' | 'natural' | 'deliberate', string> = {
  natural: 'Natural',
  snappy: 'Snappy',
  deliberate: 'Deliberate',
};
const MAX_CAPTION_PREVIEW_CHARS = 48;

function clipCaption(text: string): string {
  const clean = text.trim();
  if (clean.length <= MAX_CAPTION_PREVIEW_CHARS) return clean;
  return `${clean.slice(0, MAX_CAPTION_PREVIEW_CHARS - 1)}…`;
}

/**
 * Describe the edits the in-Studio preview applies: transition, captions,
 * camera framing and cursor pacing. Settings come from the open project; when
 * a composed frame has arrived, its metadata adds the live transition
 * progress, camera zoom, cursor visibility and active caption text.
 */
export function previewEffectSummary(
  presentation:
    Pick<Presentation, 'sceneTransition' | 'pacing' | 'elements' | 'motion'> | undefined,
  frame: Pick<PreviewFrameResponse, 'transition' | 'elements' | 'camera' | 'cursor'> | null = null,
): PreviewEffect[] {
  if (!presentation) return [];
  const kind = presentation.sceneTransition?.kind ?? 'cut';
  let transitionValue = TRANSITION_LABELS[kind];
  if (kind !== 'cut') {
    const durationMs = presentation.sceneTransition?.durationMs ?? DEFAULT_TRANSITION_MS;
    transitionValue += ` · ${durationMs} ms`;
    if (frame?.transition) {
      transitionValue += ` · ${Math.round(frame.transition.progress * 100)}%`;
    }
  }
  const captionCount = (presentation.elements ?? []).filter(
    (element) => element.kind === 'caption',
  ).length;
  let captionValue: string;
  if (frame) {
    const active = frame.elements
      .filter((element) => element.kind === 'caption' && element.text?.trim())
      .map((element) => clipCaption(element.text ?? ''));
    captionValue =
      active.length > 0 ? active.join(' / ') : captionCount > 0 ? 'None at this time' : 'None';
  } else {
    captionValue = captionCount > 0 ? `${captionCount} timed` : 'None';
  }
  const motionOff = presentation.motion === 'none';
  const cameraSetting = presentation.pacing?.camera ?? 'adaptive';
  let cameraValue = motionOff ? 'Reduced motion' : CAMERA_LABELS[cameraSetting];
  if (frame && !motionOff) cameraValue += ` · ${frame.camera.zoom.toFixed(2)}×`;
  const cursorSetting = presentation.pacing?.cursor ?? 'natural';
  let cursorValue = motionOff ? 'Reduced motion' : CURSOR_LABELS[cursorSetting];
  if (frame && !motionOff) {
    cursorValue += frame.cursor.opacity > 0.05 ? ' · cursor visible' : ' · cursor hidden';
  }
  return [
    { key: 'transition', label: 'Transition', value: transitionValue },
    { key: 'captions', label: 'Captions', value: captionValue },
    { key: 'camera', label: 'Camera', value: cameraValue },
    { key: 'cursor', label: 'Cursor', value: cursorValue },
  ];
}
