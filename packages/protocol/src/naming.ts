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
  return (
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || fallback
  );
}
