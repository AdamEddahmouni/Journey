import {
  aiEndpointConfigIssue,
  completeAiRequest,
  type AiProviderConfig,
} from '../director/index.js';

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

export interface OpenAiCompatibleOptions {
  id: string;
  ai: AiProviderConfig;
  capabilities?: Partial<ProviderCapabilities>;
}

/**
 * A model provider for a configured AI endpoint or cloud adapter. The name is
 * kept for API compatibility; the request now goes through the shared provider
 * layer, so native cloud adapters work here as well as OpenAI-compatible ones.
 * The endpoint is checked with the same transport rule as the planner (HTTPS,
 * or loopback plaintext), and the response is bounded and timed out.
 */
export function createOpenAiCompatibleProvider(options: OpenAiCompatibleOptions): ModelProvider {
  const issue = aiEndpointConfigIssue(options.ai);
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
      const result = await completeAiRequest(
        ai,
        messages,
        {
          ...(callOptions.temperature === undefined
            ? {}
            : { temperature: callOptions.temperature }),
          ...(callOptions.maxTokens === undefined ? {} : { maxTokens: callOptions.maxTokens }),
        },
        callOptions.signal,
      );
      return { text: result.text, ...(result.usage ? { usage: result.usage } : {}) };
    },
  };
}
