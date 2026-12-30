import { openAiCompatibleProviderSpec } from '../ai-provider-core.js';

/** Groq's OpenAI-compatible cloud inference endpoint. */
export const groqProvider = openAiCompatibleProviderSpec({
  id: 'groq',
  label: 'Groq',
  baseUrl: 'https://api.groq.com/openai/v1',
  keyEnv: ['GROQ_API_KEY'],
});
