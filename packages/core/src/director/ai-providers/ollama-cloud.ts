import { openAiCompatibleProviderSpec } from '../ai-provider-core.js';

/** Ollama Cloud's OpenAI-compatible inference endpoint. */
export const ollamaCloudProvider = openAiCompatibleProviderSpec({
  id: 'ollama-cloud',
  label: 'Ollama Cloud',
  baseUrl: 'https://ollama.com/v1',
  keyEnv: ['OLLAMA_API_KEY'],
  jsonMode: false,
  aliases: ['ollama'],
});
