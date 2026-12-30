import { openAiCompatibleProviderSpec } from '../ai-provider-core.js';

/** DeepSeek's OpenAI-compatible chat-completions endpoint. */
export const deepSeekProvider = openAiCompatibleProviderSpec({
  id: 'deepseek',
  label: 'DeepSeek',
  baseUrl: 'https://api.deepseek.com',
  keyEnv: ['DEEPSEEK_API_KEY'],
});
