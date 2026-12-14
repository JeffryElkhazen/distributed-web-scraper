import type { ModelProvider } from '@scraper/llm';
import type { ChunkProfileName } from '../chunking/types.js';
import { createLlmReranker } from './reranker.js';
import { reciprocalRankFusion } from './rrf.js';
import {
  hybridSearchInputSchema,
  type ChunkReranker,
  type ChunkSearchCandidate,
  type HybridSearchInput,
  type HybridSearchResponse,
} from './types.js';

export interface HybridRetrieverDeps {
  readonly modelProvider: ModelProvider;
  readonly searchKeyword: (input: {
    readonly query: string;
    readonly chunkProfile: ChunkProfileName;
    readonly site?: string | undefined;
    readonly limit: number;
  }) => Promise<readonly ChunkSearchCandidate[]>;
  readonly searchVector: (input: {
    readonly embedding: readonly number[];
    readonly chunkProfile: ChunkProfileName;
    readonly site?: string | undefined;
    readonly limit: number;
  }) => Promise<readonly ChunkSearchCandidate[]>;
  readonly reranker?: ChunkReranker | undefined;
}

export interface HybridRetriever {
  search(input: HybridSearchInput): Promise<HybridSearchResponse>;
}

/**
 * Combines PostgreSQL FTS keyword retrieval and pgvector semantic similarity
 * using Reciprocal Rank Fusion (RRF), with optional second-stage LLM re-ranking.
 */
export function createHybridRetriever(deps: HybridRetrieverDeps): HybridRetriever {
  const reranker = deps.reranker ?? createLlmReranker({ modelProvider: deps.modelProvider });

  return Object.freeze({
    async search(rawInput: HybridSearchInput): Promise<HybridSearchResponse> {
      const input = hybridSearchInputSchema.parse(rawInput);
      const candidateLimit = Math.max(input.topK, input.candidateLimit);

      const queryEmbedding = await deps.modelProvider.embed({
        text: input.query,
        jobType: 'rag-query-embed',
      });

      const [keywordResults, vectorResults] = await Promise.all([
        deps.searchKeyword({
          query: input.query,
          chunkProfile: input.chunkProfile,
          site: input.site,
          limit: candidateLimit,
        }),
        deps.searchVector({
          embedding: queryEmbedding.vector,
          chunkProfile: input.chunkProfile,
          site: input.site,
          limit: candidateLimit,
        }),
      ]);

      const fused = reciprocalRankFusion({
        keywordResults,
        vectorResults,
        topK: input.rerank ? candidateLimit : input.topK,
      });

      const finalResults = input.rerank
        ? await reranker.rerank(input.query, fused, input.topK)
        : fused.slice(0, input.topK);

      return Object.freeze({
        query: input.query,
        site: input.site,
        chunkProfile: input.chunkProfile,
        reranked: input.rerank && fused.length > 1,
        results: Object.freeze(finalResults),
      });
    },
  });
}
