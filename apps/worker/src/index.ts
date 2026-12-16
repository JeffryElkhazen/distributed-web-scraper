import { hostname } from 'node:os';
import { UnrecoverableError, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import {
  addKgAlias,
  createPool,
  createPostgresModelCacheStore,
  createPostgresUsageRecorder,
  deactivateDocumentChunks,
  deactivateRemovedDocumentChunks,
  findKgNodesByTypeAndSurname,
  getActiveChunksForDocument,
  getDocumentById,
  getDocumentCacheHeaders,
  incrementCrawlCounters,
  insertKgEvidence,
  markDlqJobResolved,
  markMissingDocumentsRemoved,
  pruneRemovedDocumentKgEvidence,
  pruneStaleDocumentKgEvidence,
  recordKgMergeAudit,
  replaceDocumentChunks,
  runMigrations,
  savePageLinks,
  saveRawPage,
  touchDocumentUnchanged,
  updateCrawlStatus,
  upsertDlqJob,
  upsertKgEdge,
  upsertKgNode,
  upsertVersionedDocument,
} from '@scraper/db';
import { createCachedModelProvider, createModelProvider, ModelProviderError } from '@scraper/llm';
import {
  CRAWL_QUEUE_NAME,
  createCrawlQueue,
  createCustomBackoffStrategy,
  createKgExtractQueue,
  createRagIndexQueue,
  enqueueCrawlJob,
  enqueueKgExtractJob,
  enqueueRagIndexJob,
  KG_EXTRACT_QUEUE_NAME,
  parseRedisConnection,
  RAG_INDEX_QUEUE_NAME,
  RedisCrawlCoordinator,
  RedisRobotsCache,
  RedisTokenBucketRunner,
  type CrawlJobPayload,
  type KgExtractJobPayload,
  type RagIndexJobPayload,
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
import {
  handleExhaustedKgExtractJob,
  processKgExtractJob,
  type KgExtractWorkerDeps,
} from './kg-extract-processor.js';
import {
  handleExhaustedRagIndexJob,
  processRagIndexJob,
  type RagIndexWorkerDeps,
} from './rag-index-processor.js';

async function main(): Promise<void> {
  const env = parseEnv(process.env);
  const workerId = hostname();

  const pool = createPool(env.DATABASE_URL);
  await runMigrations(pool);

  const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });
  const queue = createCrawlQueue(env.REDIS_URL);
  const ragIndexQueue = createRagIndexQueue(env.REDIS_URL);
  const kgExtractQueue = createKgExtractQueue(env.REDIS_URL);

  const rawModelProvider = createModelProvider({
    provider: env.LLM_PROVIDER,
    ollamaBaseUrl: env.OLLAMA_BASE_URL,
    openaiBaseUrl: env.OPENAI_BASE_URL,
    openaiApiKey: env.OPENAI_API_KEY,
    llmModel: env.LLM_MODEL,
    embeddingModel: env.EMBEDDING_MODEL,
    embeddingDimensions: env.EMBEDDING_DIMENSIONS,
    timeoutMs: env.LLM_TIMEOUT_MS,
  });
  const modelProvider = createCachedModelProvider({
    provider: rawModelProvider,
    cacheStore: createPostgresModelCacheStore(pool),
    usageLedger: createPostgresUsageRecorder(pool),
  });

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
    enqueueRagIndexJob: (ragJob) =>
      enqueueRagIndexJob(ragIndexQueue, ragJob, { attempts: env.JOB_MAX_ATTEMPTS }),
    deactivateRemovedChunks: (site) => deactivateRemovedDocumentChunks(pool, site),
    chunkProfile: env.CHUNK_PROFILE,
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

  const ragIndexDeps: RagIndexWorkerDeps = {
    modelProvider,
    enqueueKgExtractJob: (kgJob) =>
      enqueueKgExtractJob(kgExtractQueue, kgJob, { attempts: env.JOB_MAX_ATTEMPTS }),
    dbOps: {
      getDocumentById: (docId) => getDocumentById(pool, docId),
      replaceDocumentChunks: (input) => replaceDocumentChunks(pool, input),
      deactivateDocumentChunks: (docId) => deactivateDocumentChunks(pool, docId),
      getActiveChunksForDocument: (docId, profile) =>
        getActiveChunksForDocument(pool, docId, profile),
      pruneStaleDocumentKgEvidence: (input) => pruneStaleDocumentKgEvidence(pool, input),
      pruneRemovedDocumentKgEvidence: (docId) => pruneRemovedDocumentKgEvidence(pool, docId),
      upsertDlqJob: (input) => upsertDlqJob(pool, input),
    },
    log: {
      info: (msg) => console.log(`[worker:${workerId}] ${msg}`),
      warn: (msg) => console.warn(`[worker:${workerId}] ${msg}`),
      error: (msg) => console.error(`[worker:${workerId}] ${msg}`),
    },
  };

  const ragWorker = new Worker<RagIndexJobPayload>(
    RAG_INDEX_QUEUE_NAME,
    async (job) => {
      try {
        return await processRagIndexJob(job.data, ragIndexDeps);
      } catch (err: unknown) {
        if (err instanceof ModelProviderError && !err.retryable) {
          throw new UnrecoverableError(err.message);
        }
        throw err;
      }
    },
    {
      connection: parseRedisConnection(env.REDIS_URL),
      concurrency: Math.max(1, Math.min(2, env.WORKER_CONCURRENCY)),
      lockDuration: 120_000,
      stalledInterval: 15_000,
      maxStalledCount: 3,
      settings: {
        backoffStrategy: createCustomBackoffStrategy(),
      },
    },
  );

  ragWorker.on('failed', (job, err) => {
    if (!job) {
      return;
    }
    const maxAttempts = job.opts.attempts ?? env.JOB_MAX_ATTEMPTS;
    const isFinalAttempt = err instanceof UnrecoverableError || job.attemptsMade >= maxAttempts;

    if (isFinalAttempt) {
      void handleExhaustedRagIndexJob(job.data, job.attemptsMade, err.message, ragIndexDeps).catch(
        (dlqErr: unknown) => {
          console.error(`[worker:${workerId}] RAG DLQ write failed:`, dlqErr);
        },
      );
    } else {
      console.warn(
        `[worker:${workerId}] rag-index attempt ${job.attemptsMade}/${maxAttempts} failed for ${job.data.sourceUrl}: ${err.message}`,
      );
    }
  });

  console.log(
    `[worker:${workerId}] rag-index ready (queue=${RAG_INDEX_QUEUE_NAME}, provider=${env.LLM_PROVIDER}, profile=${env.CHUNK_PROFILE})`,
  );

  const kgExtractDeps: KgExtractWorkerDeps = {
    modelProvider,
    dbOps: {
      getDocumentById: (docId) => getDocumentById(pool, docId),
      getActiveChunksForDocument: (docId, profile) =>
        getActiveChunksForDocument(pool, docId, profile),
      upsertKgNode: (input) => upsertKgNode(pool, input),
      addKgAlias: (input) => addKgAlias(pool, input),
      upsertKgEdge: (input) => upsertKgEdge(pool, input),
      insertKgEvidence: (input) => insertKgEvidence(pool, input),
      findKgNodesByTypeAndSurname: (type, surname) =>
        findKgNodesByTypeAndSurname(pool, type, surname),
      recordKgMergeAudit: (input) => recordKgMergeAudit(pool, input),
      upsertDlqJob: (input) => upsertDlqJob(pool, input),
    },
    log: {
      info: (msg) => console.log(`[worker:${workerId}] ${msg}`),
      warn: (msg) => console.warn(`[worker:${workerId}] ${msg}`),
      error: (msg) => console.error(`[worker:${workerId}] ${msg}`),
    },
  };

  const kgWorker = new Worker<KgExtractJobPayload>(
    KG_EXTRACT_QUEUE_NAME,
    async (job) => {
      try {
        return await processKgExtractJob(job.data, kgExtractDeps);
      } catch (err: unknown) {
        if (err instanceof ModelProviderError && !err.retryable) {
          throw new UnrecoverableError(err.message);
        }
        throw err;
      }
    },
    {
      connection: parseRedisConnection(env.REDIS_URL),
      concurrency: 2,
      lockDuration: 120_000,
      stalledInterval: 15_000,
      maxStalledCount: 3,
      settings: {
        backoffStrategy: createCustomBackoffStrategy(),
      },
    },
  );

  kgWorker.on('failed', (job, err) => {
    if (!job) {
      return;
    }
    const maxAttempts = job.opts.attempts ?? env.JOB_MAX_ATTEMPTS;
    const isFinalAttempt = err instanceof UnrecoverableError || job.attemptsMade >= maxAttempts;

    if (isFinalAttempt) {
      void handleExhaustedKgExtractJob(
        job.data,
        job.attemptsMade,
        err.message,
        kgExtractDeps,
      ).catch((dlqErr: unknown) => {
        console.error(`[worker:${workerId}] KG DLQ write failed:`, dlqErr);
      });
    } else {
      console.warn(
        `[worker:${workerId}] kg-extract attempt ${job.attemptsMade}/${maxAttempts} failed for ${job.data.sourceUrl}: ${err.message}`,
      );
    }
  });

  console.log(`[worker:${workerId}] kg-extract ready (queue=${KG_EXTRACT_QUEUE_NAME})`);

  const shutdown = async (signal: string): Promise<void> => {
    console.log(`[worker:${workerId}] received ${signal}, shutting down gracefully...`);
    clearInterval(heartbeatTimer);
    await kgWorker.close();
    await ragWorker.close();
    await bullWorker.close();
    await playwrightFetcher.close();
    await httpFetcher.close();
    await kgExtractQueue.close();
    await ragIndexQueue.close();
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
