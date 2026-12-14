import { describe, expect, it, vi } from 'vitest';
import { ModelInvalidJsonError, type ModelProvider } from '@scraper/llm';
import {
  createHybridRetriever,
  createLlmReranker,
  reciprocalRankFusion,
  type ChunkSearchCandidate,
} from '../src/index.js';

function makeCandidate(
  id: string,
  score: number,
  overrides: Partial<ChunkSearchCandidate> = {},
): ChunkSearchCandidate {
  return {
    id,
    documentId: `doc-${id}`,
    documentVersion: 1,
    site: 'librivox',
    sourceUrl: `https://librivox.org/${id}`,
    title: `Title ${id}`,
    chunkProfile: 'compact',
    chunkIndex: 0,
    headingPath: [`Title ${id}`],
    blockTypes: ['paragraph'],
    contentText: `Passage text for ${id} discussing Jane Austen and classic novels.`,
    tokenCount: 18,
    score,
    snippet: `Passage text for ${id}...`,
    ...overrides,
  };
}

describe('reciprocalRankFusion', () => {
  it('ranks chunks appearing in both keyword and vector lists above single-list matches with exact RRF scores', () => {
    const keywordResults = [makeCandidate('c1', 0.8), makeCandidate('c2', 0.6)];
    const vectorResults = [makeCandidate('c2', 0.95), makeCandidate('c3', 0.9)];

    const fused = reciprocalRankFusion({
      keywordResults,
      vectorResults,
      topK: 3,
      k: 60,
    });

    expect(Object.isFrozen(fused)).toBe(true);
    expect(fused.map((r) => r.id)).toEqual(['c2', 'c1', 'c3']);

    // c2 is rank 2 in keyword and rank 1 in vector: 1/62 + 1/61
    const expectedC2 = 1 / (60 + 2) + 1 / (60 + 1);
    expect(fused[0]?.rrfScore).toBeCloseTo(expectedC2, 8);
    expect(fused[0]?.finalScore).toBeCloseTo(expectedC2, 8);
    expect(fused[0]?.keywordRank).toBe(2);
    expect(fused[0]?.vectorRank).toBe(1);
    expect(fused[0]?.rerankScore).toBeNull();
    expect(Object.isFrozen(fused[0])).toBe(true);

    // c1 is keyword-only rank 1: 1/61
    expect(fused[1]?.rrfScore).toBeCloseTo(1 / 61, 8);
    expect(fused[1]?.vectorRank).toBeNull();
  });
});

describe('createLlmReranker', () => {
  it('reorders candidates by LLM relevance scores, ignores invalid indices, and sets finalScore', async () => {
    const chatJson = vi.fn(async () =>
      Object.freeze({
        provider: 'ollama' as const,
        model: 'qwen2.5:7b',
        data: {
          scores: [
            { index: 0, score: 0.25 },
            { index: 1, score: 0.95 },
            { index: 99, score: 1.0 },
          ],
        },
        rawText: '{"scores":[{"index":0,"score":0.25},{"index":1,"score":0.95}]}',
        usage: Object.freeze({ promptTokens: 40, completionTokens: 15, totalTokens: 55 }),
        estimatedCostUsd: 0,
        cached: false,
        latencyMs: 22,
      }),
    );

    const provider: ModelProvider = {
      name: 'ollama',
      llmModel: 'qwen2.5:7b',
      embeddingModel: 'nomic-embed-text',
      embeddingDimensions: 768,
      embed: vi.fn(),
      chatText: vi.fn(),
      chatJson: chatJson as ModelProvider['chatJson'],
    };

    const reranker = createLlmReranker({ modelProvider: provider });
    const initial = reciprocalRankFusion({
      keywordResults: [makeCandidate('first', 0.9), makeCandidate('second', 0.5)],
      vectorResults: [makeCandidate('first', 0.9), makeCandidate('second', 0.5)],
      topK: 5,
    });

    const reranked = await reranker.rerank('Who narrated Pride?', initial, 2);
    expect(chatJson).toHaveBeenCalledTimes(1);
    expect(reranked.map((r) => r.id)).toEqual(['second', 'first']);
    expect(reranked[0]?.rerankScore).toBe(0.95);
    expect(reranked[0]?.finalScore).toBe(0.95);
    expect(reranked[1]?.rerankScore).toBe(0.25);

    // Skips LLM call when <= 1 candidate
    const singleCandidate = initial[0];
    if (singleCandidate) {
      const single = await reranker.rerank('Who?', [singleCandidate], 1);
      expect(single).toHaveLength(1);
    }
    expect(chatJson).toHaveBeenCalledTimes(1);
  });

  it('falls back safely to RRF ordering when the LLM returns invalid JSON', async () => {
    const failingProvider: ModelProvider = {
      name: 'ollama',
      llmModel: 'qwen2.5:7b',
      embeddingModel: 'nomic-embed-text',
      embeddingDimensions: 768,
      embed: vi.fn(),
      chatText: vi.fn(),
      chatJson: vi.fn(async () => {
        throw new ModelInvalidJsonError('bad json', { provider: 'ollama', rawText: 'oops' });
      }),
    };

    const reranker = createLlmReranker({ modelProvider: failingProvider });
    const initial = reciprocalRankFusion({
      keywordResults: [makeCandidate('a', 0.8), makeCandidate('b', 0.6)],
      vectorResults: [],
      topK: 5,
    });

    const fallback = await reranker.rerank('test query', initial, 2);
    expect(fallback.map((r) => r.id)).toEqual(['a', 'b']);
    expect(fallback[0]?.rerankScore).toBeNull();
    expect(fallback[0]?.finalScore).toBe(initial[0]?.rrfScore);
  });
});

describe('createHybridRetriever', () => {
  it('runs keyword + vector searches in parallel with site filter, fuses with RRF, and optionally reranks', async () => {
    const embed = vi.fn(async () =>
      Object.freeze({
        provider: 'ollama' as const,
        model: 'nomic-embed-text',
        dimensions: 3,
        vector: Object.freeze([0.1, 0.2, 0.3]),
        usage: Object.freeze({ promptTokens: 5, completionTokens: 0, totalTokens: 5 }),
        estimatedCostUsd: 0,
        cached: false,
        latencyMs: 5,
      }),
    );
    const searchKeyword = vi.fn(async () => [makeCandidate('k1', 0.7), makeCandidate('both', 0.6)]);
    const searchVector = vi.fn(async () => [makeCandidate('v1', 0.9), makeCandidate('both', 0.85)]);
    const rerankSpy = vi.fn(async (_q, candidates, topK) =>
      Object.freeze([...candidates].reverse().slice(0, topK)),
    );

    const retriever = createHybridRetriever({
      modelProvider: {
        name: 'ollama',
        llmModel: 'qwen2.5:7b',
        embeddingModel: 'nomic-embed-text',
        embeddingDimensions: 3,
        embed: embed as ModelProvider['embed'],
        chatText: vi.fn(),
        chatJson: vi.fn(),
      },
      searchKeyword,
      searchVector,
      reranker: { rerank: rerankSpy },
    });

    const resNoRerank = await retriever.search({
      query: 'Jane Austen',
      site: 'librivox',
      chunkProfile: 'compact',
      topK: 3,
      rerank: false,
    });

    expect(Object.isFrozen(resNoRerank)).toBe(true);
    expect(resNoRerank.reranked).toBe(false);
    expect(resNoRerank.results[0]?.id).toBe('both');
    expect(searchKeyword).toHaveBeenCalledWith(
      expect.objectContaining({ query: 'Jane Austen', site: 'librivox', chunkProfile: 'compact' }),
    );
    expect(searchVector).toHaveBeenCalledWith(
      expect.objectContaining({
        embedding: [0.1, 0.2, 0.3],
        site: 'librivox',
        chunkProfile: 'compact',
      }),
    );
    expect(rerankSpy).not.toHaveBeenCalled();

    const resWithRerank = await retriever.search({
      query: 'Jane Austen',
      topK: 2,
      rerank: true,
    });
    expect(resWithRerank.reranked).toBe(true);
    expect(rerankSpy).toHaveBeenCalledTimes(1);
    expect(resWithRerank.results).toHaveLength(2);

    await expect(retriever.search({ query: '   ' })).rejects.toThrow(/query/i);
  });
});
