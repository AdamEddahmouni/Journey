/**
 * Shared types and OpenAI-compatible wire helpers for AI providers.
 *
 * Provider adapters translate Journey's small chat request into one provider
 * API call. They never retry, stream, execute model output or hold state.
 */

export interface AiProviderConfig {
  /** Provider adapter id. Absent means the historical OpenAI-compatible endpoint. */
  provider?: string | undefined;
  /** Provider base URL, for example https://api.openai.com/v1 */
  baseUrl: string;
  apiKey: string;
  model: string;
  /** Request timeout in milliseconds. Defaults to 30 s. */
  timeoutMs?: number | undefined;
  /** Maximum generated tokens. Defaults to 2000. */
  maxTokens?: number | undefined;
  /** Provider API version, when the API uses one (for example Azure OpenAI). */
  apiVersion?: string | undefined;
  /**
   * True when JOURNEY_AI_ALLOW_INSECURE_HTTP=1 resolved this config. Undefined keeps
   * the process.env check for configs built directly by callers.
   */
  allowInsecureHttp?: boolean | undefined;
}

export type AiContentPart =
  { type: 'text'; text: string } | { type: 'image'; mimeType: string; data: string };

export interface AiPromptMessage {
  role: string;
  content: string | readonly AiContentPart[];
}

export interface AiRequestOptions {
  /** Ask for a JSON object when the provider supports an explicit mode. */
  json?: boolean | undefined;
  temperature?: number | undefined;
  maxTokens?: number | undefined;
}

export interface AiTokenUsage {
  promptTokens: number;
  completionTokens: number;
}

export interface AiResponse {
  text: string;
  usage?: AiTokenUsage | undefined;
}

export interface AiHttpRequest {
  url: string;
  headers: Record<string, string>;
  body: unknown;
  extract(payload: unknown): AiResponse;
}

export interface AiProviderSpec {
  id: string;
  label: string;
  /** Wire protocol used by this provider. Informational; buildRequest owns the shape. */
  protocol: string;
  /** Environment variables checked in order when JOURNEY_AI_API_KEY is unset. */
  keyEnv: readonly string[];
  /** Default endpoint when no endpoint environment variable is set. */
  defaultBaseUrl?: string | undefined;
  /** Endpoint environment variables checked before defaultBaseUrl. */
  baseUrlEnv?: readonly string[] | undefined;
  /** Build an endpoint from provider-specific environment variables. */
  resolveBaseUrl?(env: NodeJS.ProcessEnv): string | undefined;
  /** Read a provider API version from the environment, when applicable. */
  resolveApiVersion?(env: NodeJS.ProcessEnv): string | undefined;
  aliases?: readonly string[] | undefined;
  buildRequest(
    ai: AiProviderConfig,
    messages: readonly AiPromptMessage[],
    options: AiRequestOptions,
  ): AiHttpRequest;
}

export function trimSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 47) end -= 1;
  return value.slice(0, end);
}

export function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function toOpenAiContent(
  content: AiPromptMessage['content'],
): string | Array<Record<string, unknown>> {
  if (typeof content === 'string') return content;
  return content.map((part) =>
    part.type === 'text'
      ? { type: 'text', text: part.text }
      : {
          type: 'image_url',
          image_url: { url: `data:${part.mimeType};base64,${part.data}` },
        },
  );
}

function textFromOpenAiContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((part) => {
      const record = asRecord(part);
      return record && typeof record.text === 'string' && record.type === 'text' ? record.text : '';
    })
    .join('');
}

export function extractOpenAiChat(payload: unknown): AiResponse {
  const root = asRecord(payload);
  const choices = Array.isArray(root?.choices) ? root.choices : [];
  const first = asRecord(choices[0]);
  const message = asRecord(first?.message);
  const text = textFromOpenAiContent(message?.content);
  const usageRecord = asRecord(root?.usage);
  const usage =
    usageRecord === undefined
      ? undefined
      : {
          promptTokens:
            typeof usageRecord.prompt_tokens === 'number' ? usageRecord.prompt_tokens : 0,
          completionTokens:
            typeof usageRecord.completion_tokens === 'number' ? usageRecord.completion_tokens : 0,
        };
  return { text, ...(usage === undefined ? {} : { usage }) };
}

/**
 * Build an OpenAI-compatible chat-completions request. This is the wire shape
 * used by the historical generic provider and by OpenAI-compatible clouds.
 */
export function openAiChatRequest(
  ai: AiProviderConfig,
  messages: readonly AiPromptMessage[],
  options: AiRequestOptions,
  target: { url: string; headers?: Record<string, string>; body?: Record<string, unknown> },
): AiHttpRequest {
  return {
    url: target.url,
    headers: {
      'content-type': 'application/json',
      ...(target.headers ?? {}),
    },
    body: {
      model: ai.model,
      temperature: options.temperature ?? 0.2,
      max_tokens: options.maxTokens ?? ai.maxTokens ?? 2_000,
      ...(options.json ? { response_format: { type: 'json_object' } } : {}),
      messages: messages.map((message) => ({
        role: message.role,
        content: toOpenAiContent(message.content),
      })),
      ...(target.body ?? {}),
    },
    extract: extractOpenAiChat,
  };
}

export interface OpenAiCompatibleSpecOptions {
  id: string;
  label: string;
  protocol?: string | undefined;
  baseUrl?: string | undefined;
  /** Endpoint environment variables checked before baseUrl. */
  baseUrlEnv?: readonly string[] | undefined;
  /** Build an endpoint from provider-specific environment variables. */
  resolveBaseUrl?(env: NodeJS.ProcessEnv): string | undefined;
  keyEnv: readonly string[];
  /** Send response_format json_object when the provider/model supports it. Defaults to true. */
  jsonMode?: boolean | undefined;
  aliases?: readonly string[] | undefined;
  /** Optional static headers, never credential values copied from the environment. */
  headers?: Record<string, string> | undefined;
}

/**
 * Define a cloud provider that exposes the OpenAI chat-completions wire shape.
 * The key still comes only from the resolved config (JOURNEY_AI_API_KEY or the
 * provider's own key variable when JOURNEY_AI_PROVIDER selects it).
 */
export function openAiCompatibleProviderSpec(options: OpenAiCompatibleSpecOptions): AiProviderSpec {
  return {
    id: options.id,
    label: options.label,
    protocol: options.protocol ?? 'openai-chat',
    keyEnv: options.keyEnv,
    ...(options.baseUrl === undefined || options.baseUrl === ''
      ? {}
      : { defaultBaseUrl: options.baseUrl }),
    ...(options.baseUrlEnv === undefined ? {} : { baseUrlEnv: options.baseUrlEnv }),
    ...(options.resolveBaseUrl === undefined ? {} : { resolveBaseUrl: options.resolveBaseUrl }),
    ...(options.aliases === undefined ? {} : { aliases: options.aliases }),
    buildRequest(ai, messages, requestOptions) {
      const wireOptions =
        options.jsonMode === false ? { ...requestOptions, json: false } : requestOptions;
      return openAiChatRequest(ai, messages, wireOptions, {
        url: `${trimSlashes(ai.baseUrl)}/chat/completions`,
        headers: {
          authorization: `Bearer ${ai.apiKey}`,
          ...(options.headers ?? {}),
        },
      });
    },
  };
}
