/**
 * Click activation for controls the user cannot point at.
 *
 * Applications commonly keep a native control - usually a checkbox or radio -
 * in the DOM but hide it with the visually-hidden ("sr-only") pattern: a 1 px,
 * clipped box that stays in the accessibility tree so assistive technology and
 * tests can still address it. Playwright resolves such a control and calls it
 * visible, but its click point cannot be reached, so the click waits until it
 * times out. The user activates the control through its visible label, so
 * Journey does the same - and it never forces a click on the hidden element
 * itself.
 *
 * Everything here runs inside the page: Playwright serializes these functions,
 * so each one is self-contained and cannot close over module state.
 */

/** Facts about a resolved click target, read inside the page. */
export interface ClickTargetInspection {
  /** Rendered but not perceivable: a 1 px box, clipped, or parked off screen. */
  visuallyHidden: boolean;
  /** The evidence for `visuallyHidden`, e.g. "1x1 px box, clipped". */
  hiddenReason: string;
  /** Hidden from every user: no layout box, visibility hidden or zero opacity. */
  notRendered: boolean;
  /** Removed from the accessibility tree on the target or an ancestor. */
  ariaHidden: boolean;
  /** Natively disabled (including a disabled fieldset) or aria-disabled. */
  disabled: boolean;
}

/** Read how a resolved click target is hidden, if it is. */
export function inspectClickTarget(el: Element): ClickTargetInspection {
  let opacity = 1;
  let cssHidden = false;
  for (let node: Element | null = el; node; node = node.parentElement) {
    const style = getComputedStyle(node);
    opacity *= Number(style.opacity || '1');
    if (
      style.display === 'none' ||
      style.visibility === 'hidden' ||
      style.visibility === 'collapse' ||
      style.getPropertyValue('content-visibility') === 'hidden'
    ) {
      cssHidden = true;
    }
  }
  const notRendered = cssHidden || opacity === 0 || el.getClientRects().length === 0;

  const rect = el.getBoundingClientRect();
  const style = getComputedStyle(el);
  const reasons: string[] = [];
  if (rect.width <= 1 || rect.height <= 1) {
    reasons.push(`${Math.round(rect.width)}x${Math.round(rect.height)} px box`);
  }
  // The classic sr-only rule: clip: rect(0, 0, 0, 0).
  if (/rect\(\s*0(?:px)?[\s,]+0(?:px)?[\s,]+0(?:px)?[\s,]+0(?:px)?\s*\)/.test(style.clip)) {
    reasons.push('clipped');
  }
  // Its modern equivalent: clip-path: inset(50%) or a zero circle.
  if (/(?:inset\(\s*(?:50|100)%|circle\(\s*0(?:px)?)/.test(style.clipPath)) {
    reasons.push('clipped');
  }
  // The other sr-only variant parks the control far outside the document.
  // A plain scrolled-out element is not hidden, so only a positioned element
  // that is a long way beyond the origin counts.
  const parked = style.position === 'absolute' || style.position === 'fixed';
  if (
    parked &&
    (rect.right <= -1_000 ||
      rect.bottom <= -1_000 ||
      rect.left >= window.innerWidth + 1_000 ||
      rect.top >= window.innerHeight + 1_000)
  ) {
    reasons.push('parked off screen');
  }

  return {
    visuallyHidden: !notRendered && reasons.length > 0,
    hiddenReason: reasons.join(', '),
    notRendered,
    ariaHidden: el.closest('[aria-hidden="true"]') !== null,
    disabled: el.matches(':disabled') || el.closest('[aria-disabled="true"]') !== null,
  };
}

/**
 * The visible label that activates `el`, if one exists. Returns the label
 * element itself so the Actor can click it with the usual actionability
 * checks - a real pointer click on something the user can see, never a
 * forced click on the hidden control.
 */
export function findVisibleLabel(el: Element): HTMLLabelElement | null {
  const labelable = el as Element & { labels?: NodeListOf<HTMLLabelElement> | null };
  const labels = labelable.labels;
  if (!labels) return null;
  for (const label of Array.from(labels)) {
    if (label === el) continue;
    let opacity = 1;
    for (let node: Element | null = label; node; node = node.parentElement) {
      opacity *= Number(getComputedStyle(node).opacity || '1');
    }
    const style = getComputedStyle(label);
    if (
      opacity === 0 ||
      style.display === 'none' ||
      style.visibility === 'hidden' ||
      style.getPropertyValue('content-visibility') === 'hidden'
    ) {
      continue;
    }
    const rect = label.getBoundingClientRect();
    if (rect.width <= 1 || rect.height <= 1) continue;
    // Fully parked above or left of the document is not a visible activator;
    // below or right of the fold is fine, the click scrolls there.
    if (rect.right <= 0 || rect.bottom <= 0) continue;
    return label;
  }
  return null;
}
