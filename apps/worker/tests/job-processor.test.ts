import { describe, expect, it, vi } from 'vitest';
import type { CrawlJobPayload } from '@scraper/queue';
import { handleExhaustedJob, processCrawlJob, type WorkerJobDeps } from '../src/job-processor.js';
import { PermanentFetchError, RetryableFetchError } from '../src/errors.js';

const sampleHtml = `<!doctype html>
<html>
  <head><title>Book One</title></head>
  <body>
    <main>
      <h1>Book One</h1>
      <p>Clean structured paragraph for testing.</p>
      <a href="/catalogue/book-two.html">Book Two</a>
      <a href="https://external.example.com/out">External Link</a>
    </main>
  </body>
</html>`;

const baseJob: CrawlJobPayload = {
  crawlId: 'crawl-1',
  site: 'books-toscrape',
  mode: 'full',
  url: 'https://books.toscrape.com/catalogue/book-one.html',
  depth: 0,
  maxDepth: 2,
  maxPages: 10,
  allowedDomain: 'books.toscrape.com',
  fetchMode: 'http',
  rateLimitRps: 2,
};

function createMockDeps(overrides: Partial<WorkerJobDeps> = {}): WorkerJobDeps {
  return {
    robotsService: {
      checkUrl: vi.fn(async () => ({ allowed: true })),
    },
    rateLimiter: {
      acquire: vi.fn(async () => undefined),
    },
    httpFetcher: {
      fetchPage: vi.fn(async () => ({
        statusCode: 200,
        html: sampleHtml,
        etag: '"v1"',
        lastModified: 'Wed, 08 Feb 2023 21:02:32 GMT',
        notModified: false,
      })),
      close: vi.fn(async () => undefined),
    },
    playwrightFetcher: {
      fetchPage: vi.fn(async () => ({
        statusCode: 200,
        html: sampleHtml,
        notModified: false,
      })),
      close: vi.fn(async () => undefined),
    },
    coordinator: {
      markUrlSeen: vi.fn(async () => true),
      reservePageBudget: vi.fn(async () => true),
      adjustInFlight: vi.fn(async () => 1),
    },
    enqueueChildJob: vi.fn(async () => undefined),
    dbOps: {
      getDocumentCacheHeaders: vi.fn(async () => null),
      saveRawPage: vi.fn(async () => 'raw-1'),
      upsertVersionedDocument: vi.fn(async () => ({
        documentId: 'doc-1',
        version: 1,
        action: 'created' as const,
      })),
      touchDocumentUnchanged: vi.fn(async () => undefined),
      savePageLinks: vi.fn(async () => undefined),
      incrementCrawlCounters: vi.fn(async () => undefined),
      markMissingDocumentsRemoved: vi.fn(async () => 0),
      updateCrawlStatus: vi.fn(async () => undefined),
      upsertDlqJob: vi.fn(async () => undefined),
      markDlqJobResolved: vi.fn(async () => 0),
    },
    log: {
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    },
    ...overrides,
  };
}

describe('processCrawlJob', () => {
  it('fetches via HTTP, cleans, persists idempotently, and enqueues in-domain child links', async () => {
    const deps = createMockDeps();

    const outcome = await processCrawlJob(baseJob, deps);

    expect(outcome.status).toBe('stored');
    expect(deps.robotsService.checkUrl).toHaveBeenCalledWith(baseJob.url);
    expect(deps.rateLimiter.acquire).toHaveBeenCalledWith('books.toscrape.com', 2);
    expect(deps.httpFetcher.fetchPage).toHaveBeenCalledTimes(1);
    expect(deps.playwrightFetcher.fetchPage).not.toHaveBeenCalled();
    expect(deps.dbOps.saveRawPage).toHaveBeenCalledTimes(1);
    expect(deps.dbOps.upsertVersionedDocument).toHaveBeenCalledTimes(1);
    expect(deps.dbOps.savePageLinks).toHaveBeenCalledTimes(1);

    // Only the in-domain link is enqueued (external.example.com is filtered out)
    expect(deps.enqueueChildJob).toHaveBeenCalledTimes(1);
    expect(deps.enqueueChildJob).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://books.toscrape.com/catalogue/book-two.html',
        depth: 1,
      }),
    );
  });

  it('uses Playwright fetcher only when fetchMode is playwright', async () => {
    const deps = createMockDeps();
    await processCrawlJob({ ...baseJob, fetchMode: 'playwright' }, deps);

    expect(deps.playwrightFetcher.fetchPage).toHaveBeenCalledTimes(1);
    expect(deps.httpFetcher.fetchPage).not.toHaveBeenCalled();
  });

  it('skips fetching cleanly when disallowed by robots.txt', async () => {
    const deps = createMockDeps({
      robotsService: { checkUrl: vi.fn(async () => ({ allowed: false })) },
    });

    const outcome = await processCrawlJob(baseJob, deps);

    expect(outcome.status).toBe('skipped_robots');
    expect(deps.httpFetcher.fetchPage).not.toHaveBeenCalled();
    expect(deps.dbOps.saveRawPage).not.toHaveBeenCalled();
  });

  it('handles 304 Not Modified on incremental re-crawls without re-parsing HTML', async () => {
    const deps = createMockDeps();
    vi.mocked(deps.dbOps.getDocumentCacheHeaders).mockResolvedValueOnce({
      etag: '"v1"',
      lastModified: 'Wed, 08 Feb 2023 21:02:32 GMT',
    });
    vi.mocked(deps.httpFetcher.fetchPage).mockResolvedValueOnce({
      statusCode: 304,
      html: '',
      etag: '"v1"',
      notModified: true,
    });

    const outcome = await processCrawlJob({ ...baseJob, mode: 'incremental' }, deps);

    expect(outcome.status).toBe('not_modified');
    expect(deps.dbOps.touchDocumentUnchanged).toHaveBeenCalledWith(baseJob.url, baseJob.crawlId);
    expect(deps.dbOps.upsertVersionedDocument).not.toHaveBeenCalled();
  });

  it('throws RetryableFetchError with Retry-After on HTTP 429', async () => {
    const deps = createMockDeps();
    vi.mocked(deps.httpFetcher.fetchPage).mockResolvedValueOnce({
      statusCode: 429,
      html: 'Too Many Requests',
      retryAfter: '5',
      notModified: false,
    });

    await expect(processCrawlJob(baseJob, deps)).rejects.toThrow(RetryableFetchError);
  });

  it('throws RetryableFetchError on network timeout / abort errors', async () => {
    const deps = createMockDeps();
    vi.mocked(deps.httpFetcher.fetchPage).mockRejectedValueOnce(
      new Error('The operation was aborted'),
    );

    await expect(processCrawlJob(baseJob, deps)).rejects.toThrow(RetryableFetchError);
  });

  it('throws PermanentFetchError on HTTP 404 without wasting retries', async () => {
    const deps = createMockDeps();
    vi.mocked(deps.httpFetcher.fetchPage).mockResolvedValueOnce({
      statusCode: 404,
      html: 'Not Found',
      notModified: false,
    });

    await expect(processCrawlJob(baseJob, deps)).rejects.toThrow(PermanentFetchError);
  });

  it('rejects invalid cleaned documents with logged reasons and skips DB write', async () => {
    const deps = createMockDeps();
    vi.mocked(deps.httpFetcher.fetchPage).mockResolvedValueOnce({
      statusCode: 200,
      html: '<html><body><script>only script</script></body></html>',
      notModified: false,
    });

    const outcome = await processCrawlJob(baseJob, deps);
    expect(outcome.status).toBe('rejected_schema');
    expect(deps.log.warn).toHaveBeenCalled();
    expect(deps.dbOps.upsertVersionedDocument).not.toHaveBeenCalled();
  });

  it('finalizes crawl and marks vanished pages removed when last in-flight job completes', async () => {
    const deps = createMockDeps();
    vi.mocked(deps.coordinator.adjustInFlight).mockResolvedValueOnce(0);

    await processCrawlJob({ ...baseJob, depth: 2, maxDepth: 2 }, deps);

    expect(deps.dbOps.markMissingDocumentsRemoved).toHaveBeenCalledWith(
      'books-toscrape',
      'crawl-1',
    );
    expect(deps.dbOps.updateCrawlStatus).toHaveBeenCalledWith('crawl-1', 'completed');
    expect(deps.dbOps.markDlqJobResolved).toHaveBeenCalledWith('crawl-1', baseJob.url);
  });

  it('skips fetching, child enqueuing, and completion update when crawl is cancelled', async () => {
    const deps = createMockDeps({
      coordinator: {
        markUrlSeen: vi.fn(async () => true),
        reservePageBudget: vi.fn(async () => true),
        adjustInFlight: vi.fn(async () => 0),
        isCrawlCancelled: vi.fn(async () => true),
      },
    });

    const outcome = await processCrawlJob(baseJob, deps);

    expect(outcome.status).toBe('cancelled');
    expect(deps.httpFetcher.fetchPage).not.toHaveBeenCalled();
    expect(deps.enqueueChildJob).not.toHaveBeenCalled();
    expect(deps.dbOps.updateCrawlStatus).not.toHaveBeenCalled();
  });

  it('enqueues rag-index jobs only for created or updated documents and deactivates removed chunks on finalize', async () => {
    const enqueueRagIndexJob = vi.fn(async () => undefined);
    const deactivateRemovedChunks = vi.fn(async () => 2);

    const createdDeps = createMockDeps({
      enqueueRagIndexJob,
      deactivateRemovedChunks,
      chunkProfile: 'compact',
    });
    vi.mocked(createdDeps.coordinator.adjustInFlight).mockResolvedValueOnce(0);
    vi.mocked(createdDeps.dbOps.markMissingDocumentsRemoved).mockResolvedValueOnce(2);

    await processCrawlJob({ ...baseJob, depth: 2, maxDepth: 2 }, createdDeps);

    expect(enqueueRagIndexJob).toHaveBeenCalledWith({
      documentId: 'doc-1',
      documentVersion: 1,
      site: 'books-toscrape',
      sourceUrl: baseJob.url,
      chunkProfile: 'compact',
      reason: 'crawl_created',
    });
    expect(deactivateRemovedChunks).toHaveBeenCalledWith('books-toscrape');

    const unchangedEnqueue = vi.fn(async () => undefined);
    const unchangedDeps = createMockDeps({ enqueueRagIndexJob: unchangedEnqueue });
    vi.mocked(unchangedDeps.dbOps.upsertVersionedDocument).mockResolvedValueOnce({
      documentId: 'doc-1',
      version: 1,
      action: 'unchanged',
    });

    await processCrawlJob(baseJob, unchangedDeps);
    expect(unchangedEnqueue).not.toHaveBeenCalled();
  });
});

describe('handleExhaustedJob (DLQ)', () => {
  it('persists permanently failed URL, attempt count, and last error into dlq_jobs', async () => {
    const deps = createMockDeps();
    vi.mocked(deps.coordinator.adjustInFlight).mockResolvedValueOnce(0);

    await handleExhaustedJob(baseJob, 4, 'HTTP 500 Permanent Failure', deps);

    expect(deps.dbOps.upsertDlqJob).toHaveBeenCalledWith({
      crawlId: 'crawl-1',
      site: 'books-toscrape',
      url: baseJob.url,
      depth: 0,
      attempts: 4,
      lastError: 'HTTP 500 Permanent Failure',
    });
    expect(deps.dbOps.incrementCrawlCounters).toHaveBeenCalledWith('crawl-1', { failed: 1 });
    expect(deps.dbOps.updateCrawlStatus).toHaveBeenCalledWith('crawl-1', 'completed');
  });
});
