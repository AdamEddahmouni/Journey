import { describe, expect, it } from 'vitest';
import {
  ProviderRegistry,
  UsageLedger,
  createOpenAiCompatibleProvider,
  type ModelProvider,
} from './gateway.js';

const provider = (id: string): ModelProvider => ({
  id,
  capabilities: { vision: false, streaming: false, audio: false, structuredOutput: true },
  async complete() {
    return { text: 'ok' };
  },
});

describe('ProviderRegistry', () => {
  it('routes each task to its provider', () => {
    const registry = new ProviderRegistry()
      .register(provider('local'), ['grounding', 'planning'])
      .register(provider('remote'), ['summarize']);
    expect(registry.route('grounding').id).toBe('local');
    expect(registry.route('summarize').id).toBe('remote');
  });

  it('refuses an unregistered task instead of guessing', () => {
    expect(() => new ProviderRegistry().route('stt')).toThrow(/No provider/);
  });
});

describe('UsageLedger', () => {
  it('sums tokens across providers', () => {
    const ledger = new UsageLedger();
    ledger.record('grounding', 'local', { promptTokens: 10, completionTokens: 2 });
    ledger.record('planning', 'remote', { promptTokens: 20, completionTokens: 5 });
    ledger.record('planning', 'remote', undefined);
    expect(ledger.totals()).toEqual({ promptTokens: 30, completionTokens: 7 });
    expect(ledger.entries).toHaveLength(2);
  });
});

describe('createOpenAiCompatibleProvider', () => {
  const ai = {
    baseUrl: 'http://127.0.0.1:8080/v1',
    apiKey: 'local',
    model: 'test',
  };

  it('accepts a loopback endpoint', () => {
    expect(createOpenAiCompatibleProvider({ id: 'local', ai }).id).toBe('local');
  });

  it('refuses a remote plaintext endpoint before sending anything', () => {
    expect(() =>
      createOpenAiCompatibleProvider({
        id: 'remote',
        ai: { ...ai, baseUrl: 'http://example.com/v1' },
      }),
    ).toThrow(/plaintext HTTP/);
  });
});
