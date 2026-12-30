import { openAiCompatibleProviderSpec } from '../ai-provider-core.js';

/** Mistral AI's OpenAI-compatible chat-completions endpoint. */
export const mistralProvider = openAiCompatibleProviderSpec({
  id: 'mistral',
  label: 'Mistral AI',
  baseUrl: 'https://api.mistral.ai/v1',
  keyEnv: ['MISTRAL_API_KEY'],
  aliases: ['mistral-ai'],
});
