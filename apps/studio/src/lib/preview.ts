/** Scene thumbnails and playhead preview helpers (pure). */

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
