/**
 * Step selection and group operations, kept pure so the editor's behavior is
 * testable without a DOM. A selection is a set of positions in the current
 * list; positions (not ids) because the protocol does not guarantee unique
 * step ids in imported projects.
 */
import type { JourneyStep } from '@journey/protocol';

export type Selection = ReadonlySet<number>;

/** Toggle one step. */
export function toggleSelection(selection: Selection, index: number): Set<number> {
  const next = new Set(selection);
  if (next.has(index)) next.delete(index);
  else next.add(index);
  return next;
}

/** Select every position between the anchor and the index, inclusive. */
export function selectRange(selection: Selection, anchor: number, index: number): Set<number> {
  const next = new Set(selection);
  const [from, to] = anchor <= index ? [anchor, index] : [index, anchor];
  for (let position = from; position <= to; position += 1) next.add(position);
  return next;
}

/** Selected positions, ascending. */
export function selectedIndices(selection: Selection): number[] {
  return [...selection].sort((a, b) => a - b);
}

/**
 * Move every selected step by `delta` while preserving their relative order.
 * One call is one edit (one undo entry). Returns null when nothing can move.
 */
export function moveSelected(
  steps: JourneyStep[],
  selection: Selection,
  delta: number,
): { steps: JourneyStep[]; selection: Set<number> } | null {
  const indices = selectedIndices(selection);
  if (indices.length === 0 || delta === 0) return null;
  const ordered = delta > 0 ? [...indices].reverse() : indices;
  if (ordered.some((index) => index + delta < 0 || index + delta >= steps.length)) return null;
  const next = [...steps];
  for (const index of ordered) {
    const [item] = next.splice(index, 1);
    if (item) next.splice(index + delta, 0, item);
  }
  return {
    steps: next,
    selection: new Set(indices.map((index) => index + delta)),
  };
}

/** Copy the selected steps (fresh ids) directly after the last one. */
export function duplicateSelected(
  steps: JourneyStep[],
  selection: Selection,
  newId: () => string,
): { steps: JourneyStep[]; selection: Set<number> } | null {
  const indices = selectedIndices(selection);
  if (indices.length === 0) return null;
  const copies = indices.map((index) => ({ ...steps[index]!, id: newId() }) as JourneyStep);
  const next = [...steps];
  const at = indices.at(-1)! + 1;
  next.splice(at, 0, ...copies);
  return { steps: next, selection: new Set(copies.map((_, offset) => at + offset)) };
}

/** Remove the selected steps. */
export function removeSelected(steps: JourneyStep[], selection: Selection): JourneyStep[] | null {
  if (selection.size === 0) return null;
  return steps.filter((_, index) => !selection.has(index));
}

/**
 * Drag and drop: move the dragged step (or the whole selection when the
 * dragged step is part of it) so it lands at `targetIndex`. The drop index is
 * interpreted in the list before removal, like a native insertion point.
 */
export function reorderByDrag(
  steps: JourneyStep[],
  selection: Selection,
  draggedIndex: number,
  targetIndex: number,
): { steps: JourneyStep[]; selection: Set<number> } | null {
  if (!steps[draggedIndex]) return null;
  const moving = selection.has(draggedIndex) ? selectedIndices(selection) : [draggedIndex];
  const movingSet = new Set(moving);
  // Dropping inside the selection is not a reorder.
  if (movingSet.has(targetIndex)) return null;
  const block = moving.map((index) => steps[index]!);
  const remaining = steps.filter((_, index) => !movingSet.has(index));
  // Where the block lands once the moved steps are gone.
  const before = steps.slice(0, targetIndex).filter((_, index) => !movingSet.has(index)).length;
  const next = [...remaining.slice(0, before), ...block, ...remaining.slice(before)];
  // A drop that changes nothing must not create an undo entry.
  if (next.every((step, index) => step === steps[index])) return null;
  return {
    steps: next,
    selection: new Set(block.map((_, offset) => before + offset)),
  };
}
