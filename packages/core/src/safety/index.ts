/**
 * Safety - action validation and execution safety.
 *
 * Journey operates real applications, so an accidental click can have real
 * consequences. This module is the single place that decides whether an
 * interaction is allowed to run.
 */

/** Labels that look consequential enough to require explicit approval. */
export const BLOCKED_ACTION_PATTERNS: readonly RegExp[] = [
  // Money and commitment: an upgrade or a subscription is a purchase even
  // when the label never says "buy" - but "Upgrade guide" or a newsletter
  // "Subscribe" is not, so the pattern is a purchase phrase, not one word.
  /\b(checkout|pay|purchase|buy|place order|confirm order|upgrade (?:plan|account|subscription|to)|subscribe now)\b/i,
  /\b(delete|remove|destroy|erase|reset|wipe)\b/i,
  /\b(transfer|withdraw|deposit)\b/i,
  /\b(submit|send|publish)\b/i,
];

export class SafetyError extends Error {
  override name = 'SafetyError';
}

/** True when an element label should be blocked by default. */
export function isPotentiallyDestructive(label: string): boolean {
  return BLOCKED_ACTION_PATTERNS.some((pattern) => pattern.test(label));
}

/**
 * Path or query segments that suggest a consequential GET endpoint. Labels
 * cannot identify every destructive route (a link can say "Continue" and
 * still delete something), so discovery additionally treats these URLs as
 * off-limits. This is deliberately conservative: skipping a harmless page is
 * better than triggering a real deletion during a read-only crawl.
 *
 * Known limitation: a destructive endpoint with an innocuous path and label
 * is indistinguishable without application-specific knowledge, which the MVP
 * does not have. Discovery remains bounded to approved origins and never
 * submits forms.
 */
const CONSEQUENTIAL_URL_PATTERN =
  /(?:^|[/?&_.-])(?:delete|destroy|remove|revoke|reset|logout|log-out|signout|sign-out|unsubscribe|checkout|purchase|buy|cancel|refund|archive|purge|wipe|pay|transfer|withdraw|deposit)(?:[/?&=_.-]|$)/i;

/** True when a URL looks like it performs a consequential operation. */
export function isPotentiallyDestructiveUrl(href: string): boolean {
  try {
    const url = new URL(href);
    return (
      CONSEQUENTIAL_URL_PATTERN.test(url.pathname) || CONSEQUENTIAL_URL_PATTERN.test(url.search)
    );
  } catch {
    return false;
  }
}

/**
 * Labels of fields whose values must never be typed automatically: secrets,
 * payment data and identity numbers. One implementation is shared by
 * discovery, planning and validation so they cannot drift.
 */
export function isSensitiveField(name: string): boolean {
  return /\b(password|passcode|card number|credit card|cvv|cvc|ssn|social security|one[- ]time code|otp|secret|api key|token)\b/i.test(
    name,
  );
}

/** Origins approved for this run. Navigation outside them is refused. */
export type ApprovedOrigins = ReadonlySet<string>;

export interface SafetyPolicy {
  approvedOrigins: ApprovedOrigins;
  /** Explicit opt-in for interactions the policy would otherwise block. */
  allowConsequentialActions: boolean;
}

export function createSafetyPolicy(
  targetUrl: string,
  options: { allowConsequentialActions?: boolean | undefined } = {},
): SafetyPolicy {
  const { origin } = new URL(targetUrl);
  return {
    approvedOrigins: new Set([origin]),
    allowConsequentialActions: options.allowConsequentialActions ?? false,
  };
}

export function isApprovedUrl(url: string, approved: ApprovedOrigins): boolean {
  try {
    return approved.has(new URL(url).origin);
  } catch {
    return false;
  }
}

export function assertApprovedNavigation(url: string, policy: SafetyPolicy): void {
  if (!isApprovedUrl(url, policy.approvedOrigins)) {
    throw new SafetyError(
      `Navigation to "${url}" is outside the approved origins (${[...policy.approvedOrigins].join(', ')}).`,
    );
  }
}

export function assertActionAllowed(label: string, policy: SafetyPolicy): void {
  if (!policy.allowConsequentialActions && isPotentiallyDestructive(label)) {
    throw new SafetyError(
      `Refusing consequential action on "${label}". Re-run with --allow-consequential-actions to permit it.`,
    );
  }
}
