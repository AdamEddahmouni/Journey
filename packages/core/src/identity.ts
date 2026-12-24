/**
 * Control identity and naming.
 *
 * A control is identified by its accessible role and name, and names are
 * compared after case, whitespace and punctuation are normalized. The same
 * rules serve discovery, planning, execution and replay recovery, so they live
 * here once instead of drifting between modules.
 */

/** Stable identity of a control: its role and accessible name. */
export function elementKey(control: { role: string; name: string }): string {
  // NUL cannot occur in a role or an accessible name, so the two parts of the
  // key are unambiguous even when a name contains a separator-like character.
  return `${control.role}\u0000${control.name}`;
}

/** Case, whitespace and punctuation do not identify a control. */
export function normalizeName(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * Whether two normalized accessible names identify the same control. Exact
 * equality, or one name extending the other with a small edit distance (a
 * plural, a suffix, a typo) - never two different words of similar length.
 */
export function equivalentName(a: string, b: string): boolean {
  if (a.length === 0 || b.length === 0) return false;
  if (a === b) return true;
  const shortest = Math.min(a.length, b.length);
  const longest = Math.max(a.length, b.length);
  if (shortest < 4) return false;
  const [shorter, longer] = a.length <= b.length ? [a, b] : [b, a];
  // "Save changes" extends "Save change"; "Edit" does not extend "Exit".
  if (!longer.startsWith(shorter)) return false;
  return editDistance(a, b) <= Math.max(1, Math.floor(longest * 0.2));
}

function editDistance(a: string, b: string): number {
  const rows = a.length + 1;
  const cols = b.length + 1;
  let previous = Array.from({ length: cols }, (_, index) => index);
  for (let row = 1; row < rows; row += 1) {
    const current = [row];
    for (let col = 1; col < cols; col += 1) {
      current[col] = Math.min(
        (previous[col] ?? 0) + 1,
        (current[col - 1] ?? 0) + 1,
        (previous[col - 1] ?? 0) + (a[row - 1] === b[col - 1] ? 0 : 1),
      );
    }
    previous = current;
  }
  return previous[cols - 1] ?? 0;
}

/** Collapse runs of whitespace and trim, the text form every name is stored in. */
export function normalizeWhitespace(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

/**
 * Raw landmark facts read from the DOM. Naming happens outside the browser so
 * every Explorer pass follows one fallback chain.
 */
export interface LandmarkIdentitySource {
  ariaLabel: string;
  heading: string;
  legend: string;
}

/** A landmark's name: its explicit label, then its heading, then its legend. */
export function landmarkName(source: LandmarkIdentitySource): string {
  return source.ariaLabel || source.heading || source.legend;
}

/** `<tag>: <name>` context for an element's nearest landmark, capped for storage. */
export function sectionLabel(tag: string, source: LandmarkIdentitySource): string {
  const name = landmarkName(source);
  return (name ? `${tag}: ${name}` : tag).slice(0, 100);
}
