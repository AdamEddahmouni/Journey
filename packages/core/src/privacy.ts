/**
 * AI payload redaction.
 *
 * The application map is page content: a URL can carry credentials or
 * personal data in its query string, and select options can name accounts or
 * people. Redaction is deliberately best-effort. It removes URL userinfo and
 * fragments, replaces query parameters whose name or value looks sensitive,
 * redacts token-like path segments, and redacts option/state values that look
 * sensitive. It leaves ordinary navigation parameters (tabs, pages, filters)
 * readable enough for the planner.
 *
 * It cannot identify every sensitive string. Free text (page titles, headings,
 * landmark names, section context) loses only high-confidence substrings, and
 * ordinary control names are sent as they appear; the privacy documentation
 * states that limit instead of claiming more.
 */

import { isSensitiveField } from './safety/index.js';

/**
 * Query parameter names that commonly carry credentials, identity or user
 * content. Matching is on whole words separated by `-`, `_` or `.`.
 */
const SENSITIVE_PARAMETER_NAME =
  /(^|[-_.])(access[-_]?token|refresh[-_]?token|id[-_]?token|token|secret|password|passwd|pwd|api[-_]?key|apikey|key|auth|authorization|session|sessionid|sid|code|otp|signature|sig|credential|credentials|email|e[-_]?mail|user|username|login|phone|ssn|card|cvv|iban|account|q|query|search)([-_.]|$)/i;

const JWT_PATTERN = /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/;
const CARD_LIKE_PATTERN = /\b(?:\d[ -]?){13,19}\b/;
const HEX_TOKEN_PATTERN = /\b[a-fA-F0-9]{32,}\b/;

/**
 * A long base64/URL-safe run that mixes letters and digits, like a session or
 * API token. Requiring both keeps ordinary hyphenated slugs intact.
 */
function isTokenLike(value: string): boolean {
  if (!/^[A-Za-z0-9_-]{32,}$/.test(value)) return false;
  return /[0-9]/.test(value) && /[A-Za-z]/.test(value);
}

/**
 * Find the first email-like range in one whitespace-free token: a non-empty
 * local part without `@`, `@`, a domain with a dot and at least one character
 * on each side of the dot. Linear scan; no backtracking regular expression.
 */
function findEmailLikeRange(token: string, from: number): { start: number; end: number } | null {
  let at = token.indexOf('@', from);
  while (at !== -1) {
    // A match may start anywhere after the previous `@` in this local run.
    let localStart = at - 1;
    while (localStart >= 0 && token[localStart] !== '@') localStart--;
    const start = Math.max(localStart + 1, from);
    if (start < at) {
      const nextAt = token.indexOf('@', at + 1);
      const domainEnd = nextAt === -1 ? token.length : nextAt;
      // At least one domain character must precede the dot, so start at at + 2.
      const dot = token.indexOf('.', at + 2);
      if (dot !== -1 && dot < domainEnd - 1) {
        return { start, end: domainEnd };
      }
    }
    at = token.indexOf('@', at + 1);
  }
  return null;
}

/** Email-like detection that stays linear on hostile pages with many `@`. */
function containsEmailLike(value: string): boolean {
  for (const token of value.split(/\s+/)) {
    if (findEmailLikeRange(token, 0) !== null) return true;
  }
  return false;
}

function redactEmailLikeInToken(token: string): string {
  let output = '';
  let cursor = 0;
  let match = findEmailLikeRange(token, 0);
  while (match !== null) {
    output += `${token.slice(cursor, match.start)}[redacted]`;
    cursor = match.end;
    match = findEmailLikeRange(token, cursor);
  }
  return `${output}${token.slice(cursor)}`;
}

function redactEmailsInText(value: string): string {
  // Whitespace is kept verbatim; only non-whitespace tokens are scanned.
  return value
    .split(/(\s+)/)
    .map((part) =>
      part.length > 0 && part.trim().length === 0 ? part : redactEmailLikeInToken(part),
    )
    .join('');
}

/** True when a single value looks like an identifier, credential or contact. */
export function looksSensitiveValue(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed.length === 0) return false;
  return (
    containsEmailLike(trimmed) ||
    JWT_PATTERN.test(trimmed) ||
    CARD_LIKE_PATTERN.test(trimmed) ||
    HEX_TOKEN_PATTERN.test(trimmed) ||
    isTokenLike(trimmed)
  );
}

/** Nested URLs (a redirect target, a callback) are redacted recursively, bounded. */
const MAX_URL_REDACTION_DEPTH = 3;

/**
 * A URL safe to put in an AI prompt: origin and path kept, userinfo and
 * fragment dropped, sensitive query values (or values that look like tokens,
 * emails or card numbers) replaced with `[redacted]`, and nested URLs
 * redacted recursively.
 */
export function redactUrlForAi(input: string, depth = 0): string {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return '[invalid URL]';
  }
  // `url.origin` excludes any userinfo, and the fragment is never appended.
  const pathname = url.pathname
    .split('/')
    .map((segment) => (looksSensitiveValue(segment) ? '[redacted]' : segment))
    .join('/');
  const query: string[] = [];
  // Duplicate parameters are all kept (or all redacted) in their order.
  for (const [name, value] of url.searchParams) {
    let safe: string;
    if (SENSITIVE_PARAMETER_NAME.test(name) || looksSensitiveValue(value)) {
      safe = '[redacted]';
    } else if (/^https?:\/\//i.test(value) && depth < MAX_URL_REDACTION_DEPTH) {
      safe = encodeURIComponent(redactUrlForAi(value, depth + 1));
    } else {
      safe = encodeURIComponent(value.slice(0, 200));
    }
    query.push(`${encodeURIComponent(name)}=${safe}`);
  }
  return `${url.origin}${pathname}${query.length > 0 ? `?${query.join('&')}` : ''}`;
}

/** Redact a control option or state value that looks sensitive. */
export function redactSensitiveValue(value: string): string {
  return isSensitiveField(value) || looksSensitiveValue(value) ? '[redacted]' : value;
}

/**
 * Redact only high-confidence substrings (emails, JWTs, card-like numbers and
 * hex tokens) from free text such as a page title or heading. Ordinary words
 * stay readable, and text that matches no pattern is unchanged.
 */
export function redactTextForAi(value: string): string {
  return redactEmailsInText(value)
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, '[redacted]')
    .replace(/\b(?:\d[ -]?){13,19}\b/g, '[redacted]')
    .replace(/\b[a-fA-F0-9]{32,}\b/g, '[redacted]');
}

/**
 * Redact URLs embedded in the free-text objective before it is sent. Ordinary
 * words and harmless query parameters are preserved; trailing punctuation is
 * kept outside the redacted URL.
 */
export function redactObjectiveForAi(objective: string): string {
  return objective
    .split(/(\s+)/)
    .map((part) => {
      const match = /^(https?:\/\/[^\s]+?)([.,;:!?)\]]*)$/i.exec(part);
      return match ? `${redactUrlForAi(match[1] ?? '')}${match[2] ?? ''}` : part;
    })
    .join('');
}

export interface AiUrlRedaction {
  /** The prompt-safe form of a URL. */
  redact: (url: string) => string;
  /**
   * The original URL for a redacted one the model echoes back, so a plan can
   * still navigate. Ambiguous redactions (two originals, one redacted form)
   * are not restored, because guessing would be worse than failing.
   */
  restore: (url: string) => string;
}

/**
 * One redaction context per AI prompt: tracks which redacted URLs map back to
 * exactly one original.
 */
export function createAiUrlRedaction(): AiUrlRedaction {
  const originals = new Map<string, string | null>();
  const seenOriginals = new Set<string>();
  return {
    redact(url) {
      seenOriginals.add(url);
      const redacted = redactUrlForAi(url);
      if (redacted !== url) {
        const existing = originals.get(redacted);
        originals.set(redacted, existing === undefined || existing === url ? url : null);
      }
      return redacted;
    },
    restore(url) {
      // A string that is itself a real page URL is never substituted by
      // another page's restored form.
      if (seenOriginals.has(url)) return url;
      return originals.get(url) ?? url;
    },
  };
}
