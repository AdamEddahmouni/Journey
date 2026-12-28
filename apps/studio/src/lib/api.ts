import {
  isStudioApiJsonBody,
  isUnreachableStudioApiError,
  studioApiErrorFromNetwork,
  studioApiErrorFromResponse,
  StudioApiError,
} from './api-errors.js';

let sessionToken: string | null = null;

type ConnectivityListener = (reachable: boolean, error?: unknown) => void;
const connectivityListeners = new Set<ConnectivityListener>();
let lastReachable: boolean | null = null;
let connectivityEpoch = 0;

/** React to API reachability without polling; driven by real requests. */
export function subscribeStudioApiConnectivity(listener: ConnectivityListener): () => void {
  connectivityListeners.add(listener);
  if (lastReachable !== null) listener(lastReachable);
  return () => connectivityListeners.delete(listener);
}

export function resetStudioSession(): void {
  sessionToken = null;
}

/** Test-only reset of connectivity subscription state. */
export function resetStudioApiConnectivityForTests(): void {
  sessionToken = null;
  lastReachable = null;
  connectivityEpoch = 0;
  connectivityListeners.clear();
}

function reportConnectivity(reachable: boolean, error?: unknown) {
  if (reachable && lastReachable === true) return;
  lastReachable = reachable;
  for (const listener of connectivityListeners) listener(reachable, error);
}

function markApiUnreachable(error: unknown) {
  if (lastReachable !== false) connectivityEpoch += 1;
  resetStudioSession();
  reportConnectivity(false, error);
}

function noteNetworkFailure(error: unknown, epoch: number) {
  if (epoch !== connectivityEpoch) return;
  if (isUnreachableStudioApiError(error)) markApiUnreachable(error);
}

function noteStudioApiReachable(epoch: number) {
  if (epoch !== connectivityEpoch) return;
  reportConnectivity(true);
}

function handleFailedHttp(error: StudioApiError, epoch: number, studioApiJson: boolean): void {
  if (epoch !== connectivityEpoch) return;
  if (studioApiJson) {
    noteStudioApiReachable(epoch);
    if (error.kind === 'session') resetStudioSession();
    return;
  }
  if (isUnreachableStudioApiError(error)) markApiUnreachable(error);
}

type ParsedErrorBody = {
  message: string;
  issueDetails: string | undefined;
  raw: string;
  studioApiJson: boolean;
  parsed: unknown;
};

function apiStringField(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function formatIssues(issues: Array<{ path?: string; message?: string }>): string {
  return issues
    .map((issue) => `${issue.path ? `${issue.path}: ` : ''}${issue.message ?? ''}`.trim())
    .join('; ');
}

async function readFailedResponse(response: Response): Promise<ParsedErrorBody> {
  const raw = await response.text().catch(() => '');
  let parsed: unknown = null;
  let message = raw;
  let issueDetails: string | undefined;
  try {
    parsed = JSON.parse(raw) as {
      error?: unknown;
      message?: unknown;
      issues?: Array<{ path?: string; message?: string }>;
    };
    if (parsed && typeof parsed === 'object') {
      const body = parsed as {
        error?: unknown;
        message?: unknown;
        issues?: Array<{ path?: string; message?: string }>;
      };
      message = apiStringField(body.error) ?? apiStringField(body.message) ?? '';
      if (Array.isArray(body.issues) && body.issues.length > 0) {
        issueDetails = formatIssues(body.issues);
      }
    }
  } catch {
    message = raw;
  }
  const studioApiJson = isStudioApiJsonBody(parsed);
  return {
    message,
    issueDetails,
    raw,
    studioApiJson,
    parsed,
  };
}

function errorFromFailedResponse(
  path: string,
  response: Response,
  body: ParsedErrorBody,
): StudioApiError {
  return studioApiErrorFromResponse(
    path,
    response.status,
    body.message || `${response.status} ${response.statusText}`,
    {
      rawBody: body.raw,
      studioApiJson: body.studioApiJson,
      ...(body.issueDetails !== undefined ? { issueDetails: body.issueDetails } : {}),
    },
  );
}

async function token(epoch: number): Promise<string> {
  if (sessionToken) return sessionToken;
  let response: Response;
  try {
    response = await fetch('/api/session');
  } catch (cause) {
    const error = studioApiErrorFromNetwork('/api/session', cause);
    noteNetworkFailure(error, epoch);
    throw error;
  }
  if (!response.ok) {
    const body = await readFailedResponse(response);
    const error = errorFromFailedResponse('/api/session', response, body);
    handleFailedHttp(error, epoch, body.studioApiJson);
    throw error;
  }
  noteStudioApiReachable(epoch);
  const payload = (await response.json()) as { token: string };
  sessionToken = payload.token;
  return sessionToken;
}

/** Typed fetch against the local Studio API, with session-token handling. */
export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const epoch = connectivityEpoch;
  const headers = new Headers(init.headers);
  if (init.body !== undefined) headers.set('content-type', 'application/json');
  try {
    if (init.method && init.method !== 'GET') headers.set('x-journey-token', await token(epoch));
  } catch (cause) {
    if (cause instanceof StudioApiError) throw cause;
    const error = studioApiErrorFromNetwork(path, cause);
    noteNetworkFailure(error, epoch);
    throw error;
  }

  let response: Response;
  try {
    response = await fetch(path, { ...init, headers });
  } catch (cause) {
    const error = studioApiErrorFromNetwork(path, cause);
    noteNetworkFailure(error, epoch);
    throw error;
  }

  if (!response.ok) {
    const body = await readFailedResponse(response);
    const error = errorFromFailedResponse(path, response, body);
    handleFailedHttp(error, epoch, body.studioApiJson);
    throw error;
  }

  noteStudioApiReachable(epoch);
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

export function postJson<T>(path: string, body: unknown): Promise<T> {
  return api<T>(path, { method: 'POST', body: JSON.stringify(body) });
}
