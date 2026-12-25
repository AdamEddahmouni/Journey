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

/** Redacted summary of one request: never a query string, body or header. */
export interface RequestSummary {
  method: string;
  origin: string;
  path: string;
}

/** One state-changing request the opt-in no-side-effects guard blocked. */
export type BlockedMutation = RequestSummary;

/** One request the opt-in guard explicitly allowed through the allowlist. */
export type AllowlistedRequest = RequestSummary;

export interface SideEffectGuardReport {
  policy: 'no-side-effects';
  outcome: 'passed' | 'blocked';
  /** Requests blocked by the guard, each with method, origin and path only. */
  blockedRequests: BlockedMutation[];
  /** Requests let through by an explicit allowlist entry. */
  allowlistedRequests: AllowlistedRequest[];
}

/**
 * Thrown when the opt-in no-side-effects guard blocks a request. It extends
 * SafetyError so the CLI classifies the run as a safety refusal (exit code 3).
 */
export class SideEffectBlockedError extends SafetyError {
  override name = 'SideEffectBlockedError';
  readonly blockedRequests: readonly BlockedMutation[];

  constructor(blockedRequests: readonly BlockedMutation[]) {
    const list = blockedRequests
      .map((request) => `${request.method} ${request.origin}${request.path}`)
      .join(', ');
    super(
      `No-side-effects mode blocked ${list}. Re-run with --allow-request "METHOD origin/path" to permit a specific endpoint.`,
    );
    this.blockedRequests = blockedRequests.map((request) => ({ ...request }));
  }
}

export interface ParsedAllowRequest {
  method: string;
  origin: string;
  pathPattern: string;
  pathRegex: RegExp;
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Parse explicit `METHOD origin/path` allowlist entries for the no-side-effects
 * guard. Paths may use `*` as a wildcard. Query strings, fragments, credentials
 * and whitespace are refused so secrets cannot enter the allowlist or report.
 * Validation errors never echo the raw entry, because it may contain secrets.
 */
export function parseRequestAllowlist(entries: readonly string[] = []): ParsedAllowRequest[] {
  const parsed: ParsedAllowRequest[] = [];
  for (const raw of entries) {
    const parts = raw.trim().split(/\s+/);
    if (parts.length !== 2) {
      throw new Error(
        'Invalid --allow-request entry: expected "METHOD origin/path" (example: "POST http://localhost:3000/api/save").',
      );
    }
    const [rawMethod, pattern] = parts as [string, string];
    const method = rawMethod.toUpperCase();
    if (!/^[A-Z]{1,16}$/.test(method)) {
      throw new Error('Invalid --allow-request entry: the method must be an HTTP method name.');
    }
    if (/[\r\n\t]/.test(pattern) || pattern.includes('?') || pattern.includes('#')) {
      throw new Error(
        'Invalid --allow-request entry: the pattern must contain only origin and path (no query or fragment).',
      );
    }
    let url: URL;
    try {
      url = new URL(pattern);
    } catch {
      throw new Error(
        'Invalid --allow-request entry: the path pattern must be an absolute http(s) URL.',
      );
    }
    if (
      (url.protocol !== 'http:' && url.protocol !== 'https:') ||
      url.username !== '' ||
      url.password !== ''
    ) {
      throw new Error(
        'Invalid --allow-request entry: the path pattern must use http(s) without credentials.',
      );
    }
    const pathPattern = url.pathname;
    const source = pathPattern
      .split('*')
      .map((part) => escapeRegex(part))
      .join('.*');
    parsed.push({
      method,
      origin: url.origin,
      pathPattern,
      pathRegex: new RegExp(`^${source}$`),
    });
  }
  return parsed;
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
