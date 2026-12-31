import type { RunFramesResponse } from '@shared/types';
import { useEffect, useMemo, useState } from 'react';
import { api } from '@/lib/api';
import {
  linkRecordedScenes,
  nearestPreviewFrame,
  previewFrameUrl,
  previewTimeForPlayhead,
  previewTimeForScene,
  scenePreviewFrame,
  type PreviewFrame,
  type PreviewScene,
  type RecordedSceneSpan,
} from '@/lib/preview';
import { formatTime, sceneColor } from '@/lib/timeline';

const activeThumb = 'ring-2 ring-accent ring-offset-2 ring-offset-canvas';

interface FrameState {
  status: 'idle' | 'loading' | 'ready' | 'error';
  runId: string | null;
  frames: PreviewFrame[];
  durationMs: number;
  scenes: RecordedSceneSpan[];
}

/**
 * Playback preview backed by real recorded frames when the open project is
 * linked to a run, and by an honest storyboard card otherwise. The playhead
 * and scene thumbnails share the timeline's planning clock; frames are matched
 * by recorded scene span when the run carries scene labels, and by overall
 * fraction otherwise.
 */
export function ScenePreview({
  runId,
  scenes,
  selectedSceneIndex,
  playheadSceneIndex,
  playheadMs,
  totalMs,
  storyboard,
  onSeekScene,
}: {
  runId: string | null;
  scenes: PreviewScene[];
  selectedSceneIndex: number;
  /** Scene under the playhead; when recorded frames play, they follow it. */
  playheadSceneIndex?: number | undefined;
  playheadMs: number;
  totalMs: number;
  storyboard: { sceneLabel: string; scene: string | null; stepLabel: string };
  onSeekScene: (sceneIndex: number) => void;
}) {
  const [state, setState] = useState<FrameState>({
    status: 'idle',
    runId: null,
    frames: [],
    durationMs: 0,
    scenes: [],
  });

  useEffect(() => {
    if (!runId) {
      setState({ status: 'idle', runId: null, frames: [], durationMs: 0, scenes: [] });
      return;
    }
    const controller = new AbortController();
    setState({ status: 'loading', runId, frames: [], durationMs: 0, scenes: [] });
    void api<RunFramesResponse>(`/api/runs/${encodeURIComponent(runId)}/frames`, {
      signal: controller.signal,
    })
      .then((payload) => {
        if (controller.signal.aborted) return;
        const frames = Array.isArray(payload.frames)
          ? payload.frames.filter(
              (frame) =>
                frame !== null &&
                typeof frame === 'object' &&
                typeof frame.file === 'string' &&
                Number.isFinite(frame.tMs),
            )
          : [];
        const durationMs =
          Number.isFinite(payload.durationMs) && payload.durationMs > 0
            ? payload.durationMs
            : (frames[frames.length - 1]?.tMs ?? 0);
        const recordedScenes: RecordedSceneSpan[] = Array.isArray(payload.scenes)
          ? payload.scenes.filter(
              (span): span is RecordedSceneSpan =>
                span !== null &&
                typeof span === 'object' &&
                (span.scene === null || typeof span.scene === 'string') &&
                Number.isFinite(span.startMs) &&
                Number.isFinite(span.endMs) &&
                span.endMs > span.startMs,
            )
          : [];
        setState({ status: 'ready', runId, frames, durationMs, scenes: recordedScenes });
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setState({ status: 'error', runId, frames: [], durationMs: 0, scenes: [] });
      });
    return () => controller.abort();
  }, [runId]);

  const linked = state.runId === runId && state.status === 'ready';
  const frames = linked ? state.frames : [];
  const recordedDurationMs = linked ? state.durationMs : 0;
  const linkedScenes = useMemo(
    () => linkRecordedScenes(scenes, linked ? state.scenes : []),
    [scenes, linked, state.scenes],
  );
  const hasRecordedFrames = frames.length > 0 && runId !== null;
  const playheadScene =
    linkedScenes.find((scene) => playheadMs >= scene.startMs && playheadMs < scene.endMs) ??
    linkedScenes[linkedScenes.length - 1];
  const playheadRecordedMs = playheadScene
    ? previewTimeForScene(playheadMs, playheadScene, totalMs, recordedDurationMs)
    : previewTimeForPlayhead(playheadMs, totalMs, recordedDurationMs);
  const playheadFrame = useMemo(
    () => (hasRecordedFrames ? nearestPreviewFrame(frames, playheadRecordedMs) : null),
    [hasRecordedFrames, frames, playheadRecordedMs],
  );
  const activeSceneIndex =
    hasRecordedFrames && playheadSceneIndex !== undefined && playheadSceneIndex >= 0
      ? playheadSceneIndex
      : selectedSceneIndex;
  const activeScene = linkedScenes[activeSceneIndex];
  const hasSceneTiming = linkedScenes.some((scene) => scene.recordedSpan !== undefined);

  const statusText =
    runId === null
      ? 'Storyboard preview'
      : state.status === 'loading'
        ? 'Loading recorded frames...'
        : state.status === 'error'
          ? 'Recorded frames unavailable. Showing the storyboard.'
          : frames.length === 0
            ? 'No recorded frames yet. Showing the storyboard.'
            : hasSceneTiming
              ? 'Recorded preview (matched to the timeline by scene timing).'
              : 'Recorded preview (matched to the timeline by overall time).';

  return (
    <div
      aria-label="Playback preview"
      className="grid min-w-0 gap-2 rounded border border-line bg-surface p-2.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-semibold uppercase tracking-wide text-muted">
          Playback preview
        </span>
        <span aria-live="polite" className="text-[11px] text-muted">
          {statusText}
        </span>
      </div>

      <div className="relative aspect-video w-full overflow-hidden rounded border border-line bg-black">
        {playheadFrame && runId ? (
          <img
            key={playheadFrame.file}
            aria-label="Playhead preview frame"
            src={previewFrameUrl(runId, playheadFrame.file)}
            alt={`Recorded frame at ${formatTime(playheadMs)}`}
            className="block h-full w-full object-contain"
            draggable={false}
          />
        ) : (
          <div
            role="img"
            aria-label="Storyboard preview"
            className="grid h-full w-full place-items-center p-4 text-center text-white"
            style={{ backgroundColor: sceneColor(storyboard.scene ?? undefined) }}
          >
            <div className="grid gap-1">
              <span className="text-[11px] font-semibold uppercase tracking-widest text-white/80">
                {storyboard.sceneLabel}
              </span>
              <span className="text-lg font-semibold">{storyboard.stepLabel}</span>
              <span className="font-mono text-xs text-white/85">
                Playhead {formatTime(playheadMs)}
              </span>
            </div>
          </div>
        )}
        <span className="pointer-events-none absolute left-2 top-2 rounded bg-black/65 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-white">
          {hasRecordedFrames ? 'Recorded' : 'Storyboard'}
        </span>
        {activeScene && (
          <span
            aria-label={`Preview segment: ${activeScene.label}`}
            className="pointer-events-none absolute bottom-2 right-2 rounded bg-black/65 px-1.5 py-0.5 font-mono text-[10px] text-white"
          >
            {activeScene.label}
          </span>
        )}
      </div>

      {linkedScenes.length > 0 && (
        <ol
          aria-label="Story segment thumbnails"
          className="flex min-w-0 gap-2 overflow-x-auto pb-1"
        >
          {linkedScenes.map((scene, index) => {
            const frame = hasRecordedFrames
              ? scenePreviewFrame(frames, scene, totalMs, recordedDurationMs)
              : null;
            const active = index === activeSceneIndex;
            return (
              <li key={`${scene.label}-${scene.startMs}-${index}`} className="shrink-0">
                <button
                  type="button"
                  aria-label={`Thumbnail ${scene.label}: seek to ${formatTime(scene.startMs)}`}
                  aria-pressed={active}
                  title={`Seek to ${scene.label} at ${formatTime(scene.startMs)}`}
                  onClick={() => onSeekScene(index)}
                  className={`grid w-32 gap-1 rounded text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-line-focus ${
                    active ? activeThumb : 'hover:opacity-90'
                  }`}
                >
                  <span className="relative block aspect-video w-full overflow-hidden rounded border border-line bg-black">
                    {frame && runId ? (
                      <img
                        src={previewFrameUrl(runId, frame.file)}
                        alt=""
                        loading="lazy"
                        className="block h-full w-full object-cover"
                        draggable={false}
                      />
                    ) : (
                      <span
                        aria-hidden="true"
                        className="grid h-full w-full place-items-center px-1 text-center text-[10px] font-semibold text-white"
                        style={{ backgroundColor: sceneColor(scene.scene ?? undefined) }}
                      >
                        {scene.label}
                      </span>
                    )}
                    <span className="absolute bottom-0 right-0 bg-black/60 px-1 font-mono text-[9px] text-white">
                      {formatTime(scene.startMs)}
                    </span>
                  </span>
                  <span className="flex items-center justify-between gap-1 text-[10px]">
                    <span className="truncate font-medium text-strong">{scene.label}</span>
                    <span className="shrink-0 font-mono text-muted">
                      {formatTime(scene.durationMs)}
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
