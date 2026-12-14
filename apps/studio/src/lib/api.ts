let sessionToken: string | null = null;

async function token(): Promise<string> {
  if (sessionToken) return sessionToken;
  const response = await fetch('/api/session');
  if (!response.ok) throw new Error('Unable to initialize the Studio session.');
  const payload = (await response.json()) as { token: string };
  sessionToken = payload.token;
  return sessionToken;
}

/** Typed fetch against the local Studio API, with session-token handling. */
export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body !== undefined) headers.set('content-type', 'application/json');
  if (init.method && init.method !== 'GET') headers.set('x-journey-token', await token());

  const response = await fetch(path, { ...init, headers });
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
      // The server explains exactly which field is wrong; keep that detail.
      if (Array.isArray(parsed.issues) && parsed.issues.length > 0) {
        message += ` ${parsed.issues
          .map((issue) => `${issue.path ? `${issue.path}: ` : ''}${issue.message ?? ''}`.trim())
          .join('; ')}`;
      }
    } catch {
      // Keep the raw text.
    }
    throw new Error(message || `${response.status} ${response.statusText}`);
  }
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

export function postJson<T>(path: string, body: unknown): Promise<T> {
  return api<T>(path, { method: 'POST', body: JSON.stringify(body) });
}
