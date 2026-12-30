/**
 * AI provider configuration and one-shot completion transport.
 *
 * Selection is explicit: JOURNEY_AI_PROVIDER chooses a cloud adapter and its
 * standard API-key variable is used as a fallback after JOURNEY_AI_API_KEY.
 * Ambient provider keys alone never enable a remote provider. Without
 * JOURNEY_AI_PROVIDER, the historical three JOURNEY_AI_* variables keep the
 * generic OpenAI-compatible behavior.
 */

import { findAiProviderSpec, supportedAiProviderIds } from './ai-provider-registry.js';
import type {
  AiPromptMessage,
  AiProviderConfig,
  AiProviderSpec,
  AiRequestOptions,
  AiResponse,
} from './ai-provider-core.js';

export type {
  AiContentPart,
  AiHttpRequest,
  AiPromptMessage,
  AiProviderConfig,
  AiProviderSpec,
  AiRequestOptions,
  AiResponse,
  AiTokenUsage,
} from './ai-provider-core.js';

const LEGACY_PROVIDER_ID = 'openai-compatible';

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
  if (url.username !== '' || url.password !== '') {
    return 'JOURNEY_AI_BASE_URL must not include a username or password.';
  }
  if (url.search !== '' || url.hash !== '') {
    return 'JOURNEY_AI_BASE_URL must not include a query string or fragment.';
  }
  if (url.protocol === 'https:') return null;
  if (isLoopbackHostname(url.hostname)) return null;
  if (env.JOURNEY_AI_ALLOW_INSECURE_HTTP === '1') return null;
  return `Refusing to send AI credentials over plaintext HTTP to ${url.origin}. Use HTTPS, a loopback endpoint, or set JOURNEY_AI_ALLOW_INSECURE_HTTP=1 explicitly.`;
}

/**
 * Endpoint guard for an already-resolved provider config. The config keeps the
 * JOURNEY_AI_ALLOW_INSECURE_HTTP setting from the environment that resolved it,
 * so callers that inject an environment get the same rule downstream.
 */
export function aiEndpointConfigIssue(
  ai: Pick<AiProviderConfig, 'baseUrl' | 'allowInsecureHttp'>,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  if (ai.allowInsecureHttp === true) {
    return aiEndpointIssue(ai.baseUrl, { JOURNEY_AI_ALLOW_INSECURE_HTTP: '1' });
  }
  if (ai.allowInsecureHttp === false) return aiEndpointIssue(ai.baseUrl, {});
  return aiEndpointIssue(ai.baseUrl, env);
}

/** Provider responses are bounded while streaming, before any JSON parsing. */
const MAX_AI_RESPONSE_BYTES = 1_000_000;

async function readBoundedBody(response: Response, limit: number): Promise<string> {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel();
      throw new Error(`AI provider response exceeded ${limit} bytes`);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** Positive integer from an environment value, or undefined. */
function positiveInt(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
}

function envValue(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const value = env[name];
  return value === undefined || value.trim() === '' ? undefined : value;
}

function firstEnv(env: NodeJS.ProcessEnv, names: readonly string[]): string | undefined {
  for (const name of names) {
    const value = envValue(env, name);
    if (value !== undefined) return value;
  }
  return undefined;
}

function resolveBaseUrl(spec: AiProviderSpec, env: NodeJS.ProcessEnv): string | undefined {
  return (
    envValue(env, 'JOURNEY_AI_BASE_URL') ??
    spec.resolveBaseUrl?.(env) ??
    firstEnv(env, spec.baseUrlEnv ?? []) ??
    spec.defaultBaseUrl
  );
}

function resolveApiKey(spec: AiProviderSpec, env: NodeJS.ProcessEnv): string | undefined {
  return envValue(env, 'JOURNEY_AI_API_KEY') ?? firstEnv(env, spec.keyEnv);
}

function baseLimits(env: NodeJS.ProcessEnv): Pick<AiProviderConfig, 'timeoutMs' | 'maxTokens'> {
  const timeoutMs = positiveInt(env.JOURNEY_AI_TIMEOUT_MS);
  const maxTokens = positiveInt(env.JOURNEY_AI_MAX_TOKENS);
  return {
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    ...(maxTokens === undefined ? {} : { maxTokens }),
  };
}

interface ProviderResolution {
  config?: AiProviderConfig | undefined;
  problem?: string | undefined;
}

function resolveProvider(env: NodeJS.ProcessEnv): ProviderResolution {
  const requestedRaw = envValue(env, 'JOURNEY_AI_PROVIDER');
  const requested = requestedRaw?.trim().toLowerCase();
  const legacy = requested === undefined;
  const spec = findAiProviderSpec(legacy ? LEGACY_PROVIDER_ID : requested);
  if (spec === undefined) {
    return {
      problem: `Unknown JOURNEY_AI_PROVIDER "${requestedRaw}". Supported providers: ${supportedAiProviderIds().join(', ')}.`,
    };
  }

  const baseUrl = resolveBaseUrl(spec, env);
  const apiKey = resolveApiKey(spec, env);
  const model = envValue(env, 'JOURNEY_AI_MODEL');
  const limits = baseLimits(env);

  if (legacy) {
    // Preserve the historical contract: no provider unless all three values exist.
    if (!baseUrl || !apiKey || !model) return {};
    return {
      config: {
        baseUrl,
        apiKey,
        model,
        allowInsecureHttp: env.JOURNEY_AI_ALLOW_INSECURE_HTTP === '1',
        ...limits,
      },
    };
  }

  if (!baseUrl) {
    const endpointVars = ['JOURNEY_AI_BASE_URL', ...(spec.baseUrlEnv ?? [])];
    return {
      problem: `JOURNEY_AI_PROVIDER=${spec.id} needs an endpoint in ${endpointVars.join(' or ')}.`,
    };
  }
  if (!apiKey) {
    const keyVars = ['JOURNEY_AI_API_KEY', ...spec.keyEnv];
    return {
      problem: `JOURNEY_AI_PROVIDER=${spec.id} needs an API key in ${keyVars.join(' or ')}.`,
    };
  }
  if (!model) {
    return {
      problem: `JOURNEY_AI_PROVIDER=${spec.id} needs JOURNEY_AI_MODEL.`,
    };
  }

  const apiVersion = spec.resolveApiVersion?.(env);
  return {
    config: {
      provider: spec.id,
      baseUrl,
      apiKey,
      model,
      allowInsecureHttp: env.JOURNEY_AI_ALLOW_INSECURE_HTTP === '1',
      ...limits,
      ...(apiVersion === undefined ? {} : { apiVersion }),
    },
  };
}

/**
 * Read provider configuration from the environment. Returns undefined unless
 * the selected provider has an endpoint, API key and model, or unless the
 * legacy OpenAI-compatible variables are all present.
 */
export function aiProviderFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): AiProviderConfig | undefined {
  return resolveProvider(env).config;
}

/**
 * Explain why an explicitly selected provider is incomplete or unknown.
 * Returns null when the configuration is usable or simply not configured.
 */
export function aiProviderConfigProblem(env: NodeJS.ProcessEnv = process.env): string | null {
  return resolveProvider(env).problem ?? null;
}

/** Human-readable provider label, without any credential or endpoint. */
export function aiProviderName(ai: AiProviderConfig): string {
  return findAiProviderSpec(ai.provider)?.label ?? ai.provider ?? 'OpenAI-compatible endpoint';
}

/**
 * Make one provider request. The response is read with a byte bound before
 * JSON parsing, and the timeout and caller cancellation apply to the request.
 */
export async function completeAiRequest(
  ai: AiProviderConfig,
  messages: readonly AiPromptMessage[],
  options: AiRequestOptions = {},
  signal?: AbortSignal,
): Promise<AiResponse> {
  const issue = aiEndpointConfigIssue(ai);
  if (issue) throw new Error(issue);
  const spec = findAiProviderSpec(ai.provider);
  if (spec === undefined) {
    throw new Error(`Unknown AI provider "${ai.provider ?? LEGACY_PROVIDER_ID}".`);
  }
  const request = spec.buildRequest(ai, messages, options);
  const timeout = AbortSignal.timeout(ai.timeoutMs ?? 30_000);
  const response = await fetch(request.url, {
    method: 'POST',
    headers: request.headers,
    body: JSON.stringify(request.body),
    signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
  });

  if (!response.ok) {
    if (response.status === 429) {
      throw new Error(`AI provider rate limited (${response.status})`);
    }
    throw new Error(`AI provider responded ${response.status}`);
  }

  let payload: unknown;
  try {
    payload = JSON.parse(await readBoundedBody(response, MAX_AI_RESPONSE_BYTES));
  } catch (cause) {
    if (cause instanceof Error && /exceeded/.test(cause.message)) throw cause;
    throw new Error('AI provider returned invalid JSON', { cause });
  }
  const result = request.extract(payload);
  if (!result.text) throw new Error('AI provider returned an empty response');
  if (result.text.length > 100_000) throw new Error('AI provider returned an oversized response');
  return result;
}
