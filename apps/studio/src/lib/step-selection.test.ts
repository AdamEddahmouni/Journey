import { stepSchema, type JourneyStep } from '@journey/protocol';
import { describe, expect, it } from 'vitest';
import {
  duplicateSelected,
  moveSelected,
  removeSelected,
  reorderByDrag,
  selectRange,
  toggleSelection,
} from './step-selection.js';

const step = (id: string): JourneyStep => stepSchema.parse({ id, action: 'wait', durationMs: 100 });
const steps = ['a', 'b', 'c', 'd', 'e'].map(step);
const ids = (list: JourneyStep[]): string[] => list.map((entry) => entry.id);

describe('step selection', () => {
  it('toggles and extends a range from an anchor', () => {
    expect([...toggleSelection(new Set(), 2)]).toEqual([2]);
    expect([...toggleSelection(new Set([2]), 2)]).toEqual([]);
    expect([...selectRange(new Set(), 1, 3)]).toEqual([1, 2, 3]);
    expect([...selectRange(new Set([0]), 3, 1)]).toEqual([0, 1, 2, 3]);
  });

  it('moves a multi-selection as one block', () => {
    const moved = moveSelected(steps, new Set([1, 3]), 1);
    expect(ids(moved!.steps)).toEqual(['a', 'c', 'b', 'e', 'd']);
    expect([...moved!.selection]).toEqual([2, 4]);
    // At the boundary nothing moves, so no empty undo entry is created.
    expect(moveSelected(steps, new Set([0]), -1)).toBeNull();
    expect(moveSelected(steps, new Set([4]), 1)).toBeNull();
  });

  it('duplicates a selection after its last member and selects the copies', () => {
    let counter = 0;
    const copied = duplicateSelected(steps, new Set([1, 2]), () => `copy-${counter++}`);
    expect(ids(copied!.steps)).toEqual(['a', 'b', 'c', 'copy-0', 'copy-1', 'd', 'e']);
    expect([...copied!.selection]).toEqual([3, 4]);
  });

  it('removes the selection', () => {
    expect(ids(removeSelected(steps, new Set([0, 2]))!)).toEqual(['b', 'd', 'e']);
    expect(removeSelected(steps, new Set())).toBeNull();
  });

  it('reorders by drag, including a whole selection', () => {
    expect(ids(reorderByDrag(steps, new Set(), 0, 3)!.steps)).toEqual(['b', 'c', 'a', 'd', 'e']);
    const block = reorderByDrag(steps, new Set([1, 3]), 3, 0);
    expect(ids(block!.steps)).toEqual(['b', 'd', 'a', 'c', 'e']);
    expect([...block!.selection]).toEqual([0, 1]);
    // A drop that changes nothing is not an edit.
    expect(reorderByDrag(steps, new Set(), 1, 2)).toBeNull();
  });
});
