import type { CrawlMode, CrawlStatus } from '@scraper/shared';
import type { QueryExecutor } from '../client.js';

export interface CreateCrawlInput {
  readonly site: string;
  readonly mode: CrawlMode;
  readonly seedUrl: string;
  readonly maxDepth: number;
  readonly maxPages: number;
  readonly createdBy?: string | undefined;
}

export interface CrawlRecord {
  readonly id: string;
  readonly site: string;
  readonly mode: CrawlMode;
  readonly status: CrawlStatus;
  readonly seed_url: string;
  readonly max_depth: number;
  readonly max_pages: number;
  readonly pages_fetched: number;
  readonly pages_unchanged: number;
  readonly pages_updated: number;
  readonly pages_failed: number;
  readonly started_at: string;
  readonly finished_at: string | null;
}

export interface UpsertDlqJobInput {
  readonly crawlId?: string | undefined;
  readonly site: string;
  readonly url: string;
  readonly depth: number;
  readonly attempts: number;
  readonly lastError: string;
}

export type DlqJobStatus = 'failed' | 'retried' | 'resolved';

export interface DlqJobRecord {
  readonly id: string;
  readonly crawl_id: string | null;
  readonly site: string;
  readonly url: string;
  readonly depth: number;
  readonly attempts: number;
  readonly last_error: string;
  readonly status: DlqJobStatus;
  readonly failed_at: string;
  readonly retried_at: string | null;
  readonly resolved_at?: string | null;
}

export async function createCrawl(
  db: QueryExecutor,
  input: CreateCrawlInput,
): Promise<CrawlRecord> {
  const result = await db.query<CrawlRecord>(
    `INSERT INTO crawls (site, mode, status, seed_url, max_depth, max_pages, created_by)
     VALUES ($1, $2, 'running', $3, $4, $5, $6)
     RETURNING *`,
    [
      input.site,
      input.mode,
      input.seedUrl,
      input.maxDepth,
      input.maxPages,
      input.createdBy ?? null,
    ],
  );
  const row = result.rows[0];
  if (!row) {
    throw new Error('Failed to create crawl record');
  }
  return Object.freeze({ ...row });
}

export async function updateCrawlStatus(
  db: QueryExecutor,
  crawlId: string,
  status: CrawlStatus,
): Promise<void> {
  const shouldFinish = status === 'completed' || status === 'failed' || status === 'cancelled';
  await db.query(
    `UPDATE crawls
     SET status = $2,
         finished_at = CASE WHEN $3 THEN NOW() ELSE finished_at END
     WHERE id = $1`,
    [crawlId, status, shouldFinish],
  );
}

export async function incrementCrawlCounters(
  db: QueryExecutor,
  crawlId: string,
  deltas: {
    readonly fetched?: number;
    readonly unchanged?: number;
    readonly updated?: number;
    readonly failed?: number;
  },
): Promise<void> {
  await db.query(
    `UPDATE crawls
     SET pages_fetched = pages_fetched + $2,
         pages_unchanged = pages_unchanged + $3,
         pages_updated = pages_updated + $4,
         pages_failed = pages_failed + $5
     WHERE id = $1`,
    [crawlId, deltas.fetched ?? 0, deltas.unchanged ?? 0, deltas.updated ?? 0, deltas.failed ?? 0],
  );
}

export async function upsertDlqJob(
  db: QueryExecutor,
  input: UpsertDlqJobInput,
): Promise<DlqJobRecord> {
  const result = await db.query<DlqJobRecord>(
    `INSERT INTO dlq_jobs (crawl_id, site, url, depth, attempts, last_error, status, failed_at, resolved_at)
     VALUES ($1, $2, $3, $4, $5, $6, 'failed', NOW(), NULL)
     ON CONFLICT (crawl_id, url) DO UPDATE
       SET attempts = EXCLUDED.attempts,
           last_error = EXCLUDED.last_error,
           status = 'failed',
           failed_at = NOW(),
           resolved_at = NULL
     RETURNING *`,
    [input.crawlId ?? null, input.site, input.url, input.depth, input.attempts, input.lastError],
  );
  const row = result.rows[0];
  if (!row) {
    throw new Error(`Failed to persist DLQ job for ${input.url}`);
  }
  return Object.freeze({ ...row });
}

export async function markDlqJobRetried(
  db: QueryExecutor,
  dlqId: string,
): Promise<DlqJobRecord | null> {
  const result = await db.query<DlqJobRecord>(
    `UPDATE dlq_jobs
     SET status = 'retried', retried_at = NOW(), resolved_at = NULL
     WHERE id = $1
     RETURNING *`,
    [dlqId],
  );
  const row = result.rows[0];
  return row ? Object.freeze({ ...row }) : null;
}

export async function markDlqJobResolved(
  db: QueryExecutor,
  crawlId: string,
  url: string,
): Promise<number> {
  const result = await db.query(
    `UPDATE dlq_jobs
     SET status = 'resolved', resolved_at = NOW()
     WHERE crawl_id = $1 AND url = $2 AND status <> 'resolved'`,
    [crawlId, url],
  );
  return result.rowCount ?? 0;
}
