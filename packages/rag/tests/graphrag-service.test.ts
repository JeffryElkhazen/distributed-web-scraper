import { describe, expect, it, vi } from 'vitest';
import type { ModelProvider } from '@scraper/llm';
import {
  INSUFFICIENT_EVIDENCE_MESSAGE,
  createGraphRagService,
  normalizeQuestionForEntityLookup,
  type ChunkSearchCandidate,
  type GraphSubgraph,
  type HybridRetriever,
} from '../src/index.js';

function makeChunkCandidate(
  id: string,
  site: string,
  sourceUrl: string,
  contentText: string,
): ChunkSearchCandidate {
  return {
    id,
    documentId: `doc-${id}`,
    documentVersion: 1,
    site,
    sourceUrl,
    title: 'Pride and Prejudice',
    chunkProfile: 'compact',
    chunkIndex: 0,
    headingPath: ['Pride and Prejudice'],
    blockTypes: ['metadata'],
    contentText,
    tokenCount: 15,
    score: 1,
    snippet: contentText,
  };
}

const sampleSubgraph: GraphSubgraph = {
  seedNodeIds: ['10'],
  depth: 2,
  nodes: [
    { id: '10', type: 'Author', key: 'author:jane-austen', name: 'Jane Austen', props: {} },
    {
      id: '42',
      type: 'Book',
      key: 'book:pride-and-prejudice',
      name: 'Pride and Prejudice',
      props: {},
    },
    { id: '77', type: 'Narrator', key: 'narrator:karen-savage', name: 'Karen Savage', props: {} },
  ],
  edges: [
    {
      id: '100',
      type: 'WROTE',
      srcId: '10',
      dstId: '42',
      props: { role: 'author' },
      hop: 1,
      evidence: [
        {
          documentId: 'doc-se',
          documentVersion: 1,
          chunkId: 'chunk-se',
          sourceUrl: 'https://standardebooks.org/ebooks/jane-austen/pride-and-prejudice',
          span: 'by Jane Austen',
        },
      ],
    },
    {
      id: '101',
      type: 'NARRATED',
      srcId: '77',
      dstId: '42',
      props: { chapterCount: 61 },
      hop: 2,
      evidence: [
        {
          documentId: 'doc-lv',
          documentVersion: 1,
          chunkId: 'chunk-lv',
          sourceUrl: 'https://librivox.org/pride-and-prejudice-by-jane-austen/',
          span: 'readers: Karen Savage',
        },
      ],
    },
  ],
};

describe('normalizeQuestionForEntityLookup', () => {
  it('strips accents and punctuation cleanly for kg_alias matching', () => {
    expect(normalizeQuestionForEntityLookup('Who narrated Pride & Prejudice by Jane Austen?')).toBe(
      'who narrated pride and prejudice by jane austen',
    );
  });
});

describe('createGraphRagService', () => {
  it('traverses 2+ hops, hydrates supporting chunks, cites sources, strips invalid [N], and returns subgraph', async () => {
    const seChunk = makeChunkCandidate(
      'chunk-se',
      'standardebooks',
      'https://standardebooks.org/ebooks/jane-austen/pride-and-prejudice',
      'Jane Austen wrote Pride and Prejudice (122,189 words).',
    );
    const lvChunk = makeChunkCandidate(
      'chunk-lv',
      'librivox',
      'https://librivox.org/pride-and-prejudice-by-jane-austen/',
      'Pride and Prejudice audiobook was read by Karen Savage.',
    );

    const seedNode = sampleSubgraph.nodes[0];
    const findSeedNodes = vi.fn(async () => (seedNode ? [seedNode] : []));
    const traverseSubgraph = vi.fn(async () => sampleSubgraph);
    const getChunksByIds = vi.fn(async () => [seChunk, lvChunk]);

    const hybridRetriever: HybridRetriever = {
      search: vi.fn(async () =>
        Object.freeze({
          query: 'Who narrated Pride and Prejudice?',
          site: undefined,
          chunkProfile: 'compact' as const,
          reranked: false,
          results: Object.freeze([]),
        }),
      ),
    };

    const chatJson = vi.fn(async () =>
      Object.freeze({
        provider: 'ollama' as const,
        model: 'qwen2.5:7b',
        data: {
          answer:
            'Jane Austen wrote Pride and Prejudice [1], and Karen Savage narrated the LibriVox edition [2]. Unverified [9].',
          refused: false,
          citations: [
            { sourceIndex: 1, snippet: 'Jane Austen wrote Pride and Prejudice' },
            { sourceIndex: 2, snippet: 'read by Karen Savage' },
            { sourceIndex: 9, snippet: 'hallucinated' },
          ],
        },
        rawText: '{}',
        usage: Object.freeze({ promptTokens: 140, completionTokens: 45, totalTokens: 185 }),
        estimatedCostUsd: 0,
        cached: false,
        latencyMs: 65,
      }),
    );

    const modelProvider: ModelProvider = {
      name: 'ollama',
      llmModel: 'qwen2.5:7b',
      embeddingModel: 'nomic-embed-text',
      embeddingDimensions: 768,
      embed: vi.fn(async () =>
        Object.freeze({
          provider: 'ollama' as const,
          model: 'nomic-embed-text',
          dimensions: 3,
          vector: Object.freeze([0.1, 0.2, 0.3]),
          usage: Object.freeze({ promptTokens: 8, completionTokens: 0, totalTokens: 8 }),
          estimatedCostUsd: 0,
          cached: false,
          latencyMs: 5,
        }),
      ) as ModelProvider['embed'],
      chatText: vi.fn(),
      chatJson: chatJson as ModelProvider['chatJson'],
    };

    const service = createGraphRagService({
      modelProvider,
      hybridRetriever,
      findSeedNodes,
      traverseSubgraph,
      getChunksByIds,
    });

    const result = await service.ask({
      question: 'Who wrote and narrated Pride and Prejudice?',
      depth: 2,
      includeLinkEdges: true,
    });

    expect(Object.isFrozen(result)).toBe(true);
    expect(result.mode).toBe('graph');
    expect(result.refused).toBe(false);
    expect(result.citedSites).toEqual(['standardebooks', 'librivox']);
    expect(result.citations).toHaveLength(2);
    expect(result.removedInvalidCitations).toBe(2);
    expect(result.answer).not.toContain('[9]');
    expect(result.subgraph.nodes).toHaveLength(3);
    expect(result.subgraph.edges).toHaveLength(2);
    expect(traverseSubgraph).toHaveBeenCalledWith(
      expect.objectContaining({ maxDepth: 2, includeLinkEdges: true }),
    );
  });

  it('refuses cleanly without LLM call when neither graph nor hybrid chunks have evidence', async () => {
    const chatJson = vi.fn();
    const service = createGraphRagService({
      modelProvider: {
        name: 'ollama',
        llmModel: 'qwen2.5:7b',
        embeddingModel: 'nomic-embed-text',
        embeddingDimensions: 768,
        embed: vi.fn(async () =>
          Object.freeze({
            provider: 'ollama' as const,
            model: 'nomic-embed-text',
            dimensions: 3,
            vector: Object.freeze([0.1, 0.2, 0.3]),
            usage: Object.freeze({ promptTokens: 5, completionTokens: 0, totalTokens: 5 }),
            estimatedCostUsd: 0,
            cached: false,
            latencyMs: 3,
          }),
        ) as ModelProvider['embed'],
        chatText: vi.fn(),
        chatJson,
      },
      hybridRetriever: {
        search: vi.fn(async () =>
          Object.freeze({
            query: 'tuition?',
            site: undefined,
            chunkProfile: 'compact' as const,
            reranked: false,
            results: Object.freeze([]),
          }),
        ),
      },
      findSeedNodes: vi.fn(async () => []),
      traverseSubgraph: vi.fn(async () => ({
        seedNodeIds: [],
        depth: 2,
        nodes: [],
        edges: [],
      })),
      getChunksByIds: vi.fn(async () => []),
    });

    const refusal = await service.ask({ question: 'What is the tuition for CS 450?' });
    expect(refusal.refused).toBe(true);
    expect(refusal.answer).toBe(INSUFFICIENT_EVIDENCE_MESSAGE);
    expect(refusal.citations).toEqual([]);
    expect(refusal.subgraph.edges).toEqual([]);
    expect(chatJson).not.toHaveBeenCalled();

    await expect(service.ask({ question: '   ' })).rejects.toThrow(/question/i);
  });
});
