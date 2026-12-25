import { aiEndpointIssue, type AiProviderConfig } from '../director/index.js';

/** What a provider can do, so routing never sends an image to a text-only model. */
export interface ProviderCapabilities {
  vision: boolean;
  streaming: boolean;
  audio: boolean;
  structuredOutput: boolean;
  maxImageBytes?: number;
}

/** The kinds of work routed independently. */
export type TaskKind = 'grounding' | 'planning' | 'stt' | 'tts' | 'summarize';

export type ContentPart =
  { type: 'text'; text: string } | { type: 'image'; mimeType: string; data: string };

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string | ContentPart[];
}

export interface TokenUsage {
  promptTokens: number;
  completionTokens: number;
}

export interface ModelReply {
  text: string;
  usage?: TokenUsage;
}

export interface CompletionOptions {
  maxTokens?: number;
  temperature?: number;
  signal?: AbortSignal;
}

/** One model behind one interface, whatever it actually is. */
export interface ModelProvider {
  id: string;
  capabilities: ProviderCapabilities;
  complete(messages: ChatMessage[], options?: CompletionOptions): Promise<ModelReply>;
}

/** Routes each task kind to a registered provider. */
export class ProviderRegistry {
  private readonly providers = new Map<string, ModelProvider>();
  private readonly routes = new Map<TaskKind, string>();

  register(provider: ModelProvider, tasks: TaskKind[] = []): this {
    this.providers.set(provider.id, provider);
    for (const task of tasks) this.routes.set(task, provider.id);
    return this;
  }

  route(task: TaskKind): ModelProvider {
    const id = this.routes.get(task);
    const provider = id === undefined ? undefined : this.providers.get(id);
    if (!provider) throw new Error(`No provider is registered for ${task}`);
    return provider;
  }
}

/** Token accounting per task and provider, shown in the session summary. */
export class UsageLedger {
  private readonly records: Array<TokenUsage & { task: TaskKind; provider: string }> = [];

  record(task: TaskKind, provider: string, usage: TokenUsage | undefined): void {
    if (usage) this.records.push({ task, provider, ...usage });
  }

  get entries(): ReadonlyArray<TokenUsage & { task: TaskKind; provider: string }> {
    return [...this.records];
  }

  totals(): TokenUsage {
    return this.records.reduce(
      (sum, record) => ({
        promptTokens: sum.promptTokens + record.promptTokens,
        completionTokens: sum.completionTokens + record.completionTokens,
      }),
      { promptTokens: 0, completionTokens: 0 },
    );
  }
}

const MAX_RESPONSE_BYTES = 1_000_000;

async function readBounded(response: Response, limit: number): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return '';
  let total = 0;
  const chunks: Uint8Array[] = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel();
      throw new Error(`AI provider response exceeded ${limit} bytes`);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))).toString('utf8');
}

function toWirePart(part: ContentPart): unknown {
  if (part.type === 'text') return { type: 'text', text: part.text };
  return {
    type: 'image_url',
    image_url: { url: `data:${part.mimeType};base64,${part.data}` },
  };
}

function toWireContent(content: ChatMessage['content']): unknown {
  return typeof content === 'string' ? content : content.map(toWirePart);
}

export interface OpenAiCompatibleOptions {
  id: string;
  ai: AiProviderConfig;
  capabilities?: Partial<ProviderCapabilities>;
}

/**
 * A provider for any OpenAI-compatible endpoint. The endpoint is checked with
 * the same transport rule as the planner (HTTPS, or loopback plaintext), and
 * the response is bounded and timed out like every other provider call.
 */
export function createOpenAiCompatibleProvider(options: OpenAiCompatibleOptions): ModelProvider {
  const issue = aiEndpointIssue(options.ai.baseUrl);
  if (issue) throw new Error(issue);
  const { ai } = options;

  return {
    id: options.id,
    capabilities: {
      vision: false,
      streaming: false,
      audio: false,
      structuredOutput: true,
      ...options.capabilities,
    },
    async complete(messages, callOptions = {}) {
      const response = await fetch(`${ai.baseUrl.replace(/\/+$/, '')}/chat/completions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${ai.apiKey}`,
        },
        body: JSON.stringify({
          model: ai.model,
          temperature: callOptions.temperature ?? 0.2,
          max_tokens: callOptions.maxTokens ?? ai.maxTokens ?? 2_000,
          messages: messages.map((message) => ({
            role: message.role,
            content: toWireContent(message.content),
          })),
        }),
        signal:
          callOptions.signal === undefined
            ? AbortSignal.timeout(ai.timeoutMs ?? 30_000)
            : AbortSignal.any([AbortSignal.timeout(ai.timeoutMs ?? 30_000), callOptions.signal]),
      });
      if (!response.ok) throw new Error(`AI provider responded ${response.status}`);
      const payload = JSON.parse(await readBounded(response, MAX_RESPONSE_BYTES)) as {
        choices?: Array<{ message?: { content?: string } }>;
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };
      const text = payload.choices?.[0]?.message?.content;
      if (!text) throw new Error('AI provider returned an empty response');
      const usage =
        payload.usage === undefined
          ? undefined
          : {
              promptTokens: payload.usage.prompt_tokens ?? 0,
              completionTokens: payload.usage.completion_tokens ?? 0,
            };
      return { text, ...(usage ? { usage } : {}) };
    },
  };
}
