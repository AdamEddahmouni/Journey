import { openAiCompatibleProviderSpec } from '../ai-provider-core.js';

/** Fireworks AI's OpenAI-compatible inference endpoint. */
export const fireworksProvider = openAiCompatibleProviderSpec({
  id: 'fireworks',
  label: 'Fireworks AI',
  baseUrl: 'https://api.fireworks.ai/inference/v1',
  keyEnv: ['FIREWORKS_API_KEY'],
  jsonMode: false,
  aliases: ['fireworks-ai'],
});
