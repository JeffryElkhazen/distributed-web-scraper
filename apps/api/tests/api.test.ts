import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { hashPassword } from '../src/auth/password.js';
import { buildApiApp, type ApiDeps } from '../src/app.js';

describe('REST API (Auth, RBAC, Endpoints, FTS & OpenAPI)', () => {
  let app: FastifyInstance;
  let adminToken = '';
  let viewerToken = '';

  const enqueueCrawlJob = vi.fn(async () => undefined);
  const markUrlSeen = vi.fn(async () => true);
  const reservePageBudget = vi.fn(async () => true);
  const adjustInFlight = vi.fn(async () => 1);
  const markCrawlCancelled = vi.fn(async () => undefined);
  const purgeCrawlJobs = vi.fn(async () => 4);
  const updateCrawlStatus = vi.fn(async () => undefined);
  const markDlqJobRetried = vi.fn(async (id: string) => ({
    id,
    crawl_id: 'crawl-1',
    site: 'test-server',
    url: 'http://test-server:4000/fail/always',
    depth: 0,
    attempts: 4,
    last_error: 'HTTP 500',
    status: 'retried' as const,
    failed_at: '2026-11-29T12:00:00.000Z',
    retried_at: '2026-11-29T12:05:00.000Z',
  }));

  beforeAll(async () => {
    const adminHash = await hashPassword('admin-pass-123');
    const viewerHash = await hashPassword('viewer-pass-123');

    const deps: ApiDeps = {
      jwtSecret: 'test_jwt_secret_key_that_is_at_least_32_chars',
      jobMaxAttempts: 4,
      users: {
        findByEmail: vi.fn(async (email: string) => {
          if (email === 'admin@example.com') {
            return {
              id: 'u-admin',
              email: 'admin@example.com',
              password_hash: adminHash,
              role: 'admin' as const,
              created_at: '2026-11-29T00:00:00.000Z',
            };
          }
          if (email === 'viewer@example.com') {
            return {
              id: 'u-viewer',
              email: 'viewer@example.com',
              password_hash: viewerHash,
              role: 'viewer' as const,
              created_at: '2026-11-29T00:00:00.000Z',
            };
          }
          return null;
        }),
      },
      crawls: {
        createCrawl: vi.fn(async (input) => ({
          id: 'crawl-1',
          site: input.site,
          mode: input.mode,
          status: 'running' as const,
          seed_url: input.seedUrl,
          max_depth: input.maxDepth,
          max_pages: input.maxPages,
          pages_fetched: 0,
          pages_unchanged: 0,
          pages_updated: 0,
          pages_failed: 0,
          started_at: '2026-11-29T12:00:00.000Z',
          finished_at: null,
        })),
        listCrawls: vi.fn(async () => [
          {
            id: 'crawl-1',
            site: 'books-toscrape',
            mode: 'full' as const,
            status: 'running' as const,
            seed_url: 'https://books.toscrape.com/catalogue/page-1.html',
            max_depth: 5,
            max_pages: 150,
            pages_fetched: 12,
            pages_unchanged: 0,
            pages_updated: 12,
            pages_failed: 0,
            started_at: '2026-11-29T12:00:00.000Z',
            finished_at: null,
          },
        ]),
        getCrawlById: vi.fn(async (id: string) =>
          id === 'crawl-1'
            ? {
                id: 'crawl-1',
                site: 'books-toscrape',
                mode: 'full' as const,
                status: 'running' as const,
                seed_url: 'https://books.toscrape.com/catalogue/page-1.html',
                max_depth: 5,
                max_pages: 150,
                pages_fetched: 12,
                pages_unchanged: 0,
                pages_updated: 12,
                pages_failed: 0,
                started_at: '2026-11-29T12:00:00.000Z',
                finished_at: null,
              }
            : null,
        ),
        updateCrawlStatus,
      },
      documents: {
        listDocuments: vi.fn(async () => ({
          total: 1,
          page: 1,
          pageSize: 20,
          items: [
            {
              id: 'doc-1',
              site: 'books-toscrape',
              url: 'https://books.toscrape.com/catalogue/a-light-in-the-attic_1000/index.html',
              status: 'active' as const,
              current_version: 2,
              title: 'A Light in the Attic',
              content_blocks: [{ type: 'paragraph', text: 'Poetry book.' }],
              site_fields: { price: 51.77 },
              content_hash: 'a'.repeat(64),
              latest_raw_page_id: 'raw-1',
              first_crawled_at: '2026-11-29T11:00:00.000Z',
              last_crawled_at: '2026-11-29T12:00:00.000Z',
            },
          ],
        })),
        getDocumentById: vi.fn(async (id: string) =>
          id === 'doc-1'
            ? {
                id: 'doc-1',
                site: 'books-toscrape',
                url: 'https://books.toscrape.com/catalogue/a-light-in-the-attic_1000/index.html',
                status: 'active' as const,
                current_version: 2,
                title: 'A Light in the Attic',
                content_blocks: [{ type: 'paragraph', text: 'Poetry book.' }],
                site_fields: { price: 51.77 },
                content_hash: 'a'.repeat(64),
                latest_raw_page_id: 'raw-1',
                first_crawled_at: '2026-11-29T11:00:00.000Z',
                last_crawled_at: '2026-11-29T12:00:00.000Z',
                links: [
                  {
                    target_url:
                      'https://books.toscrape.com/catalogue/category/books/poetry_23/index.html',
                    link_text: 'Poetry',
                  },
                ],
              }
            : null,
        ),
        getDocumentVersions: vi.fn(async () => [
          {
            id: 'ver-1',
            document_id: 'doc-1',
            version_number: 1,
            crawl_id: 'crawl-1',
            raw_page_id: 'raw-1',
            title: 'A Light in the Attic',
            content_blocks: [{ type: 'paragraph', text: 'v1' }],
            site_fields: { price: 51.77 },
            content_hash: '0'.repeat(64),
            crawled_at: '2026-11-29T11:00:00.000Z',
          },
        ]),
        getRawPageById: vi.fn(async (id: string) =>
          id === 'raw-1'
            ? {
                id: 'raw-1',
                crawl_id: 'crawl-1',
                site: 'books-toscrape',
                url: 'https://books.toscrape.com/catalogue/a-light-in-the-attic_1000/index.html',
                status_code: 200,
                raw_html: '<html><body><h1>A Light in the Attic</h1></body></html>',
                content_hash: 'a'.repeat(64),
                etag: '"v1"',
                last_modified: null,
                fetched_at: '2026-11-29T12:00:00.000Z',
              }
            : null,
        ),
        searchDocuments: vi.fn(async () => [
          {
            id: 'doc-1',
            site: 'books-toscrape',
            url: 'https://books.toscrape.com/catalogue/a-light-in-the-attic_1000/index.html',
            title: 'A Light in the Attic',
            current_version: 2,
            rank: 0.9,
            snippet: 'A <mark>Light</mark> in the <mark>Attic</mark>',
            last_crawled_at: '2026-11-29T12:00:00.000Z',
          },
        ]),
      },
      dlq: {
        listDlqJobs: vi.fn(async () => [
          {
            id: 'dlq-1',
            crawl_id: 'crawl-1',
            site: 'test-server',
            url: 'http://test-server:4000/fail/always',
            depth: 0,
            attempts: 4,
            last_error: 'HTTP 500',
            status: 'failed' as const,
            failed_at: '2026-11-29T12:00:00.000Z',
            retried_at: null,
          },
        ]),
        getDlqJobById: vi.fn(async (id: string) =>
          id === 'dlq-1'
            ? {
                id: 'dlq-1',
                crawl_id: 'crawl-1',
                site: 'test-server',
                url: 'http://test-server:4000/fail/always',
                depth: 0,
                attempts: 4,
                last_error: 'HTTP 500',
                status: 'failed' as const,
                failed_at: '2026-11-29T12:00:00.000Z',
                retried_at: null,
              }
            : null,
        ),
        markDlqJobRetried,
      },
      queue: {
        enqueueCrawlJob,
        markUrlSeen,
        reservePageBudget,
        adjustInFlight,
        markCrawlCancelled,
        purgeCrawlJobs,
        getQueueMetrics: vi.fn(async () => ({
          waiting: 5,
          active: 2,
          delayed: 1,
          failed: 1,
          completed: 42,
        })),
        countActiveWorkers: vi.fn(async () => 4),
        pingDb: vi.fn(async () => true),
        pingRedis: vi.fn(async () => true),
      },
    };

    app = await buildApiApp(deps);

    const adminLogin = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { email: 'admin@example.com', password: 'admin-pass-123' },
    });
    expect(adminLogin.statusCode).toBe(200);
    adminToken = (adminLogin.json() as { token: string }).token;

    const viewerLogin = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { email: 'viewer@example.com', password: 'viewer-pass-123' },
    });
    expect(viewerLogin.statusCode).toBe(200);
    viewerToken = (viewerLogin.json() as { token: string }).token;
  });

  afterAll(async () => {
    await app.close();
  });

  it('exposes public /health and OpenAPI /docs/json without authentication', async () => {
    const health = await app.inject({ method: 'GET', url: '/health' });
    expect(health.statusCode).toBe(200);
    expect(health.json()).toMatchObject({
      status: 'ok',
      queueLength: 6,
      activeWorkers: 4,
    });

    const spec = await app.inject({ method: 'GET', url: '/docs/json' });
    expect(spec.statusCode).toBe(200);
    expect(spec.json()).toHaveProperty('openapi');
  });

  it('rejects unauthenticated requests with 401 and bad login credentials with 401', async () => {
    expect((await app.inject({ method: 'GET', url: '/documents' })).statusCode).toBe(401);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/auth/login',
          payload: { email: 'admin@example.com', password: 'wrong' },
        })
      ).statusCode,
    ).toBe(401);
  });

  it('enforces RBAC: viewer can read/search but gets 403 on admin endpoints', async () => {
    const authHeader = { authorization: `Bearer ${viewerToken}` };

    expect(
      (await app.inject({ method: 'GET', url: '/documents', headers: authHeader })).statusCode,
    ).toBe(200);
    expect(
      (await app.inject({ method: 'GET', url: '/documents/doc-1', headers: authHeader }))
        .statusCode,
    ).toBe(200);
    expect(
      (await app.inject({ method: 'GET', url: '/documents/doc-1/versions', headers: authHeader }))
        .statusCode,
    ).toBe(200);
    expect(
      (await app.inject({ method: 'GET', url: '/pages/raw-1/raw', headers: authHeader }))
        .statusCode,
    ).toBe(200);
    expect(
      (await app.inject({ method: 'GET', url: '/crawls', headers: authHeader })).statusCode,
    ).toBe(200);
    expect(
      (await app.inject({ method: 'GET', url: '/crawls/crawl-1', headers: authHeader })).statusCode,
    ).toBe(200);

    const search = await app.inject({
      method: 'GET',
      url: '/search?q=light',
      headers: authHeader,
    });
    expect(search.statusCode).toBe(200);
    expect((search.json() as { results: { snippet: string }[] }).results[0]?.snippet).toContain(
      '<mark>',
    );

    // Viewer forbidden on admin routes
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/crawls',
          headers: authHeader,
          payload: { site: 'books-toscrape', mode: 'full' },
        })
      ).statusCode,
    ).toBe(403);
    expect((await app.inject({ method: 'GET', url: '/dlq', headers: authHeader })).statusCode).toBe(
      403,
    );
    expect(
      (await app.inject({ method: 'POST', url: '/dlq/dlq-1/retry', headers: authHeader }))
        .statusCode,
    ).toBe(403);
    expect(
      (await app.inject({ method: 'POST', url: '/crawls/crawl-1/cancel', headers: authHeader }))
        .statusCode,
    ).toBe(403);
  });

  it('allows admin to start crawls, inspect DLQ, retry failed jobs, and access viewer endpoints', async () => {
    const authHeader = { authorization: `Bearer ${adminToken}` };

    const startCrawl = await app.inject({
      method: 'POST',
      url: '/crawls',
      headers: authHeader,
      payload: {
        site: 'books-toscrape',
        mode: 'incremental',
        maxPages: 50,
        seedUrl: 'https://evil.example.com/override',
      },
    });
    expect(startCrawl.statusCode).toBe(201);
    expect(startCrawl.json()).toMatchObject({
      seed_url: 'https://books.toscrape.com/catalogue/page-1.html',
    });
    expect(enqueueCrawlJob).toHaveBeenCalledTimes(1);
    expect(enqueueCrawlJob).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://books.toscrape.com/catalogue/page-1.html',
      }),
      expect.any(Object),
    );

    const dlqList = await app.inject({ method: 'GET', url: '/dlq', headers: authHeader });
    expect(dlqList.statusCode).toBe(200);

    const retry = await app.inject({
      method: 'POST',
      url: '/dlq/dlq-1/retry',
      headers: authHeader,
    });
    expect(retry.statusCode).toBe(200);
    expect(markDlqJobRetried).toHaveBeenCalledWith('dlq-1');
    expect(enqueueCrawlJob).toHaveBeenCalledTimes(2);

    const cancelRes = await app.inject({
      method: 'POST',
      url: '/crawls/crawl-1/cancel',
      headers: authHeader,
    });
    expect(cancelRes.statusCode).toBe(200);
    expect(cancelRes.json()).toMatchObject({
      crawl: { id: 'crawl-1', status: 'cancelled' },
      removedQueuedJobs: 4,
    });
    expect(markCrawlCancelled).toHaveBeenCalledWith('crawl-1');
    expect(purgeCrawlJobs).toHaveBeenCalledWith('crawl-1');
    expect(updateCrawlStatus).toHaveBeenCalledWith('crawl-1', 'cancelled');

    expect(
      (await app.inject({ method: 'POST', url: '/crawls/missing/cancel', headers: authHeader }))
        .statusCode,
    ).toBe(404);

    // Admin can also call viewer endpoints
    expect(
      (await app.inject({ method: 'GET', url: '/documents', headers: authHeader })).statusCode,
    ).toBe(200);

    // Validation & 404 checks
    expect(
      (await app.inject({ method: 'GET', url: '/sites', headers: authHeader })).statusCode,
    ).toBe(200);
    expect(
      (await app.inject({ method: 'POST', url: '/auth/login', payload: { email: 'not-an-email' } }))
        .statusCode,
    ).toBe(400);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/auth/login',
          payload: { email: 'nobody@example.com', password: 'pw' },
        })
      ).statusCode,
    ).toBe(401);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/crawls',
          headers: authHeader,
          payload: { site: 'unknown-site' },
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (await app.inject({ method: 'GET', url: '/documents?page=-1', headers: authHeader }))
        .statusCode,
    ).toBe(400);
    expect(
      (await app.inject({ method: 'GET', url: '/search?q=', headers: authHeader })).statusCode,
    ).toBe(400);
    expect(
      (await app.inject({ method: 'GET', url: '/crawls/missing', headers: authHeader })).statusCode,
    ).toBe(404);
    expect(
      (await app.inject({ method: 'GET', url: '/pages/missing/raw', headers: authHeader }))
        .statusCode,
    ).toBe(404);
    expect(
      (await app.inject({ method: 'GET', url: '/documents/missing', headers: authHeader }))
        .statusCode,
    ).toBe(404);
    expect(
      (await app.inject({ method: 'GET', url: '/documents/missing/versions', headers: authHeader }))
        .statusCode,
    ).toBe(404);
    expect(
      (await app.inject({ method: 'POST', url: '/dlq/missing/retry', headers: authHeader }))
        .statusCode,
    ).toBe(404);
  });
});
