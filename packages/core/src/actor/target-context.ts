/**
 * DOM region and heading context for target recovery.
 *
 * A re-rendered application can leave several controls with the same role and
 * accessible name. When that happens, recovery only accepts a match in the
 * same landmark region or heading context as the previous resolved target;
 * anything still ambiguous stops instead of guessing. The browser-side
 * reader is self-contained because Playwright serialises it into the page.
 */

/** Region and nearest-heading context read from the DOM. */
export interface TargetContext {
  /** Nearest named landmark, e.g. `form: Billing` or `dialog: Invite`. */
  region: string | null;
  /** Nearest preceding heading in the same landmark, capped for display. */
  context: string | null;
}

/** One candidate control with its DOM region and heading context. */
export interface ResolutionCandidate extends TargetContext {
  name: string;
}

/**
 * Pick one candidate by matching the previous target's region or heading
 * context. A region match (weight 2) beats a heading-only match (weight 1).
 * Returns null when nothing matches or the best score is tied: ambiguity is
 * never resolved by guessing.
 */
export function selectCandidateIndexByContext(
  candidates: readonly TargetContext[],
  previous: TargetContext | null,
): number | null {
  if (!previous || (previous.region === null && previous.context === null)) return null;
  let bestScore = 0;
  let bestIndex: number | null = null;
  let ties = 0;
  candidates.forEach((candidate, index) => {
    let score = 0;
    if (previous.region !== null && candidate.region === previous.region) score += 2;
    if (previous.context !== null && candidate.context === previous.context) score += 1;
    if (score === 0) return;
    if (score > bestScore) {
      bestScore = score;
      bestIndex = index;
      ties = 1;
    } else if (score === bestScore) {
      ties += 1;
    }
  });
  return bestIndex !== null && ties === 1 ? bestIndex : null;
}

/**
 * Read candidate names, landmark regions and heading contexts for elements
 * matched by a Playwright locator (`locator.evaluateAll`).
 */
export function describeCandidateElements(elements: Element[]): ResolutionCandidate[] {
  const clean = (value: string | null | undefined): string =>
    (value ?? '').replace(/\s+/g, ' ').trim();
  const labelledby = (el: Element): string => {
    const ids = clean(el.getAttribute('aria-labelledby'));
    if (!ids) return '';
    return ids
      .split(/\s+/)
      .map((id) => clean(document.getElementById(id)?.textContent))
      .join(' ');
  };
  const labelText = (el: Element): string => {
    const labels = (el as HTMLInputElement).labels;
    if (!labels) return '';
    return Array.from(labels)
      .map((label) => clean(label.textContent))
      .join(' ');
  };
  const accessibleName = (el: Element): string => {
    const explicit = clean(el.getAttribute('aria-label')) || labelledby(el) || labelText(el);
    if (explicit) return explicit.slice(0, 200);
    const tag = el.tagName.toLowerCase();
    const type = (el.getAttribute('type') ?? '').toLowerCase();
    const value =
      tag === 'input' && ['button', 'submit', 'reset'].includes(type)
        ? clean(el.getAttribute('value'))
        : '';
    const fallback =
      clean(el.textContent) ||
      value ||
      clean(el.getAttribute('alt')) ||
      clean(el.getAttribute('title'));
    return fallback.slice(0, 200);
  };
  const landmarkSelector =
    'dialog,[role="dialog"],[role="alertdialog"],form,[role="form"],main,[role="main"],' +
    'nav,[role="navigation"],header,[role="banner"],footer,[role="contentinfo"],' +
    'aside,[role="complementary"],section,[role="region"],[role="search"],fieldset';
  const landmarkOf = (el: Element): Element | null =>
    el.parentElement?.closest(landmarkSelector) ?? null;
  const regionOf = (el: Element): string | null => {
    const landmark = landmarkOf(el);
    if (!landmark) return null;
    const kind = landmark.getAttribute('role') || landmark.tagName.toLowerCase();
    const label =
      clean(landmark.getAttribute('aria-label')) ||
      labelledby(landmark) ||
      clean(landmark.querySelector('legend')?.textContent) ||
      clean(landmark.querySelector('h1,h2,h3,h4,h5,h6,[role="heading"]')?.textContent);
    return (label ? `${kind}: ${label}` : kind).slice(0, 120);
  };
  const contextOf = (el: Element): string | null => {
    const landmark = landmarkOf(el);
    let found: Element | null = null;
    for (const heading of Array.from(
      document.querySelectorAll('h1,h2,h3,h4,h5,h6,[role="heading"]'),
    )) {
      const relation = heading.compareDocumentPosition(el);
      const precedes =
        heading !== el &&
        !heading.contains(el) &&
        (relation & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
      if (!precedes) continue;
      if (heading.closest(landmarkSelector) === landmark) found = heading;
    }
    return found ? clean(found.textContent).slice(0, 120) || null : null;
  };
  return elements.map((el) => ({
    name: accessibleName(el),
    region: regionOf(el),
    context: contextOf(el),
  }));
}
