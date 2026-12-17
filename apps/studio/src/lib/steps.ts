import { describeTarget, type JourneyStep } from '@journey/protocol';

export function describeStep(step: JourneyStep): string {
  const base = describeAction(step);
  const motion = [
    step.motion?.zoom === undefined ? null : `zoom ${step.motion.zoom}`,
    step.motion?.durationMs === undefined ? null : `hold ${step.motion.durationMs} ms`,
  ]
    .filter((part): part is string => part !== null)
    .join(', ');
  return motion ? `${base} · ${motion}` : base;
}

function describeAction(step: JourneyStep): string {
  switch (step.action) {
    case 'navigate':
      return `navigate ${step.url}`;
    case 'wait':
      return `wait ${step.durationMs} ms`;
    case 'type':
      return `type "${step.text}" into ${describeTarget(step.target)}`;
    case 'select':
      return `select "${step.value}" in ${describeTarget(step.target)}`;
    case 'assert':
      return `assert ${describeTarget(step.target)}${step.state ? ` is ${step.state}` : ''}`;
    default:
      return `${step.action} ${describeTarget(step.target)}`;
  }
}

/**
 * A coalescing key for a continuous edit, or null when the change is
 * structural (add, remove, reorder, replace).
 *
 * Continuous editing - typing a hold, dragging a keyframe - fires one change
 * per keystroke or pixel. Grouping those into one undo transaction keeps the
 * history useful: the key names the edited step and the fields that changed,
 * so editing another step or another field starts a new entry.
 */
export function stepsChangeKey(before: JourneyStep[], after: JourneyStep[]): string | null {
  if (before.length !== after.length) return null;
  let index = -1;
  for (let position = 0; position < before.length; position += 1) {
    // Structural comparison: an untouched step may be a fresh object with the
    // same content (a reloaded project), and that is not an edit.
    if (JSON.stringify(before[position]) === JSON.stringify(after[position])) continue;
    // More than one step changed at once: a bulk edit keeps its own entry.
    if (index !== -1) return null;
    index = position;
  }
  if (index === -1) return null;
  const previous = before[index]!;
  const next = after[index]!;
  if (previous.id !== next.id) return null;
  const changed = Object.keys(next).filter(
    (field) =>
      field !== 'id' &&
      JSON.stringify(previous[field as keyof JourneyStep]) !==
        JSON.stringify(next[field as keyof JourneyStep]),
  );
  return changed.length === 0 ? null : `${previous.id}:${changed.join(',')}`;
}

let stepCounter = 0;

/**
 * A step id that is unique even when steps are created in the same
 * millisecond (a duplicated step followed by another edit, for example).
 */
export function newStepId(): string {
  stepCounter += 1;
  return `step-${Date.now().toString(36)}-${stepCounter.toString(36)}`;
}
