/** URL helpers shared by discovery, planning and containment. */

/**
 * Remove the fragment from an absolute URL. Fragments are never sent to the
 * server, so URL comparisons that decide whether a redirect makes progress
 * must ignore them.
 */
export function stripFragment(url: string): string {
  const parsed = new URL(url);
  parsed.hash = '';
  return parsed.href;
}
