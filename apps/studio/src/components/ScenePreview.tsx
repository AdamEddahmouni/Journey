import type { Presentation } from '@journey/protocol';
import {
  DEFAULT_CLIP_RETENTION,
  clipRetentionRule,
  type ClipRetentionRule,
  type ClipRetentionSetting,
} from '@shared/clip-retention';
import type {
  ClipCleanupResponse,
  ExportedClipSummary,
  ExportStateRequest,
  ExportStateResponse,
  PreviewFrameResponse,
  PreviewFramesRequest,
  PreviewFramesResponse,
  RunClipsResponse,
  RunFramesResponse,
} from '@shared/types';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '@/lib/api';
import {
  PREVIEW_CACHE_LIMIT,
  PREVIEW_SLOT_MS,
  captionCheckMessages,
  clipCleanupMessage,
  clipRangeForScene,
  clipRangeForTransition,
  containRectPercent,
  exportChangeLabels,
  formatClipBytes,
  linkRecordedScenes,
  nearestCachedPreviewTime,
  nearestPreviewFrame,
  previewEffectSummary,
  previewFrameUrl,
  previewPrefetchTimes,
  previewTimeForPlayhead,
  previewTimeForScene,
  scenePreviewFrame,
  type PreviewFrame,
  type PreviewScene,
  type RecordedSceneSpan,
} from '@/lib/preview';
import { formatTime, sceneColor } from '@/lib/timeline';
import { errorMessage } from '@/lib/utils';
import { ClipRetentionControls } from './ClipRetentionControls';

const activeThumb = 'ring-2 ring-accent ring-offset-2 ring-offset-canvas';
const COMPOSED_DEBOUNCE_MS = 90;
const COMPOSED_RETRY_MS = 500;
const COMPOSED_MAX_RETRIES = 2;
const previewToggleBase =
  'inline-flex min-h-7 items-center rounded border border-line-strong px-2 text-[11px] font-medium hover:border-line-hover disabled:cursor-not-allowed disabled:opacity-40';
const previewToggleOn = 'border-accent bg-accent text-accent-ink';

interface ComposedPreviewState {
  runId: string | null;
  frame: PreviewFrameResponse | null;
  /** Presentation snapshot that produced `frame`, so the summary matches it. */
  presentation: Presentation | null;
  error: string | null;
}

function isPreviewFrame(value: unknown): value is PreviewFrameResponse {
  if (value === null || typeof value !== 'object') return false;
  const frame = value as Partial<PreviewFrameResponse>;
  return (
    typeof frame.image === 'string' &&
    typeof frame.tMs === 'number' &&
    Number.isFinite(frame.tMs) &&
    typeof frame.durationMs === 'number' &&
    Number.isFinite(frame.durationMs)
  );
}

/**
 * Render composed preview frames from the Studio server for the playhead and
 * edits. Frames stay in a per-run cache that is only cleared when a setting
 * changes (run, presentation, theme or pace), so scrubbing back is instant.
 * While playing, a short window ahead of the playhead is pre-rendered in
 * batches with one shared server renderer; paused seeks fetch the exact time.
 * One request is in flight at a time, stale responses are ignored, and a
 * failed request leaves the recorded-frame fallback in place, reports why and
 * retries twice while paused.
 */
function useComposedPreview({
  runId,
  enabled,
  tMs,
  presentation,
  theme,
  pace,
  playing,
  durationMs,
}: {
  runId: string | null;
  enabled: boolean;
  tMs: number;
  presentation: Presentation | undefined;
  theme: 'light' | 'dark' | undefined;
  pace: 'fast' | 'normal' | 'slow' | undefined;
  playing: boolean;
  /** Composition length on the run clock; bounds prefetch. */
  durationMs: number;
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
  const latest = useRef({ runId, enabled, tMs, presentation, theme, pace, playing, durationMs });
  latest.current = { runId, enabled, tMs, presentation, theme, pace, playing, durationMs };
  const settingsKey = useMemo(
    () => JSON.stringify([runId, presentation ?? null, theme ?? null, pace ?? null]),
    [runId, presentation, theme, pace],
  );
  const cache = useRef(new Map<number, PreviewFrameResponse>());
  const version = useRef(0);
  const retryCount = useRef(0);
  const inFlight = useRef(false);
  const timer = useRef<number | null>(null);
  const errorBackoffUntil = useRef(0);
  const mounted = useRef(true);
  const pumpRef = useRef<() => void>(() => {});
  const scheduleRef = useRef<(delay: number) => void>(() => {});

  const clearTimer = useCallback(() => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
  }, []);

  const show = useCallback((frame: PreviewFrameResponse, snapshot: Presentation) => {
    const targetRun = latest.current.runId;
    setState((previous) => {
      if (
        previous.runId === targetRun &&
        previous.presentation === snapshot &&
        previous.frame === frame &&
        previous.error === null
      ) {
        return previous;
      }
      return { runId: targetRun, frame, presentation: snapshot, error: null };
    });
  }, []);

  const showPlaybackFrame = useCallback(() => {
    const current = latest.current;
    if (!current.enabled || !current.presentation || cache.current.size === 0) return;
    // Show the newest cached frame at or before the playhead so a backward
    // seek never shows a cached frame from ahead of the playhead.
    let best: number | null = null;
    for (const time of cache.current.keys()) {
      if (time <= current.tMs && (best === null || time > best)) best = time;
    }
    if (best === null) {
      for (const time of cache.current.keys()) {
        if (time - current.tMs <= PREVIEW_SLOT_MS && (best === null || time < best)) best = time;
      }
    }
    if (best === null) return;
    const frame = cache.current.get(best);
    if (frame) show(frame, current.presentation);
  }, [show]);

  const fetchBatch = useCallback(
    (times: number[]) => {
      const current = latest.current;
      if (!current.enabled || !current.runId || !current.presentation || inFlight.current) return;
      inFlight.current = true;
      const sentVersion = version.current;
      const sentRunId = current.runId;
      const sentPresentation = current.presentation;
      const payload: PreviewFramesRequest = {
        timesMs: times,
        presentation: sentPresentation,
        ...(current.theme ? { theme: current.theme } : {}),
        ...(current.pace ? { pace: current.pace } : {}),
      };
      void api<PreviewFramesResponse>(`/api/runs/${encodeURIComponent(sentRunId)}/preview-frames`, {
        method: 'POST',
        body: JSON.stringify(payload),
      })
        .then((response) => {
          if (!mounted.current || version.current !== sentVersion) return;
          const frames = Array.isArray(response.frames)
            ? response.frames.filter(isPreviewFrame)
            : [];
          if (frames.length === 0) throw new Error('The preview returned no frames.');
          for (const frame of frames) {
            cache.current.delete(frame.tMs);
            cache.current.set(frame.tMs, frame);
          }
          while (cache.current.size > PREVIEW_CACHE_LIMIT) {
            const oldest = cache.current.keys().next().value;
            if (oldest === undefined) break;
            cache.current.delete(oldest);
          }
          retryCount.current = 0;
          errorBackoffUntil.current = 0;
          if (latest.current.playing) {
            showPlaybackFrame();
            return;
          }
          const target = Math.max(0, Math.round(latest.current.tMs));
          const requested = times[times.length - 1] ?? target;
          if (Math.abs(target - requested) > 2) return;
          const best = nearestCachedPreviewTime([...cache.current.keys()], target, 500);
          const frame = best === null ? null : cache.current.get(best);
          if (frame) show(frame, sentPresentation);
        })
        .catch((cause: unknown) => {
          if (!mounted.current || version.current !== sentVersion) return;
          setState((previous) => ({
            runId: sentRunId,
            frame: previous.runId === sentRunId ? previous.frame : null,
            presentation: previous.runId === sentRunId ? previous.presentation : null,
            error: errorMessage(cause),
          }));
          if (latest.current.playing) {
            errorBackoffUntil.current = performance.now() + COMPOSED_RETRY_MS;
          } else if (retryCount.current < COMPOSED_MAX_RETRIES) {
            retryCount.current += 1;
            scheduleRef.current(COMPOSED_RETRY_MS * retryCount.current);
          }
        })
        .finally(() => {
          inFlight.current = false;
          if (!mounted.current) return;
          const currentNow = latest.current;
          if (!currentNow.enabled) return;
          if (currentNow.playing) {
            scheduleRef.current(0);
            return;
          }
          const target = Math.max(0, Math.round(currentNow.tMs));
          const requested = times[times.length - 1] ?? target;
          if (version.current !== sentVersion || Math.abs(target - requested) > 2) {
            scheduleRef.current(COMPOSED_DEBOUNCE_MS);
          }
        });
    },
    [show, showPlaybackFrame],
  );

  const pump = useCallback(() => {
    const current = latest.current;
    if (!current.enabled || !current.runId || !current.presentation) return;
    if (inFlight.current) return;
    if (errorBackoffUntil.current > performance.now()) {
      scheduleRef.current(Math.max(0, errorBackoffUntil.current - performance.now()));
      return;
    }
    if (current.playing) {
      showPlaybackFrame();
      const times = previewPrefetchTimes(current.tMs, current.durationMs, [
        ...cache.current.keys(),
      ]);
      if (times.length > 0) fetchBatch(times);
      return;
    }
    const target = Math.max(0, Math.round(current.tMs));
    const cached = cache.current.get(target);
    if (cached) {
      show(cached, current.presentation);
      return;
    }
    fetchBatch([target]);
  }, [fetchBatch, show, showPlaybackFrame]);
  pumpRef.current = pump;

  const schedule = useCallback(
    (delay: number) => {
      clearTimer();
      const current = latest.current;
      if (!current.enabled || !current.runId || !current.presentation) return;
      timer.current = window.setTimeout(
        () => {
          timer.current = null;
          pumpRef.current();
        },
        Math.max(0, delay),
      );
    },
    [clearTimer],
  );
  scheduleRef.current = schedule;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (timer.current !== null) window.clearTimeout(timer.current);
    };
  }, []);

  // Settings change: invalidate the cached frames and the in-flight request.
  useEffect(() => {
    version.current += 1;
    retryCount.current = 0;
    errorBackoffUntil.current = 0;
    cache.current = new Map();
    clearTimer();
    if (!enabled) return;
    schedule(COMPOSED_DEBOUNCE_MS);
  }, [settingsKey, enabled, clearTimer, schedule]);

  // Playhead or transport change. Playback shows the nearest cached frame
  // immediately and pre-renders ahead; a paused seek fetches the exact time.
  useEffect(() => {
    if (!enabled) return;
    const current = latest.current;
    if (playing) {
      // Always show a cached frame on the tick, even while a prefetch request
      // is in flight, so playback does not stall on network waits.
      showPlaybackFrame();
      if (!inFlight.current) pumpRef.current();
      return;
    }
    const target = Math.max(0, Math.round(tMs));
    const cached = cache.current.get(target);
    if (cached && current.presentation) {
      clearTimer();
      show(cached, current.presentation);
      return;
    }
    schedule(COMPOSED_DEBOUNCE_MS);
  }, [tMs, playing, enabled, settingsKey, clearTimer, show, showPlaybackFrame, schedule]);

  const current = state.runId === runId ? state : null;
  return {
    frame: enabled ? (current?.frame ?? null) : null,
    presentation: enabled ? (current?.presentation ?? null) : null,
    error: enabled ? (current?.error ?? null) : null,
  };
}

interface ExportStateView {
  runId: string | null;
  status: 'idle' | 'loading' | 'ready' | 'error';
  data: ExportStateResponse | null;
}

/** Ask the server whether the current settings match the run's last export. */
function useExportState({
  runId,
  enabled,
  presentation,
  theme,
  pace,
  format,
  refreshKey,
}: {
  runId: string | null;
  enabled: boolean;
  presentation: Presentation | undefined;
  theme: 'light' | 'dark' | undefined;
  pace: 'fast' | 'normal' | 'slow' | undefined;
  format: 'mp4' | 'webm' | 'gif' | undefined;
  refreshKey: number;
}): { status: ExportStateView['status']; data: ExportStateResponse | null } {
  const [state, setState] = useState<ExportStateView>({
    runId: null,
    status: 'idle',
    data: null,
  });
  useEffect(() => {
    if (!enabled || !runId || !presentation) {
      setState({ runId: null, status: 'idle', data: null });
      return;
    }
    const controller = new AbortController();
    setState({ runId, status: 'loading', data: null });
    const timer = window.setTimeout(() => {
      const payload: ExportStateRequest = {
        presentation,
        ...(theme ? { theme } : {}),
        ...(pace ? { pace } : {}),
        ...(format ? { format } : {}),
      };
      void api<ExportStateResponse>(`/api/runs/${encodeURIComponent(runId)}/export-state`, {
        method: 'POST',
        body: JSON.stringify(payload),
        signal: controller.signal,
      })
        .then((data) => {
          if (!controller.signal.aborted) setState({ runId, status: 'ready', data });
        })
        .catch(() => {
          if (!controller.signal.aborted) {
            setState({ runId, status: 'error', data: null });
          }
        });
    }, 250);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [runId, enabled, presentation, theme, pace, format, refreshKey]);
  return {
    status: state.runId === runId ? state.status : 'loading',
    data: state.runId === runId ? state.data : null,
  };
}

interface FrameState {
  status: 'idle' | 'loading' | 'ready' | 'error';
  runId: string | null;
  frames: PreviewFrame[];
  durationMs: number;
  /** Composition length on the run clock, shared with the export compositor. */
  compositionDurationMs?: number | undefined;
  scenes: RecordedSceneSpan[];
}

/**
 * Playback preview backed by real recorded frames when the open project is
 * linked to a run, and by an honest storyboard card otherwise. With a linked
 * run, each frame is composed by the Studio server through the export
 * compositor, so transitions, captions/overlays and camera/cursor pacing from
 * the current edits are visible before a re-export. Composed playback
 * pre-renders ahead and caches frames for the current settings; scrubbing back
 * is instant. The preview can be compared with the recorded frame, shows
 * safe-area guides and caption fit checks, reports edits that are not exported
 * yet with a one-click re-export, exports the current scene or transition as
 * a short clip, and can keep a chosen number of recent clips or remove old
 * exported clips from the run. If composition fails, the matching recorded
 * frame is shown instead with the reason.
 *
 * The playhead and scene thumbnails share the timeline's planning clock;
 * frames are matched by recorded scene span when the run carries scene labels,
 * and by overall fraction otherwise. Both clocks meet at the composition
 * length the export compositor uses.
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
  exportFormat,
  onReExport,
  onExportClip,
  onCleanupClips,
  clipRetention = DEFAULT_CLIP_RETENTION,
  onClipRetentionChange,
  onApplyClipRetention,
  exporting = false,
  exportStateKey = 0,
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
  /** Export container paired with the project, for the export-state check. */
  exportFormat?: 'mp4' | 'webm' | 'gif' | undefined;
  /** Start a full re-export of the linked run with the current edits. */
  onReExport?: ((runId: string) => void) | undefined;
  /** Export a run-clock clip range as a short video. */
  onExportClip?: ((clip: { startMs: number; endMs: number }) => void) | undefined;
  /** Remove exported clips for the linked run; the main video stays. */
  onCleanupClips?: ((runId: string) => Promise<ClipCleanupResponse>) | undefined;
  /** Saved automatic clip retention preference for this browser. */
  clipRetention?: ClipRetentionSetting | undefined;
  /** Change the saved automatic clip retention rule. */
  onClipRetentionChange?: ((setting: ClipRetentionSetting) => void) | undefined;
  /** Apply an automatic retention rule to the linked run and report what changed. */
  onApplyClipRetention?:
    ((runId: string, rule: ClipRetentionRule) => Promise<ClipCleanupResponse>) | undefined;
  /** True while an export job runs; clip and re-export actions wait. */
  exporting?: boolean | undefined;
  /** Bumped when an export finishes, so the export-state check runs again. */
  exportStateKey?: number | undefined;
}) {
  const [state, setState] = useState<FrameState>({
    status: 'idle',
    runId: null,
    frames: [],
    durationMs: 0,
    compositionDurationMs: undefined,
    scenes: [],
  });
  const [compare, setCompare] = useState(false);
  const [guides, setGuides] = useState(false);

  useEffect(() => {
    if (!runId) {
      setState({
        status: 'idle',
        runId: null,
        frames: [],
        durationMs: 0,
        compositionDurationMs: undefined,
        scenes: [],
      });
      return;
    }
    const controller = new AbortController();
    setState({
      status: 'loading',
      runId,
      frames: [],
      durationMs: 0,
      compositionDurationMs: undefined,
      scenes: [],
    });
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
        const compositionDurationMs =
          typeof payload.compositionDurationMs === 'number' &&
          Number.isFinite(payload.compositionDurationMs) &&
          payload.compositionDurationMs > 0
            ? Math.round(payload.compositionDurationMs)
            : undefined;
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
        setState({
          status: 'ready',
          runId,
          frames,
          durationMs,
          compositionDurationMs,
          scenes: recordedScenes,
        });
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setState({
          status: 'error',
          runId,
          frames: [],
          durationMs: 0,
          compositionDurationMs: undefined,
          scenes: [],
        });
      });
    return () => controller.abort();
  }, [runId]);

  const linked = state.runId === runId && state.status === 'ready';
  const frames = linked ? state.frames : [];
  // Both the recorded-frame fallback and the composed preview map the planning
  // clock onto the composition clock the export uses.
  const recordedDurationMs = linked ? (state.compositionDurationMs ?? state.durationMs) : 0;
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
    durationMs: recordedDurationMs,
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
  const captionMessages = useMemo(
    () => (composedFrame ? captionCheckMessages(composedFrame.captions ?? []) : []),
    [composedFrame],
  );
  const exportState = useExportState({
    runId,
    enabled: linked && presentation !== undefined,
    presentation,
    theme,
    pace,
    format: exportFormat,
    refreshKey: exportStateKey,
  });
  const [runClips, setRunClips] = useState<ExportedClipSummary[]>([]);
  const [clipsTotalBytes, setClipsTotalBytes] = useState(0);
  const [clipsRefresh, setClipsRefresh] = useState(0);
  const [retentionBusy, setRetentionBusy] = useState(false);
  const [confirmCleanup, setConfirmCleanup] = useState(false);
  const [cleanupBusy, setCleanupBusy] = useState(false);
  const [cleanupMessage, setCleanupMessage] = useState<string | null>(null);
  const activeRunId = useRef(runId);
  activeRunId.current = runId;
  const cleanupButtonRef = useRef<HTMLButtonElement | null>(null);
  const keepButtonRef = useRef<HTMLButtonElement | null>(null);
  const cleanupStatusRef = useRef<HTMLSpanElement | null>(null);
  const wasConfirming = useRef(false);
  const pruneClipsRef = useRef(onApplyClipRetention);
  pruneClipsRef.current = onApplyClipRetention;

  useEffect(() => {
    if (!linked || !runId) {
      setRunClips([]);
      setClipsTotalBytes(0);
      setRetentionBusy(false);
      return;
    }
    const controller = new AbortController();
    const prune = pruneClipsRef.current;
    const rule = clipRetentionRule(clipRetention);
    setRetentionBusy(rule !== null && !exporting && prune !== undefined);
    void (async () => {
      if (rule !== null && !exporting && prune !== undefined) {
        try {
          const result = await prune(runId, rule);
          if (controller.signal.aborted) return;
          if (result.removed > 0 || result.failed > 0) {
            setCleanupMessage(clipCleanupMessage(result));
          }
        } catch (cause) {
          if (controller.signal.aborted) return;
          setCleanupMessage(errorMessage(cause));
        } finally {
          if (!controller.signal.aborted) setRetentionBusy(false);
        }
      }
      if (controller.signal.aborted) return;
      try {
        const payload = await api<RunClipsResponse>(
          `/api/runs/${encodeURIComponent(runId)}/clips`,
          {
            signal: controller.signal,
          },
        );
        if (controller.signal.aborted) return;
        const clips = Array.isArray(payload.clips)
          ? payload.clips.filter(
              (clip) =>
                clip !== null &&
                typeof clip === 'object' &&
                typeof clip.file === 'string' &&
                typeof clip.bytes === 'number' &&
                Number.isFinite(clip.bytes),
            )
          : [];
        setRunClips(clips);
        setClipsTotalBytes(
          typeof payload.totalBytes === 'number' && Number.isFinite(payload.totalBytes)
            ? payload.totalBytes
            : clips.reduce((sum, clip) => sum + clip.bytes, 0),
        );
      } catch {
        if (!controller.signal.aborted) {
          setRunClips([]);
          setClipsTotalBytes(0);
        }
      }
    })();
    return () => controller.abort();
  }, [linked, runId, exportStateKey, clipsRefresh, exporting, clipRetention]);

  useEffect(() => {
    setConfirmCleanup(false);
    setCleanupBusy(false);
    setCleanupMessage(null);
  }, [runId]);

  useEffect(() => {
    setCleanupMessage(null);
  }, [exportStateKey, clipRetention]);

  // The cleanup button and its confirmation buttons replace each other: move
  // focus deliberately so keyboard and screen-reader users do not lose it.
  useEffect(() => {
    if (confirmCleanup) {
      keepButtonRef.current?.focus();
    } else if (wasConfirming.current) {
      if (cleanupMessage !== null) cleanupStatusRef.current?.focus();
      else cleanupButtonRef.current?.focus();
    }
    wasConfirming.current = confirmCleanup;
  }, [confirmCleanup, cleanupMessage]);

  const removeClips = async (targetRunId: string) => {
    if (!onCleanupClips) return;
    setCleanupBusy(true);
    setCleanupMessage(null);
    try {
      const result = await onCleanupClips(targetRunId);
      if (activeRunId.current !== targetRunId) return;
      setCleanupMessage(clipCleanupMessage(result));
      setConfirmCleanup(false);
      setClipsRefresh((value) => value + 1);
    } catch (cause) {
      if (activeRunId.current !== targetRunId) return;
      setCleanupMessage(errorMessage(cause));
    } finally {
      if (activeRunId.current === targetRunId) setCleanupBusy(false);
    }
  };

  const clipDurationMs = composedFrame?.durationMs ?? recordedDurationMs;
  const sceneClip = useMemo(
    () => (linked && activeScene ? clipRangeForScene(activeScene, totalMs, clipDurationMs) : null),
    [linked, activeScene, totalMs, clipDurationMs],
  );
  const transitionClip = useMemo(() => {
    const selected = presentation?.sceneTransition;
    if (!selected || selected.kind === 'cut') return null;
    return clipRangeForTransition(composedFrame, selected.durationMs ?? 500, clipDurationMs);
  }, [composedFrame, presentation, clipDurationMs]);

  const showCompare = compare && composedFrame !== null && playheadFrame !== null && runId !== null;
  const guideStage =
    composedFrame?.stage ??
    (presentation ? { width: presentation.width, height: presentation.height } : null);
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

      {hasRecordedFrames && (
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            aria-pressed={showCompare}
            disabled={!composedFrame || !playheadFrame || composed.error !== null}
            onClick={() => setCompare((value) => !value)}
            className={`${previewToggleBase} ${showCompare ? previewToggleOn : 'text-strong'}`}
          >
            Compare with recorded
          </button>
          <button
            type="button"
            aria-pressed={guides}
            onClick={() => setGuides((value) => !value)}
            className={`${previewToggleBase} ${guides ? previewToggleOn : 'text-strong'}`}
          >
            Safe-area guides
          </button>
        </div>
      )}

      <div className="relative aspect-video w-full overflow-hidden rounded border border-line bg-black">
        {showCompare && composedFrame && playheadFrame && runId ? (
          <div data-compare="split" className="grid h-full w-full grid-cols-2">
            <div className="relative h-full min-w-0 overflow-hidden">
              <img
                aria-label="Recorded comparison frame"
                data-preview-kind="recorded-before"
                src={previewFrameUrl(runId, playheadFrame.file)}
                alt={`Recorded comparison at ${formatTime(playheadMs)}`}
                className="block h-full w-full object-contain"
                draggable={false}
              />
              <span className="absolute left-2 top-2 rounded bg-black/65 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-white">
                Recorded
              </span>
            </div>
            <div className="relative h-full min-w-0 overflow-hidden border-l border-white/50">
              <img
                aria-label="Playhead preview frame"
                data-preview-kind="composed"
                data-preview-t={composedFrame.tMs}
                src={composedFrame.image}
                alt={`Composed preview at ${formatTime(playheadMs)}`}
                className="block h-full w-full object-contain"
                draggable={false}
              />
              <span className="absolute left-2 top-2 rounded bg-black/65 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-white">
                Composed
              </span>
              {guides && guideStage && <SafeAreaGuides stage={guideStage} boxAspect={8 / 9} />}
            </div>
          </div>
        ) : composedFrame && runId ? (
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
        {!showCompare && (
          <span className="pointer-events-none absolute left-2 top-2 rounded bg-black/65 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-white">
            {composedFrame ? 'Composed' : hasRecordedFrames ? 'Recorded' : 'Storyboard'}
          </span>
        )}
        {!showCompare && guides && guideStage && (
          <SafeAreaGuides stage={guideStage} boxAspect={16 / 9} />
        )}
        {activeScene && (
          <span
            aria-label={`Preview segment: ${activeScene.label}`}
            className="pointer-events-none absolute bottom-2 right-2 rounded bg-black/65 px-1.5 py-0.5 font-mono text-[10px] text-white"
          >
            {activeScene.label}
          </span>
        )}
      </div>
      {guides && (
        <p className="text-[10px] text-muted">
          Guides: 90% action safe (outer) and 80% title safe (inner).
        </p>
      )}
      {composedFrame && (
        <p className="font-mono text-[10px] text-muted">
          Composed time {formatTime(composedFrame.tMs)} / {formatTime(composedFrame.durationMs)}
        </p>
      )}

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

      {compositionCaptionChecks(captionMessages)}

      {composed.error && hasRecordedFrames && (
        <p className="truncate text-[11px] text-muted" title={composed.error}>
          {composed.error}
        </p>
      )}

      {linked && presentation && (
        <div
          aria-label="Export status"
          className="flex flex-wrap items-center gap-2 text-[11px] text-muted"
        >
          {exportState.status === 'ready' && exportState.data ? (
            exportState.data.matches ? (
              <span>Matches the last export.</span>
            ) : (
              <>
                <span className="text-warning">
                  {exportState.data.lastExport
                    ? `Not exported yet: ${exportChangeLabels(exportState.data.changes).join(', ')}.`
                    : 'No export record for this run yet.'}
                </span>
                {runId && onReExport && (
                  <button
                    type="button"
                    className={previewToggleBase}
                    disabled={exporting}
                    onClick={() => onReExport(runId)}
                  >
                    Re-export with current edits
                  </button>
                )}
              </>
            )
          ) : exportState.status === 'error' ? (
            <span>Export status unavailable.</span>
          ) : (
            <span>Checking export status...</span>
          )}
        </div>
      )}

      {linked && onExportClip && (sceneClip || transitionClip) && (
        <div className="flex flex-wrap items-center gap-1.5">
          {sceneClip && (
            <button
              type="button"
              className={previewToggleBase}
              disabled={exporting}
              onClick={() => onExportClip(sceneClip)}
            >
              {`Export scene clip (${formatTime(sceneClip.endMs - sceneClip.startMs)})`}
            </button>
          )}
          {transitionClip && (
            <button
              type="button"
              className={previewToggleBase}
              disabled={exporting}
              onClick={() => onExportClip(transitionClip)}
            >
              {`Export transition clip (${formatTime(transitionClip.endMs - transitionClip.startMs)})`}
            </button>
          )}
        </div>
      )}

      {linked && runId && onClipRetentionChange && onApplyClipRetention && (
        <ClipRetentionControls
          setting={clipRetention}
          busy={exporting || retentionBusy}
          onApply={onClipRetentionChange}
        />
      )}

      {linked && runId && onCleanupClips && (runClips.length > 0 || cleanupMessage !== null) && (
        <div
          role="group"
          aria-label="Exported clip cleanup"
          className="flex flex-wrap items-center gap-1.5 text-[11px]"
        >
          {runClips.length > 0 &&
            (confirmCleanup ? (
              <>
                <span role="alert" className="text-warning">
                  {`Remove ${runClips.length} exported ${runClips.length === 1 ? 'clip' : 'clips'} (${formatClipBytes(clipsTotalBytes)})? The main video and export record stay.`}
                </span>
                <button
                  type="button"
                  className={previewToggleBase}
                  disabled={exporting || cleanupBusy}
                  onClick={() => void removeClips(runId)}
                >
                  {cleanupBusy ? 'Removing...' : 'Remove clips'}
                </button>
                <button
                  ref={keepButtonRef}
                  type="button"
                  className={previewToggleBase}
                  disabled={cleanupBusy}
                  onClick={() => setConfirmCleanup(false)}
                >
                  Keep
                </button>
              </>
            ) : (
              <button
                ref={cleanupButtonRef}
                type="button"
                className={previewToggleBase}
                disabled={exporting}
                aria-label={`Clean up exported clips for run ${runId}`}
                title="Remove old exported clips from this run. The main video and last-export record stay."
                onClick={() => {
                  setCleanupMessage(null);
                  setConfirmCleanup(true);
                }}
              >
                {`Clean up clips (${runClips.length})`}
              </button>
            ))}
          {cleanupMessage !== null && (
            <span
              ref={cleanupStatusRef}
              role="status"
              tabIndex={-1}
              className="text-muted focus:outline-none"
            >
              {cleanupMessage}
            </span>
          )}
        </div>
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

/** Safe-area rectangles aligned with the contained stage image, not the box. */
function SafeAreaGuides({
  stage,
  boxAspect,
}: {
  stage: { width: number; height: number };
  boxAspect: number;
}) {
  const rect = containRectPercent(boxAspect, stage.width / stage.height);
  return (
    <div aria-label="Safe-area guides" className="pointer-events-none absolute inset-0">
      <div
        data-safe-area-frame
        className="absolute"
        style={{
          left: `${rect.left}%`,
          top: `${rect.top}%`,
          width: `${rect.width}%`,
          height: `${rect.height}%`,
        }}
      >
        <div
          data-safe-area="action"
          className="absolute inset-[5%] border border-dashed border-white/50"
        />
        <div
          data-safe-area="title"
          className="absolute inset-[10%] border border-dashed border-white/40"
        />
      </div>
    </div>
  );
}

function compositionCaptionChecks(
  messages: Array<{ id: string; severity: 'ok' | 'warning'; message: string }>,
) {
  if (messages.length === 0) return null;
  return (
    <ul aria-label="Caption checks" className="grid gap-1 text-[11px]">
      {messages.map((check) => (
        <li
          key={check.id}
          data-caption-check={check.severity}
          className={check.severity === 'warning' ? 'text-warning' : 'text-muted'}
        >
          {check.message}
        </li>
      ))}
    </ul>
  );
}
