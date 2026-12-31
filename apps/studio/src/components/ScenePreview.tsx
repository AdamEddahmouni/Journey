import type { Presentation } from '@journey/protocol';
import type { PreviewFrameRequest, PreviewFrameResponse, RunFramesResponse } from '@shared/types';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '@/lib/api';
import {
  linkRecordedScenes,
  nearestPreviewFrame,
  previewEffectSummary,
  previewFrameUrl,
  previewTimeForPlayhead,
  previewTimeForScene,
  scenePreviewFrame,
  type PreviewFrame,
  type PreviewScene,
  type RecordedSceneSpan,
} from '@/lib/preview';
import { formatTime, sceneColor } from '@/lib/timeline';
import { errorMessage } from '@/lib/utils';

const activeThumb = 'ring-2 ring-accent ring-offset-2 ring-offset-canvas';
const COMPOSED_MIN_INTERVAL_MS = 120;
const COMPOSED_DEBOUNCE_MS = 90;
const COMPOSED_RETRY_MS = 500;
const COMPOSED_MAX_RETRIES = 2;

interface ComposedPreviewState {
  runId: string | null;
  frame: PreviewFrameResponse | null;
  /** Presentation snapshot that produced `frame`, so the summary matches it. */
  presentation: Presentation | null;
  error: string | null;
}

/**
 * Render composed preview frames from the Studio server for the current
 * playhead and edits. One request is in flight at a time: scrubbing and edits
 * are debounced, and playback refreshes at a bounded cadence. Stale responses
 * are ignored, and a failed request leaves the recorded-frame fallback in
 * place, reports why, and retries twice while paused.
 */
function useComposedPreview({
  runId,
  enabled,
  tMs,
  presentation,
  theme,
  pace,
  playing,
}: {
  runId: string | null;
  enabled: boolean;
  tMs: number;
  presentation: Presentation | undefined;
  theme: 'light' | 'dark' | undefined;
  pace: 'fast' | 'normal' | 'slow' | undefined;
  playing: boolean;
}): {
  frame: PreviewFrameResponse | null;
  /** Presentation snapshot for `frame`; absent when no frame is displayed. */
  presentation: Presentation | null;
  error: string | null;
} {
  const [state, setState] = useState<ComposedPreviewState>({
    runId: null,
    frame: null,
    presentation: null,
    error: null,
  });
  const latest = useRef({ runId, enabled, tMs, presentation, theme, pace, playing });
  latest.current = { runId, enabled, tMs, presentation, theme, pace, playing };
  const version = useRef(0);
  const retryCount = useRef(0);
  const inFlight = useRef(false);
  const pending = useRef(false);
  const timer = useRef<number | null>(null);
  const lastStartedAt = useRef(0);
  const mounted = useRef(true);
  const scheduleRef = useRef<() => void>(() => {});

  const request = useCallback(() => {
    const current = latest.current;
    if (!current.enabled || !current.runId || !current.presentation) return;
    if (inFlight.current) {
      pending.current = true;
      return;
    }
    inFlight.current = true;
    pending.current = false;
    lastStartedAt.current = performance.now();
    const sentVersion = version.current;
    const sentRunId = current.runId;
    const sentPresentation = current.presentation;
    const payload: PreviewFrameRequest = {
      tMs: Math.max(0, Math.round(current.tMs)),
      presentation: sentPresentation,
      ...(current.theme ? { theme: current.theme } : {}),
      ...(current.pace ? { pace: current.pace } : {}),
    };
    void api<PreviewFrameResponse>(`/api/runs/${encodeURIComponent(sentRunId)}/preview-frame`, {
      method: 'POST',
      body: JSON.stringify(payload),
    })
      .then((frame) => {
        if (!mounted.current || version.current !== sentVersion) return;
        retryCount.current = 0;
        setState({ runId: sentRunId, frame, presentation: sentPresentation, error: null });
      })
      .catch((cause: unknown) => {
        if (!mounted.current || version.current !== sentVersion) return;
        setState((previous) => ({
          runId: sentRunId,
          frame: previous.runId === sentRunId ? previous.frame : null,
          presentation: previous.runId === sentRunId ? previous.presentation : null,
          error: errorMessage(cause),
        }));
        // A transient failure while paused would otherwise leave the fallback
        // in place until the next edit, seek or play; retry twice with a short
        // backoff. Playback already retries on its next bounded refresh.
        if (!latest.current.playing && retryCount.current < COMPOSED_MAX_RETRIES) {
          retryCount.current += 1;
          if (timer.current !== null) window.clearTimeout(timer.current);
          timer.current = window.setTimeout(() => {
            timer.current = null;
            scheduleRef.current();
          }, COMPOSED_RETRY_MS * retryCount.current);
        }
      })
      .finally(() => {
        inFlight.current = false;
        if (!mounted.current) return;
        if (pending.current || version.current !== sentVersion) {
          scheduleRef.current();
        }
      });
  }, []);

  const schedule = useCallback(() => {
    const current = latest.current;
    if (timer.current !== null) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
    if (!current.enabled || !current.runId || !current.presentation) {
      pending.current = false;
      return;
    }
    if (inFlight.current) {
      pending.current = true;
      return;
    }
    const now = performance.now();
    const delay = current.playing
      ? Math.max(0, COMPOSED_MIN_INTERVAL_MS - (now - lastStartedAt.current))
      : COMPOSED_DEBOUNCE_MS;
    timer.current = window.setTimeout(() => {
      timer.current = null;
      request();
    }, delay);
  }, [request]);
  scheduleRef.current = schedule;

  useEffect(() => {
    version.current += 1;
    retryCount.current = 0;
    pending.current = true;
    schedule();
  }, [runId, enabled, tMs, presentation, theme, pace, playing, schedule]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (timer.current !== null) window.clearTimeout(timer.current);
    };
  }, []);

  const current = state.runId === runId ? state : null;
  return {
    frame: enabled ? (current?.frame ?? null) : null,
    presentation: enabled ? (current?.presentation ?? null) : null,
    error: enabled ? (current?.error ?? null) : null,
  };
}

interface FrameState {
  status: 'idle' | 'loading' | 'ready' | 'error';
  runId: string | null;
  frames: PreviewFrame[];
  durationMs: number;
  scenes: RecordedSceneSpan[];
}

/**
 * Playback preview backed by real recorded frames when the open project is
 * linked to a run, and by an honest storyboard card otherwise. With a linked
 * run, each frame is composed by the Studio server through the export
 * compositor, so transitions, captions/overlays and camera/cursor pacing from
 * the current edits are visible before a re-export. If composition fails, the
 * matching recorded frame is shown instead with the reason.
 *
 * The playhead and scene thumbnails share the timeline's planning clock;
 * frames are matched by recorded scene span when the run carries scene labels,
 * and by overall fraction otherwise.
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
  presentation,
  theme,
  pace,
  playing = false,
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
  /** Current project presentation applied to the composed preview frame. */
  presentation?: Presentation | undefined;
  /** Output theme override, matching the Studio re-export request. */
  theme?: 'light' | 'dark' | undefined;
  /** Demonstration pace override, matching the Studio re-export request. */
  pace?: 'fast' | 'normal' | 'slow' | undefined;
  /** True while the timeline transport is playing. */
  playing?: boolean | undefined;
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

  const canCompose = linked && hasRecordedFrames && presentation !== undefined;
  const composed = useComposedPreview({
    runId,
    enabled: canCompose,
    tMs: playheadRecordedMs,
    presentation,
    theme,
    pace,
    playing,
  });
  const composedFrame = composed.frame && !composed.error ? composed.frame : null;
  // Pair the summary with the edits that produced the shown frame; settings
  // alone describe the next render only while no composed frame is shown.
  const summaryPresentation = composedFrame
    ? (composed.presentation ?? presentation)
    : presentation;
  const effects = useMemo(
    () => previewEffectSummary(summaryPresentation, composedFrame),
    [summaryPresentation, composedFrame],
  );

  const statusText =
    runId === null
      ? 'Storyboard preview'
      : state.status === 'loading'
        ? 'Loading recorded frames...'
        : state.status === 'error'
          ? 'Recorded frames unavailable. Showing the storyboard.'
          : frames.length === 0
            ? 'No recorded frames yet. Showing the storyboard.'
            : composedFrame
              ? 'Composed preview: current edits applied.'
              : composed.error
                ? 'Composed preview unavailable. Showing the recorded frame.'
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
        {composedFrame && runId ? (
          <img
            key={`composed-${composedFrame.tMs}-${composedFrame.width}`}
            aria-label="Playhead preview frame"
            data-preview-kind="composed"
            data-preview-t={composedFrame.tMs}
            src={composedFrame.image}
            alt={`Composed preview at ${formatTime(playheadMs)}`}
            className="block h-full w-full object-contain"
            draggable={false}
          />
        ) : playheadFrame && runId ? (
          <img
            key={playheadFrame.file}
            aria-label="Playhead preview frame"
            data-preview-kind="recorded"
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
          {composedFrame ? 'Composed' : hasRecordedFrames ? 'Recorded' : 'Storyboard'}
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

      {presentation && (
        <ul
          aria-label={composedFrame ? 'Applied edits' : 'Preview edits'}
          className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted"
        >
          {effects.map((effect) => (
            <li key={effect.key} className="flex min-w-0 items-center gap-1">
              <span>{`${effect.label}: `}</span>
              <span className="max-w-64 truncate font-medium text-secondary" title={effect.value}>
                {effect.value}
              </span>
            </li>
          ))}
        </ul>
      )}
      {composed.error && hasRecordedFrames && (
        <p className="truncate text-[11px] text-muted" title={composed.error}>
          {composed.error}
        </p>
      )}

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
