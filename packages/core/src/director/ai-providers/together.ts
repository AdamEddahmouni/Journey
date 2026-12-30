import { openAiCompatibleProviderSpec } from '../ai-provider-core.js';

/** Together AI's OpenAI-compatible cloud inference endpoint. */
export const togetherProvider = openAiCompatibleProviderSpec({
  id: 'together',
  label: 'Together AI',
  baseUrl: 'https://api.together.xyz/v1',
  keyEnv: ['TOGETHER_API_KEY'],
  jsonMode: false,
  aliases: ['together-ai'],
});
