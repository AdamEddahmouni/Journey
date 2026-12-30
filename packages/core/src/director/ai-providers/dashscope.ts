import { openAiCompatibleProviderSpec } from '../ai-provider-core.js';

/** Alibaba Cloud Model Studio (DashScope) OpenAI-compatible international endpoint. */
export const dashScopeProvider = openAiCompatibleProviderSpec({
  id: 'dashscope',
  label: 'Alibaba DashScope',
  baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
  keyEnv: ['DASHSCOPE_API_KEY'],
  aliases: ['qwen', 'dashscope-intl', 'alibaba'],
});
