import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import cors from '@fastify/cors';
import jwt from '@fastify/jwt';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import { z } from 'zod';
import type {
  CrawlRecord,
  CreateCrawlInput,
  DlqJobRecord,
  DocumentDetailRow,
  DocumentSummaryRow,
  DocumentVersionRow,
  PaginatedResult,
  RawPageRow,
  SearchResultRow,
  UserRecord,
} from '@scraper/db';
import type { CrawlJobPayload, QueueMetrics } from '@scraper/queue';
import { getSiteConfig, listSiteConfigs, normalizeUrl } from '@scraper/scraper';
import {
  crawlModeSchema,
  documentStatusSchema,
  siteIdSchema,
  type CrawlStatus,
  type SiteId,
  type UserRole,
} from '@scraper/shared';
import { verifyPassword } from './auth/password.js';
import { registerPhase2Routes, type Phase2ApiDeps } from './routes/phase2-routes.js';

interface JwtPayload {
  readonly sub: string;
  readonly email: string;
  readonly role: UserRole;
}

export interface ApiDeps {
  readonly jwtSecret: string;
  readonly jobMaxAttempts: number;
  readonly users: {
    findByEmail(email: string): Promise<UserRecord | null>;
  };
  readonly crawls: {
    createCrawl(input: CreateCrawlInput): Promise<CrawlRecord>;
    listCrawls(limit?: number): Promise<readonly CrawlRecord[]>;
    getCrawlById(id: string): Promise<CrawlRecord | null>;
    updateCrawlStatus(crawlId: string, status: CrawlStatus): Promise<void>;
  };
  readonly documents: {
    listDocuments(filters: {
      readonly site?: string | undefined;
      readonly status?: 'active' | 'removed' | undefined;
      readonly page?: number;
      readonly pageSize?: number;
    }): Promise<PaginatedResult<DocumentSummaryRow>>;
    getDocumentById(id: string): Promise<DocumentDetailRow | null>;
    getDocumentVersions(id: string): Promise<readonly DocumentVersionRow[]>;
    getRawPageById(id: string): Promise<RawPageRow | null>;
    searchDocuments(input: {
      readonly query: string;
      readonly site?: string | undefined;
      readonly page?: number;
      readonly pageSize?: number;
    }): Promise<readonly SearchResultRow[]>;
  };
  readonly dlq: {
    listDlqJobs(status?: 'failed' | 'retried' | 'resolved'): Promise<readonly DlqJobRecord[]>;
    getDlqJobById(id: string): Promise<DlqJobRecord | null>;
    markDlqJobRetried(id: string): Promise<DlqJobRecord | null>;
  };
  readonly queue: {
    enqueueCrawlJob(
      payload: CrawlJobPayload,
      options?: { readonly attempts?: number; readonly forceUniqueId?: boolean },
    ): Promise<void>;
    markUrlSeen(crawlId: string, url: string): Promise<boolean>;
    reservePageBudget(crawlId: string, maxPages: number): Promise<boolean>;
    adjustInFlight(crawlId: string, delta: number): Promise<number>;
    markCrawlCancelled(crawlId: string): Promise<void>;
    purgeCrawlJobs(crawlId: string): Promise<number>;
    getQueueMetrics(): Promise<QueueMetrics>;
    countActiveWorkers(): Promise<number>;
    pingDb(): Promise<boolean>;
    pingRedis(): Promise<boolean>;
  };
  readonly phase2?: Phase2ApiDeps | undefined;
}

const loginBodySchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

const startCrawlBodySchema = z.object({
  site: siteIdSchema,
  mode: crawlModeSchema.default('full'),
  maxDepth: z.coerce.number().int().min(0).max(50).optional(),
  maxPages: z.coerce.number().int().min(1).max(2000).optional(),
  rateLimitRps: z.coerce.number().positive().max(100).optional(),
});

const listDocsQuerySchema = z.object({
  site: siteIdSchema.optional(),
  status: documentStatusSchema.optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

const searchQuerySchema = z.object({
  q: z.string().trim().min(1, 'Search query q must not be empty'),
  site: siteIdSchema.optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

export async function buildApiApp(deps: ApiDeps): Promise<FastifyInstance> {
  const app = Fastify({ logger: false });

  await app.register(cors, { origin: true });
  await app.register(jwt, { secret: deps.jwtSecret });

  await app.register(swagger, {
    openapi: {
      openapi: '3.0.3',
      info: {
        title: 'Distributed Web Scraper API',
        description:
          'Phase 1 & Phase 2 authenticated REST API with RBAC (admin/viewer), crawl management, versioned structured documents, DLQ retries, FTS + pgvector hybrid search, cited RAG/GraphRAG QA, Knowledge Graph traversal, and BullMQ indexing.',
        version: '2.0.0',
      },
      components: {
        securitySchemes: {
          bearerAuth: {
            type: 'http',
            scheme: 'bearer',
            bearerFormat: 'JWT',
          },
        },
      },
    },
  });

  await app.register(swaggerUi, {
    routePrefix: '/docs',
  });

  const requireRole =
    (requiredRole: UserRole) =>
    async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
      try {
        await request.jwtVerify();
      } catch {
        await reply.code(401).send({ error: 'Unauthorized: valid Bearer token required' });
        return;
      }

      const user = request.user as JwtPayload;
      if (requiredRole === 'admin' && user.role !== 'admin') {
        await reply.code(403).send({ error: 'Forbidden: admin role required' });
      }
    };

  // Public health endpoint (no auth)
  app.get(
    '/health',
    {
      schema: {
        summary: 'Public health check with queue length and active worker count',
        tags: ['System'],
      },
    },
    async () => {
      const [dbOk, redisOk, queueMetrics, activeWorkers] = await Promise.all([
        deps.queue.pingDb().catch(() => false),
        deps.queue.pingRedis().catch(() => false),
        deps.queue.getQueueMetrics().catch(() => ({
          waiting: 0,
          active: 0,
          delayed: 0,
          failed: 0,
          completed: 0,
        })),
        deps.queue.countActiveWorkers().catch(() => 0),
      ]);

      return {
        status: dbOk && redisOk ? 'ok' : 'degraded',
        database: dbOk ? 'ok' : 'error',
        redis: redisOk ? 'ok' : 'error',
        queue: queueMetrics,
        queueLength: queueMetrics.waiting + queueMetrics.delayed,
        activeWorkers,
      };
    },
  );

  // Authentication
  app.post(
    '/auth/login',
    {
      schema: {
        summary: 'Authenticate and receive a JWT Bearer token',
        tags: ['Auth'],
      },
    },
    async (request, reply) => {
      const parsed = loginBodySchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'Invalid login payload' });
      }

      const user = await deps.users.findByEmail(parsed.data.email);
      if (!user) {
        return reply.code(401).send({ error: 'Invalid email or password' });
      }

      const valid = await verifyPassword(parsed.data.password, user.password_hash);
      if (!valid) {
        return reply.code(401).send({ error: 'Invalid email or password' });
      }

      const token = app.jwt.sign(
        { sub: user.id, email: user.email, role: user.role },
        { expiresIn: '12h' },
      );

      return {
        token,
        user: { id: user.id, email: user.email, role: user.role },
      };
    },
  );

  // Configured sites list (viewer+)
  app.get(
    '/sites',
    {
      preHandler: requireRole('viewer'),
      schema: { summary: 'List configured target sites', tags: ['Crawls'] },
    },
    async () => ({
      sites: listSiteConfigs().map((s) => ({
        id: s.id,
        name: s.name,
        seedUrl: s.seedUrl,
        fetchMode: s.fetchMode,
        rateLimitRps: s.rateLimitRps,
        defaultMaxDepth: s.defaultMaxDepth,
        defaultMaxPages: s.defaultMaxPages,
      })),
    }),
  );

  // Start crawl (admin only)
  app.post(
    '/crawls',
    {
      preHandler: requireRole('admin'),
      schema: { summary: 'Start a full or incremental crawl', tags: ['Crawls'] },
    },
    async (request, reply) => {
      const parsed = startCrawlBodySchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({
          error: 'Invalid crawl request',
          details: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
        });
      }

      const siteConfig = getSiteConfig(parsed.data.site);
      const seedUrl = normalizeUrl(siteConfig.seedUrl);
      if (!seedUrl) {
        return reply.code(400).send({ error: 'Invalid seedUrl' });
      }

      const maxDepth = parsed.data.maxDepth ?? siteConfig.defaultMaxDepth;
      const maxPages = parsed.data.maxPages ?? siteConfig.defaultMaxPages;
      const rateLimitRps = parsed.data.rateLimitRps ?? siteConfig.rateLimitRps;
      const user = request.user as JwtPayload;

      const crawl = await deps.crawls.createCrawl({
        site: siteConfig.id,
        mode: parsed.data.mode,
        seedUrl,
        maxDepth,
        maxPages,
        createdBy: user.sub,
      });

      await deps.queue.markUrlSeen(crawl.id, seedUrl);
      await deps.queue.reservePageBudget(crawl.id, maxPages);
      await deps.queue.adjustInFlight(crawl.id, 1);

      const allowedDomain = new URL(seedUrl).hostname.toLowerCase();
      await deps.queue.enqueueCrawlJob(
        {
          crawlId: crawl.id,
          site: siteConfig.id,
          mode: parsed.data.mode,
          url: seedUrl,
          depth: 0,
          maxDepth,
          maxPages,
          allowedDomain,
          fetchMode: siteConfig.fetchMode,
          rateLimitRps,
          ...(siteConfig.waitForSelector ? { waitForSelector: siteConfig.waitForSelector } : {}),
        },
        { attempts: deps.jobMaxAttempts },
      );

      return reply.code(201).send(crawl);
    },
  );

  // List recent crawls (viewer+)
  app.get(
    '/crawls',
    {
      preHandler: requireRole('viewer'),
      schema: { summary: 'List recent crawl runs', tags: ['Crawls'] },
    },
    async () => ({ items: await deps.crawls.listCrawls(30) }),
  );

  // Crawl progress & errors (viewer+)
  app.get<{ Params: { id: string } }>(
    '/crawls/:id',
    {
      preHandler: requireRole('viewer'),
      schema: { summary: 'Inspect a crawl run progress and errors', tags: ['Crawls'] },
    },
    async (request, reply) => {
      const crawl = await deps.crawls.getCrawlById(request.params.id);
      if (!crawl) {
        return reply.code(404).send({ error: 'Crawl not found' });
      }
      const dlqJobs = await deps.dlq.listDlqJobs();
      const errors = dlqJobs.filter((j) => j.crawl_id === crawl.id);
      return { ...crawl, errors };
    },
  );

  // Stop / cancel running or queued crawl (admin only)
  app.post<{ Params: { id: string } }>(
    '/crawls/:id/cancel',
    {
      preHandler: requireRole('admin'),
      schema: {
        summary: 'Stop a running or queued crawl and purge queued jobs',
        tags: ['Crawls'],
      },
    },
    async (request, reply) => {
      const crawl = await deps.crawls.getCrawlById(request.params.id);
      if (!crawl) {
        return reply.code(404).send({ error: 'Crawl not found' });
      }
      if (
        crawl.status === 'completed' ||
        crawl.status === 'failed' ||
        crawl.status === 'cancelled'
      ) {
        return { crawl, removedQueuedJobs: 0 };
      }

      await deps.queue.markCrawlCancelled(crawl.id);
      const removedQueuedJobs = await deps.queue.purgeCrawlJobs(crawl.id);
      await deps.crawls.updateCrawlStatus(crawl.id, 'cancelled');

      return {
        crawl: { ...crawl, status: 'cancelled' as const },
        removedQueuedJobs,
      };
    },
  );

  // Raw HTML & fetch metadata (viewer+)
  app.get<{ Params: { id: string } }>(
    '/pages/:id/raw',
    {
      preHandler: requireRole('viewer'),
      schema: { summary: 'Get raw HTML and HTTP fetch details for a page', tags: ['Documents'] },
    },
    async (request, reply) => {
      const raw = await deps.documents.getRawPageById(request.params.id);
      if (!raw) {
        return reply.code(404).send({ error: 'Raw page not found' });
      }
      return raw;
    },
  );

  // Cleaned documents (filterable & paginated, viewer+)
  app.get(
    '/documents',
    {
      preHandler: requireRole('viewer'),
      schema: {
        summary: 'List cleaned documents with filtering and pagination',
        tags: ['Documents'],
      },
    },
    async (request, reply) => {
      const parsed = listDocsQuerySchema.safeParse(request.query);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'Invalid query parameters' });
      }
      return deps.documents.listDocuments(parsed.data);
    },
  );

  // Single document with structured blocks and links (viewer+)
  app.get<{ Params: { id: string } }>(
    '/documents/:id',
    {
      preHandler: requireRole('viewer'),
      schema: {
        summary: 'Get cleaned structured document and outgoing links',
        tags: ['Documents'],
      },
    },
    async (request, reply) => {
      const doc = await deps.documents.getDocumentById(request.params.id);
      if (!doc) {
        return reply.code(404).send({ error: 'Document not found' });
      }
      return doc;
    },
  );

  // Document version history (viewer+)
  app.get<{ Params: { id: string } }>(
    '/documents/:id/versions',
    {
      preHandler: requireRole('viewer'),
      schema: { summary: 'Get full version history of a document', tags: ['Documents'] },
    },
    async (request, reply) => {
      const doc = await deps.documents.getDocumentById(request.params.id);
      if (!doc) {
        return reply.code(404).send({ error: 'Document not found' });
      }
      const versions = await deps.documents.getDocumentVersions(request.params.id);
      return { documentId: request.params.id, versions };
    },
  );

  // PostgreSQL Full-Text Search with highlighted snippets (viewer+)
  app.get(
    '/search',
    {
      preHandler: requireRole('viewer'),
      schema: {
        summary: 'Full-text keyword search using PostgreSQL GIN tsvector and highlighted snippets',
        tags: ['Search'],
      },
    },
    async (request, reply) => {
      const parsed = searchQuerySchema.safeParse(request.query);
      if (!parsed.success) {
        return reply.code(400).send({
          error: 'Invalid search query',
          details: parsed.error.issues.map((i) => i.message),
        });
      }

      const results = await deps.documents.searchDocuments({
        query: parsed.data.q,
        site: parsed.data.site,
        page: parsed.data.page,
        pageSize: parsed.data.pageSize,
      });

      return { query: parsed.data.q, site: parsed.data.site ?? null, results };
    },
  );

  // DLQ list (admin only)
  app.get(
    '/dlq',
    {
      preHandler: requireRole('admin'),
      schema: { summary: 'List failed jobs in the Dead-Letter Queue', tags: ['DLQ'] },
    },
    async () => ({ items: await deps.dlq.listDlqJobs() }),
  );

  // DLQ retry (admin only)
  app.post<{ Params: { id: string } }>(
    '/dlq/:id/retry',
    {
      preHandler: requireRole('admin'),
      schema: { summary: 'Re-enqueue a failed job from the Dead-Letter Queue', tags: ['DLQ'] },
    },
    async (request, reply) => {
      const job = await deps.dlq.getDlqJobById(request.params.id);
      if (!job) {
        return reply.code(404).send({ error: 'DLQ job not found' });
      }

      const siteId = siteIdSchema.parse(job.site) as SiteId;
      const siteConfig = getSiteConfig(siteId);
      const crawlId = job.crawl_id ?? `dlq-retry-${job.id}`;

      const updated = await deps.dlq.markDlqJobRetried(job.id);
      await deps.queue.adjustInFlight(crawlId, 1);

      const allowedDomain = new URL(job.url).hostname.toLowerCase();
      await deps.queue.enqueueCrawlJob(
        {
          crawlId,
          site: siteConfig.id,
          mode: 'incremental',
          url: job.url,
          depth: job.depth,
          maxDepth: siteConfig.defaultMaxDepth,
          maxPages: siteConfig.defaultMaxPages,
          allowedDomain,
          fetchMode: siteConfig.fetchMode,
          rateLimitRps: siteConfig.rateLimitRps,
          ...(siteConfig.waitForSelector ? { waitForSelector: siteConfig.waitForSelector } : {}),
        },
        { attempts: deps.jobMaxAttempts, forceUniqueId: true },
      );

      return { ok: true, job: updated };
    },
  );

  registerPhase2Routes(
    app,
    {
      phase2: deps.phase2,
      documents: deps.documents,
    },
    requireRole,
  );

  await app.ready();
  return app;
}
