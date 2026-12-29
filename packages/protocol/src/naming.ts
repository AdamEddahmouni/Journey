/**
 * Filesystem-safe naming shared by every Journey interface.
 *
 * Projects and run directories are named in the engine, the CLI and Studio.
 * Keeping the slug rule here means one definition instead of a copy per module;
 * target wording lives in `describe.ts`.
 */

/**
 * Filesystem-safe name for a project or run directory: lower-case words joined
 * by `-`, capped at 40 characters, with a fallback when nothing usable is left.
 */
export function slug(value: string, fallback: string): string {
  const lowered = value.toLowerCase();
  const joined = lowered.replace(/[^a-z0-9]+/g, '-');
  // Strip leading and trailing dashes with a linear scan instead of a
  // backtracking regex, so long runs of punctuation stay linear.
  let start = 0;
  let end = joined.length;
  while (start < end && joined.charCodeAt(start) === 45) start += 1;
  while (end > start && joined.charCodeAt(end - 1) === 45) end -= 1;
  return joined.slice(start, end).slice(0, 40) || fallback;
}
