import { openAiCompatibleProviderSpec } from '../ai-provider-core.js';

/** Cloudflare Workers AI's account-scoped OpenAI-compatible endpoint. */
export const cloudflareProvider = openAiCompatibleProviderSpec({
  id: 'cloudflare',
  label: 'Cloudflare Workers AI',
  keyEnv: ['CLOUDFLARE_API_TOKEN'],
  baseUrlEnv: ['CLOUDFLARE_ACCOUNT_ID'],
  jsonMode: false,
  aliases: ['workers-ai', 'cloudflare-workers-ai'],
  resolveBaseUrl(env) {
    const accountId = env.CLOUDFLARE_ACCOUNT_ID?.trim();
    if (!accountId) return undefined;
    return `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/v1`;
  },
});
