import { openAiCompatibleProviderSpec } from '../ai-provider-core.js';

/** Cerebras Inference's OpenAI-compatible chat-completions endpoint. */
export const cerebrasProvider = openAiCompatibleProviderSpec({
  id: 'cerebras',
  label: 'Cerebras',
  baseUrl: 'https://api.cerebras.ai/v1',
  keyEnv: ['CEREBRAS_API_KEY'],
  jsonMode: false,
  aliases: ['cerebras-ai'],
});
