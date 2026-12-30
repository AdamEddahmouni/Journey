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

function toParts(content: AiPromptMessage['content']): Array<Record<string, unknown>> {
  if (typeof content === 'string') return [{ text: content }];
  return content.map((part) =>
    part.type === 'text'
      ? { text: part.text }
      : { inlineData: { mimeType: part.mimeType, data: part.data } },
  );
}

function extractGoogle(payload: unknown): AiResponse {
  const root = asRecord(payload);
  const candidates = Array.isArray(root?.candidates) ? root.candidates : [];
  const candidate = asRecord(candidates[0]);
  const content = asRecord(candidate?.content);
  const parts = Array.isArray(content?.parts) ? content.parts : [];
  const text = parts
    .map((part) => {
      const record = asRecord(part);
      return record && typeof record.text === 'string' ? record.text : '';
    })
    .join('');
  const usageRecord = asRecord(root?.usageMetadata);
  const usage =
    usageRecord === undefined
      ? undefined
      : {
          promptTokens:
            typeof usageRecord.promptTokenCount === 'number' ? usageRecord.promptTokenCount : 0,
          completionTokens:
            typeof usageRecord.candidatesTokenCount === 'number'
              ? usageRecord.candidatesTokenCount
              : 0,
        };
  return { text, ...(usage === undefined ? {} : { usage }) };
}

function buildGoogleRequest(
  ai: AiProviderConfig,
  messages: readonly AiPromptMessage[],
  options: AiRequestOptions,
): AiHttpRequest {
  const system = messages
    .filter((message) => message.role === 'system')
    .map((message) => textOnly(message.content))
    .filter((text) => text.length > 0)
    .join('\n\n');
  const contents: Array<{ role: string; parts: Array<Record<string, unknown>> }> = [];
  for (const message of messages) {
    if (message.role === 'system') continue;
    const role = message.role === 'assistant' ? 'model' : 'user';
    const parts = toParts(message.content);
    const last = contents[contents.length - 1];
    if (last?.role === role) last.parts.push(...parts);
    else contents.push({ role, parts });
  }
  const model = ai.model.replace(/^models\//, '');
  return {
    url: `${trimSlashes(ai.baseUrl)}/models/${encodeURIComponent(model)}:generateContent`,
    headers: {
      'content-type': 'application/json',
      'x-goog-api-key': ai.apiKey,
    },
    body: {
      ...(system.length > 0 ? { systemInstruction: { parts: [{ text: system }] } } : {}),
      contents,
      generationConfig: {
        temperature: options.temperature ?? 0.2,
        maxOutputTokens: options.maxTokens ?? ai.maxTokens ?? 2_000,
        ...(options.json ? { responseMimeType: 'application/json' } : {}),
      },
    },
    extract: extractGoogle,
  };
}

/** Google Gemini generateContent API with x-goog-api-key auth. */
export const googleProvider: AiProviderSpec = {
  id: 'google',
  label: 'Google Gemini',
  protocol: 'google-gemini',
  keyEnv: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'],
  defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
  aliases: ['gemini', 'google-gemini'],
  buildRequest: buildGoogleRequest,
};
