import { openAiCompatibleProviderSpec } from '../ai-provider-core.js';

/** OpenRouter's OpenAI-compatible cloud routing endpoint. */
export const openRouterProvider = openAiCompatibleProviderSpec({
  id: 'openrouter',
  label: 'OpenRouter',
  baseUrl: 'https://openrouter.ai/api/v1',
  keyEnv: ['OPENROUTER_API_KEY'],
});
