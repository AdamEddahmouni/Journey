import {
  clampKeyframesToSpan,
  resolvePresentationElements,
  type JourneyStep,
  type Presentation,
  type PresentationElement,
} from '@journey/protocol';
import type { ClipRetentionRule, ClipRetentionSetting } from '@shared/clip-retention';
import type { ClipCleanupResponse } from '@shared/types';
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { SCENE_TRIM_STEP_MS, groupScenes, moveScene, trimSceneHold } from '@/lib/scenes';
import {
  activeStepIndex,
  formatTime,
  keyframeMsFromDrag,
  keyframeTrackPercent,
  nextZoom,
  sceneColor,
  seekMs,
  snapTimelineMs,
  stepDuration,
  stepDurations,
  stepStarts,
  timelineKeyCommands,
  timelineTotalMs,
} from '@/lib/timeline';
import { ScenePreview } from './ScenePreview';
import { KeyframeEditor } from './StepList';

const sceneControlButton =
  'inline-flex min-h-7 min-w-7 items-center justify-center rounded border border-line-strong px-1.5 text-xs text-strong hover:border-line-hover disabled:opacity-40';

/**
 * Timeline foundation: every step as a proportional block, scenes as colour,
 * keyframes as markers, a scrubbable playhead and an inspector for the
 * selected step. It edits the same project state as the step list, so
 * undo/redo and validation are shared rather than reimplemented.
 */
export function Timeline({
  steps,
  elements,
  presentation,
  previewTheme,
  previewPace,
  exportFormat,
  onReExport,
  onExportClip,
  onCleanupClips,
  clipRetention,
  onClipRetentionChange,
  onApplyClipRetention,
  exporting = false,
  exportStateKey = 0,
  runId = null,
  onChange,
  selectedIndex,
  onSelect,
}: {
  steps: JourneyStep[];
  /** Presentation overlays, shown as a second lane against the same clock. */
  elements?: PresentationElement[] | undefined;
  /** Current presentation applied to the composed playback preview. */
  presentation?: Presentation | undefined;
  /** Output theme override, matching the Studio re-export request. */
  previewTheme?: 'light' | 'dark' | undefined;
  /** Demonstration pace override, matching the Studio re-export request. */
  previewPace?: 'fast' | 'normal' | 'slow' | undefined;
  /** Export container paired with the project, for the export-state check. */
  exportFormat?: 'mp4' | 'webm' | 'gif' | undefined;
  /** Start a full re-export of the linked run with the current edits. */
  onReExport?: ((runId: string) => void) | undefined;
  /** Export a run-clock clip range as a short video. */
  onExportClip?: ((clip: { startMs: number; endMs: number }) => void) | undefined;
  /** Remove exported clips for the run without touching the main video. */
  onCleanupClips?: ((runId: string) => Promise<ClipCleanupResponse>) | undefined;
  /** Saved automatic clip retention preference. */
  clipRetention?: ClipRetentionSetting | undefined;
  /** Change the saved automatic clip retention rule. */
  onClipRetentionChange?: ((setting: ClipRetentionSetting) => void) | undefined;
  /** Apply an automatic retention rule to a run. */
  onApplyClipRetention?:
    ((runId: string, rule: ClipRetentionRule) => Promise<ClipCleanupResponse>) | undefined;
  /** True while an export job runs. */
  exporting?: boolean | undefined;
  /** Bumped when an export finishes, so the export-state check runs again. */
  exportStateKey?: number | undefined;
  /** Linked recorded run whose frames supply the preview and thumbnails. */
  runId?: string | null | undefined;
  onChange: (steps: JourneyStep[]) => void;
  selectedIndex: number | null;
  onSelect: (index: number | null) => void;
}) {
  const durations = useMemo(() => stepDurations(steps), [steps]);
  const starts = useMemo(() => stepStarts(durations), [durations]);
  const totalMs = timelineTotalMs(durations);

  const [playheadMs, setPlayheadMs] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [zoom, setZoom] = useState(1);
  const lastTick = useRef<number | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  /** An in-flight keyframe drag: the original time anchors the delta. */
  const drag = useRef<{
    stepIndex: number;
    keyframeIndex: number;
    startAtMs: number;
    startX: number;
  } | null>(null);

  // Bounded transport: it stops at the end and never runs without a mounted
  // editor. A new project clamps the playhead instead of seeking past it.
  useEffect(() => {
    if (!playing) {
      lastTick.current = null;
      return;
    }
    const timer = window.setInterval(() => {
      const now = performance.now();
      const elapsed = lastTick.current === null ? 50 : now - lastTick.current;
      lastTick.current = now;
      setPlayheadMs((current) => {
        const next = current + elapsed;
        if (next >= totalMs) {
          setPlaying(false);
          return totalMs;
        }
        return next;
      });
    }, 50);
    return () => window.clearInterval(timer);
  }, [playing, totalMs]);

  useEffect(() => {
    setPlayheadMs((current) => Math.min(current, totalMs));
  }, [totalMs]);

  const activeIndex = useMemo(
    () => activeStepIndex(starts, playheadMs, steps.length),
    [starts, playheadMs, steps.length],
  );

  // Approximate: the lane uses the planning estimate, the render uses the
  // recorded timeline. It is a placement preview, not the final timing.
  const resolvedElements = useMemo(
    () => resolvePresentationElements(elements ?? [], totalMs),
    [elements, totalMs],
  );

  const selected = selectedIndex !== null ? steps[selectedIndex] : undefined;

  const scenes = useMemo(() => groupScenes(steps), [steps]);
  const selectedScene = useMemo(
    () =>
      selectedIndex === null
        ? -1
        : scenes.findIndex(
            (scene) => selectedIndex >= scene.startIndex && selectedIndex <= scene.endIndex,
          ),
    [scenes, selectedIndex],
  );
  const activeScene = selectedScene >= 0 ? scenes[selectedScene] : undefined;
  const playheadSceneIndex = useMemo(() => {
    if (scenes.length === 0) return -1;
    for (let index = 0; index < scenes.length; index += 1) {
      const scene = scenes[index]!;
      if (
        playheadMs >= scene.startMs &&
        (playheadMs < scene.endMs || index === scenes.length - 1)
      ) {
        return index;
      }
    }
    return 0;
  }, [scenes, playheadMs]);
  const previewSceneIndex = selectedScene >= 0 ? selectedScene : Math.max(0, playheadSceneIndex);
  const previewScene = scenes[previewSceneIndex];
  const previewStep = activeIndex !== null ? steps[activeIndex] : undefined;
  const seekScene = (sceneIndex: number) => {
    const scene = scenes[sceneIndex];
    if (!scene) return;
    setPlayheadMs(Math.min(totalMs, Math.max(0, scene.startMs)));
    onSelect(scene.startIndex);
  };
  const chapters = useMemo(
    () => resolvedElements.filter((element) => element.kind === 'chapter'),
    [resolvedElements],
  );
  const canShortenScene = activeScene
    ? trimSceneHold(steps, selectedScene, -SCENE_TRIM_STEP_MS) !== steps
    : false;
  const canExtendScene = activeScene
    ? trimSceneHold(steps, selectedScene, SCENE_TRIM_STEP_MS) !== steps
    : false;

  const updateStep = (index: number, patch: Partial<JourneyStep>) => {
    onChange(
      steps.map((step, position) =>
        position === index ? ({ ...step, ...patch } as JourneyStep) : step,
      ),
    );
  };

  const updateMotion = (index: number, motion: JourneyStep['motion']) => {
    const step = steps[index];
    if (!step) return;
    let next = motion;
    if (next && next.keyframes !== undefined && next.keyframes.length > 0) {
      // Keyframe times are relative to the step's span. Make that span
      // explicit when the first keyframe is added (the engine otherwise uses
      // its own hold) and keep every keyframe inside it when the hold shrinks.
      const span = next.durationMs ?? stepDuration(step);
      next = {
        ...next,
        durationMs: span,
        keyframes: clampKeyframesToSpan(next.keyframes, span),
      };
    }
    // An empty motion object (every field cleared) is removed, not stored.
    const meaningful =
      next &&
      (next.zoom !== undefined ||
        next.durationMs !== undefined ||
        (next.keyframes !== undefined && next.keyframes.length > 0))
        ? next
        : undefined;
    const { motion: _previous, ...rest } = step;
    updateStep(
      index,
      (meaningful ? { ...rest, motion: meaningful } : rest) as Partial<JourneyStep>,
    );
  };

  /**
   * Set a step's hold. A wait step's span is its own duration; every other
   * step expresses it as a motion override, so the two never disagree.
   */
  const setHold = (index: number, ms: number) => {
    const step = steps[index];
    if (!step) return;
    const bounded = Math.max(0, Math.min(5_000, Math.round(ms)));
    if (step.action === 'wait') {
      updateStep(index, { durationMs: bounded } as Partial<JourneyStep>);
    } else {
      updateMotion(index, { ...step.motion, durationMs: bounded });
    }
  };

  /** Move the whole scene that contains the selected step; keep following it. */
  const moveSelectedScene = (delta: number) => {
    if (selectedScene < 0) return;
    const moved = moveScene(steps, selectedScene, delta);
    if (moved === steps) return;
    onChange(moved);
    if (selected) {
      const nextIndex = moved.indexOf(selected);
      if (nextIndex !== -1 && nextIndex !== selectedIndex) onSelect(nextIndex);
    }
  };

  /** Shorten or extend a scene by changing only its last step's trailing hold. */
  const trimSelectedScene = (deltaMs: number) => {
    if (selectedScene < 0) return;
    const trimmed = trimSceneHold(steps, selectedScene, deltaMs);
    if (trimmed !== steps) onChange(trimmed);
  };

  /** Move one keyframe inside its step span, keeping stored times ordered. */
  const updateKeyframe = (stepIndex: number, keyframeIndex: number, atMs: number) => {
    const step = steps[stepIndex];
    const keyframes = step?.motion?.keyframes;
    if (!step || !keyframes || !keyframes[keyframeIndex]) return;
    const span = step.motion?.durationMs ?? stepDuration(step);
    const next = keyframes.map((keyframe, index) =>
      index === keyframeIndex ? { ...keyframe, atMs: snapTimelineMs(atMs, span) } : keyframe,
    );
    // The protocol requires non-decreasing times; sorting may move the
    // dragged keyframe, so the drag follows it by identity.
    const dragged = next[keyframeIndex];
    next.sort((a, b) => a.atMs - b.atMs);
    if (drag.current && dragged) {
      drag.current.keyframeIndex = next.indexOf(dragged);
    }
    updateMotion(stepIndex, { ...step.motion, keyframes: next });
  };

  const beginKeyframeDrag = (
    event: ReactPointerEvent<HTMLButtonElement>,
    stepIndex: number,
    keyframeIndex: number,
  ) => {
    const keyframe = steps[stepIndex]?.motion?.keyframes?.[keyframeIndex];
    if (!keyframe) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { stepIndex, keyframeIndex, startAtMs: keyframe.atMs, startX: event.clientX };
    onSelect(stepIndex);
  };

  const moveKeyframeDrag = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const state = drag.current;
    const track = trackRef.current;
    const step = state ? steps[state.stepIndex] : undefined;
    if (!state || !track || !step) return;
    const span = step.motion?.durationMs ?? stepDuration(step);
    updateKeyframe(
      state.stepIndex,
      state.keyframeIndex,
      keyframeMsFromDrag(
        state.startAtMs,
        event.clientX - state.startX,
        track.getBoundingClientRect().width,
        totalMs,
        span,
      ),
    );
  };

  const endKeyframeDrag = (event: ReactPointerEvent<HTMLButtonElement>) => {
    drag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const onKeyframeKey = (
    event: ReactKeyboardEvent<HTMLButtonElement>,
    stepIndex: number,
    keyframeIndex: number,
  ) => {
    const step = steps[stepIndex];
    const keyframe = step?.motion?.keyframes?.[keyframeIndex];
    if (!step || !keyframe) return;
    const span = step.motion?.durationMs ?? stepDuration(step);
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      event.stopPropagation();
      updateKeyframe(
        stepIndex,
        keyframeIndex,
        keyframe.atMs + (event.key === 'ArrowLeft' ? -50 : 50),
      );
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      event.stopPropagation();
      updateKeyframe(stepIndex, keyframeIndex, event.key === 'Home' ? 0 : span);
    } else if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      event.stopPropagation();
      const keyframes = step.motion?.keyframes?.filter((_, index) => index !== keyframeIndex) ?? [];
      updateMotion(stepIndex, {
        ...step.motion,
        ...(keyframes.length === 0 ? { keyframes: undefined } : { keyframes }),
      });
    }
  };

  const seekFromClientX = (clientX: number) => {
    const track = trackRef.current;
    if (!track) return;
    const rect = track.getBoundingClientRect();
    setPlayheadMs(seekMs(clientX, { left: rect.left, width: rect.width }, totalMs));
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return;
    const commands = timelineKeyCommands(event.key, {
      stepCount: steps.length,
      selectedIndex,
      activeIndex,
      totalMs,
    });
    if (commands.length === 0) return;
    event.preventDefault();
    for (const command of commands) {
      if (command.type === 'select') onSelect(command.index);
      else if (command.type === 'seek') setPlayheadMs(command.ms);
      else if (command.type === 'toggle-play') setPlaying((value) => !value);
      else {
        const step = steps[command.index];
        if (!step) continue;
        setHold(command.index, stepDuration(step) + command.deltaMs);
      }
    }
  };

  return (
    <section
      aria-label="Timeline"
      className="grid gap-3 rounded-md border border-line bg-sunken p-3"
    >
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className="inline-flex min-h-8 min-w-8 items-center justify-center rounded border border-line-strong px-2 text-sm text-strong hover:border-line-hover disabled:opacity-40"
          aria-label={playing ? 'Pause timeline' : 'Play timeline'}
          onClick={() => setPlaying((value) => !value)}
          disabled={steps.length === 0}
        >
          {playing ? '❚❚' : '▶'}
        </button>
        <input
          aria-label="Timeline position"
          type="range"
          min={0}
          max={totalMs}
          step={16}
          value={Math.round(playheadMs)}
          onChange={(event) => setPlayheadMs(Number(event.target.value))}
          className="min-w-0 flex-1 accent-accent"
          disabled={steps.length === 0}
        />
        <span className="w-24 text-right font-mono text-xs text-muted">
          {formatTime(playheadMs)} / {formatTime(totalMs)}
        </span>
        <div className="flex items-center gap-1" aria-label="Timeline zoom">
          <button
            type="button"
            aria-label="Zoom timeline out"
            className="inline-flex min-h-8 min-w-8 items-center justify-center rounded border border-line-strong px-2 text-sm text-strong hover:border-line-hover disabled:opacity-40"
            onClick={() => setZoom((value) => nextZoom(value, -1))}
            disabled={zoom <= 1}
          >
            −
          </button>
          <span className="w-8 text-center font-mono text-xs text-muted">{zoom}×</span>
          <button
            type="button"
            aria-label="Zoom timeline in"
            className="inline-flex min-h-8 min-w-8 items-center justify-center rounded border border-line-strong px-2 text-sm text-strong hover:border-line-hover disabled:opacity-40"
            onClick={() => setZoom((value) => nextZoom(value, 1))}
            disabled={zoom >= 4}
          >
            +
          </button>
        </div>
      </div>

      {steps.length > 0 && scenes.length > 0 && (
        <ScenePreview
          runId={runId}
          presentation={presentation}
          theme={previewTheme}
          pace={previewPace}
          playing={playing}
          exportFormat={exportFormat}
          onReExport={onReExport}
          onExportClip={onExportClip}
          onCleanupClips={onCleanupClips}
          clipRetention={clipRetention}
          onClipRetentionChange={onClipRetentionChange}
          onApplyClipRetention={onApplyClipRetention}
          exporting={exporting}
          exportStateKey={exportStateKey}
          scenes={scenes}
          selectedSceneIndex={previewSceneIndex}
          playheadSceneIndex={Math.max(0, playheadSceneIndex)}
          playheadMs={playheadMs}
          totalMs={totalMs}
          storyboard={{
            sceneLabel: previewScene?.label ?? 'Overview',
            scene: previewScene?.scene ?? null,
            stepLabel:
              activeIndex !== null && previewStep
                ? `Step ${activeIndex + 1}: ${previewStep.action}`
                : 'Overview',
          }}
          onSeekScene={seekScene}
        />
      )}

      {steps.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-semibold uppercase tracking-wide text-muted">
            Scenes and chapters
          </span>
          {activeScene && (
            <div
              className="flex flex-wrap items-center gap-1"
              role="group"
              aria-label={`Segment controls for ${activeScene.label}`}
            >
              <span className="mr-1 text-xs text-muted">
                {activeScene.label} · {formatTime(activeScene.durationMs)}
              </span>
              <button
                type="button"
                className={sceneControlButton}
                aria-label={`Move segment ${activeScene.label} earlier`}
                title="Move this scene earlier"
                disabled={selectedScene <= 0}
                onClick={() => moveSelectedScene(-1)}
              >
                ←
              </button>
              <button
                type="button"
                className={sceneControlButton}
                aria-label={`Move segment ${activeScene.label} later`}
                title="Move this scene later"
                disabled={selectedScene >= scenes.length - 1}
                onClick={() => moveSelectedScene(1)}
              >
                →
              </button>
              <button
                type="button"
                className={sceneControlButton}
                aria-label={`Shorten segment ${activeScene.label} hold by ${SCENE_TRIM_STEP_MS} ms`}
                title="Shorten only this scene's trailing hold"
                disabled={!canShortenScene}
                onClick={() => trimSelectedScene(-SCENE_TRIM_STEP_MS)}
              >
                −{SCENE_TRIM_STEP_MS} ms
              </button>
              <button
                type="button"
                className={sceneControlButton}
                aria-label={`Extend segment ${activeScene.label} hold by ${SCENE_TRIM_STEP_MS} ms`}
                title="Extend only this scene's trailing hold"
                disabled={!canExtendScene}
                onClick={() => trimSelectedScene(SCENE_TRIM_STEP_MS)}
              >
                +{SCENE_TRIM_STEP_MS} ms
              </button>
            </div>
          )}
        </div>
      )}

      <div className="overflow-x-auto">
        <div className="grid min-w-full gap-2" style={{ width: `${zoom * 100}%` }}>
          {scenes.length > 0 && (
            <div
              role="group"
              aria-label="Story segments and chapters lane"
              className="relative flex h-10 min-w-full overflow-hidden rounded bg-surface"
            >
              {scenes.map((scene, sceneIndex) => {
                const isActive = selectedScene === sceneIndex;
                return (
                  <button
                    key={`${scene.label}-${scene.startIndex}-${sceneIndex}`}
                    type="button"
                    aria-label={`Segment ${scene.label}: steps ${scene.startIndex + 1}-${scene.endIndex + 1}, ${formatTime(scene.durationMs)}`}
                    aria-pressed={isActive}
                    title={`${scene.label} · ${formatTime(scene.durationMs)}`}
                    onClick={(event) => {
                      event.stopPropagation();
                      onSelect(scene.startIndex);
                    }}
                    className={`relative h-full min-w-0 overflow-hidden border-r border-canvas px-1.5 text-left text-white transition-opacity ${
                      isActive
                        ? 'opacity-100 ring-2 ring-inset ring-accent'
                        : 'opacity-80 hover:opacity-95'
                    }`}
                    style={{
                      width: `${(scene.durationMs / totalMs) * 100}%`,
                      backgroundColor: sceneColor(scene.scene ?? undefined),
                    }}
                  >
                    <span className="block truncate pt-0.5 text-[10px] font-semibold uppercase tracking-wide">
                      {scene.label}
                    </span>
                    <span className="block truncate font-mono text-[10px] text-white/85">
                      {formatTime(scene.durationMs)}
                    </span>
                  </button>
                );
              })}
              {chapters.map((chapter) => (
                <span
                  key={`chapter-marker-${chapter.id}`}
                  role="img"
                  aria-label={`Chapter marker: ${chapter.text?.trim() || 'Chapter'}`}
                  title={`Chapter: ${chapter.text?.trim() || 'Chapter'}`}
                  className="pointer-events-none absolute inset-y-0 z-10 w-0.5 bg-warning shadow-[0_0_4px_var(--playhead-glow)]"
                  style={{
                    left: `${Math.min(100, Math.max(0, (chapter.startMs / totalMs) * 100))}%`,
                  }}
                />
              ))}
            </div>
          )}
          <div
            ref={trackRef}
            role="group"
            aria-label="Step timeline. Arrow keys select, Space plays, plus and minus adjust the hold. Keyframes can be dragged or nudged."
            tabIndex={0}
            onKeyDown={onKeyDown}
            onClick={(event) => seekFromClientX(event.clientX)}
            style={{ width: '100%' }}
            className="relative flex h-14 min-w-full overflow-hidden rounded bg-sunken focus:outline-none focus-visible:ring-2 focus-visible:ring-line-focus"
          >
            {steps.length === 0 && (
              <span className="m-auto text-xs text-muted">
                Plan or add a step to see the timeline.
              </span>
            )}
            {steps.map((step, index) => {
              const width = `${(durations[index]! / totalMs) * 100}%`;
              const isSelected = selectedIndex === index;
              return (
                <button
                  key={`${step.id}-${index}`}
                  type="button"
                  aria-label={`Step ${index + 1}: ${step.action}${step.scene ? ` in ${step.scene}` : ''}`}
                  aria-pressed={isSelected}
                  title={`${step.id} - ${step.action}${step.scene ? ` - ${step.scene}` : ''}`}
                  onClick={(event) => {
                    event.stopPropagation();
                    onSelect(isSelected ? null : index);
                  }}
                  className={`relative h-full min-w-0 border-r border-canvas text-left transition-opacity ${
                    activeIndex === index ? 'opacity-100' : 'opacity-70 hover:opacity-90'
                  } ${isSelected ? 'ring-2 ring-inset ring-accent' : ''}`}
                  style={{ width, backgroundColor: sceneColor(step.scene) }}
                >
                  <span className="block truncate px-1 pt-1 text-[10px] font-medium uppercase tracking-wide text-white">
                    {index + 1} {step.action}
                  </span>
                  {step.scene && (
                    <span className="block truncate px-1 text-[10px] text-white/90">
                      {step.scene}
                    </span>
                  )}
                </button>
              );
            })}
            {/* Keyframes live above the blocks so each is its own control: a
            nested button inside a step button would be invalid and unreachable. */}
            {steps.flatMap((step, index) =>
              (step.motion?.keyframes ?? []).map((keyframe, keyframeIndex) => (
                <button
                  key={`${step.id}-keyframe-${keyframeIndex}`}
                  type="button"
                  aria-label={`Keyframe ${keyframeIndex + 1} of step ${index + 1} at ${keyframe.atMs} ms`}
                  title="Drag to move, arrow keys to nudge, Delete to remove"
                  className="absolute bottom-0.5 z-10 h-3 w-3 -translate-x-1/2 cursor-ew-resize rounded-sm border border-canvas bg-accent shadow hover:bg-warning focus:outline-none focus-visible:ring-2 focus-visible:ring-warning"
                  style={{
                    left: `${keyframeTrackPercent(starts, index, keyframe.atMs, totalMs)}%`,
                  }}
                  onClick={(event) => event.stopPropagation()}
                  onPointerDown={(event) => beginKeyframeDrag(event, index, keyframeIndex)}
                  onPointerMove={moveKeyframeDrag}
                  onPointerUp={endKeyframeDrag}
                  onPointerCancel={endKeyframeDrag}
                  onKeyDown={(event) => onKeyframeKey(event, index, keyframeIndex)}
                />
              )),
            )}
            {steps.length > 0 && (
              <span
                aria-hidden
                className="pointer-events-none absolute top-0 h-full w-0.5 bg-playhead shadow-[0_0_8px_var(--playhead-glow)]"
                style={{ left: `${(playheadMs / totalMs) * 100}%` }}
              />
            )}
          </div>
        </div>
      </div>

      {resolvedElements.length > 0 && (
        <div
          aria-label="Presentation elements lane"
          className="relative h-7 overflow-hidden rounded bg-surface"
        >
          {resolvedElements.map((element) => (
            <span
              key={element.id}
              title={`${element.kind} (${element.startMs}-${element.endMs} ms)`}
              className="absolute top-1 h-5 truncate rounded-sm border border-warning-border bg-warning-soft px-1 text-[10px] leading-5 text-warning"
              style={{
                left: `${(element.startMs / totalMs) * 100}%`,
                width: `${Math.max(1, ((element.endMs - element.startMs) / totalMs) * 100)}%`,
              }}
            >
              {element.kind}
            </span>
          ))}
        </div>
      )}

      <div aria-live="polite" className="text-xs text-muted">
        {selected ? (
          <span>
            Selected step {selectedIndex! + 1}:{' '}
            <span className="text-strong">{selected.action}</span> - starts{' '}
            {formatTime(starts[selectedIndex!] ?? 0)}, holds {formatTime(stepDuration(selected))}
            {activeIndex !== null && activeIndex !== selectedIndex
              ? ` - playhead is on step ${activeIndex + 1}`
              : ''}
          </span>
        ) : (
          <span>No step selected. Click a block or use the arrow keys.</span>
        )}
      </div>

      {selected && selectedIndex !== null && (
        <div className="grid gap-3 rounded border border-line bg-surface p-3">
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-2 text-xs text-muted">
              Hold (ms)
              <input
                aria-label="Selected step hold in milliseconds"
                type="number"
                min={0}
                max={5_000}
                step={50}
                className="min-h-8 w-28 rounded border border-line-strong bg-input px-2 text-sm text-ink focus:border-line-focus focus:outline-none"
                value={
                  selected.action === 'wait'
                    ? selected.durationMs
                    : (selected.motion?.durationMs ?? stepDuration(selected))
                }
                onChange={(event) => setHold(selectedIndex, Number(event.target.value))}
              />
            </label>
            <label className="flex items-center gap-2 text-xs text-muted">
              Zoom cap
              <input
                aria-label="Selected step zoom cap"
                type="number"
                min={1}
                max={1.5}
                step={0.05}
                className="min-h-8 w-24 rounded border border-line-strong bg-input px-2 text-sm text-ink focus:border-line-focus focus:outline-none"
                value={selected.motion?.zoom ?? ''}
                placeholder="auto"
                onChange={(event) =>
                  updateMotion(selectedIndex, {
                    ...selected.motion,
                    zoom:
                      event.target.value === ''
                        ? undefined
                        : Math.min(1.5, Math.max(1, Number(event.target.value))),
                  })
                }
              />
            </label>
            <span className="text-xs text-muted">
              {selected.motion?.keyframes?.length ?? 0} keyframe
              {(selected.motion?.keyframes?.length ?? 0) === 1 ? '' : 's'}
            </span>
          </div>
          <KeyframeEditor
            keyframes={selected.motion?.keyframes ?? []}
            maxMs={selected.motion?.durationMs ?? stepDuration(selected)}
            onChange={(keyframes) =>
              updateMotion(selectedIndex, {
                ...selected.motion,
                ...(keyframes.length === 0 ? { keyframes: undefined } : { keyframes }),
              })
            }
          />
        </div>
      )}
    </section>
  );
}
