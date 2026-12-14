import { z } from 'zod';
import { siteIdSchema } from '@scraper/shared';
import { chunkProfileNameSchema, type ChunkProfileName } from '../chunking/types.js';

export interface ChunkSearchCandidate {
  readonly id: string;
  readonly documentId: string;
  readonly documentVersion: number;
  readonly site: string;
  readonly sourceUrl: string;
  readonly title: string;
  readonly chunkProfile: ChunkProfileName;
  readonly chunkIndex: number;
  readonly headingPath: readonly string[];
  readonly blockTypes: readonly string[];
  readonly contentText: string;
  readonly tokenCount: number;
  readonly score: number;
  readonly snippet: string;
}

export interface HybridSearchResult {
  readonly id: string;
  readonly documentId: string;
  readonly documentVersion: number;
  readonly site: string;
  readonly sourceUrl: string;
  readonly title: string;
  readonly chunkProfile: ChunkProfileName;
  readonly chunkIndex: number;
  readonly headingPath: readonly string[];
  readonly blockTypes: readonly string[];
  readonly contentText: string;
  readonly snippet: string;
  readonly tokenCount: number;
  readonly keywordRank: number | null;
  readonly keywordScore: number | null;
  readonly vectorRank: number | null;
  readonly vectorScore: number | null;
  readonly rrfScore: number;
  readonly rerankScore: number | null;
  readonly finalScore: number;
}

export const hybridSearchInputSchema = z.object({
  query: z.string().trim().min(1, 'query must not be empty'),
  site: siteIdSchema.optional(),
  chunkProfile: chunkProfileNameSchema.default('compact'),
  topK: z.number().int().min(1).max(50).default(5),
  candidateLimit: z.number().int().min(1).max(100).default(20),
  rerank: z.boolean().default(false),
});

export type HybridSearchInput = z.input<typeof hybridSearchInputSchema>;

export interface HybridSearchResponse {
  readonly query: string;
  readonly site: string | undefined;
  readonly chunkProfile: ChunkProfileName;
  readonly reranked: boolean;
  readonly results: readonly HybridSearchResult[];
}

export interface ChunkReranker {
  rerank(
    query: string,
    candidates: readonly HybridSearchResult[],
    topK: number,
  ): Promise<readonly HybridSearchResult[]>;
}
