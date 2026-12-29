import { openAiCompatibleProviderSpec } from '../ai-provider-core.js';

/**
 * Historical generic provider: POST {baseUrl}/chat/completions with a Bearer
 * key. Existing JOURNEY_AI_BASE_URL/JOURNEY_AI_API_KEY/JOURNEY_AI_MODEL setups
 * keep this behavior without setting JOURNEY_AI_PROVIDER.
 */
export const openAiCompatibleProvider = openAiCompatibleProviderSpec({
  id: 'openai-compatible',
  label: 'OpenAI-compatible endpoint',
  keyEnv: ['JOURNEY_AI_API_KEY'],
  aliases: ['custom', 'local'],
});
