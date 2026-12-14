import { Queue, type JobsOptions } from 'bullmq';
import { z } from 'zod';
import { httpUrlSchema, siteIdSchema } from '@scraper/shared';
import { parseRedisConnection } from './crawl-queue.js';

export const RAG_INDEX_QUEUE_NAME = 'rag-index-jobs';

export const ragIndexReasonSchema = z.enum([
  'crawl_created',
  'crawl_updated',
  'manual_reindex',
  'backfill',
]);

export const ragIndexJobPayloadSchema = z.object({
  documentId: z.string().trim().min(1, 'documentId must not be empty'),
  documentVersion: z.number().int().min(1, 'documentVersion must be >= 1'),
  site: siteIdSchema,
  sourceUrl: httpUrlSchema,
  chunkProfile: z.enum(['compact', 'broad']).default('compact'),
  reason: ragIndexReasonSchema.default('crawl_created'),
});

export type RagIndexJobPayload = z.infer<typeof ragIndexJobPayloadSchema>;

/**
 * Builds a deterministic BullMQ job ID scoped to `(documentId, documentVersion, chunkProfile)`.
 */
export function buildRagIndexJobId(
  documentId: string,
  documentVersion: number,
  chunkProfile: 'compact' | 'broad',
): string {
  const safeDocId = documentId.replace(/[^a-zA-Z0-9_-]/g, '_');
  return `rag__${safeDocId}__v${documentVersion}__${chunkProfile}`;
}

export function createRagIndexQueue(redisUrl: string): Queue<RagIndexJobPayload> {
  return new Queue<RagIndexJobPayload>(RAG_INDEX_QUEUE_NAME, {
    connection: parseRedisConnection(redisUrl),
    defaultJobOptions: {
      attempts: 4,
      backoff: { type: 'custom' },
      removeOnComplete: { count: 1000 },
      removeOnFail: { count: 1000 },
    },
  });
}

export async function enqueueRagIndexJob(
  queue: Pick<Queue<RagIndexJobPayload>, 'add'>,
  payload: RagIndexJobPayload,
  options: { readonly attempts?: number; readonly forceUniqueId?: boolean } = {},
): Promise<void> {
  const validated = ragIndexJobPayloadSchema.parse(payload);
  const baseId = buildRagIndexJobId(
    validated.documentId,
    validated.documentVersion,
    validated.chunkProfile,
  );
  const jobId = options.forceUniqueId ? `${baseId}__retry_${Date.now()}` : baseId;

  const jobOptions: JobsOptions = {
    jobId,
    attempts: options.attempts ?? 4,
    backoff: { type: 'custom' },
  };

  await queue.add('index-document', validated, jobOptions);
}
