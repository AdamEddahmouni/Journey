import { openAiCompatibleProviderSpec } from '../ai-provider-core.js';

/** OpenAI platform chat-completions endpoint with standard Bearer API key auth. */
export const openAiProvider = openAiCompatibleProviderSpec({
  id: 'openai',
  label: 'OpenAI',
  baseUrl: 'https://api.openai.com/v1',
  keyEnv: ['OPENAI_API_KEY'],
  aliases: ['openai-api'],
});
