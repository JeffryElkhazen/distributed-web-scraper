import { createHash } from 'node:crypto';
import { Queue, type ConnectionOptions, type JobsOptions } from 'bullmq';
import { z } from 'zod';
import { computeRetryDelayMs } from '@scraper/scraper';
import { crawlModeSchema, httpUrlSchema, siteIdSchema } from '@scraper/shared';

export const CRAWL_QUEUE_NAME = 'crawl-jobs';

export const crawlJobPayloadSchema = z.object({
  crawlId: z.string().min(1),
  site: siteIdSchema,
  mode: crawlModeSchema,
  url: httpUrlSchema,
  depth: z.number().int().min(0),
  maxDepth: z.number().int().min(0),
  maxPages: z.number().int().min(1),
  allowedDomain: z.string().min(1),
  fetchMode: z.enum(['http', 'playwright']),
  rateLimitRps: z.number().positive(),
  waitForSelector: z.string().min(1).optional(),
});

export type CrawlJobPayload = z.infer<typeof crawlJobPayloadSchema>;

export function buildCrawlJobId(crawlId: string, normalizedUrl: string): string {
  const urlHash = createHash('sha256').update(normalizedUrl).digest('hex').slice(0, 24);
  const safeCrawlId = crawlId.replace(/[^a-zA-Z0-9_-]/g, '_');
  return `${safeCrawlId}__${urlHash}`;
}

export function encodeRetryAfterError(message: string, retryAfter?: string): string {
  return retryAfter ? `${message} [retryAfter=${retryAfter}]` : message;
}

export function extractRetryAfterFromError(message: string): string | undefined {
  const match = /\[retryAfter=([^\]]+)\]/.exec(message);
  return match?.[1];
}

export function createCustomBackoffStrategy(
  random: () => number = Math.random,
): (attemptsMade: number, _type?: string, err?: Error) => number {
  return (attemptsMade: number, _type?: string, err?: Error): number => {
    const retryAfterHeader = err ? extractRetryAfterFromError(err.message) : undefined;
    return computeRetryDelayMs({
      attempt: attemptsMade,
      baseDelayMs: 1000,
      maxDelayMs: 60_000,
      retryAfterHeader,
      random,
    });
  };
}

export function parseRedisConnection(redisUrl: string): ConnectionOptions {
  const parsed = new URL(redisUrl);
  return {
    host: parsed.hostname,
    port: parsed.port ? Number(parsed.port) : 6379,
    password: parsed.password || undefined,
    maxRetriesPerRequest: null,
  };
}

export function createCrawlQueue(redisUrl: string): Queue<CrawlJobPayload> {
  return new Queue<CrawlJobPayload>(CRAWL_QUEUE_NAME, {
    connection: parseRedisConnection(redisUrl),
    defaultJobOptions: {
      attempts: 4,
      backoff: { type: 'custom' },
      removeOnComplete: { count: 1000 },
      removeOnFail: { count: 1000 },
    },
  });
}

export async function enqueueCrawlJob(
  queue: Pick<Queue<CrawlJobPayload>, 'add'>,
  payload: CrawlJobPayload,
  options: { readonly attempts?: number; readonly forceUniqueId?: boolean } = {},
): Promise<void> {
  const validated = crawlJobPayloadSchema.parse(payload);
  const jobId = options.forceUniqueId
    ? `${buildCrawlJobId(validated.crawlId, validated.url)}__retry_${Date.now()}`
    : buildCrawlJobId(validated.crawlId, validated.url);

  const jobOptions: JobsOptions = {
    jobId,
    attempts: options.attempts ?? 4,
    backoff: { type: 'custom' },
  };

  await queue.add('crawl-page', validated, jobOptions);
}

export async function purgeCrawlJobs(
  queue: Pick<Queue<CrawlJobPayload>, 'getJobs'>,
  crawlId: string,
): Promise<number> {
  const jobs = await queue.getJobs(['waiting', 'delayed', 'prioritized']);
  let removed = 0;
  for (const job of jobs) {
    if (job.data.crawlId !== crawlId) {
      continue;
    }
    try {
      await job.remove();
      removed += 1;
    } catch {
      // Ignore race if a worker already locked/claimed the job.
    }
  }
  return removed;
}

export interface QueueMetrics {
  readonly waiting: number;
  readonly active: number;
  readonly delayed: number;
  readonly failed: number;
  readonly completed: number;
}

export async function getQueueMetrics(
  queue: Pick<Queue<CrawlJobPayload>, 'getJobCounts'>,
): Promise<QueueMetrics> {
  const counts = await queue.getJobCounts('waiting', 'active', 'delayed', 'failed', 'completed');
  return Object.freeze({
    waiting: counts['waiting'] ?? 0,
    active: counts['active'] ?? 0,
    delayed: counts['delayed'] ?? 0,
    failed: counts['failed'] ?? 0,
    completed: counts['completed'] ?? 0,
  });
}
