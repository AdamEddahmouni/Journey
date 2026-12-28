import {
  isUnreachableStudioApiError,
  studioApiErrorFromNetwork,
  studioApiErrorFromResponse,
  StudioApiError,
} from './api-errors.js';

let sessionToken: string | null = null;

type ConnectivityListener = (reachable: boolean, error?: unknown) => void;
const connectivityListeners = new Set<ConnectivityListener>();
let lastReachable: boolean | null = null;

/** React to API reachability without polling; driven by real requests. */
export function subscribeStudioApiConnectivity(listener: ConnectivityListener): () => void {
  connectivityListeners.add(listener);
  if (lastReachable !== null) listener(lastReachable);
  return () => connectivityListeners.delete(listener);
}

function reportConnectivity(reachable: boolean, error?: unknown) {
  if (reachable && lastReachable === true) return;
  lastReachable = reachable;
  for (const listener of connectivityListeners) listener(reachable, error);
}

function noteApiSuccess() {
  reportConnectivity(true);
}

function noteApiFailure(error: unknown) {
  if (isUnreachableStudioApiError(error)) reportConnectivity(false, error);
}

async function token(): Promise<string> {
  if (sessionToken) return sessionToken;
  let response: Response;
  try {
    response = await fetch('/api/session');
  } catch (cause) {
    const error = studioApiErrorFromNetwork('/api/session', cause);
    noteApiFailure(error);
    throw error;
  }
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    let message = text;
    try {
      const parsed = JSON.parse(text) as { error?: string; message?: string };
      message = parsed.error ?? parsed.message ?? message;
    } catch {
      // Keep the raw text.
    }
    const error = studioApiErrorFromResponse(
      '/api/session',
      response.status,
      message || 'Unable to initialize the Studio session.',
    );
    noteApiFailure(error);
    throw error;
  }
  noteApiSuccess();
  const payload = (await response.json()) as { token: string };
  sessionToken = payload.token;
  return sessionToken;
}

/** Typed fetch against the local Studio API, with session-token handling. */
export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body !== undefined) headers.set('content-type', 'application/json');
  try {
    if (init.method && init.method !== 'GET') headers.set('x-journey-token', await token());
  } catch (cause) {
    if (cause instanceof StudioApiError) throw cause;
    const error = studioApiErrorFromNetwork(path, cause);
    noteApiFailure(error);
    throw error;
  }

  let response: Response;
  try {
    response = await fetch(path, { ...init, headers });
  } catch (cause) {
    const error = studioApiErrorFromNetwork(path, cause);
    noteApiFailure(error);
    throw error;
  }
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    let message = text;
    try {
      const parsed = JSON.parse(text) as {
        error?: string;
        message?: string;
        issues?: Array<{ path?: string; message?: string }>;
      };
      message = parsed.error ?? parsed.message ?? message;
      if (Array.isArray(parsed.issues) && parsed.issues.length > 0) {
        message += ` ${parsed.issues
          .map((issue) => `${issue.path ? `${issue.path}: ` : ''}${issue.message ?? ''}`.trim())
          .join('; ')}`;
      }
    } catch {
      // Keep the raw text.
    }
    const error = studioApiErrorFromResponse(path, response.status, message);
    noteApiFailure(error);
    throw error;
  }
  noteApiSuccess();
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

export function postJson<T>(path: string, body: unknown): Promise<T> {
  return api<T>(path, { method: 'POST', body: JSON.stringify(body) });
}
