import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  ModelInvalidJsonError,
  ModelProviderError,
  createModelProvider,
  createOllamaProvider,
  createOpenAiProvider,
  type FetchLike,
} from '../src/index.js';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('Ollama provider', () => {
  it('calls /api/embed and returns frozen EmbedResult with $0 cost', async () => {
    const fetchMock = vi.fn<FetchLike>(async (url, init) => {
      expect(url).toBe('http://localhost:11434/api/embed');
      expect(init?.method).toBe('POST');
      const parsedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      expect(parsedBody['model']).toBe('nomic-embed-text');
      expect(parsedBody['input']).toBe('Pride and Prejudice');

      return jsonResponse({
        model: 'nomic-embed-text',
        embeddings: [[0.1, 0.2, 0.3, 0.4]],
        prompt_eval_count: 6,
      });
    });

    const provider = createOllamaProvider({
      baseUrl: 'http://localhost:11434/',
      llmModel: 'qwen2.5:7b',
      embeddingModel: 'nomic-embed-text',
      embeddingDimensions: 4,
      timeoutMs: 5000,
      fetchFn: fetchMock,
    });

    const result = await provider.embed({ text: 'Pride and Prejudice' });
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.vector)).toBe(true);
    expect(result.provider).toBe('ollama');
    expect(result.model).toBe('nomic-embed-text');
    expect(result.dimensions).toBe(4);
    expect(result.vector).toEqual([0.1, 0.2, 0.3, 0.4]);
    expect(result.usage.promptTokens).toBe(6);
    expect(result.estimatedCostUsd).toBe(0);
    expect(result.cached).toBe(false);
  });

  it('rejects mismatched embedding dimensions or empty embeddings', async () => {
    const mismatchFetch: FetchLike = async () => jsonResponse({ embeddings: [[0.1, 0.2, 0.3]] });

    const provider = createOllamaProvider({
      baseUrl: 'http://localhost:11434',
      llmModel: 'qwen2.5:7b',
      embeddingModel: 'nomic-embed-text',
      embeddingDimensions: 4,
      timeoutMs: 5000,
      fetchFn: mismatchFetch,
    });

    await expect(provider.embed({ text: 'hello' })).rejects.toThrow(ModelProviderError);

    const emptyFetch: FetchLike = async () => jsonResponse({ embeddings: [] });
    const emptyProvider = createOllamaProvider({
      baseUrl: 'http://localhost:11434',
      llmModel: 'qwen2.5:7b',
      embeddingModel: 'nomic-embed-text',
      embeddingDimensions: 4,
      timeoutMs: 5000,
      fetchFn: emptyFetch,
    });
    await expect(emptyProvider.embed({ text: 'hello' })).rejects.toThrow(/empty embedding/);
  });

  it('calls /api/chat for chatText and chatJson with Zod validation', async () => {
    const fetchMock = vi.fn<FetchLike>(async (url, init) => {
      expect(url).toBe('http://localhost:11434/api/chat');
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      expect(body['stream']).toBe(false);

      if (body['format'] === 'json') {
        return jsonResponse({
          message: { role: 'assistant', content: '```json\n{"answer":"Jane Austen"}\n```' },
          prompt_eval_count: 18,
          eval_count: 5,
        });
      }

      return jsonResponse({
        message: { role: 'assistant', content: 'Jane Austen wrote it.' },
        prompt_eval_count: 15,
        eval_count: 6,
      });
    });

    const provider = createOllamaProvider({
      baseUrl: 'http://localhost:11434',
      llmModel: 'qwen2.5:7b',
      embeddingModel: 'nomic-embed-text',
      embeddingDimensions: 768,
      timeoutMs: 5000,
      fetchFn: fetchMock,
    });

    const textRes = await provider.chatText({
      messages: [{ role: 'user', content: 'Who wrote Pride and Prejudice?' }],
    });
    expect(textRes.text).toBe('Jane Austen wrote it.');
    expect(textRes.usage.totalTokens).toBe(21);

    const schema = z.object({ answer: z.string().min(1) });
    const jsonRes = await provider.chatJson({
      messages: [{ role: 'user', content: 'Who wrote Pride and Prejudice?' }],
      schema,
      promptVersion: '1.0',
    });
    expect(jsonRes.data).toEqual({ answer: 'Jane Austen' });
    expect(jsonRes.usage.totalTokens).toBe(23);
  });

  it('throws ModelInvalidJsonError on bad JSON and classifies HTTP/network failures for retry', async () => {
    const badJsonProvider = createOllamaProvider({
      baseUrl: 'http://localhost:11434',
      llmModel: 'qwen2.5:7b',
      embeddingModel: 'nomic-embed-text',
      embeddingDimensions: 768,
      timeoutMs: 5000,
      fetchFn: async () => jsonResponse({ message: { content: 'not-json' } }),
    });
    await expect(
      badJsonProvider.chatJson({
        messages: [{ role: 'user', content: 'test' }],
        schema: z.object({ ok: z.boolean() }),
      }),
    ).rejects.toThrow(ModelInvalidJsonError);

    const unavailableProvider = createOllamaProvider({
      baseUrl: 'http://localhost:11434',
      llmModel: 'qwen2.5:7b',
      embeddingModel: 'nomic-embed-text',
      embeddingDimensions: 768,
      timeoutMs: 5000,
      fetchFn: async () => new Response('service busy', { status: 503 }),
    });
    await expect(unavailableProvider.embed({ text: 'test' })).rejects.toMatchObject({
      retryable: true,
      statusCode: 503,
    });

    const badRequestProvider = createOllamaProvider({
      baseUrl: 'http://localhost:11434',
      llmModel: 'missing-model',
      embeddingModel: 'nomic-embed-text',
      embeddingDimensions: 768,
      timeoutMs: 5000,
      fetchFn: async () => new Response('model not found', { status: 404 }),
    });
    await expect(
      badRequestProvider.chatText({ messages: [{ role: 'user', content: 'hi' }] }),
    ).rejects.toMatchObject({
      retryable: false,
      statusCode: 404,
    });

    const networkFailProvider = createOllamaProvider({
      baseUrl: 'http://localhost:11434',
      llmModel: 'qwen2.5:7b',
      embeddingModel: 'nomic-embed-text',
      embeddingDimensions: 768,
      timeoutMs: 5000,
      fetchFn: async () => {
        throw new Error('ECONNREFUSED');
      },
    });
    await expect(networkFailProvider.embed({ text: 'test' })).rejects.toMatchObject({
      retryable: true,
    });
  });
});

describe('OpenAI-compatible provider & factory', () => {
  it('sends Bearer token, computes USD cost, and never leaks apiKey in errors', async () => {
    const secretKey = 'sk-super-secret-value';
    const fetchMock = vi.fn<FetchLike>(async (url, init) => {
      const headers = init?.headers as Record<string, string>;
      expect(headers['authorization']).toBe(`Bearer ${secretKey}`);

      if (url === 'https://api.openai.com/v1/embeddings') {
        return jsonResponse({
          data: [{ embedding: [0.5, 0.6] }],
          usage: { prompt_tokens: 1000, total_tokens: 1000 },
        });
      }

      if (url === 'https://api.openai.com/v1/chat/completions') {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        const content = body['response_format'] ? '{"ok":true}' : 'Plain OpenAI text reply';
        return jsonResponse({
          choices: [{ message: { content } }],
          usage: { prompt_tokens: 1000, completion_tokens: 500, total_tokens: 1500 },
        });
      }

      return new Response('unexpected', { status: 404 });
    });

    const provider = createOpenAiProvider({
      baseUrl: 'https://api.openai.com/v1',
      apiKey: secretKey,
      llmModel: 'gpt-4o-mini',
      embeddingModel: 'text-embedding-3-small',
      embeddingDimensions: 2,
      timeoutMs: 5000,
      fetchFn: fetchMock,
    });

    const embedRes = await provider.embed({ text: 'hello' });
    expect(embedRes.provider).toBe('openai');
    expect(embedRes.estimatedCostUsd).toBeGreaterThan(0);

    const textRes = await provider.chatText({
      messages: [{ role: 'user', content: 'hi' }],
      temperature: 0.2,
      maxTokens: 100,
    });
    expect(textRes.text).toBe('Plain OpenAI text reply');
    expect(textRes.estimatedCostUsd).toBeGreaterThan(0);

    const chatRes = await provider.chatJson({
      messages: [{ role: 'user', content: 'check' }],
      schema: z.object({ ok: z.boolean() }),
    });
    expect(chatRes.data).toEqual({ ok: true });
    expect(chatRes.estimatedCostUsd).toBeGreaterThan(0);

    const badDimOpenAi = createOpenAiProvider({
      baseUrl: 'https://api.openai.com/v1',
      apiKey: secretKey,
      llmModel: 'gpt-4o-mini',
      embeddingModel: 'text-embedding-3-small',
      embeddingDimensions: 4,
      timeoutMs: 5000,
      fetchFn: async () => jsonResponse({ data: [{ embedding: [0.1, 0.2] }] }),
    });
    await expect(badDimOpenAi.embed({ text: 'bad-dim' })).rejects.toThrow(ModelProviderError);

    const invalidBodyProvider = createOpenAiProvider({
      baseUrl: 'https://api.openai.com/v1',
      apiKey: secretKey,
      llmModel: 'gpt-4o-mini',
      embeddingModel: 'text-embedding-3-small',
      embeddingDimensions: 2,
      timeoutMs: 5000,
      fetchFn: async () => new Response('not-json-body', { status: 200 }),
    });
    await expect(invalidBodyProvider.embed({ text: 'bad-body' })).rejects.toMatchObject({
      retryable: true,
    });

    const failingOpenAi = createOpenAiProvider({
      baseUrl: 'https://api.openai.com/v1',
      apiKey: secretKey,
      llmModel: 'gpt-4o-mini',
      embeddingModel: 'text-embedding-3-small',
      embeddingDimensions: 2,
      timeoutMs: 5000,
      fetchFn: async () => new Response(`Unauthorized with ${secretKey}`, { status: 401 }),
    });

    try {
      await failingOpenAi.chatText({ messages: [{ role: 'user', content: 'hi' }] });
      expect.unreachable('should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(ModelProviderError);
      expect((err as Error).message).not.toContain(secretKey);
    }
  });

  it('swaps providers via createModelProvider factory', () => {
    const ollama = createModelProvider({
      provider: 'ollama',
      ollamaBaseUrl: 'http://localhost:11434',
      llmModel: 'qwen2.5:7b',
      embeddingModel: 'nomic-embed-text',
      embeddingDimensions: 768,
      timeoutMs: 5000,
    });
    expect(ollama.name).toBe('ollama');

    const openai = createModelProvider({
      provider: 'openai',
      openaiBaseUrl: 'https://api.openai.com/v1',
      openaiApiKey: 'sk-test',
      llmModel: 'gpt-4o-mini',
      embeddingModel: 'text-embedding-3-small',
      embeddingDimensions: 1536,
      timeoutMs: 5000,
    });
    expect(openai.name).toBe('openai');

    expect(() =>
      createModelProvider({
        provider: 'openai',
        openaiBaseUrl: 'https://api.openai.com/v1',
        llmModel: 'gpt-4o-mini',
        embeddingModel: 'text-embedding-3-small',
        embeddingDimensions: 1536,
        timeoutMs: 5000,
      }),
    ).toThrow(/openaiApiKey/i);
  });
});
