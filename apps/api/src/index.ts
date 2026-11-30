import { Redis } from 'ioredis';
import {
  createCrawl,
  createPool,
  findUserByEmail,
  getCrawlById,
  getDlqJobById,
  getDocumentById,
  getDocumentVersions,
  getRawPageById,
  listCrawls,
  listDlqJobs,
  listDocuments,
  markDlqJobRetried,
  runMigrations,
  searchDocuments,
  updateCrawlStatus,
  upsertUser,
} from '@scraper/db';
import {
  createCrawlQueue,
  enqueueCrawlJob,
  getQueueMetrics,
  purgeCrawlJobs,
  RedisCrawlCoordinator,
} from '@scraper/queue';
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
  const coordinator = new RedisCrawlCoordinator(redis);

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
  });

  await app.listen({ port: env.API_PORT, host: '0.0.0.0' });
  console.log(
    `[api] Fastify server listening on http://0.0.0.0:${env.API_PORT} (Swagger at /docs)`,
  );

  const shutdown = async (signal: string): Promise<void> => {
    console.log(`[api] received ${signal}, shutting down...`);
    await app.close();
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
