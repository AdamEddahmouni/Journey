import { openAiCompatibleProviderSpec } from '../ai-provider-core.js';

/** NVIDIA NIM's OpenAI-compatible cloud inference endpoint. */
export const nvidiaProvider = openAiCompatibleProviderSpec({
  id: 'nvidia',
  label: 'NVIDIA NIM',
  baseUrl: 'https://integrate.api.nvidia.com/v1',
  keyEnv: ['NVIDIA_API_KEY'],
  jsonMode: false,
  aliases: ['nvidia-nim', 'nim'],
});
