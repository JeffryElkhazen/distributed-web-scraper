import { z } from 'zod';
import { siteIdSchema } from '@scraper/shared';
import { chunkProfileNameSchema, type ChunkProfileName } from '../chunking/types.js';
import type { HybridSearchResult } from '../retrieval/types.js';

export const INSUFFICIENT_EVIDENCE_MESSAGE =
  'I cannot answer this question because the retrieved sources do not contain enough evidence.';

export const rawRagLlmResponseSchema = z.object({
  answer: z.string().trim().min(1),
  refused: z.boolean().optional(),
  citations: z
    .array(
      z.object({
        sourceIndex: z.number().int(),
        snippet: z.string().trim().optional(),
      }),
    )
    .optional(),
});

export type RawRagLlmResponse = z.infer<typeof rawRagLlmResponseSchema>;

export const ragAskInputSchema = z.object({
  question: z.string().trim().min(1, 'question must not be empty'),
  site: siteIdSchema.optional(),
  chunkProfile: chunkProfileNameSchema.default('compact'),
  topK: z.number().int().min(1).max(20).default(6),
  rerank: z.boolean().default(false),
});

export type RagAskInput = z.input<typeof ragAskInputSchema>;

export interface VerifiedCitation {
  readonly sourceIndex: number;
  readonly chunkId: string;
  readonly documentId: string;
  readonly documentVersion: number;
  readonly site: string;
  readonly sourceUrl: string;
  readonly title: string;
  readonly snippet: string;
}

export interface CitationVerificationResult {
  readonly answer: string;
  readonly refused: boolean;
  readonly citations: readonly VerifiedCitation[];
  readonly removedInvalidCitations: number;
}

export interface RagAnswerResult {
  readonly mode: 'rag';
  readonly question: string;
  readonly answer: string;
  readonly refused: boolean;
  readonly citations: readonly VerifiedCitation[];
  readonly citedSites: readonly string[];
  readonly retrievedChunks: readonly HybridSearchResult[];
  readonly removedInvalidCitations: number;
  readonly chunkProfile: ChunkProfileName;
  readonly reranked: boolean;
}
