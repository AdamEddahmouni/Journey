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
  // Linear scan instead of backtracking regular expressions on untrusted names.
  let replaced = '';
  let inDashRun = false;
  for (const char of value.toLowerCase()) {
    const code = char.charCodeAt(0);
    const alphanumeric = (code >= 97 && code <= 122) || (code >= 48 && code <= 57);
    if (alphanumeric) {
      replaced += char;
      inDashRun = false;
    } else if (!inDashRun) {
      replaced += '-';
      inDashRun = true;
    }
  }
  let start = 0;
  while (start < replaced.length && replaced[start] === '-') start++;
  let end = replaced.length;
  while (end > start && replaced[end - 1] === '-') end--;
  return replaced.slice(start, end).slice(0, 40) || fallback;
}
