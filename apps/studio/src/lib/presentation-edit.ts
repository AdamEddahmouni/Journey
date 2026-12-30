import type { JourneyProject } from '@journey/protocol';

/** Optional undo coalescing hint for a presentation change. */
export interface PresentationChangeOptions {
  /** `null` makes the change its own undo step; a string groups continuous edits. */
  coalesce?: string | null | undefined;
}

/**
 * Choose the undo coalescing key for a presentation patch. Structural actions
 * pass `coalesce: null` so each action is its own undo step. Continuous field
 * edits keep a stable key unless the caller names a narrower one.
 */
export function presentationCoalesceKey(
  patch: Partial<JourneyProject['presentation']>,
  options?: PresentationChangeOptions,
): string | null {
  if (options?.coalesce !== undefined) return options.coalesce;
  return `presentation:${Object.keys(patch).sort().join(',')}`;
}

/** Narrow coalescing key for one field of one presentation element. */
export function elementEditCoalesceKey(id: string, patch: Record<string, unknown>): string {
  return `presentation:element:${id}:${Object.keys(patch).sort().join(',')}`;
}
