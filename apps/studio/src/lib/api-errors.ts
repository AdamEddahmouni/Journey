/** Actionable copy when the Studio UI cannot reach its loopback API. */

export type StudioApiFailureKind =
  'unreachable' | 'session' | 'client' | 'server' | 'aborted' | 'unknown';

/** Recorded with Vite 8.4.5 dev proxy and loopback Studio API stopped. */
export const VITE_DEV_PROXY_API_DOWN = {
  status: 502,
  body: '',
  contentType: 'text/plain',
} as const;

export class StudioApiError extends Error {
  readonly kind: StudioApiFailureKind;
  readonly statusCode: number | undefined;
  readonly path: string | undefined;

  constructor(
    message: string,
    options: { kind: StudioApiFailureKind; statusCode?: number; path?: string },
  ) {
    super(message);
    this.name = 'StudioApiError';
    this.kind = options.kind;
    this.statusCode = options.statusCode;
    this.path = options.path;
  }
}

const UUID_PATTERN =
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b/gi;

const URL_PLACEHOLDER = '\uE000';
const URL_PLACEHOLDER_END = '\uE001';

function protectUrls(text: string): { text: string; urls: string[] } {
  const urls: string[] = [];
  const protectedText = text.replace(/https?:\/\/[^\s<>"']+/g, (url) => {
    urls.push(url);
    return `${URL_PLACEHOLDER}${urls.length - 1}${URL_PLACEHOLDER_END}`;
  });
  return { text: protectedText, urls };
}

function restoreUrls(text: string, urls: string[]): string {
  return text.replace(
    new RegExp(`${URL_PLACEHOLDER}(\\d+)${URL_PLACEHOLDER_END}`, 'g'),
    (_, index) => urls[Number(index)] ?? '',
  );
}

/** True when the body looks like an HTML document rather than incidental angle brackets. */
export function looksLikeHtmlDocument(raw: string): boolean {
  const start = raw.trimStart().slice(0, 256).toLowerCase();
  return (
    start.startsWith('<!doctype html') ||
    start.startsWith('<html') ||
    (start.startsWith('<head') && start.includes('<body'))
  );
}

function redactSensitiveTokens(text: string): string {
  let out = text.replace(UUID_PATTERN, '[redacted]');
  out = out.replace(/x-journey-token['":\s]+[^\s'"]+/gi, 'session token [redacted]');
  return out;
}

function redactFilesystemPaths(text: string): string {
  const { text: protectedText, urls } = protectUrls(text);
  const redacted = protectedText
    .replace(/\/(?:Users|home|var|tmp|opt|etc|agent|root)(?:\/[\w.-]+)+/gi, '[path]')
    .replace(/\b[A-Za-z]:\\(?:[\w.-]+\\)+[\w.-]*/g, '[path]');
  return restoreUrls(redacted, urls);
}

function sanitizeCore(raw: string, maxLength: number | null): string {
  let text = raw.trim();
  if (!text) return '';
  if (looksLikeHtmlDocument(text)) {
    text = text
      .replace(/<[^>]*>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }
  text = redactSensitiveTokens(text);
  text = redactFilesystemPaths(text);
  if (maxLength !== null && text.length > maxLength) {
    text = `${text.slice(0, maxLength - 1)}…`;
  }
  return text;
}

/** Bound and redact untrusted non-JSON API bodies before showing them in the UI. */
export function sanitizeApiErrorMessage(raw: string, maxLength = 280): string {
  return sanitizeCore(raw, maxLength);
}

/** Redact Studio API JSON messages without truncating trusted field detail. */
export function sanitizeStudioApiJsonMessage(raw: string): string {
  return sanitizeCore(raw, null);
}

/** Validation issue lists from the API can be long; do not truncate them. */
export function formatStudioApiErrorMessage(
  primary: string,
  issueDetails?: string,
  options?: { studioApiJson?: boolean },
): string {
  const sanitizePrimary = options?.studioApiJson
    ? sanitizeStudioApiJsonMessage
    : sanitizeApiErrorMessage;
  const head = sanitizePrimary(primary.trim()) || 'Request failed.';
  if (!issueDetails?.trim()) return head;
  const issues = sanitizeStudioApiJsonMessage(issueDetails.trim());
  return issues ? `${head} ${issues}` : head;
}

export function isStudioApiJsonBody(parsed: unknown): boolean {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
  const record = parsed as Record<string, unknown>;
  return (
    'error' in record ||
    'token' in record ||
    'runs' in record ||
    'projects' in record ||
    'ai' in record ||
    'issues' in record
  );
}

/** Vite's dev proxy returns 502 with no JSON when the loopback API is down. */
export function isProxyOrGatewayUnreachable(
  status: number,
  rawBody: string,
  studioApiJson: boolean,
): boolean {
  if (studioApiJson) return false;
  if (status === 502 || status === 503 || status === 504) return true;
  const lower = rawBody.trim().toLowerCase();
  if (lower.includes('econnrefused') || lower.includes('proxy error')) return true;
  if (looksLikeHtmlDocument(rawBody)) return true;
  return false;
}

export function isFetchAbortError(cause: unknown): boolean {
  if (!cause || typeof cause !== 'object') return false;
  if (cause instanceof DOMException && cause.name === 'AbortError') return true;
  return cause instanceof Error && cause.name === 'AbortError';
}

function isNetworkTypeError(cause: unknown): cause is TypeError {
  if (!(cause instanceof TypeError)) return false;
  const lower = cause.message.toLowerCase();
  return (
    lower.includes('failed to fetch') ||
    lower.includes('networkerror') ||
    lower.includes('load failed')
  );
}

function isSessionFailure(status: number, message: string): boolean {
  if (status === 401) return true;
  if (status !== 403) return false;
  return /session token/i.test(message);
}

function classifyStatus(
  status: number,
  message: string,
  context: { studioApiJson: boolean; rawBody: string },
): StudioApiFailureKind {
  if (isSessionFailure(status, message)) return 'session';
  if (isProxyOrGatewayUnreachable(status, context.rawBody, context.studioApiJson)) {
    return 'unreachable';
  }
  if (status >= 500) return 'server';
  if (status >= 400) return 'client';
  return 'unknown';
}

/** Turn a failed fetch or HTTP response into a structured Studio API error. */
export function studioApiErrorFromResponse(
  path: string,
  status: number,
  bodyMessage: string,
  context?: { rawBody?: string; studioApiJson?: boolean; issueDetails?: string },
): StudioApiError {
  const rawBody = context?.rawBody ?? bodyMessage;
  const studioApiJson = context?.studioApiJson ?? false;
  const message =
    formatStudioApiErrorMessage(bodyMessage, context?.issueDetails, { studioApiJson }) ||
    `Request failed (${status}).`;
  const kind = classifyStatus(status, message, { studioApiJson, rawBody });
  return new StudioApiError(message, { kind, statusCode: status, path });
}

/** Network failures from `fetch` before any HTTP response exists. */
export function studioApiErrorFromNetwork(path: string, cause: unknown): StudioApiError {
  if (isFetchAbortError(cause)) throw cause;
  if (isNetworkTypeError(cause)) {
    return new StudioApiError('Cannot reach the Studio API.', { kind: 'unreachable', path });
  }
  if (cause instanceof Error) {
    const message = sanitizeApiErrorMessage(cause.message);
    return new StudioApiError(message || 'Request failed.', { kind: 'unknown', path });
  }
  return new StudioApiError('Request failed.', { kind: 'unknown', path });
}

export function studioApiFailureKind(error: unknown): StudioApiFailureKind {
  if (error instanceof StudioApiError) return error.kind;
  if (isFetchAbortError(error)) return 'aborted';
  return 'unknown';
}

export function studioApiRecoveryHint(kind: StudioApiFailureKind): string | null {
  switch (kind) {
    case 'unreachable':
      return 'Start the API with journey studio --no-open (or pnpm journey studio --no-open; default port 4317) when using the Vite dev UI, or run journey studio (or pnpm journey studio) to serve the UI and API together.';
    case 'session':
      return 'Reload the page to mint a new local session token.';
    default:
      return null;
  }
}

export function studioApiUserMessage(error: unknown): string {
  if (error instanceof StudioApiError) return error.message;
  if (error instanceof Error) {
    return sanitizeApiErrorMessage(error.message) || 'Request failed.';
  }
  return sanitizeApiErrorMessage(String(error)) || 'Request failed.';
}

export function isUnreachableStudioApiError(error: unknown): boolean {
  return studioApiFailureKind(error) === 'unreachable';
}
