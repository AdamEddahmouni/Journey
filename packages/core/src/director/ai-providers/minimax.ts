import { openAiCompatibleProviderSpec } from '../ai-provider-core.js';

/** MiniMax's OpenAI-compatible international chat-completions endpoint. */
export const minimaxProvider = openAiCompatibleProviderSpec({
  id: 'minimax',
  label: 'MiniMax',
  baseUrl: 'https://api.minimax.io/v1',
  keyEnv: ['MINIMAX_API_KEY'],
  jsonMode: false,
  aliases: ['minimax-ai'],
});
