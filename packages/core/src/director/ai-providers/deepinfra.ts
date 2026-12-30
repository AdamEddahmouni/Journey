import { openAiCompatibleProviderSpec } from '../ai-provider-core.js';

/** DeepInfra's OpenAI-compatible inference endpoint. */
export const deepInfraProvider = openAiCompatibleProviderSpec({
  id: 'deepinfra',
  label: 'DeepInfra',
  baseUrl: 'https://api.deepinfra.com/v1/openai',
  keyEnv: ['DEEPINFRA_API_KEY'],
  aliases: ['deep-infra'],
});
