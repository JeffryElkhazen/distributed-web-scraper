import { z } from 'zod';
import { contentBlockSchema, httpUrlSchema, siteIdSchema } from '@scraper/shared';

export const chunkProfileNameSchema = z.enum(['compact', 'broad']);
export type ChunkProfileName = z.infer<typeof chunkProfileNameSchema>;

export const chunkConfigSchema = z.object({
  profile: chunkProfileNameSchema,
  maxTokens: z.number().int().min(40).max(4000),
  overlapSentences: z.number().int().min(0).max(10),
  splitOnHeadings: z.boolean(),
  includeHeadingPrefix: z.boolean(),
  includeSiteFieldsSummary: z.boolean(),
});

export type ChunkConfig = Readonly<z.infer<typeof chunkConfigSchema>>;

/**
 * Two named chunking presets compared in Part B evaluation:
 * - `compact`: tight, heading-scoped chunks (~220 tokens) for high precision.
 * - `broad`: larger multi-block windows (~550 tokens) for broader narrative context.
 */
export const CHUNK_PROFILES: Readonly<Record<ChunkProfileName, ChunkConfig>> = Object.freeze({
  compact: Object.freeze({
    profile: 'compact',
    maxTokens: 220,
    overlapSentences: 1,
    splitOnHeadings: true,
    includeHeadingPrefix: true,
    includeSiteFieldsSummary: true,
  }),
  broad: Object.freeze({
    profile: 'broad',
    maxTokens: 550,
    overlapSentences: 2,
    splitOnHeadings: false,
    includeHeadingPrefix: true,
    includeSiteFieldsSummary: true,
  }),
});

export const chunkableDocumentSchema = z.object({
  documentId: z.string().trim().min(1, 'documentId must not be empty'),
  documentVersion: z.number().int().min(1, 'documentVersion must be >= 1'),
  site: siteIdSchema,
  sourceUrl: httpUrlSchema,
  title: z.string().trim().min(1, 'title must not be empty'),
  blocks: z.array(contentBlockSchema).min(1, 'blocks must contain at least one block'),
  siteFields: z.record(z.unknown()).default({}),
});

export type ChunkableDocument = z.infer<typeof chunkableDocumentSchema>;

export interface DocumentChunkDraft {
  readonly documentId: string;
  readonly documentVersion: number;
  readonly site: string;
  readonly sourceUrl: string;
  readonly title: string;
  readonly chunkProfile: ChunkProfileName;
  readonly chunkIndex: number;
  readonly headingPath: readonly string[];
  readonly blockTypes: readonly string[];
  readonly text: string;
  readonly tokenCount: number;
  readonly contentHash: string;
}
