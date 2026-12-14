import { Queue, type JobsOptions } from 'bullmq';
import { z } from 'zod';
import { httpUrlSchema, siteIdSchema } from '@scraper/shared';
import { parseRedisConnection } from './crawl-queue.js';

export const KG_EXTRACT_QUEUE_NAME = 'kg-extract-jobs';

export const kgExtractJobPayloadSchema = z.object({
  documentId: z.string().trim().min(1, 'documentId must not be empty'),
  documentVersion: z.number().int().min(1, 'documentVersion must be >= 1'),
  chunkId: z.string().trim().min(1, 'chunkId must not be empty'),
  site: siteIdSchema,
  sourceUrl: httpUrlSchema,
  chunkProfile: z.enum(['compact', 'broad']).default('compact'),
});

export type KgExtractJobPayload = z.infer<typeof kgExtractJobPayloadSchema>;

/**
 * Builds a deterministic BullMQ job ID scoped to `(documentId, documentVersion, chunkId)`.
 */
export function buildKgExtractJobId(
  documentId: string,
  documentVersion: number,
  chunkId: string,
): string {
  const safeDoc = documentId.replace(/[^a-zA-Z0-9_-]/g, '_');
  const safeChunk = chunkId.replace(/[^a-zA-Z0-9_-]/g, '_');
  return `kg__${safeDoc}__v${documentVersion}__${safeChunk}`;
}

export function createKgExtractQueue(redisUrl: string): Queue<KgExtractJobPayload> {
  return new Queue<KgExtractJobPayload>(KG_EXTRACT_QUEUE_NAME, {
    connection: parseRedisConnection(redisUrl),
    defaultJobOptions: {
      attempts: 4,
      backoff: { type: 'custom' },
      removeOnComplete: { count: 1000 },
      removeOnFail: { count: 1000 },
    },
  });
}

export async function enqueueKgExtractJob(
  queue: Pick<Queue<KgExtractJobPayload>, 'add'>,
  payload: KgExtractJobPayload,
  options: { readonly attempts?: number; readonly forceUniqueId?: boolean } = {},
): Promise<void> {
  const validated = kgExtractJobPayloadSchema.parse(payload);
  const baseId = buildKgExtractJobId(
    validated.documentId,
    validated.documentVersion,
    validated.chunkId,
  );
  const jobId = options.forceUniqueId ? `${baseId}__retry_${Date.now()}` : baseId;

  const jobOptions: JobsOptions = {
    jobId,
    attempts: options.attempts ?? 4,
    backoff: { type: 'custom' },
  };

  await queue.add('extract-kg-chunk', validated, jobOptions);
}
