/**
 * OpenAI-compatible AI provider configuration and endpoint checks.
 *
 * Kept free of network calls so disclosure and validation can run before any
 * credentials leave the machine.
 */

export interface AiProviderConfig {
  /** OpenAI-compatible base URL, e.g. https://api.openai.com/v1 */
  baseUrl: string;
  apiKey: string;
  model: string;
  /** Request timeout in milliseconds. Defaults to 30 s. */
  timeoutMs?: number;
  /** Maximum generated tokens. Defaults to 2000. */
  maxTokens?: number;
}

/** Positive integer from an environment value, or undefined. */
function positiveInt(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
}

/**
 * Read an OpenAI-compatible provider configuration from the environment.
 * Returns undefined unless all three values are present.
 */
export function aiProviderFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): AiProviderConfig | undefined {
  const baseUrl = env.JOURNEY_AI_BASE_URL;
  const apiKey = env.JOURNEY_AI_API_KEY;
  const model = env.JOURNEY_AI_MODEL;
  if (!baseUrl || !apiKey || !model) return undefined;
  const timeoutMs = positiveInt(env.JOURNEY_AI_TIMEOUT_MS);
  const maxTokens = positiveInt(env.JOURNEY_AI_MAX_TOKENS);
  return {
    baseUrl,
    apiKey,
    model,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    ...(maxTokens === undefined ? {} : { maxTokens }),
  };
}

/**
 * Where AI planning would send data, for disclosure. `origin` is null when the
 * configured URL is malformed; `local` says whether it is a loopback endpoint.
 */
export function describeAiEndpoint(baseUrl: string): { origin: string | null; local: boolean } {
  let origin: string | null = null;
  let local = false;
  try {
    const url = new URL(baseUrl);
    origin = url.origin;
    local = isLoopbackHostname(url.hostname);
  } catch {
    // Malformed URL: the planner falls back, but disclosure still happens.
  }
  return { origin, local };
}

/** True for hostnames that mean this machine (localhost, ::1, 127.0.0.0/8). */
function isLoopbackHostname(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  return host === 'localhost' || host === '::1' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);
}

/**
 * Whether an AI endpoint is acceptable for credentials. HTTPS is always fine;
 * plaintext HTTP is allowed only for loopback endpoints, or when the user
 * explicitly opts in with JOURNEY_AI_ALLOW_INSECURE_HTTP=1.
 * Returns a human-readable problem, or null when the endpoint is allowed.
 */
export function aiEndpointIssue(
  baseUrl: string,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    return `JOURNEY_AI_BASE_URL is not a valid URL: ${baseUrl}`;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    return `JOURNEY_AI_BASE_URL must use http or https, got ${url.protocol}`;
  }
  if (url.protocol === 'https:') return null;
  if (isLoopbackHostname(url.hostname)) return null;
  if (env.JOURNEY_AI_ALLOW_INSECURE_HTTP === '1') return null;
  return `Refusing to send AI credentials over plaintext HTTP to ${url.origin}. Use HTTPS, a loopback endpoint, or set JOURNEY_AI_ALLOW_INSECURE_HTTP=1 explicitly.`;
}
