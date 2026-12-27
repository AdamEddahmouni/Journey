import {
  ACTION_NAMES,
  EASING_NAMES,
  stepSchema,
  type ActionName,
  type ElementTarget,
  type JourneyStep,
  type MotionKeyframe,
} from '@journey/protocol';
import {
  Fragment,
  useEffect,
  useRef,
  useState,
  type DragEvent,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { describeStep, newStepId } from '@/lib/steps';
import {
  duplicateSelected,
  moveSelected,
  removeSelected,
  reorderByDrag,
  selectRange,
  toggleSelection,
  type Selection,
} from '@/lib/step-selection';
import { errorMessage } from '@/lib/utils';

const TARGET_STRATEGIES = ['heading', 'role', 'label', 'testId', 'text', 'css'] as const;
type TargetStrategyName = (typeof TARGET_STRATEGIES)[number];

const fieldClass =
  'min-h-9 rounded-md border border-neutral-700 bg-neutral-950 px-2.5 py-1.5 text-sm text-neutral-100 placeholder:text-neutral-400 focus:border-neutral-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-neutral-500';
const smallButtonClass =
  'inline-flex min-h-7 min-w-7 items-center justify-center rounded border border-neutral-700 px-1.5 py-0.5 text-xs text-neutral-300 hover:border-neutral-500 hover:text-neutral-100 disabled:opacity-40';

export function StepList({
  steps,
  onChange,
}: {
  steps: JourneyStep[];
  onChange: (steps: JourneyStep[]) => void;
}) {
  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const [renamingScene, setRenamingScene] = useState<string | null>(null);
  /** Multi-selection by position; group operations run as one edit each. */
  const [selection, setSelection] = useState<Selection>(new Set());
  const [anchor, setAnchor] = useState<number | null>(null);
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [dropIndex, setDropIndex] = useState<number | null>(null);
  const [groupScene, setGroupScene] = useState('');
  const [groupHold, setGroupHold] = useState('');

  const groupSteps = useRef<JourneyStep[] | null>(null);
  const applyGroup = (result: { steps: JourneyStep[]; selection: Set<number> } | null) => {
    if (!result) return;
    // The selection this edit produced is valid for exactly these steps.
    groupSteps.current = result.steps;
    onChange(result.steps);
    setSelection(result.selection);
    // The old anchor is a position in the old list; extending from it after a
    // move or removal would select the wrong range.
    setAnchor(null);
    // The open editor is positional; after a reorder it would silently point
    // at a different step.
    setEditingIndex(null);
  };

  useEffect(() => {
    if (groupSteps.current === steps) {
      // Redo can restore the exact same array; consume the marker so a later
      // selection is still cleared by the next ordinary edit.
      groupSteps.current = null;
      return;
    }
    // Any other edit - a row move, a scene rename, a form save, undo/redo -
    // changes what a position means, so a positional selection must not
    // survive it.
    setSelection(new Set());
    setAnchor(null);
  }, [steps]);

  const select = (index: number, extend: boolean) => {
    setSelection((current) =>
      extend && anchor !== null
        ? selectRange(current, anchor, index)
        : toggleSelection(current, index),
    );
    setAnchor(index);
  };

  /** One edit for the whole selection: a single undo entry, selection kept. */
  const setSceneForSelection = () => {
    const scene = groupScene.trim();
    if (!scene || selection.size === 0) return;
    applyGroup({
      steps: steps.map((step, index) => (selection.has(index) ? { ...step, scene } : step)),
      selection: new Set(selection),
    });
    setGroupScene('');
  };

  /** Extend (or shorten) the hold of every selected step, bounded by the schema. */
  const setHoldForSelection = () => {
    if (groupHold.trim() === '') return;
    const hold = Number(groupHold);
    if (!Number.isInteger(hold) || hold < 0 || hold > 5_000 || selection.size === 0) return;
    applyGroup({
      steps: steps.map((step, index) =>
        selection.has(index) ? { ...step, motion: { ...step.motion, durationMs: hold } } : step,
      ),
      selection: new Set(selection),
    });
    setGroupHold('');
  };

  const onRowKeyDown = (event: ReactKeyboardEvent, index: number) => {
    if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;
    event.preventDefault();
    const active = selection.has(index) ? selection : new Set([index]);
    applyGroup(moveSelected(steps, active, event.key === 'ArrowUp' ? -1 : 1));
  };

  const onDrop = (event: DragEvent, target: number) => {
    event.preventDefault();
    if (dragIndex !== null) applyGroup(reorderByDrag(steps, selection, dragIndex, target));
    setDragIndex(null);
    setDropIndex(null);
  };

  const move = (index: number, delta: number) => {
    const next = [...steps];
    const destination = index + delta;
    if (destination < 0 || destination >= next.length) return;
    const [item] = next.splice(index, 1);
    if (item) next.splice(destination, 0, item);
    onChange(next);
  };

  const duplicate = (index: number) => {
    const source = steps[index];
    if (!source) return;
    const copy = { ...source, id: newStepId() } as JourneyStep;
    const next = [...steps];
    next.splice(index + 1, 0, copy);
    onChange(next);
  };

  const save = (step: JourneyStep) => {
    if (editingIndex === null) {
      onChange([...steps, step]);
      return;
    }
    onChange(steps.map((existing, index) => (index === editingIndex ? step : existing)));
    setEditingIndex(null);
  };

  /** Copy every step of a scene, with fresh ids, right after the scene. */
  const duplicateScene = (scene: string) => {
    const members = steps.filter((step) => step.scene === scene);
    if (members.length === 0) return;
    const last = steps.findLastIndex((step) => step.scene === scene);
    const copies = members.map((step) => ({ ...step, id: newStepId() }) as JourneyStep);
    const next = [...steps];
    next.splice(last + 1, 0, ...copies);
    onChange(next);
  };

  /** Rename (or clear) a scene across every step that belongs to it. */
  const renameScene = (from: string, to: string) => {
    const trimmed = to.trim();
    onChange(
      steps.map((step) => {
        if (step.scene !== from) return step;
        const { scene: _scene, ...rest } = step;
        return trimmed ? { ...rest, scene: trimmed } : rest;
      }),
    );
    setRenamingScene(null);
  };

  /**
   * Deterministic segmentation: a navigation step always starts a new view,
   * so each block between navigations becomes one scene named after the URL.
   */
  const autoSceneByNavigation = () => {
    let scene = 'Introduction';
    onChange(
      steps.map((step) => {
        if (step.action === 'navigate') {
          scene = sceneNameFor(step.url);
        }
        return { ...step, scene };
      }),
    );
  };

  const sceneNames = [...new Set(steps.flatMap((step) => (step.scene ? [step.scene] : [])))];

  return (
    <div className="grid gap-4">
      {steps.length > 0 && (
        <div className="flex items-center justify-between text-xs text-neutral-400">
          <span>
            {sceneNames.length > 0
              ? `${sceneNames.length} scene${sceneNames.length === 1 ? '' : 's'}`
              : 'No scenes yet'}
          </span>
          <button type="button" className={smallButtonClass} onClick={autoSceneByNavigation}>
            Auto-scene by navigation
          </button>
        </div>
      )}
      {selection.size > 0 && (
        <div
          role="toolbar"
          aria-label="Selected steps"
          className="flex min-w-0 flex-wrap items-center gap-2 rounded-md border border-neutral-700 bg-neutral-900/70 px-3 py-2 text-xs text-neutral-300"
        >
          <span aria-live="polite" className="font-medium text-neutral-200">
            {selection.size} selected
          </span>
          <button
            type="button"
            className={smallButtonClass}
            aria-label="Move selected steps up"
            onClick={() => applyGroup(moveSelected(steps, selection, -1))}
          >
            ↑
          </button>
          <button
            type="button"
            className={smallButtonClass}
            aria-label="Move selected steps down"
            onClick={() => applyGroup(moveSelected(steps, selection, 1))}
          >
            ↓
          </button>
          <button
            type="button"
            className={smallButtonClass}
            aria-label="Duplicate selected steps"
            onClick={() => applyGroup(duplicateSelected(steps, selection, newStepId))}
          >
            ⧉
          </button>
          <button
            type="button"
            className={smallButtonClass}
            aria-label="Remove selected steps"
            onClick={() => {
              const next = removeSelected(steps, selection);
              if (next) {
                onChange(next);
                setSelection(new Set());
                setEditingIndex(null);
              }
            }}
          >
            ✕
          </button>
          <span className="mx-1 h-4 w-px bg-neutral-700" />
          <label className="flex items-center gap-1">
            Scene
            <input
              aria-label="Scene for selected steps"
              className={`${fieldClass} w-28 py-0.5 text-xs`}
              value={groupScene}
              onChange={(event) => setGroupScene(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') setSceneForSelection();
              }}
            />
          </label>
          <button
            type="button"
            className={smallButtonClass}
            aria-label="Set the scene for the selected steps"
            onClick={setSceneForSelection}
          >
            Set
          </button>
          <label className="flex items-center gap-1">
            Hold ms
            <input
              aria-label="Motion hold for selected steps"
              inputMode="numeric"
              className={`${fieldClass} w-16 py-0.5 text-xs`}
              value={groupHold}
              onChange={(event) => setGroupHold(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') setHoldForSelection();
              }}
            />
          </label>
          <button
            type="button"
            className={smallButtonClass}
            aria-label="Set the hold for the selected steps"
            onClick={setHoldForSelection}
          >
            Set
          </button>
          <button
            type="button"
            className={`${smallButtonClass} ml-auto`}
            onClick={() => setSelection(new Set())}
          >
            Clear
          </button>
        </div>
      )}
      <ol className="grid gap-2">
        {steps.map((step, index) => (
          <Fragment key={`${step.id}-${index}`}>
            {step.scene && step.scene !== steps[index - 1]?.scene && (
              <li
                role="presentation"
                className="flex items-center gap-2 pt-2 text-xs font-medium uppercase tracking-wide text-neutral-400"
              >
                <span className="h-px flex-1 bg-neutral-800" />
                {renamingScene === step.scene ? (
                  <input
                    aria-label={`Rename scene ${step.scene}`}
                    autoFocus
                    defaultValue={step.scene}
                    className={`${fieldClass} w-40 py-0.5 text-xs normal-case`}
                    onBlur={(event) => renameScene(step.scene as string, event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        renameScene(step.scene as string, event.currentTarget.value);
                      } else if (event.key === 'Escape') {
                        setRenamingScene(null);
                      }
                    }}
                  />
                ) : (
                  <button
                    type="button"
                    className="inline-flex min-h-6 min-w-6 items-center justify-center rounded px-1 hover:text-neutral-300"
                    title="Rename scene"
                    onClick={() => setRenamingScene(step.scene as string)}
                  >
                    {step.scene}
                  </button>
                )}
                <button
                  type="button"
                  aria-label={`Select scene ${step.scene}`}
                  className="inline-flex min-h-6 min-w-6 items-center justify-center rounded px-1 hover:text-neutral-300"
                  title="Select the scene's steps"
                  onClick={() =>
                    setSelection(
                      new Set(
                        steps.flatMap((candidate, index) =>
                          candidate.scene === step.scene ? [index] : [],
                        ),
                      ),
                    )
                  }
                >
                  ◻
                </button>
                <button
                  type="button"
                  aria-label={`Duplicate scene ${step.scene}`}
                  className="inline-flex min-h-6 min-w-6 items-center justify-center rounded px-1 hover:text-neutral-300"
                  title="Copy the scene's steps"
                  onClick={() => duplicateScene(step.scene as string)}
                >
                  ⧉
                </button>
                <button
                  type="button"
                  aria-label={`Clear scene ${step.scene}`}
                  className="inline-flex min-h-6 min-w-6 items-center justify-center rounded px-1 hover:text-neutral-300"
                  title="Clear scene from its steps"
                  onClick={() => renameScene(step.scene as string, '')}
                >
                  ✕
                </button>
                <span className="h-px flex-1 bg-neutral-800" />
              </li>
            )}
            <li
              data-step
              draggable
              onDragStart={() => setDragIndex(index)}
              onDragOver={(event) => {
                event.preventDefault();
                setDropIndex(index);
              }}
              onDrop={(event) => onDrop(event, index)}
              onDragEnd={() => {
                setDragIndex(null);
                setDropIndex(null);
              }}
              onKeyDown={(event) => onRowKeyDown(event, index)}
              className={`flex min-w-0 flex-wrap items-center gap-3 rounded-md border bg-neutral-950/60 px-3 py-2 text-sm ${
                dropIndex === index && dragIndex !== null
                  ? 'border-sky-500'
                  : selection.has(index)
                    ? 'border-neutral-500'
                    : 'border-neutral-800'
              }`}
            >
              <input
                type="checkbox"
                aria-label={`Select step ${index + 1}`}
                className="h-4 w-4 shrink-0 accent-neutral-300"
                checked={selection.has(index)}
                onChange={(event) => {
                  // The change is synthesized from the click for a checkbox,
                  // so the modifier is read from the native event: one path,
                  // and a shift-click cannot both extend the range and toggle
                  // the box off.
                  select(index, (event.nativeEvent as MouseEvent).shiftKey);
                }}
              />
              <span className="w-5 shrink-0 text-right text-xs text-neutral-400">{index + 1}</span>
              <span className="w-20 shrink-0 rounded bg-neutral-800 px-2 py-0.5 text-center text-[11px] font-medium uppercase tracking-wide text-neutral-300">
                {step.action}
              </span>
              <span className="min-w-0 flex-1 truncate text-neutral-300">{describeStep(step)}</span>
              <span className="flex shrink-0 flex-wrap justify-end gap-1">
                <button
                  type="button"
                  aria-label={`Edit step ${index + 1}`}
                  className={smallButtonClass}
                  onClick={() => setEditingIndex(index)}
                >
                  ✎
                </button>
                <button
                  type="button"
                  aria-label={`Duplicate step ${index + 1}`}
                  className={smallButtonClass}
                  onClick={() => duplicate(index)}
                >
                  ⧉
                </button>
                <button
                  type="button"
                  aria-label={`Move step ${index + 1} up`}
                  className={smallButtonClass}
                  disabled={index === 0}
                  onClick={() => move(index, -1)}
                >
                  ↑
                </button>
                <button
                  type="button"
                  aria-label={`Move step ${index + 1} down`}
                  className={smallButtonClass}
                  disabled={index === steps.length - 1}
                  onClick={() => move(index, 1)}
                >
                  ↓
                </button>
                <button
                  type="button"
                  aria-label={`Remove step ${index + 1}`}
                  className={smallButtonClass}
                  onClick={() => {
                    onChange(steps.filter((_, position) => position !== index));
                    if (editingIndex === index) setEditingIndex(null);
                  }}
                >
                  ✕
                </button>
              </span>
            </li>
          </Fragment>
        ))}
        {steps.length === 0 && (
          <li className="rounded-md border border-dashed border-neutral-800 px-3 py-4 text-sm text-neutral-400">
            No steps yet.
          </li>
        )}
      </ol>
      <StepForm
        key={editingIndex ?? 'new'}
        scenes={sceneNames}
        autoFocus={editingIndex !== null}
        initial={editingIndex === null ? undefined : steps[editingIndex]}
        onSubmit={save}
        onCancel={editingIndex === null ? undefined : () => setEditingIndex(null)}
      />
    </div>
  );
}

/** A readable scene name from a navigation URL. */
function sceneNameFor(url: string): string {
  try {
    const parsed = new URL(url);
    const path = parsed.pathname.replace(/\/+$/, '');
    return path === '' ? parsed.host : path;
  } catch {
    return url;
  }
}

/** Form fields for an existing target, so editing starts from its real shape. */
function targetFields(target: ElementTarget): {
  strategy: TargetStrategyName;
  primary: string;
  role: string;
} {
  switch (target.strategy) {
    case 'role':
      return { strategy: 'role', primary: target.name, role: target.role };
    case 'label':
      return { strategy: 'label', primary: target.name, role: 'button' };
    case 'heading':
      return { strategy: 'heading', primary: target.name, role: 'button' };
    case 'testId':
      return { strategy: 'testId', primary: target.value, role: 'button' };
    case 'text':
      return { strategy: 'text', primary: target.text, role: 'button' };
    case 'css':
      return { strategy: 'css', primary: target.selector, role: 'button' };
  }
}

function StepForm({
  initial,
  scenes,
  autoFocus,
  onSubmit,
  onCancel,
}: {
  initial?: JourneyStep | undefined;
  scenes: string[];
  autoFocus: boolean;
  onSubmit: (step: JourneyStep) => void;
  onCancel?: (() => void) | undefined;
}) {
  const target = initial && 'target' in initial ? targetFields(initial.target) : null;
  const [action, setAction] = useState<ActionName>(initial?.action ?? 'scroll');
  const [strategy, setStrategy] = useState<TargetStrategyName>(target?.strategy ?? 'heading');
  const [primary, setPrimary] = useState(
    initial?.action === 'navigate' ? initial.url : (target?.primary ?? ''),
  );
  const [role, setRole] = useState(target?.role ?? 'button');
  const [payload, setPayload] = useState(
    initial?.action === 'type' ? initial.text : initial?.action === 'select' ? initial.value : '',
  );
  const [duration, setDuration] = useState(
    initial?.action === 'wait' ? String(initial.durationMs) : '1000',
  );
  const [zoom, setZoom] = useState(
    initial?.motion?.zoom === undefined ? '' : String(initial.motion.zoom),
  );
  const [motionDuration, setMotionDuration] = useState(
    initial?.motion?.durationMs === undefined ? '' : String(initial.motion.durationMs),
  );
  const [keyframes, setKeyframes] = useState<MotionKeyframe[]>(initial?.motion?.keyframes ?? []);
  const [assertState, setAssertState] = useState(
    initial?.action === 'assert' ? (initial.state ?? '') : '',
  );
  const [assertText, setAssertText] = useState(
    initial?.action === 'assert' ? (initial.text ?? '') : '',
  );
  const [offsetY, setOffsetY] = useState(
    initial?.action === 'scroll' && initial.offsetY !== undefined ? String(initial.offsetY) : '',
  );
  const [scene, setScene] = useState(initial?.scene ?? '');
  const [error, setError] = useState<string | null>(null);
  const formRef = useRef<HTMLFormElement | null>(null);

  // Opening the editor at the bottom of a long list otherwise looks like
  // nothing happened: bring it into view and put the keyboard in it.
  useEffect(() => {
    if (!autoFocus || !formRef.current) return;
    formRef.current.scrollIntoView({
      block: 'nearest',
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
    });
    formRef.current.querySelector<HTMLElement>('select, input')?.focus({ preventScroll: true });
  }, [autoFocus]);

  const needsTarget = action !== 'navigate' && action !== 'wait';

  const buildTarget = (): ElementTarget => {
    switch (strategy) {
      case 'role':
        return { strategy: 'role', role: role || 'button', name: primary };
      case 'label':
        return { strategy: 'label', name: primary };
      case 'heading':
        return { strategy: 'heading', name: primary };
      case 'testId':
        return { strategy: 'testId', value: primary };
      case 'text':
        return { strategy: 'text', text: primary };
      case 'css':
        return { strategy: 'css', selector: primary };
    }
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    try {
      const id = initial?.id ?? newStepId();
      const motion = (() => {
        const parsedZoom = zoom.trim() === '' ? undefined : Number(zoom);
        const parsedDuration = motionDuration.trim() === '' ? undefined : Number(motionDuration);
        // A keyframe is stored sorted by time; the protocol validates the rest.
        const ordered = [...keyframes].sort((a, b) => a.atMs - b.atMs);
        if (parsedZoom === undefined && parsedDuration === undefined && ordered.length === 0) {
          return undefined;
        }
        return {
          ...(parsedZoom === undefined ? {} : { zoom: parsedZoom }),
          ...(parsedDuration === undefined ? {} : { durationMs: parsedDuration }),
          ...(ordered.length === 0 ? {} : { keyframes: ordered }),
        };
      })();
      const withMeta = {
        ...(motion ? { motion } : {}),
        ...(scene.trim() ? { scene: scene.trim() } : {}),
      };
      let step: JourneyStep;
      if (action === 'navigate') {
        if (!primary.trim()) throw new Error('Enter a URL.');
        step = { id, action, url: primary.trim(), ...withMeta };
      } else if (action === 'wait') {
        step = { id, action, durationMs: Number(duration), ...withMeta };
      } else {
        if (!primary.trim()) throw new Error('Enter a target name.');
        const builtTarget = buildTarget();
        switch (action) {
          case 'type':
            step = { id, action, target: builtTarget, text: payload, ...withMeta };
            break;
          case 'select':
            step = { id, action, target: builtTarget, value: payload, ...withMeta };
            break;
          case 'assert':
            step = {
              id,
              action,
              target: builtTarget,
              ...(assertState === '' ? {} : { state: assertState as 'visible' | 'hidden' }),
              ...(assertText.trim() === '' ? {} : { text: assertText }),
              ...withMeta,
            };
            break;
          case 'scroll':
            step = {
              id,
              action,
              target: builtTarget,
              ...(offsetY.trim() === '' ? {} : { offsetY: Number(offsetY) }),
              ...withMeta,
            };
            break;
          default:
            step = { id, action, target: builtTarget, ...withMeta };
        }
      }
      // One validated contract for CLI and Studio alike: the form does not
      // duplicate the protocol's bounds.
      const parsed = stepSchema.safeParse(step);
      if (!parsed.success) {
        throw new Error(
          parsed.error.issues
            .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
            .join('; '),
        );
      }
      onSubmit(parsed.data);
      setPrimary('');
      setPayload('');
      setError(null);
    } catch (cause) {
      setError(errorMessage(cause));
    }
  };

  return (
    <form
      ref={formRef}
      aria-label={initial ? `Edit step ${initial.id}` : 'Add a step'}
      onSubmit={submit}
      className="grid gap-3 rounded-md border border-neutral-800 bg-neutral-900/40 p-3"
    >
      <div className="flex items-center justify-between">
        <p className="text-xs font-medium uppercase tracking-wide text-neutral-400">
          {initial ? `Editing step ${initial.id}` : 'Add a step'}
        </p>
        {onCancel && (
          <button
            type="button"
            className="inline-flex min-h-6 items-center text-xs text-neutral-400 hover:text-neutral-300"
            onClick={onCancel}
          >
            Cancel editing
          </button>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <select
          aria-label="Action"
          className={fieldClass}
          value={action}
          onChange={(event) => setAction(event.target.value as ActionName)}
        >
          {ACTION_NAMES.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>

        {action === 'navigate' && (
          <input
            aria-label="URL"
            className={`${fieldClass} min-w-0 flex-1 basis-48`}
            placeholder="http://localhost:3000"
            value={primary}
            onChange={(event) => setPrimary(event.target.value)}
          />
        )}

        {action === 'wait' && (
          <input
            aria-label="Duration in milliseconds"
            type="number"
            min={0}
            max={30_000}
            className={`${fieldClass} w-32`}
            value={duration}
            onChange={(event) => setDuration(event.target.value)}
          />
        )}

        {needsTarget && (
          <>
            <select
              aria-label="Target strategy"
              className={fieldClass}
              value={strategy}
              onChange={(event) => setStrategy(event.target.value as TargetStrategyName)}
            >
              {TARGET_STRATEGIES.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
            {strategy === 'role' && (
              <input
                aria-label="ARIA role"
                className={`${fieldClass} w-28`}
                placeholder="button"
                value={role}
                onChange={(event) => setRole(event.target.value)}
              />
            )}
            <input
              aria-label="Target name"
              className={`${fieldClass} min-w-0 flex-1 basis-40`}
              placeholder={strategy === 'css' ? '.selector' : 'Accessible name'}
              value={primary}
              onChange={(event) => setPrimary(event.target.value)}
            />
            {(action === 'type' || action === 'select') && (
              <input
                aria-label={action === 'type' ? 'Text to type' : 'Option value'}
                className={`${fieldClass} min-w-0 flex-1 basis-32`}
                placeholder={action === 'type' ? 'Text to type' : 'Option value'}
                value={payload}
                onChange={(event) => setPayload(event.target.value)}
              />
            )}
            {action === 'assert' && (
              <>
                <select
                  aria-label="Expected state"
                  className={fieldClass}
                  value={assertState}
                  onChange={(event) => setAssertState(event.target.value)}
                >
                  <option value="">any state</option>
                  <option value="visible">visible</option>
                  <option value="hidden">hidden</option>
                </select>
                <input
                  aria-label="Expected text"
                  className={`${fieldClass} min-w-0 flex-1 basis-32`}
                  placeholder="Expected text (optional)"
                  value={assertText}
                  onChange={(event) => setAssertText(event.target.value)}
                />
              </>
            )}
            {action === 'scroll' && (
              <input
                aria-label="Scroll offset"
                type="number"
                className={`${fieldClass} w-28`}
                placeholder="offsetY"
                value={offsetY}
                onChange={(event) => setOffsetY(event.target.value)}
              />
            )}
          </>
        )}

        <input
          aria-label="Scene"
          list="scene-options"
          className={`${fieldClass} w-36`}
          placeholder="Scene (optional)"
          value={scene}
          onChange={(event) => setScene(event.target.value)}
        />
        <datalist id="scene-options">
          {scenes.map((name) => (
            <option key={name} value={name} />
          ))}
        </datalist>
        <input
          aria-label="Camera zoom override"
          type="number"
          step="0.05"
          min={1}
          max={1.5}
          className={`${fieldClass} w-28`}
          placeholder="zoom"
          value={zoom}
          onChange={(event) => setZoom(event.target.value)}
        />
        <input
          aria-label="Hold override in milliseconds"
          type="number"
          min={0}
          max={5_000}
          className={`${fieldClass} w-28`}
          placeholder="hold ms"
          value={motionDuration}
          onChange={(event) => setMotionDuration(event.target.value)}
        />

        <KeyframeEditor keyframes={keyframes} onChange={setKeyframes} />

        <button
          type="submit"
          className="rounded-md border border-neutral-600 px-3 py-1.5 text-sm font-medium text-neutral-200 hover:border-neutral-400"
        >
          {initial ? 'Save step' : 'Add step'}
        </button>
      </div>
      {error && (
        <p role="alert" className="text-xs text-red-400">
          {error}
        </p>
      )}
    </form>
  );
}

/**
 * Bounded per-step keyframe editor (ADR 0004). Each row sets a time relative
 * to the step and any of zoom, cursor position or easing; the protocol schema
 * is the only validator, so the form cannot drift from the contract.
 */
export function KeyframeEditor({
  keyframes,
  onChange,
  maxMs = 30_000,
}: {
  keyframes: MotionKeyframe[];
  onChange: (next: MotionKeyframe[]) => void;
  /** The step span: a keyframe time is relative to it and cannot exceed it. */
  maxMs?: number;
}) {
  const [expanded, setExpanded] = useState(keyframes.length > 0);
  const update = (index: number, patch: Partial<MotionKeyframe>) => {
    onChange(
      keyframes.map((entry, position) => (position === index ? { ...entry, ...patch } : entry)),
    );
  };
  const show = (value: number | undefined) => (value === undefined ? '' : String(value));
  const parse = (raw: string): number | undefined => (raw.trim() === '' ? undefined : Number(raw));

  return (
    <details
      className="w-full rounded-md border border-neutral-800 px-3 py-2"
      open={expanded}
      onToggle={(event) => setExpanded(event.currentTarget.open)}
    >
      <summary className="cursor-pointer py-1 text-xs font-medium uppercase tracking-wide text-neutral-400">
        Motion keyframes ({keyframes.length})
      </summary>
      <div className="mt-2 grid gap-2">
        {keyframes.map((keyframe, index) => (
          <div key={index} className="flex flex-wrap items-center gap-2">
            <input
              aria-label={`Keyframe ${index + 1} time`}
              type="number"
              min={0}
              max={maxMs}
              className={`${fieldClass} w-24`}
              placeholder="at ms"
              value={keyframe.atMs}
              onChange={(event) =>
                update(index, {
                  atMs: Math.max(0, Math.min(maxMs, Number(event.target.value))),
                })
              }
            />
            <input
              aria-label={`Keyframe ${index + 1} zoom`}
              type="number"
              step="0.05"
              min={1}
              max={1.5}
              className={`${fieldClass} w-24`}
              placeholder="zoom"
              value={show(keyframe.zoom)}
              onChange={(event) => update(index, { zoom: parse(event.target.value) })}
            />
            <input
              aria-label={`Keyframe ${index + 1} cursor X`}
              type="number"
              min={0}
              className={`${fieldClass} w-24`}
              placeholder="cursorX"
              value={show(keyframe.cursorX)}
              onChange={(event) => update(index, { cursorX: parse(event.target.value) })}
            />
            <input
              aria-label={`Keyframe ${index + 1} cursor Y`}
              type="number"
              min={0}
              className={`${fieldClass} w-24`}
              placeholder="cursorY"
              value={show(keyframe.cursorY)}
              onChange={(event) => update(index, { cursorY: parse(event.target.value) })}
            />
            <select
              aria-label={`Keyframe ${index + 1} easing`}
              className={fieldClass}
              value={keyframe.easing ?? ''}
              onChange={(event) =>
                update(index, {
                  easing:
                    event.target.value === ''
                      ? undefined
                      : (event.target.value as MotionKeyframe['easing']),
                })
              }
            >
              <option value="">default easing</option>
              {EASING_NAMES.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
            <button
              type="button"
              aria-label={`Remove keyframe ${index + 1}`}
              className={smallButtonClass}
              onClick={() => onChange(keyframes.filter((_, position) => position !== index))}
            >
              ✕
            </button>
          </div>
        ))}
        <div className="flex items-center gap-2">
          <button
            type="button"
            className={smallButtonClass}
            onClick={() =>
              onChange([
                ...keyframes,
                {
                  atMs: Math.min(maxMs, (keyframes[keyframes.length - 1]?.atMs ?? 0) + 200),
                  zoom: 1.2,
                },
              ])
            }
          >
            + Keyframe
          </button>
          <span className="text-xs text-neutral-400">
            Times are relative to the step; a keyframe sets zoom, a cursor position, or both.
          </span>
        </div>
      </div>
    </details>
  );
}
