import { openAiCompatibleProviderSpec } from '../ai-provider-core.js';

/** Hugging Face Inference Providers' OpenAI-compatible router endpoint. */
export const huggingFaceProvider = openAiCompatibleProviderSpec({
  id: 'huggingface',
  label: 'Hugging Face',
  baseUrl: 'https://router.huggingface.co/v1',
  keyEnv: ['HF_TOKEN', 'HUGGINGFACE_API_KEY'],
  jsonMode: false,
  aliases: ['hf'],
});
