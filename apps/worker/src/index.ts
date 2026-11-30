import { hostname } from 'node:os';
import { UnrecoverableError, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import {
  createPool,
  getDocumentCacheHeaders,
  incrementCrawlCounters,
  markDlqJobResolved,
  markMissingDocumentsRemoved,
  runMigrations,
  savePageLinks,
  saveRawPage,
  touchDocumentUnchanged,
  updateCrawlStatus,
  upsertDlqJob,
  upsertVersionedDocument,
} from '@scraper/db';
import {
  CRAWL_QUEUE_NAME,
  createCrawlQueue,
  createCustomBackoffStrategy,
  enqueueCrawlJob,
  parseRedisConnection,
  RedisCrawlCoordinator,
  RedisRobotsCache,
  RedisTokenBucketRunner,
  type CrawlJobPayload,
} from '@scraper/queue';
import {
  DistributedDomainRateLimiter,
  getSiteConfig,
  HttpFetcher,
  PlaywrightFetcher,
  RobotsService,
} from '@scraper/scraper';
import { parseEnv } from '@scraper/shared';
import { PermanentFetchError } from './errors.js';
import { handleExhaustedJob, processCrawlJob, type WorkerJobDeps } from './job-processor.js';

async function main(): Promise<void> {
  const env = parseEnv(process.env);
  const workerId = hostname();

  const pool = createPool(env.DATABASE_URL);
  await runMigrations(pool);

  const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });
  const queue = createCrawlQueue(env.REDIS_URL);

  const coordinator = new RedisCrawlCoordinator(redis);
  const robotsService = new RobotsService({
    cache: new RedisRobotsCache(redis),
    userAgent: env.CRAWLER_USER_AGENT,
  });
  const rateLimiter = new DistributedDomainRateLimiter({
    runner: new RedisTokenBucketRunner(redis),
  });
  const httpFetcher = new HttpFetcher({
    userAgent: env.CRAWLER_USER_AGENT,
    timeoutMs: env.REQUEST_TIMEOUT_MS,
  });
  const playwrightFetcher = new PlaywrightFetcher({
    userAgent: env.CRAWLER_USER_AGENT,
    timeoutMs: env.REQUEST_TIMEOUT_MS,
  });

  const deps: WorkerJobDeps = {
    robotsService,
    rateLimiter,
    httpFetcher,
    playwrightFetcher,
    coordinator,
    enqueueChildJob: (child) => enqueueCrawlJob(queue, child, { attempts: env.JOB_MAX_ATTEMPTS }),
    dbOps: {
      getDocumentCacheHeaders: (url) => getDocumentCacheHeaders(pool, url),
      saveRawPage: (input) => saveRawPage(pool, input),
      upsertVersionedDocument: (input) => upsertVersionedDocument(pool, input),
      touchDocumentUnchanged: (url, crawlId) => touchDocumentUnchanged(pool, url, crawlId),
      savePageLinks: (input) => savePageLinks(pool, input),
      incrementCrawlCounters: (crawlId, deltas) => incrementCrawlCounters(pool, crawlId, deltas),
      markMissingDocumentsRemoved: (site, crawlId) =>
        markMissingDocumentsRemoved(pool, site, crawlId),
      updateCrawlStatus: (crawlId, status) => updateCrawlStatus(pool, crawlId, status),
      upsertDlqJob: (input) => upsertDlqJob(pool, input),
      markDlqJobResolved: (crawlId, url) => markDlqJobResolved(pool, crawlId, url),
    },
    extractSiteFields: (site, $) => getSiteConfig(site).extractSiteFields($),
    shouldFollowLink: (site, url) => getSiteConfig(site).shouldFollowLink?.(url) ?? true,
    log: {
      info: (msg) => console.log(`[worker:${workerId}] ${msg}`),
      warn: (msg) => console.warn(`[worker:${workerId}] ${msg}`),
      error: (msg) => console.error(`[worker:${workerId}] ${msg}`),
    },
  };

  await coordinator.recordWorkerHeartbeat(workerId, 15);
  const heartbeatTimer = setInterval(() => {
    void coordinator.recordWorkerHeartbeat(workerId, 15).catch((err: unknown) => {
      console.error(`[worker:${workerId}] heartbeat failed:`, err);
    });
  }, 5_000);

  const bullWorker = new Worker<CrawlJobPayload>(
    CRAWL_QUEUE_NAME,
    async (job) => {
      try {
        return await processCrawlJob(job.data, deps);
      } catch (err: unknown) {
        if (err instanceof PermanentFetchError) {
          throw new UnrecoverableError(err.message);
        }
        throw err;
      }
    },
    {
      connection: parseRedisConnection(env.REDIS_URL),
      concurrency: env.WORKER_CONCURRENCY,
      lockDuration: 30_000,
      stalledInterval: 5_000,
      maxStalledCount: 3,
      settings: {
        backoffStrategy: createCustomBackoffStrategy(),
      },
    },
  );

  bullWorker.on('failed', (job, err) => {
    if (!job) {
      return;
    }
    const maxAttempts = job.opts.attempts ?? env.JOB_MAX_ATTEMPTS;
    const isFinalAttempt = err instanceof UnrecoverableError || job.attemptsMade >= maxAttempts;

    if (isFinalAttempt) {
      void handleExhaustedJob(job.data, job.attemptsMade, err.message, deps).catch(
        (dlqErr: unknown) => {
          console.error(`[worker:${workerId}] DLQ write failed:`, dlqErr);
        },
      );
    } else {
      console.warn(
        `[worker:${workerId}] attempt ${job.attemptsMade}/${maxAttempts} failed for ${job.data.url}: ${err.message}`,
      );
    }
  });

  console.log(
    `[worker:${workerId}] ready (queue=${CRAWL_QUEUE_NAME}, concurrency=${env.WORKER_CONCURRENCY}, maxAttempts=${env.JOB_MAX_ATTEMPTS})`,
  );

  const shutdown = async (signal: string): Promise<void> => {
    console.log(`[worker:${workerId}] received ${signal}, shutting down gracefully...`);
    clearInterval(heartbeatTimer);
    await bullWorker.close();
    await playwrightFetcher.close();
    await httpFetcher.close();
    await queue.close();
    await redis.quit();
    await pool.end();
    process.exit(0);
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

void main().catch((err: unknown) => {
  console.error('[worker] fatal startup error:', err);
  process.exit(1);
});
