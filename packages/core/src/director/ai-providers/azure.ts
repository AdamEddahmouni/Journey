import {
  openAiChatRequest,
  trimSlashes,
  type AiHttpRequest,
  type AiPromptMessage,
  type AiProviderConfig,
  type AiProviderSpec,
  type AiRequestOptions,
} from '../ai-provider-core.js';

const DEFAULT_AZURE_API_VERSION = '2024-10-21';

function buildAzureRequest(
  ai: AiProviderConfig,
  messages: readonly AiPromptMessage[],
  options: AiRequestOptions,
): AiHttpRequest {
  const version = ai.apiVersion ?? DEFAULT_AZURE_API_VERSION;
  return openAiChatRequest(ai, messages, options, {
    url: `${trimSlashes(ai.baseUrl)}/openai/deployments/${encodeURIComponent(ai.model)}/chat/completions?api-version=${encodeURIComponent(version)}`,
    headers: { 'api-key': ai.apiKey },
    // Azure selects the deployment in the URL; omit the model field from the body.
    body: { model: undefined },
  });
}

/** Azure OpenAI data-plane chat completions with api-key auth and deployment URLs. */
export const azureProvider: AiProviderSpec = {
  id: 'azure',
  label: 'Azure OpenAI',
  protocol: 'azure-openai',
  keyEnv: ['AZURE_OPENAI_API_KEY'],
  baseUrlEnv: ['AZURE_OPENAI_ENDPOINT'],
  aliases: ['azure-openai'],
  resolveApiVersion(env) {
    const value = env.AZURE_OPENAI_API_VERSION?.trim();
    return value ? value : DEFAULT_AZURE_API_VERSION;
  },
  buildRequest: buildAzureRequest,
};
