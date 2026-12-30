import {
  asRecord,
  trimSlashes,
  type AiContentPart,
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
    .filter((part): part is Extract<AiContentPart, { type: 'text' }> => part.type === 'text')
    .map((part) => part.text)
    .join('\n');
}

function toAnthropicContent(content: AiPromptMessage['content']): unknown {
  if (typeof content === 'string') return content;
  return content.map((part) =>
    part.type === 'text'
      ? { type: 'text', text: part.text }
      : {
          type: 'image',
          source: { type: 'base64', media_type: part.mimeType, data: part.data },
        },
  );
}

function extractAnthropic(payload: unknown): AiResponse {
  const root = asRecord(payload);
  const blocks = Array.isArray(root?.content) ? root.content : [];
  const text = blocks
    .map((block) => {
      const record = asRecord(block);
      return record?.type === 'text' && typeof record.text === 'string' ? record.text : '';
    })
    .join('');
  const usageRecord = asRecord(root?.usage);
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

function buildAnthropicRequest(
  ai: AiProviderConfig,
  messages: readonly AiPromptMessage[],
  options: AiRequestOptions,
): AiHttpRequest {
  const system = messages
    .filter((message) => message.role === 'system')
    .map((message) => textOnly(message.content))
    .filter((text) => text.length > 0)
    .join('\n\n');
  const conversation = messages
    .filter((message) => message.role !== 'system')
    .map((message) => ({
      role: message.role === 'assistant' ? 'assistant' : 'user',
      content: toAnthropicContent(message.content),
    }));
  return {
    url: `${trimSlashes(ai.baseUrl)}/messages`,
    headers: {
      'content-type': 'application/json',
      // The Messages API authenticates with x-api-key, not a Bearer token.
      'x-api-key': ai.apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: {
      model: ai.model,
      max_tokens: options.maxTokens ?? ai.maxTokens ?? 2_000,
      temperature: options.temperature ?? 0.2,
      ...(system.length > 0 ? { system } : {}),
      messages: conversation,
    },
    extract: extractAnthropic,
  };
}

/** Anthropic Messages API with x-api-key auth and a pinned API version. */
export const anthropicProvider: AiProviderSpec = {
  id: 'anthropic',
  label: 'Anthropic',
  protocol: 'anthropic-messages',
  keyEnv: ['ANTHROPIC_API_KEY'],
  defaultBaseUrl: 'https://api.anthropic.com/v1',
  aliases: ['claude'],
  buildRequest: buildAnthropicRequest,
};
