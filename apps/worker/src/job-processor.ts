import type { CheerioAPI } from 'cheerio';
import {
  cleanHtmlDocument,
  isRetryableStatus,
  isWithinCrawlScope,
  type FetchPageResult,
  type PageFetcher,
  type RobotsCheckResult,
} from '@scraper/scraper';
import type { CrawlJobPayload, RagIndexJobPayload } from '@scraper/queue';
import {
  validateCleanedDocument,
  type CleanedDocumentInput,
  type ExtractedLink,
} from '@scraper/shared';
import type { UpsertDocumentResult } from '@scraper/db';
import { PermanentFetchError, RetryableFetchError } from './errors.js';

export interface WorkerLogger {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}

export interface WorkerDbOps {
  getDocumentCacheHeaders(url: string): Promise<{
    readonly etag?: string | undefined;
    readonly lastModified?: string | undefined;
  } | null>;
  saveRawPage(input: {
    readonly crawlId: string;
    readonly site: string;
    readonly url: string;
    readonly statusCode: number;
    readonly rawHtml: string;
    readonly contentHash: string;
    readonly etag?: string | undefined;
    readonly lastModified?: string | undefined;
    readonly fetchedAt: string;
  }): Promise<string>;
  upsertVersionedDocument(input: {
    readonly crawlId: string;
    readonly rawPageId: string;
    readonly document: CleanedDocumentInput;
  }): Promise<UpsertDocumentResult>;
  touchDocumentUnchanged(url: string, crawlId: string): Promise<void>;
  savePageLinks(input: {
    readonly sourceDocumentId: string;
    readonly sourceUrl: string;
    readonly crawlId: string;
    readonly links: readonly ExtractedLink[];
  }): Promise<void>;
  incrementCrawlCounters(
    crawlId: string,
    deltas: {
      readonly fetched?: number;
      readonly unchanged?: number;
      readonly updated?: number;
      readonly failed?: number;
    },
  ): Promise<void>;
  markMissingDocumentsRemoved(site: string, crawlId: string): Promise<number>;
  updateCrawlStatus(crawlId: string, status: 'completed' | 'failed'): Promise<void>;
  upsertDlqJob(input: {
    readonly crawlId?: string | undefined;
    readonly site: string;
    readonly url: string;
    readonly depth: number;
    readonly attempts: number;
    readonly lastError: string;
  }): Promise<unknown>;
  markDlqJobResolved?: (crawlId: string, url: string) => Promise<unknown>;
}

export interface WorkerJobDeps {
  readonly robotsService: { checkUrl(url: string): Promise<RobotsCheckResult> };
  readonly rateLimiter: { acquire(domain: string, rps: number): Promise<void> };
  readonly httpFetcher: PageFetcher;
  readonly playwrightFetcher: PageFetcher;
  readonly coordinator: {
    markUrlSeen(crawlId: string, url: string): Promise<boolean>;
    reservePageBudget(crawlId: string, maxPages: number): Promise<boolean>;
    adjustInFlight(crawlId: string, delta: number): Promise<number>;
    isCrawlCancelled?(crawlId: string): Promise<boolean>;
  };
  readonly enqueueChildJob: (payload: CrawlJobPayload) => Promise<void>;
  readonly enqueueRagIndexJob?: ((payload: RagIndexJobPayload) => Promise<void>) | undefined;
  readonly deactivateRemovedChunks?:
    ((site: CrawlJobPayload['site']) => Promise<number>) | undefined;
  readonly chunkProfile?: 'compact' | 'broad' | undefined;
  readonly dbOps: WorkerDbOps;
  readonly extractSiteFields?: (
    site: CrawlJobPayload['site'],
    $: CheerioAPI,
  ) => Record<string, unknown>;
  readonly shouldFollowLink?: (site: CrawlJobPayload['site'], url: string) => boolean;
  readonly log: WorkerLogger;
}

export interface JobOutcome {
  readonly status: 'stored' | 'not_modified' | 'skipped_robots' | 'rejected_schema' | 'cancelled';
  readonly action?: 'created' | 'updated' | 'unchanged';
  readonly childrenEnqueued?: number;
}

async function finalizeIfLastJob(job: CrawlJobPayload, deps: WorkerJobDeps): Promise<void> {
  const remaining = await deps.coordinator.adjustInFlight(job.crawlId, -1);
  const cancelled = (await deps.coordinator.isCrawlCancelled?.(job.crawlId)) ?? false;
  if (remaining <= 0 && !cancelled) {
    const removedCount = await deps.dbOps.markMissingDocumentsRemoved(job.site, job.crawlId);
    if (removedCount > 0 && deps.deactivateRemovedChunks) {
      await deps.deactivateRemovedChunks(job.site);
    }
    await deps.dbOps.updateCrawlStatus(job.crawlId, 'completed');
    deps.log.info(
      `[crawl:${job.crawlId}] completed (site=${job.site}, markedRemoved=${removedCount})`,
    );
  }
}

export async function processCrawlJob(
  job: CrawlJobPayload,
  deps: WorkerJobDeps,
): Promise<JobOutcome> {
  if ((await deps.coordinator.isCrawlCancelled?.(job.crawlId)) === true) {
    await deps.coordinator.adjustInFlight(job.crawlId, -1);
    deps.log.info(`[crawl:${job.crawlId}] skipped cancelled job for ${job.url}`);
    return Object.freeze({ status: 'cancelled' });
  }

  // 1. Politeness: verify robots.txt before touching the domain
  const robots = await deps.robotsService.checkUrl(job.url);
  if (!robots.allowed) {
    deps.log.info(`[crawl:${job.crawlId}] robots.txt disallowed ${job.url}`);
    await finalizeIfLastJob(job, deps);
    return Object.freeze({ status: 'skipped_robots' });
  }

  // 2. Shared distributed per-domain rate limit (respecting Crawl-delay if stricter)
  const effectiveRps =
    robots.crawlDelaySeconds && robots.crawlDelaySeconds > 0
      ? Math.min(job.rateLimitRps, 1 / robots.crawlDelaySeconds)
      : job.rateLimitRps;

  await deps.rateLimiter.acquire(job.allowedDomain, effectiveRps);

  // 3. Conditional headers for incremental re-crawls (ETag / Last-Modified)
  const cachedHeaders =
    job.mode === 'incremental' ? await deps.dbOps.getDocumentCacheHeaders(job.url) : null;

  const fetcher = job.fetchMode === 'playwright' ? deps.playwrightFetcher : deps.httpFetcher;

  let fetched: FetchPageResult;
  try {
    fetched = await fetcher.fetchPage({
      url: job.url,
      etag: cachedHeaders?.etag,
      lastModified: cachedHeaders?.lastModified,
      waitForSelector: job.waitForSelector,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    throw new RetryableFetchError(`Network/fetch error for ${job.url}: ${message}`);
  }

  // 4. Classify HTTP errors for retry vs. permanent failure
  if (isRetryableStatus(fetched.statusCode)) {
    throw new RetryableFetchError(`HTTP ${fetched.statusCode} for ${job.url}`, {
      statusCode: fetched.statusCode,
      retryAfter: fetched.retryAfter,
    });
  }

  if (fetched.statusCode >= 400) {
    throw new PermanentFetchError(`HTTP ${fetched.statusCode} for ${job.url}`, fetched.statusCode);
  }

  // 5. Handle 304 Not Modified cleanly without re-parsing
  if (fetched.notModified || fetched.statusCode === 304) {
    await deps.dbOps.touchDocumentUnchanged(job.url, job.crawlId);
    await deps.dbOps.incrementCrawlCounters(job.crawlId, { fetched: 1, unchanged: 1 });
    await deps.dbOps.markDlqJobResolved?.(job.crawlId, job.url);
    await finalizeIfLastJob(job, deps);
    return Object.freeze({ status: 'not_modified', action: 'unchanged' });
  }

  // 6. Clean HTML with Cheerio and validate strictly against Zod schema
  const crawledAt = new Date().toISOString();
  const draft = cleanHtmlDocument({
    html: fetched.html,
    url: job.url,
    site: job.site,
    ...(deps.extractSiteFields
      ? { extractSiteFields: ($: CheerioAPI) => deps.extractSiteFields?.(job.site, $) ?? {} }
      : {}),
  });

  const validation = validateCleanedDocument({
    ...draft,
    crawledAt,
    etag: fetched.etag,
    lastModified: fetched.lastModified,
  });

  if (!validation.ok) {
    deps.log.warn(
      `[crawl:${job.crawlId}] rejected invalid document for ${job.url}: ${validation.reasons.join('; ')}`,
    );
    await deps.dbOps.incrementCrawlCounters(job.crawlId, { fetched: 1, failed: 1 });
    await finalizeIfLastJob(job, deps);
    return Object.freeze({ status: 'rejected_schema' });
  }

  // 7. Idempotent PostgreSQL persistence (raw HTML, versioned document, links)
  const rawPageId = await deps.dbOps.saveRawPage({
    crawlId: job.crawlId,
    site: job.site,
    url: job.url,
    statusCode: fetched.statusCode,
    rawHtml: fetched.html,
    contentHash: validation.data.contentHash,
    etag: fetched.etag,
    lastModified: fetched.lastModified,
    fetchedAt: crawledAt,
  });

  const upsert = await deps.dbOps.upsertVersionedDocument({
    crawlId: job.crawlId,
    rawPageId,
    document: validation.data,
  });

  await deps.dbOps.savePageLinks({
    sourceDocumentId: upsert.documentId,
    sourceUrl: job.url,
    crawlId: job.crawlId,
    links: validation.data.links,
  });

  await deps.dbOps.incrementCrawlCounters(job.crawlId, {
    fetched: 1,
    unchanged: upsert.action === 'unchanged' ? 1 : 0,
    updated: upsert.action === 'created' || upsert.action === 'updated' ? 1 : 0,
  });
  await deps.dbOps.markDlqJobResolved?.(job.crawlId, job.url);

  if ((upsert.action === 'created' || upsert.action === 'updated') && deps.enqueueRagIndexJob) {
    await deps.enqueueRagIndexJob({
      documentId: upsert.documentId,
      documentVersion: upsert.version,
      site: job.site,
      sourceUrl: job.url,
      chunkProfile: deps.chunkProfile ?? 'compact',
      reason: upsert.action === 'created' ? 'crawl_created' : 'crawl_updated',
    });
  }

  // 8. Discover & enqueue child URLs BEFORE decrementing parent in-flight counter
  let childrenEnqueued = 0;
  const cancelledBeforeFanOut = (await deps.coordinator.isCrawlCancelled?.(job.crawlId)) ?? false;
  if (job.depth < job.maxDepth && !cancelledBeforeFanOut) {
    for (const link of validation.data.links) {
      const nextDepth = job.depth + 1;
      if (
        !isWithinCrawlScope({
          url: link.targetUrl,
          allowedDomain: job.allowedDomain,
          depth: nextDepth,
          maxDepth: job.maxDepth,
        })
      ) {
        continue;
      }

      if (deps.shouldFollowLink && !deps.shouldFollowLink(job.site, link.targetUrl)) {
        continue;
      }

      const isNew = await deps.coordinator.markUrlSeen(job.crawlId, link.targetUrl);
      if (!isNew) {
        continue;
      }

      const withinBudget = await deps.coordinator.reservePageBudget(job.crawlId, job.maxPages);
      if (!withinBudget) {
        break;
      }

      await deps.coordinator.adjustInFlight(job.crawlId, 1);
      await deps.enqueueChildJob({
        ...job,
        url: link.targetUrl,
        depth: nextDepth,
      });
      childrenEnqueued += 1;
    }
  }

  await finalizeIfLastJob(job, deps);
  return Object.freeze({ status: 'stored', action: upsert.action, childrenEnqueued });
}

export async function handleExhaustedJob(
  job: CrawlJobPayload,
  attempts: number,
  lastError: string,
  deps: WorkerJobDeps,
): Promise<void> {
  await deps.dbOps.upsertDlqJob({
    crawlId: job.crawlId,
    site: job.site,
    url: job.url,
    depth: job.depth,
    attempts: Math.max(1, attempts),
    lastError,
  });
  await deps.dbOps.incrementCrawlCounters(job.crawlId, { failed: 1 });
  deps.log.error(
    `[crawl:${job.crawlId}] moved ${job.url} to DLQ after ${attempts} attempts: ${lastError}`,
  );
  await finalizeIfLastJob(job, deps);
}
