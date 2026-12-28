/** Actionable copy when the Studio UI cannot reach its loopback API. */

export type StudioApiFailureKind =
  'unreachable' | 'session' | 'client' | 'server' | 'aborted' | 'unknown';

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

/** Bound and redact untrusted API bodies before showing them in the UI. */
export function sanitizeApiErrorMessage(raw: string, maxLength = 280): string {
  let text = raw.trim();
  if (!text) return '';
  if (text.includes('<') && text.includes('>')) {
    text = text
      .replace(/<[^>]*>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }
  text = text.replace(/\b[a-f0-9]{32,}\b/gi, '[redacted]');
  text = text.replace(/x-journey-token['":\s]+[^\s'"]+/gi, 'session token [redacted]');
  text = text.replace(/(?:\/[\w.-]+){2,}/g, '[path]');
  text = text.replace(/[A-Z]:\\[\w\\.-]+/gi, '[path]');
  if (text.length > maxLength) text = `${text.slice(0, maxLength - 1)}…`;
  return text;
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

function classifyStatus(status: number, message: string): StudioApiFailureKind {
  if (isSessionFailure(status, message)) return 'session';
  if (status >= 500) return 'server';
  if (status >= 400) return 'client';
  return 'unknown';
}

/** Turn a failed fetch or HTTP response into a structured Studio API error. */
export function studioApiErrorFromResponse(
  path: string,
  status: number,
  bodyMessage: string,
): StudioApiError {
  const message = sanitizeApiErrorMessage(bodyMessage) || `Request failed (${status}).`;
  const kind = classifyStatus(status, message);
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
      return 'Start the API with pnpm journey studio --no-open (default port 4317) when using the Vite dev UI, or run pnpm journey studio to serve the UI and API together.';
    case 'session':
      return 'Reload the page to mint a new local session token.';
    default:
      return null;
  }
}

export function studioApiUserMessage(error: unknown): string {
  if (error instanceof StudioApiError) return error.message;
  if (error instanceof Error) return sanitizeApiErrorMessage(error.message) || error.message;
  return sanitizeApiErrorMessage(String(error));
}

export function isUnreachableStudioApiError(error: unknown): boolean {
  return studioApiFailureKind(error) === 'unreachable';
}
