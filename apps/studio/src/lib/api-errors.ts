/** Actionable copy when the Studio UI cannot reach its loopback API. */

export type StudioApiFailureKind = 'unreachable' | 'session' | 'client' | 'server' | 'unknown';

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

function classifyStatus(status: number): StudioApiFailureKind {
  if (status === 401 || status === 403) return 'session';
  if (status === 502 || status === 503 || status === 504) return 'unreachable';
  if (status >= 400 && status < 500) return 'client';
  if (status >= 500) return 'server';
  return 'unknown';
}

/** Turn a failed fetch or HTTP response into a structured Studio API error. */
export function studioApiErrorFromResponse(
  path: string,
  status: number,
  bodyMessage: string,
): StudioApiError {
  const kind = classifyStatus(status);
  let message = bodyMessage || `${status}`;
  if (kind === 'unreachable') {
    message =
      'The Studio API is not reachable. When using the Vite dev UI, start the API with `pnpm journey studio --no-open` (127.0.0.1:4317). When using `pnpm journey studio`, the API and UI are served together.';
  }
  return new StudioApiError(message, { kind, statusCode: status, path });
}

/** Network failures from `fetch` before any HTTP response exists. */
export function studioApiErrorFromNetwork(path: string, cause: unknown): StudioApiError {
  const detail = cause instanceof Error ? cause.message : String(cause);
  return new StudioApiError(
    `Could not reach the Studio API (${detail}). Start it with \`pnpm journey studio --no-open\` on port 4317, or open Studio via \`pnpm journey studio\` so the API and UI run together.`,
    { kind: 'unreachable', path },
  );
}

export function studioApiFailureKind(error: unknown): StudioApiFailureKind {
  if (error instanceof StudioApiError) return error.kind;
  if (error instanceof TypeError) return 'unreachable';
  return 'unknown';
}

export function studioApiRecoveryHint(kind: StudioApiFailureKind): string | null {
  switch (kind) {
    case 'unreachable':
      return 'Start the Studio API: `pnpm journey studio --no-open` (dev UI proxy) or `pnpm journey studio` (combined).';
    case 'session':
      return 'Reload the page to mint a new local session token.';
    default:
      return null;
  }
}
