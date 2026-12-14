import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  InMemoryModelCacheStore,
  InMemoryUsageLedger,
  computeModelCacheKey,
  createCachedModelProvider,
  sha256Hex,
  type ModelProvider,
} from '../src/index.js';

function createSpyProvider(): {
  provider: ModelProvider;
  embedSpy: ReturnType<typeof vi.fn>;
  chatTextSpy: ReturnType<typeof vi.fn>;
  chatJsonSpy: ReturnType<typeof vi.fn>;
} {
  const embedSpy = vi.fn(async (input: { readonly text: string }) =>
    Object.freeze({
      provider: 'ollama' as const,
      model: 'nomic-embed-text',
      dimensions: 3,
      vector: Object.freeze([0.1, 0.2, input.text.length / 100]),
      usage: Object.freeze({ promptTokens: 10, completionTokens: 0, totalTokens: 10 }),
      estimatedCostUsd: 0,
      cached: false,
      latencyMs: 12,
    }),
  );

  const chatTextSpy = vi.fn(async () =>
    Object.freeze({
      provider: 'ollama' as const,
      model: 'qwen2.5:7b',
      text: 'Grounded reply',
      usage: Object.freeze({ promptTokens: 20, completionTokens: 5, totalTokens: 25 }),
      estimatedCostUsd: 0,
      cached: false,
      latencyMs: 30,
    }),
  );

  const chatJsonSpy = vi.fn(async () =>
    Object.freeze({
      provider: 'ollama' as const,
      model: 'qwen2.5:7b',
      data: { author: 'Jane Austen' },
      rawText: '{"author":"Jane Austen"}',
      usage: Object.freeze({ promptTokens: 30, completionTokens: 8, totalTokens: 38 }),
      estimatedCostUsd: 0,
      cached: false,
      latencyMs: 40,
    }),
  );

  const provider: ModelProvider = {
    name: 'ollama',
    llmModel: 'qwen2.5:7b',
    embeddingModel: 'nomic-embed-text',
    embeddingDimensions: 3,
    embed: embedSpy as ModelProvider['embed'],
    chatText: chatTextSpy as ModelProvider['chatText'],
    chatJson: chatJsonSpy as ModelProvider['chatJson'],
  };

  return { provider, embedSpy, chatTextSpy, chatJsonSpy };
}

describe('content-hash cache & cached model provider', () => {
  it('computes deterministic 64-char SHA-256 keys sensitive to model, promptVersion, and contentHash', () => {
    const hash = sha256Hex('chunk content');
    expect(hash).toMatch(/^[a-f0-9]{64}$/);

    const k1 = computeModelCacheKey({
      provider: 'ollama',
      model: 'qwen2.5:7b',
      operation: 'chat_json',
      promptVersion: '1.0',
      contentHash: hash,
    });
    const k2 = computeModelCacheKey({
      provider: 'ollama',
      model: 'qwen2.5:7b',
      operation: 'chat_json',
      promptVersion: '1.0',
      contentHash: hash,
    });
    const k3 = computeModelCacheKey({
      provider: 'ollama',
      model: 'qwen2.5:7b',
      operation: 'chat_json',
      promptVersion: '1.1',
      contentHash: hash,
    });

    expect(k1).toBe(k2);
    expect(k1).toMatch(/^[a-f0-9]{64}$/);
    expect(k1).not.toBe(k3);
  });

  it('caches embed calls by content hash and records usage hits/misses', async () => {
    const { provider, embedSpy } = createSpyProvider();
    const cacheStore = new InMemoryModelCacheStore();
    const usageLedger = new InMemoryUsageLedger();
    const cachedProvider = createCachedModelProvider({ provider, cacheStore, usageLedger });

    const first = await cachedProvider.embed({ text: 'Pride and Prejudice' });
    const second = await cachedProvider.embed({ text: 'Pride and Prejudice' });

    expect(embedSpy).toHaveBeenCalledTimes(1);
    expect(first.cached).toBe(false);
    expect(second.cached).toBe(true);
    expect(second.estimatedCostUsd).toBe(0);
    expect(second.vector).toEqual(first.vector);

    const summary = usageLedger.summarize();
    expect(summary.totalCalls).toBe(2);
    expect(summary.cacheMisses).toBe(1);
    expect(summary.cacheHits).toBe(1);
  });

  it('caches chatText and chatJson and busts cache when promptVersion changes', async () => {
    const { provider, chatTextSpy, chatJsonSpy } = createSpyProvider();
    const cacheStore = new InMemoryModelCacheStore();
    const usageLedger = new InMemoryUsageLedger();
    const cachedProvider = createCachedModelProvider({ provider, cacheStore, usageLedger });

    const msg = [{ role: 'user' as const, content: 'Summarize Pride and Prejudice' }];

    const t1 = await cachedProvider.chatText({ messages: msg, promptVersion: '1.0' });
    const t2 = await cachedProvider.chatText({ messages: msg, promptVersion: '1.0' });
    const t3 = await cachedProvider.chatText({ messages: msg, promptVersion: '2.0' });

    expect(chatTextSpy).toHaveBeenCalledTimes(2);
    expect(t1.cached).toBe(false);
    expect(t2.cached).toBe(true);
    expect(t3.cached).toBe(false);

    const schema = z.object({ author: z.string() });
    const j1 = await cachedProvider.chatJson({
      messages: msg,
      schema,
      promptVersion: '1.0',
    });
    const j2 = await cachedProvider.chatJson({
      messages: msg,
      schema,
      promptVersion: '1.0',
    });
    const j3 = await cachedProvider.chatJson({
      messages: msg,
      schema,
      promptVersion: '1.1',
    });

    expect(chatJsonSpy).toHaveBeenCalledTimes(2);
    expect(j1.cached).toBe(false);
    expect(j2.cached).toBe(true);
    expect(j2.data).toEqual({ author: 'Jane Austen' });
    expect(j3.cached).toBe(false);
  });
});
