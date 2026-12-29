import {
  asRecord,
  trimSlashes,
  type AiHttpRequest,
  type AiPromptMessage,
  type AiProviderConfig,
  type AiProviderSpec,
  type AiRequestOptions,
  type AiResponse,
} from '../ai-provider-core.js';

function textOnly(content: AiPromptMessage['content']): string {
  if (typeof content === 'string') return content;
  return content
    .filter((part) => part.type === 'text')
    .map((part) => part.text)
    .join('\n');
}

function toCohereMessage(message: AiPromptMessage): Record<string, unknown> {
  if (message.role !== 'user') {
    return { role: message.role, content: textOnly(message.content) };
  }
  if (typeof message.content === 'string') return { role: 'user', content: message.content };
  return {
    role: 'user',
    content: message.content.map((part) =>
      part.type === 'text'
        ? { type: 'text', text: part.text }
        : {
            type: 'image_url',
            image_url: { url: `data:${part.mimeType};base64,${part.data}` },
          },
    ),
  };
}

function extractCohere(payload: unknown): AiResponse {
  const root = asRecord(payload);
  const message = asRecord(root?.message);
  const content = message?.content;
  const text =
    typeof content === 'string'
      ? content
      : Array.isArray(content)
        ? content
            .map((block) => {
              const record = asRecord(block);
              return record?.type === 'text' && typeof record.text === 'string' ? record.text : '';
            })
            .join('')
        : '';
  const usageRoot = asRecord(root?.usage);
  const usageRecord = asRecord(usageRoot?.tokens) ?? asRecord(usageRoot?.billed_units);
  const usage =
    usageRecord === undefined
      ? undefined
      : {
          promptTokens: typeof usageRecord.input_tokens === 'number' ? usageRecord.input_tokens : 0,
          completionTokens:
            typeof usageRecord.output_tokens === 'number' ? usageRecord.output_tokens : 0,
        };
  return { text, ...(usage === undefined ? {} : { usage }) };
}

function buildCohereRequest(
  ai: AiProviderConfig,
  messages: readonly AiPromptMessage[],
  options: AiRequestOptions,
): AiHttpRequest {
  return {
    url: `${trimSlashes(ai.baseUrl)}/chat`,
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${ai.apiKey}`,
    },
    body: {
      model: ai.model,
      temperature: options.temperature ?? 0.2,
      max_tokens: options.maxTokens ?? ai.maxTokens ?? 2_000,
      messages: messages.map(toCohereMessage),
    },
    extract: extractCohere,
  };
}

/** Cohere v2 Chat API with Bearer auth and content-block responses. */
export const cohereProvider: AiProviderSpec = {
  id: 'cohere',
  label: 'Cohere',
  protocol: 'cohere-chat',
  keyEnv: ['COHERE_API_KEY'],
  defaultBaseUrl: 'https://api.cohere.com/v2',
  aliases: ['cohere-v2'],
  buildRequest: buildCohereRequest,
};
