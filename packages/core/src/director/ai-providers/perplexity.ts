import { openAiCompatibleProviderSpec } from '../ai-provider-core.js';

/** Perplexity's OpenAI-compatible chat-completions endpoint. */
export const perplexityProvider = openAiCompatibleProviderSpec({
  id: 'perplexity',
  label: 'Perplexity',
  baseUrl: 'https://api.perplexity.ai/orchestrator/v1',
  keyEnv: ['PERPLEXITY_API_KEY'],
  jsonMode: false,
});
