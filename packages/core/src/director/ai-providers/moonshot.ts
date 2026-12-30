import { openAiCompatibleProviderSpec } from '../ai-provider-core.js';

/** Moonshot AI's OpenAI-compatible Kimi endpoint. */
export const moonshotProvider = openAiCompatibleProviderSpec({
  id: 'moonshot',
  label: 'Moonshot AI',
  baseUrl: 'https://api.moonshot.ai/v1',
  keyEnv: ['MOONSHOT_API_KEY'],
  aliases: ['kimi', 'moonshot-ai'],
});
