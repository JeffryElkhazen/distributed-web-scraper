import { describe, expect, it, vi } from 'vitest';
import type { ModelProvider } from '@scraper/llm';
import {
  INSUFFICIENT_EVIDENCE_MESSAGE,
  createRagAnswerService,
  selectDiverseContextChunks,
  verifyAndNormalizeCitations,
  type HybridRetriever,
  type HybridSearchResult,
} from '../src/index.js';

function makeHybridResult(
  id: string,
  site: string,
  overrides: Partial<HybridSearchResult> = {},
): HybridSearchResult {
  return {
    id,
    documentId: `doc-${id}`,
    documentVersion: 1,
    site,
    sourceUrl: `https://${site}.example/${id}`,
    title: `Book ${id}`,
    chunkProfile: 'compact',
    chunkIndex: 0,
    headingPath: [`Book ${id}`, 'Description'],
    blockTypes: ['paragraph'],
    contentText: `Passage content for ${id} from ${site}.`,
    snippet: `Passage content for ${id}`,
    tokenCount: 15,
    keywordRank: 1,
    keywordScore: 0.75,
    vectorRank: 1,
    vectorScore: 0.88,
    rrfScore: 0.032,
    rerankScore: null,
    finalScore: 0.032,
    ...overrides,
  };
}

describe('verifyAndNormalizeCitations', () => {
  const retrieved = [
    makeHybridResult('c1', 'librivox', {
      sourceUrl: 'https://librivox.org/pride-and-prejudice-by-jane-austen/',
      contentText: 'Runtime is 11:35:22 and read by Karen Savage.',
    }),
    makeHybridResult('c2', 'standardebooks', {
      sourceUrl: 'https://standardebooks.org/ebooks/jane-austen/pride-and-prejudice',
      contentText: 'Word count is 122,189 words in the Standard Ebooks edition.',
    }),
  ];

  it('keeps valid citations, deduplicates indices, and maps authoritative source metadata', () => {
    const res = verifyAndNormalizeCitations({
      answer: 'The audiobook runs 11:35:22 [1], while the ebook has 122,189 words [2][1].',
      refused: false,
      rawCitations: [
        { sourceIndex: 1, snippet: 'Runtime is 11:35:22' },
        { sourceIndex: 1, snippet: 'Duplicate entry' },
        { sourceIndex: 2, snippet: 'Word count is 122,189 words' },
      ],
      retrievedChunks: retrieved,
    });

    expect(Object.isFrozen(res)).toBe(true);
    expect(res.refused).toBe(false);
    expect(res.removedInvalidCitations).toBe(0);
    expect(res.citations).toHaveLength(2);
    expect(res.citations[0]?.sourceUrl).toBe(
      'https://librivox.org/pride-and-prejudice-by-jane-austen/',
    );
    expect(res.citations[1]?.site).toBe('standardebooks');
  });

  it('strips unretrieved citation indices from both citations[] and inline answer markers', () => {
    const res = verifyAndNormalizeCitations({
      answer: 'Karen Savage reads it [1]. Tuition is $500 [99] and [0].',
      refused: false,
      rawCitations: [
        { sourceIndex: 1, snippet: 'read by Karen Savage' },
        { sourceIndex: 99, snippet: 'hallucinated source' },
        { sourceIndex: 0, snippet: 'zero index' },
      ],
      retrievedChunks: retrieved,
    });

    expect(res.refused).toBe(false);
    expect(res.removedInvalidCitations).toBe(4);
    expect(res.citations.map((c) => c.sourceIndex)).toEqual([1]);
    expect(res.answer).toBe('Karen Savage reads it [1]. Tuition is $500 and.');
    expect(res.answer).not.toContain('[99]');
    expect(res.answer).not.toContain('[0]');
  });

  it('hydrates valid inline markers when citations[] omits them and refuses if zero valid citations remain', () => {
    const hydrated = verifyAndNormalizeCitations({
      answer: 'The ebook has 122,189 words [2].',
      refused: false,
      rawCitations: [],
      retrievedChunks: retrieved,
    });
    expect(hydrated.refused).toBe(false);
    expect(hydrated.citations).toHaveLength(1);
    expect(hydrated.citations[0]?.sourceIndex).toBe(2);

    const forcedRefusal = verifyAndNormalizeCitations({
      answer: 'Unverified claim [42].',
      refused: false,
      rawCitations: [{ sourceIndex: 42, snippet: 'fake' }],
      retrievedChunks: retrieved,
    });
    expect(forcedRefusal.refused).toBe(true);
    expect(forcedRefusal.citations).toEqual([]);
    expect(forcedRefusal.answer).toBe(INSUFFICIENT_EVIDENCE_MESSAGE);

    const explicitRefusal = verifyAndNormalizeCitations({
      answer: 'The provided sources do not mention tuition.',
      refused: true,
      rawCitations: [{ sourceIndex: 1, snippet: 'should be cleared' }],
      retrievedChunks: retrieved,
    });
    expect(explicitRefusal.refused).toBe(true);
    expect(explicitRefusal.citations).toEqual([]);
  });
});

describe('selectDiverseContextChunks', () => {
  it('ensures cross-site representation when no single site filter is applied', () => {
    const candidates = [
      makeHybridResult('lv-1', 'librivox'),
      makeHybridResult('lv-2', 'librivox'),
      makeHybridResult('lv-3', 'librivox'),
      makeHybridResult('lv-4', 'librivox'),
      makeHybridResult('se-1', 'standardebooks'),
    ];

    const diverse = selectDiverseContextChunks(candidates, 4);
    expect(diverse).toHaveLength(4);
    expect(diverse.some((c) => c.site === 'standardebooks')).toBe(true);
    expect(diverse.some((c) => c.site === 'librivox')).toBe(true);

    const singleSite = selectDiverseContextChunks(candidates, 4, { siteFilter: 'librivox' });
    expect(singleSite.map((c) => c.id)).toEqual(['lv-1', 'lv-2', 'lv-3', 'lv-4']);
  });
});

describe('createRagAnswerService', () => {
  it('answers single-fact and multi-source questions with verified citations from multiple sites', async () => {
    const lvChunk = makeHybridResult('lv-1', 'librivox', {
      sourceUrl: 'https://librivox.org/moby-dick-by-herman-melville/',
      contentText: 'Moby-Dick on LibriVox has runtime 24:10:00 read by Stewart Wills.',
    });
    const seChunk = makeHybridResult('se-1', 'standardebooks', {
      sourceUrl: 'https://standardebooks.org/ebooks/herman-melville/moby-dick',
      contentText: 'Moby-Dick on Standard Ebooks contains 212,000 words.',
    });

    const retriever: HybridRetriever = {
      search: vi.fn(async () =>
        Object.freeze({
          query: 'How do LibriVox and Standard Ebooks represent Moby-Dick?',
          site: undefined,
          chunkProfile: 'compact' as const,
          reranked: false,
          results: Object.freeze([lvChunk, seChunk]),
        }),
      ),
    };

    const chatJson = vi.fn(async () =>
      Object.freeze({
        provider: 'ollama' as const,
        model: 'qwen2.5:7b',
        data: {
          answer:
            'LibriVox lists an audiobook runtime of 24:10:00 [1], whereas Standard Ebooks provides a 212,000-word text edition [2]. Hallucinated detail [7].',
          refused: false,
          citations: [
            { sourceIndex: 1, snippet: 'runtime 24:10:00' },
            { sourceIndex: 2, snippet: '212,000 words' },
            { sourceIndex: 7, snippet: 'not retrieved' },
          ],
        },
        rawText: '{}',
        usage: Object.freeze({ promptTokens: 120, completionTokens: 45, totalTokens: 165 }),
        estimatedCostUsd: 0,
        cached: false,
        latencyMs: 85,
      }),
    );

    const modelProvider: ModelProvider = {
      name: 'ollama',
      llmModel: 'qwen2.5:7b',
      embeddingModel: 'nomic-embed-text',
      embeddingDimensions: 768,
      embed: vi.fn(),
      chatText: vi.fn(),
      chatJson: chatJson as ModelProvider['chatJson'],
    };

    const service = createRagAnswerService({ retriever, modelProvider });
    const response = await service.ask({
      question: 'How do LibriVox and Standard Ebooks represent Moby-Dick?',
      topK: 5,
    });

    expect(Object.isFrozen(response)).toBe(true);
    expect(response.mode).toBe('rag');
    expect(response.refused).toBe(false);
    expect(response.citedSites).toEqual(['librivox', 'standardebooks']);
    expect(response.citations).toHaveLength(2);
    expect(response.removedInvalidCitations).toBe(2);
    expect(response.answer).not.toContain('[7]');
    expect(chatJson).toHaveBeenCalledTimes(1);
  });

  it('refuses before calling LLM when retrieval returns empty or weak vector-only results', async () => {
    const emptyRetriever: HybridRetriever = {
      search: vi.fn(async () =>
        Object.freeze({
          query: 'What is the tuition for CS 450?',
          site: undefined,
          chunkProfile: 'compact' as const,
          reranked: false,
          results: Object.freeze([]),
        }),
      ),
    };
    const chatJson = vi.fn();
    const modelProvider: ModelProvider = {
      name: 'ollama',
      llmModel: 'qwen2.5:7b',
      embeddingModel: 'nomic-embed-text',
      embeddingDimensions: 768,
      embed: vi.fn(),
      chatText: vi.fn(),
      chatJson,
    };

    const service = createRagAnswerService({ retriever: emptyRetriever, modelProvider });
    const emptyRes = await service.ask({ question: 'What is the tuition for CS 450?' });
    expect(emptyRes.refused).toBe(true);
    expect(emptyRes.citations).toEqual([]);
    expect(emptyRes.citedSites).toEqual([]);
    expect(chatJson).not.toHaveBeenCalled();

    const weakRetriever: HybridRetriever = {
      search: vi.fn(async () =>
        Object.freeze({
          query: 'What is the tuition?',
          site: undefined,
          chunkProfile: 'compact' as const,
          reranked: false,
          results: Object.freeze([
            makeHybridResult('weak', 'books-toscrape', {
              keywordRank: null,
              keywordScore: null,
              vectorScore: 0.15,
            }),
          ]),
        }),
      ),
    };
    const weakService = createRagAnswerService({
      retriever: weakRetriever,
      modelProvider,
      minVectorScore: 0.3,
    });
    const weakRes = await weakService.ask({ question: 'What is the tuition?' });
    expect(weakRes.refused).toBe(true);
    expect(chatJson).not.toHaveBeenCalled();

    await expect(service.ask({ question: '   ' })).rejects.toThrow(/question/i);
  });
});
