import {
  clampKeyframesToSpan,
  resolvePresentationElements,
  type JourneyStep,
  type PresentationElement,
} from '@journey/protocol';
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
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
import { newStepId } from '@/lib/steps';
import { KeyframeEditor } from './StepList';

/**
 * Timeline foundation: every step as a proportional block, scenes as colour,
 * keyframes as markers, a scrubbable playhead and an inspector for the
 * selected step. It edits the same project state as the step list, so
 * undo/redo and validation are shared rather than reimplemented.
 */
export function Timeline({
  steps,
  elements,
  onChange,
  selectedIndex,
  onSelect,
}: {
  steps: JourneyStep[];
  /** Presentation overlays, shown as a second lane against the same clock. */
  elements?: PresentationElement[] | undefined;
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

  /** Copy the selected step right after itself, with a fresh id. */
  const duplicateSelectedStep = () => {
    if (selectedIndex === null) return;
    const source = steps[selectedIndex];
    if (!source) return;
    const copy = { ...source, id: newStepId() } as JourneyStep;
    const next = [...steps];
    next.splice(selectedIndex + 1, 0, copy);
    onChange(next);
    onSelect(selectedIndex + 1);
  };

  /** Remove the selected step and select the nearest remaining one. */
  const removeSelectedStep = () => {
    if (selectedIndex === null) return;
    const next = steps.filter((_, index) => index !== selectedIndex);
    onChange(next);
    onSelect(next.length === 0 ? null : Math.min(selectedIndex, next.length - 1));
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
      className="grid min-w-0 grid-cols-1 gap-3 rounded-md border border-neutral-800 bg-neutral-950/60 p-3"
    >
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className="inline-flex min-h-8 min-w-8 items-center justify-center rounded border border-neutral-700 px-2 text-sm text-neutral-200 hover:border-neutral-500 disabled:opacity-40"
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
          className="min-h-6 min-w-24 flex-1 cursor-pointer accent-neutral-200"
          disabled={steps.length === 0}
        />
        <span className="w-24 text-right font-mono text-xs text-neutral-400">
          {formatTime(playheadMs)} / {formatTime(totalMs)}
        </span>
        <div className="flex items-center gap-1" aria-label="Timeline zoom">
          <button
            type="button"
            aria-label="Zoom timeline out"
            className="inline-flex min-h-8 min-w-8 items-center justify-center rounded border border-neutral-700 px-2 text-sm text-neutral-200 hover:border-neutral-500 disabled:opacity-40"
            onClick={() => setZoom((value) => nextZoom(value, -1))}
            disabled={zoom <= 1}
          >
            −
          </button>
          <span className="w-8 text-center font-mono text-xs text-neutral-400">{zoom}×</span>
          <button
            type="button"
            aria-label="Zoom timeline in"
            className="inline-flex min-h-8 min-w-8 items-center justify-center rounded border border-neutral-700 px-2 text-sm text-neutral-200 hover:border-neutral-500 disabled:opacity-40"
            onClick={() => setZoom((value) => nextZoom(value, 1))}
            disabled={zoom >= 4}
          >
            +
          </button>
        </div>
      </div>

      <div className="overflow-x-auto">
        <div
          ref={trackRef}
          role="group"
          aria-label="Step timeline. Arrow keys select, Space plays, plus and minus adjust the hold. Keyframes can be dragged or nudged."
          tabIndex={0}
          onKeyDown={onKeyDown}
          onClick={(event) => seekFromClientX(event.clientX)}
          style={{ width: `${zoom * 100}%` }}
          className="relative flex h-14 min-w-full overflow-hidden rounded bg-neutral-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-neutral-500"
        >
          {steps.length === 0 && (
            <span className="m-auto text-xs text-neutral-400">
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
                className={`relative h-full min-w-0 border-r border-neutral-950 text-left transition-opacity ${
                  activeIndex === index ? 'opacity-100' : 'opacity-70 hover:opacity-90'
                } ${isSelected ? 'ring-2 ring-inset ring-neutral-100' : ''}`}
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
                className="absolute bottom-0.5 z-10 h-3 w-3 -translate-x-1/2 cursor-ew-resize rounded-sm border border-neutral-900 bg-white shadow hover:bg-amber-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-300"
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
              className="pointer-events-none absolute top-0 h-full w-0.5 bg-white shadow-[0_0_8px_rgba(255,255,255,0.8)]"
              style={{ left: `${(playheadMs / totalMs) * 100}%` }}
            />
          )}
        </div>
      </div>

      {resolvedElements.length > 0 && (
        <div
          aria-label="Presentation elements lane"
          className="relative h-7 overflow-hidden rounded bg-neutral-900/60"
        >
          {resolvedElements.map((element) => (
            <span
              key={element.id}
              title={`${element.kind} (${element.startMs}-${element.endMs} ms)`}
              className="absolute top-1 h-5 truncate rounded-sm border border-amber-400/40 bg-amber-400/15 px-1 text-[10px] leading-5 text-amber-200"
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

      <div aria-live="polite" className="text-xs text-neutral-400">
        {selected ? (
          <span>
            Selected step {selectedIndex! + 1}:{' '}
            <span className="text-neutral-200">{selected.action}</span> - starts{' '}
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
        <div className="grid gap-3 rounded border border-neutral-800 bg-neutral-900/40 p-3">
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-2 text-xs text-neutral-400">
              Hold (ms)
              <input
                aria-label="Selected step hold in milliseconds"
                type="number"
                min={0}
                max={5_000}
                step={50}
                className="min-h-8 w-28 rounded border border-neutral-700 bg-neutral-950 px-2 text-sm text-neutral-100 focus:border-neutral-400 focus:outline-none"
                value={
                  selected.action === 'wait'
                    ? selected.durationMs
                    : (selected.motion?.durationMs ?? stepDuration(selected))
                }
                onChange={(event) => setHold(selectedIndex, Number(event.target.value))}
              />
            </label>
            <label className="flex items-center gap-2 text-xs text-neutral-400">
              Zoom cap
              <input
                aria-label="Selected step zoom cap"
                type="number"
                min={1}
                max={1.5}
                step={0.05}
                className="min-h-8 w-24 rounded border border-neutral-700 bg-neutral-950 px-2 text-sm text-neutral-100 focus:border-neutral-400 focus:outline-none"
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
            <span className="text-xs text-neutral-400">
              {selected.motion?.keyframes?.length ?? 0} keyframe
              {(selected.motion?.keyframes?.length ?? 0) === 1 ? '' : 's'}
            </span>
            <span className="ml-auto flex items-center gap-1">
              <button
                type="button"
                aria-label="Duplicate selected step"
                title="Copy this step right after itself"
                className="inline-flex min-h-8 items-center rounded border border-neutral-700 px-2 text-xs text-neutral-200 hover:border-neutral-500"
                onClick={duplicateSelectedStep}
              >
                Duplicate
              </button>
              <button
                type="button"
                aria-label="Remove selected step"
                title="Remove this step"
                className="inline-flex min-h-8 items-center rounded border border-neutral-700 px-2 text-xs text-neutral-200 hover:border-neutral-500"
                onClick={removeSelectedStep}
              >
                Remove
              </button>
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
