/** Scene thumbnails, playhead preview and composed preview helpers (pure). */

import type { Presentation } from '@journey/protocol';
import type {
  ClipCleanupResponse,
  ExportSettingArea,
  PreviewCaptionCheck,
  PreviewFrameResponse,
} from '@shared/types';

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

/** Time grid used for pre-rendered playback frames. */
export const PREVIEW_SLOT_MS = 100;
/** How far ahead of the playhead composed playback pre-renders. */
export const PREVIEW_PREFETCH_WINDOW_MS = 1_200;
/** Frames kept in the per-run preview cache before the oldest are dropped. */
export const PREVIEW_CACHE_LIMIT = 240;
/** Times rendered in one prefetch request (the server accepts up to 24). */
export const PREVIEW_PREFETCH_BATCH = 8;
/** Short-clip bounds, matching the Studio export-clip request. */
export const MIN_CLIP_MS = 100;
export const MAX_CLIP_MS = 60_000;

/**
 * Run-clock times to pre-render ahead of the playhead for smooth playback.
 * Times sit on a fixed grid and already-cached times are skipped. The first
 * missing slot inside the look-ahead window starts a batch that reaches a
 * batch length further, so steady playback asks for several frames at once
 * instead of one frame per playhead tick.
 */
export function previewPrefetchTimes(
  playheadMs: number,
  durationMs: number,
  cachedTimes: readonly number[],
  options: { slotMs?: number; windowMs?: number; limit?: number } = {},
): number[] {
  const slotMs = options.slotMs ?? PREVIEW_SLOT_MS;
  const windowMs = options.windowMs ?? PREVIEW_PREFETCH_WINDOW_MS;
  const limit = options.limit ?? PREVIEW_PREFETCH_BATCH;
  if (!Number.isFinite(playheadMs) || !Number.isFinite(durationMs) || durationMs <= 0) return [];
  const maxTime = Math.max(0, durationMs - 1);
  const start = Math.floor(Math.max(0, playheadMs) / slotMs) * slotMs;
  const windowEnd = Math.min(maxTime, Math.max(0, playheadMs) + windowMs);
  const cached = new Set(cachedTimes.map((time) => Math.round(time)));
  let firstMissing: number | null = null;
  for (let time = start; time <= windowEnd; time += slotMs) {
    const rounded = Math.round(time);
    if (rounded > maxTime) break;
    if (!cached.has(rounded)) {
      firstMissing = rounded;
      break;
    }
  }
  if (firstMissing === null) return [];
  const horizonEnd = Math.min(
    maxTime,
    Math.max(windowEnd, Math.max(0, playheadMs) + windowMs + limit * slotMs),
  );
  const times: number[] = [];
  for (let time = firstMissing; time <= horizonEnd && times.length < limit; time += slotMs) {
    const rounded = Math.round(time);
    if (rounded > maxTime) break;
    if (!cached.has(rounded)) times.push(rounded);
  }
  return times;
}

/**
 * Where an object contained in a box sits, as percentages of the box. Used to
 * align preview safe-area guides with the stage image on any aspect ratio.
 */
export function containRectPercent(
  boxAspect: number,
  stageAspect: number,
): { left: number; top: number; width: number; height: number } {
  if (
    !Number.isFinite(boxAspect) ||
    !Number.isFinite(stageAspect) ||
    boxAspect <= 0 ||
    stageAspect <= 0
  ) {
    return { left: 0, top: 0, width: 100, height: 100 };
  }
  if (stageAspect > boxAspect) {
    const height = (boxAspect / stageAspect) * 100;
    return { left: 0, top: (100 - height) / 2, width: 100, height };
  }
  const width = (stageAspect / boxAspect) * 100;
  return { left: (100 - width) / 2, top: 0, width, height: 100 };
}

/** Nearest cached frame time, preferring the earlier time on a tie. */
export function nearestCachedPreviewTime(
  times: readonly number[],
  tMs: number,
  maxDistanceMs = Number.POSITIVE_INFINITY,
): number | null {
  let best: number | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const time of times) {
    const distance = Math.abs(time - tMs);
    if (distance < bestDistance || (distance === bestDistance && best !== null && time < best)) {
      best = time;
      bestDistance = distance;
    }
  }
  return best !== null && bestDistance <= maxDistanceMs ? best : null;
}

/**
 * Run-clock clip range for a Studio scene. Uses the recorded scene span when
 * the run has one, so the clip starts and ends exactly on the recorded cut;
 * otherwise it maps the planning bounds onto the shared composition clock.
 */
export function clipRangeForScene(
  scene: PreviewScene | undefined,
  totalMs: number,
  durationMs: number,
): { startMs: number; endMs: number } | null {
  if (!scene || !Number.isFinite(durationMs) || durationMs <= 0) return null;
  const span = scene.recordedSpan;
  let startMs: number;
  let endMs: number;
  if (span && span.endMs > span.startMs) {
    startMs = span.startMs;
    endMs = span.endMs;
  } else {
    startMs = previewTimeForScene(scene.startMs, scene, totalMs, durationMs);
    endMs = previewTimeForScene(scene.startMs + scene.durationMs, scene, totalMs, durationMs);
  }
  startMs = clamp(Math.round(startMs), 0, Math.max(0, durationMs - 1));
  endMs = clamp(Math.round(endMs), startMs + 1, durationMs);
  const length = endMs - startMs;
  return length >= MIN_CLIP_MS && length <= MAX_CLIP_MS ? { startMs, endMs } : null;
}

/** Human-readable size for clip cleanup messages. */
export function formatClipBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Plain-language summary of a clip cleanup result. */
export function clipCleanupMessage(
  result: Pick<ClipCleanupResponse, 'removed' | 'bytes' | 'failed'>,
): string {
  const removedNoun = result.removed === 1 ? 'clip' : 'clips';
  const failedNoun = result.failed === 1 ? 'clip' : 'clips';
  const parts: string[] = [];
  if (result.removed > 0) {
    parts.push(`Removed ${result.removed} ${removedNoun} (${formatClipBytes(result.bytes)}).`);
  }
  if (result.failed > 0) {
    parts.push(`${result.failed} ${failedNoun} could not be removed.`);
  }
  return parts.length > 0 ? parts.join(' ') : 'No exported clips to remove.';
}

/** Run-clock clip range for the transition active in a composed preview frame. */
export function clipRangeForTransition(
  frame: Pick<PreviewFrameResponse, 'tMs' | 'transition' | 'durationMs'> | null,
  transitionDurationMs: number,
  fallbackDurationMs = 0,
): { startMs: number; endMs: number } | null {
  if (!frame?.transition) return null;
  const duration =
    Number.isFinite(transitionDurationMs) && transitionDurationMs > 0 ? transitionDurationMs : 500;
  const total = frame.durationMs > 0 ? frame.durationMs : fallbackDurationMs;
  if (!(total > 0)) return null;
  const windowStart = frame.tMs - frame.transition.progress * duration;
  const startMs = clamp(Math.round(windowStart), 0, Math.max(0, total - 1));
  const endMs = clamp(Math.round(windowStart + duration), startMs + 1, total);
  const length = endMs - startMs;
  return length >= MIN_CLIP_MS && length <= MAX_CLIP_MS ? { startMs, endMs } : null;
}

const EXPORT_CHANGE_LABELS: Record<ExportSettingArea, string> = {
  format: 'Format',
  theme: 'Theme',
  pace: 'Pace',
  size: 'Size',
  fps: 'Frame rate',
  motion: 'Motion',
  appearance: 'Stage style',
  transition: 'Transition',
  captions: 'Captions and overlays',
  brand: 'Brand',
  pacing: 'Camera and cursor',
};

/** Human labels for the export areas that differ from the last export. */
export function exportChangeLabels(changes: readonly ExportSettingArea[]): string[] {
  return changes.map((change) => EXPORT_CHANGE_LABELS[change] ?? change);
}

/** One caption fit or safe-area check shown under the preview. */
export interface CaptionCheckMessage {
  id: string;
  severity: 'ok' | 'warning';
  message: string;
}

/** Turn server-measured caption checks into short review messages. */
export function captionCheckMessages(
  captions: readonly PreviewCaptionCheck[],
): CaptionCheckMessage[] {
  return captions.map((caption) => {
    const label = clipCaption(caption.text);
    if (!caption.fits) {
      return {
        id: caption.id,
        severity: 'warning',
        message: `Caption cut off in the export: "${label}". Shorten it to fit.`,
      };
    }
    if (!caption.insideTitleSafe) {
      return {
        id: caption.id,
        severity: 'warning',
        message: `Caption outside the title-safe area: "${label}". Move it inward.`,
      };
    }
    return {
      id: caption.id,
      severity: 'ok',
      message: `Caption fits the title-safe area: "${label}".`,
    };
  });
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
