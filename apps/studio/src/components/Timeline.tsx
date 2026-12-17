import type { JourneyStep } from '@journey/protocol';
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { KeyframeEditor } from './StepList';

const TAIL_MS = 300;

/** Estimated hold per action when the step does not override it. Kept in sync with the engine's pace, coarsely. */
const DEFAULT_HOLD_MS: Record<JourneyStep['action'], number> = {
  navigate: 500,
  click: 800,
  hover: 600,
  scroll: 900,
  type: 900,
  select: 800,
  wait: 0,
  focus: 500,
  assert: 500,
};

/** One step's estimated place on the timeline, in milliseconds. */
export function stepDuration(step: JourneyStep): number {
  if (step.motion?.durationMs !== undefined) return Math.max(1, step.motion.durationMs);
  if (step.action === 'wait') return Math.max(1, step.durationMs);
  if (step.action === 'type') return 500 + Math.min(2_000, step.text.length * 45);
  return DEFAULT_HOLD_MS[step.action];
}

function formatTime(ms: number): string {
  const seconds = ms / 1_000;
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${(seconds - minutes * 60).toFixed(1).padStart(4, '0')}`;
}

/** A stable colour per scene name, so the same scene keeps its identity between renders. */
function sceneColor(scene: string | undefined): string {
  if (!scene) return 'var(--journey-timeline-neutral, #525252)';
  let hash = 0;
  for (const character of scene) hash = (hash * 31 + character.charCodeAt(0)) % 360;
  return `hsl(${hash} 55% 45%)`;
}

/**
 * Timeline foundation: every step as a proportional block, scenes as colour,
 * keyframes as markers, a scrubbable playhead and an inspector for the
 * selected step. It edits the same project state as the step list, so
 * undo/redo and validation are shared rather than reimplemented.
 */
export function Timeline({
  steps,
  onChange,
  selectedIndex,
  onSelect,
}: {
  steps: JourneyStep[];
  onChange: (steps: JourneyStep[]) => void;
  selectedIndex: number | null;
  onSelect: (index: number | null) => void;
}) {
  const durations = useMemo(() => steps.map(stepDuration), [steps]);
  const starts = useMemo(() => {
    const result: number[] = [];
    let at = 0;
    for (const duration of durations) {
      result.push(at);
      at += duration;
    }
    return result;
  }, [durations]);
  const totalMs = Math.max(1, durations.reduce((sum, value) => sum + value, 0) + TAIL_MS);

  const [playheadMs, setPlayheadMs] = useState(0);
  const [playing, setPlaying] = useState(false);
  const lastTick = useRef<number | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);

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

  const activeIndex = useMemo(() => {
    if (steps.length === 0) return null;
    const index = starts.findLastIndex((start) => start <= playheadMs);
    return index === -1 ? 0 : index;
  }, [starts, playheadMs, steps.length]);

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
    // An empty motion object (every field cleared) is removed, not stored.
    const meaningful =
      motion &&
      (motion.zoom !== undefined ||
        motion.durationMs !== undefined ||
        (motion.keyframes !== undefined && motion.keyframes.length > 0))
        ? motion
        : undefined;
    const { motion: _previous, ...rest } = step;
    updateStep(
      index,
      (meaningful ? { ...rest, motion: meaningful } : rest) as Partial<JourneyStep>,
    );
  };

  const seekFromClientX = (clientX: number) => {
    const track = trackRef.current;
    if (!track) return;
    const rect = track.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / Math.max(1, rect.width)));
    setPlayheadMs(ratio * totalMs);
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return;
    const current = selectedIndex ?? activeIndex ?? 0;
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      onSelect(Math.min(steps.length - 1, current + 1));
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      onSelect(Math.max(0, current - 1));
    } else if (event.key === 'Home') {
      event.preventDefault();
      onSelect(0);
      setPlayheadMs(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      onSelect(steps.length - 1);
      setPlayheadMs(totalMs);
    } else if (event.key === ' ') {
      event.preventDefault();
      setPlaying((value) => !value);
    } else if (event.key === '+' || event.key === '=') {
      event.preventDefault();
      if (selected)
        updateMotion(current, {
          ...selected.motion,
          durationMs: Math.min(5_000, stepDuration(selected) + 100),
        });
    } else if (event.key === '-') {
      event.preventDefault();
      if (selected) {
        const next = Math.max(0, stepDuration(selected) - 100);
        updateMotion(current, { ...selected.motion, durationMs: next });
      }
    }
  };

  return (
    <section
      aria-label="Timeline"
      className="grid gap-3 rounded-md border border-neutral-800 bg-neutral-950/60 p-3"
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
          className="min-w-0 flex-1 accent-neutral-200"
          disabled={steps.length === 0}
        />
        <span className="w-24 text-right font-mono text-xs text-neutral-400">
          {formatTime(playheadMs)} / {formatTime(totalMs)}
        </span>
      </div>

      <div
        ref={trackRef}
        role="group"
        aria-label="Step timeline. Arrow keys select, Space plays, plus and minus adjust the hold."
        tabIndex={0}
        onKeyDown={onKeyDown}
        onClick={(event) => seekFromClientX(event.clientX)}
        className="relative flex h-14 w-full overflow-hidden rounded bg-neutral-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-neutral-500"
      >
        {steps.length === 0 && (
          <span className="m-auto text-xs text-neutral-500">
            Plan or add a step to see the timeline.
          </span>
        )}
        {steps.map((step, index) => {
          const width = `${(durations[index]! / totalMs) * 100}%`;
          const isSelected = selectedIndex === index;
          const keyframes = step.motion?.keyframes ?? [];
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
              <span className="block truncate px-1 pt-1 text-[10px] font-medium uppercase tracking-wide text-white/90">
                {index + 1} {step.action}
              </span>
              {step.scene && (
                <span className="block truncate px-1 text-[10px] text-white/60">{step.scene}</span>
              )}
              {keyframes.map((keyframe, keyframeIndex) => (
                <span
                  key={keyframeIndex}
                  aria-hidden
                  className="absolute bottom-1 h-2 w-2 -translate-x-1/2 rotate-45 rounded-sm bg-white shadow"
                  style={{
                    left: `${Math.min(100, (keyframe.atMs / Math.max(1, durations[index]!)) * 100)}%`,
                  }}
                />
              ))}
            </button>
          );
        })}
        {steps.length > 0 && (
          <span
            aria-hidden
            className="pointer-events-none absolute top-0 h-full w-0.5 bg-white shadow-[0_0_8px_rgba(255,255,255,0.8)]"
            style={{ left: `${(playheadMs / totalMs) * 100}%` }}
          />
        )}
      </div>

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
                value={selected.motion?.durationMs ?? stepDuration(selected)}
                onChange={(event) =>
                  updateMotion(selectedIndex, {
                    ...selected.motion,
                    durationMs: Math.max(0, Math.min(5_000, Number(event.target.value))),
                  })
                }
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
            <span className="text-xs text-neutral-500">
              {selected.motion?.keyframes?.length ?? 0} keyframe
              {(selected.motion?.keyframes?.length ?? 0) === 1 ? '' : 's'}
            </span>
          </div>
          <KeyframeEditor
            keyframes={selected.motion?.keyframes ?? []}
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
