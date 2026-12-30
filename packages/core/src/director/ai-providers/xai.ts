import { openAiCompatibleProviderSpec } from '../ai-provider-core.js';

/** xAI's OpenAI-compatible cloud inference endpoint. */
export const xaiProvider = openAiCompatibleProviderSpec({
  id: 'xai',
  label: 'xAI',
  baseUrl: 'https://api.grok.com/v1',
  keyEnv: ['XAI_API_KEY'],
  aliases: ['grok'],
});
