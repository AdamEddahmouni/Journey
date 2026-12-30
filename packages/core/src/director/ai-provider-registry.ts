import type { AiProviderSpec } from './ai-provider-core.js';
import { anthropicProvider } from './ai-providers/anthropic.js';
import { azureProvider } from './ai-providers/azure.js';
import { cerebrasProvider } from './ai-providers/cerebras.js';
import { cloudflareProvider } from './ai-providers/cloudflare.js';
import { dashScopeProvider } from './ai-providers/dashscope.js';
import { deepInfraProvider } from './ai-providers/deepinfra.js';
import { deepSeekProvider } from './ai-providers/deepseek.js';
import { cohereProvider } from './ai-providers/cohere.js';
import { googleProvider } from './ai-providers/google.js';
import { groqProvider } from './ai-providers/groq.js';
import { huggingFaceProvider } from './ai-providers/huggingface.js';
import { minimaxProvider } from './ai-providers/minimax.js';
import { mistralProvider } from './ai-providers/mistral.js';
import { moonshotProvider } from './ai-providers/moonshot.js';
import { nvidiaProvider } from './ai-providers/nvidia.js';
import { fireworksProvider } from './ai-providers/fireworks.js';
import { ollamaCloudProvider } from './ai-providers/ollama-cloud.js';
import { openAiProvider } from './ai-providers/openai.js';
import { openRouterProvider } from './ai-providers/openrouter.js';
import { openAiCompatibleProvider } from './ai-providers/openai-compatible.js';
import { sambaNovaProvider } from './ai-providers/sambanova.js';
import { perplexityProvider } from './ai-providers/perplexity.js';
import { togetherProvider } from './ai-providers/together.js';
import { xaiProvider } from './ai-providers/xai.js';

/**
 * Every supported provider. One provider module is added per pull request;
 * the generic OpenAI-compatible endpoint stays first as the compatibility
 * default.
 */
export const AI_PROVIDER_SPECS: readonly AiProviderSpec[] = [
  openAiCompatibleProvider,
  openAiProvider,
  anthropicProvider,
  googleProvider,
  azureProvider,
  cohereProvider,
  openRouterProvider,
  groqProvider,
  mistralProvider,
  deepSeekProvider,
  xaiProvider,
  togetherProvider,
  perplexityProvider,
  fireworksProvider,
  huggingFaceProvider,
  nvidiaProvider,
  cerebrasProvider,
  sambaNovaProvider,
  moonshotProvider,
  dashScopeProvider,
  minimaxProvider,
  deepInfraProvider,
  ollamaCloudProvider,
  cloudflareProvider,
];

export function findAiProviderSpec(id: string | undefined): AiProviderSpec | undefined {
  const normalized = (id ?? 'openai-compatible').trim().toLowerCase();
  return AI_PROVIDER_SPECS.find(
    (spec) => spec.id === normalized || (spec.aliases ?? []).some((alias) => alias === normalized),
  );
}

export function supportedAiProviderIds(): string[] {
  return AI_PROVIDER_SPECS.map((spec) => spec.id);
}
