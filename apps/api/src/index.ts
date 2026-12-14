import { Redis } from 'ioredis';
import {
  createCrawl,
  createPool,
  createPostgresModelCacheStore,
  createPostgresUsageRecorder,
  findSeedNodesForQuestion,
  findUserByEmail,
  getChunkStats,
  getChunksByIds,
  getCrawlById,
  getDlqJobById,
  getDocumentById,
  getDocumentVersions,
  getKgStats,
  getModelUsageSummary,
  getRawPageById,
  importPageLinksAsKgEdges,
  listCrawls,
  listDlqJobs,
  listDocuments,
  listKgMergeAudits,
  markDlqJobRetried,
  runMigrations,
  searchChunksByKeyword,
  searchChunksByVector,
  searchDocuments,
  searchKgNodes,
  traverseKgSubgraph,
  updateCrawlStatus,
  upsertUser,
} from '@scraper/db';
import { createCachedModelProvider, createModelProvider } from '@scraper/llm';
import {
  createCrawlQueue,
  createKgExtractQueue,
  createRagIndexQueue,
  enqueueCrawlJob,
  enqueueRagIndexJob,
  getQueueMetrics,
  purgeCrawlJobs,
  RedisCrawlCoordinator,
} from '@scraper/queue';
import { createGraphRagService, createHybridRetriever, createRagAnswerService } from '@scraper/rag';
import { parseEnv } from '@scraper/shared';
import { buildApiApp } from './app.js';
import { hashPassword } from './auth/password.js';

async function main(): Promise<void> {
  const env = parseEnv(process.env);
  const pool = createPool(env.DATABASE_URL);
  await runMigrations(pool);

  // Seed admin and viewer accounts from environment variables (never hardcoded!)
  const [adminHash, viewerHash] = await Promise.all([
    hashPassword(env.ADMIN_PASSWORD),
    hashPassword(env.VIEWER_PASSWORD),
  ]);
  await Promise.all([
    upsertUser(pool, { email: env.ADMIN_EMAIL, passwordHash: adminHash, role: 'admin' }),
    upsertUser(pool, { email: env.VIEWER_EMAIL, passwordHash: viewerHash, role: 'viewer' }),
  ]);

  const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });
  const queue = createCrawlQueue(env.REDIS_URL);
  const ragIndexQueue = createRagIndexQueue(env.REDIS_URL);
  const kgExtractQueue = createKgExtractQueue(env.REDIS_URL);
  const coordinator = new RedisCrawlCoordinator(redis);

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

  const hybridRetriever = createHybridRetriever({
    modelProvider,
    searchKeyword: (input) => searchChunksByKeyword(pool, input),
    searchVector: (input) => searchChunksByVector(pool, input),
  });
  const ragAnswerService = createRagAnswerService({
    retriever: hybridRetriever,
    modelProvider,
  });
  const graphRagService = createGraphRagService({
    modelProvider,
    hybridRetriever,
    findSeedNodes: (input) => findSeedNodesForQuestion(pool, input),
    traverseSubgraph: (input) => traverseKgSubgraph(pool, input),
    getChunksByIds: (chunkIds) => getChunksByIds(pool, chunkIds),
  });

  const app = await buildApiApp({
    jwtSecret: env.JWT_SECRET,
    jobMaxAttempts: env.JOB_MAX_ATTEMPTS,
    users: {
      findByEmail: (email) => findUserByEmail(pool, email),
    },
    crawls: {
      createCrawl: (input) => createCrawl(pool, input),
      listCrawls: (limit) => listCrawls(pool, limit),
      getCrawlById: (id) => getCrawlById(pool, id),
      updateCrawlStatus: (crawlId, status) => updateCrawlStatus(pool, crawlId, status),
    },
    documents: {
      listDocuments: (filters) => listDocuments(pool, filters),
      getDocumentById: (id) => getDocumentById(pool, id),
      getDocumentVersions: (id) => getDocumentVersions(pool, id),
      getRawPageById: (id) => getRawPageById(pool, id),
      searchDocuments: (input) => searchDocuments(pool, input),
    },
    dlq: {
      listDlqJobs: (status) => listDlqJobs(pool, status),
      getDlqJobById: (id) => getDlqJobById(pool, id),
      markDlqJobRetried: (id) => markDlqJobRetried(pool, id),
    },
    queue: {
      enqueueCrawlJob: (payload, opts) => enqueueCrawlJob(queue, payload, opts),
      markUrlSeen: (crawlId, url) => coordinator.markUrlSeen(crawlId, url),
      reservePageBudget: (crawlId, maxPages) => coordinator.reservePageBudget(crawlId, maxPages),
      adjustInFlight: (crawlId, delta) => coordinator.adjustInFlight(crawlId, delta),
      markCrawlCancelled: (crawlId) => coordinator.markCrawlCancelled(crawlId),
      purgeCrawlJobs: (crawlId) => purgeCrawlJobs(queue, crawlId),
      getQueueMetrics: () => getQueueMetrics(queue),
      countActiveWorkers: () => coordinator.countActiveWorkers(),
      pingDb: async () => {
        await pool.query('SELECT 1');
        return true;
      },
      pingRedis: async () => (await redis.ping()) === 'PONG',
    },
    phase2: {
      defaultChunkProfile: env.CHUNK_PROFILE,
      jobMaxAttempts: env.JOB_MAX_ATTEMPTS,
      hybridSearch: (input) => hybridRetriever.search(input),
      askRag: (input) => ragAnswerService.ask(input),
      askGraph: (input) => graphRagService.ask(input),
      searchGraphNodes: (input) => searchKgNodes(pool, input),
      getGraphNeighbors: (input) => traverseKgSubgraph(pool, input),
      getChunkStats: () => getChunkStats(pool),
      getKgStats: () => getKgStats(pool),
      getModelUsageSummary: () => getModelUsageSummary(pool),
      getRagQueueMetrics: () => getQueueMetrics(ragIndexQueue),
      getKgQueueMetrics: () => getQueueMetrics(kgExtractQueue),
      listRecentMergeAudits: (limit) => listKgMergeAudits(pool, limit),
      enqueueRagIndexJob: (payload, opts) => enqueueRagIndexJob(ragIndexQueue, payload, opts),
      importPageLinksAsKgEdges: (limit) => importPageLinksAsKgEdges(pool, limit),
    },
  });

  await app.listen({ port: env.API_PORT, host: '0.0.0.0' });
  console.log(
    `[api] Fastify server listening on http://0.0.0.0:${env.API_PORT} (Swagger at /docs)`,
  );

  const shutdown = async (signal: string): Promise<void> => {
    console.log(`[api] received ${signal}, shutting down...`);
    await app.close();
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
  console.error('[api] fatal startup error:', err);
  process.exit(1);
});
