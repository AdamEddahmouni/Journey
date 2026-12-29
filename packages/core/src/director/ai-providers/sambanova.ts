import { openAiCompatibleProviderSpec } from '../ai-provider-core.js';

/** SambaNova Cloud's OpenAI-compatible chat-completions endpoint. */
export const sambaNovaProvider = openAiCompatibleProviderSpec({
  id: 'sambanova',
  label: 'SambaNova Cloud',
  baseUrl: 'https://api.sambanova.ai/v1',
  keyEnv: ['SAMBANOVA_API_KEY'],
  jsonMode: false,
  aliases: ['sambanova-ai', 'samba-nova'],
});
