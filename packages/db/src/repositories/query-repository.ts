import type { ContentBlock, DocumentStatus } from '@scraper/shared';
import type { QueryExecutor } from '../client.js';
import type { CrawlRecord, DlqJobRecord } from './crawl-dlq-repository.js';

export interface DocumentSummaryRow {
  readonly id: string;
  readonly site: string;
  readonly url: string;
  readonly status: DocumentStatus;
  readonly current_version: number;
  readonly title: string;
  readonly content_blocks: readonly ContentBlock[];
  readonly site_fields: Readonly<Record<string, unknown>>;
  readonly content_hash: string;
  readonly latest_raw_page_id: string | null;
  readonly first_crawled_at: string;
  readonly last_crawled_at: string;
}

export interface DocumentDetailRow extends DocumentSummaryRow {
  readonly links: readonly { readonly target_url: string; readonly link_text: string }[];
}

export interface DocumentVersionRow {
  readonly id: string;
  readonly document_id: string;
  readonly version_number: number;
  readonly crawl_id: string | null;
  readonly raw_page_id: string | null;
  readonly title: string;
  readonly content_blocks: readonly ContentBlock[];
  readonly site_fields: Readonly<Record<string, unknown>>;
  readonly content_hash: string;
  readonly crawled_at: string;
}

export interface RawPageRow {
  readonly id: string;
  readonly crawl_id: string;
  readonly site: string;
  readonly url: string;
  readonly status_code: number;
  readonly raw_html: string;
  readonly content_hash: string;
  readonly etag: string | null;
  readonly last_modified: string | null;
  readonly fetched_at: string;
}

export interface SearchResultRow {
  readonly id: string;
  readonly site: string;
  readonly url: string;
  readonly title: string;
  readonly current_version: number;
  readonly rank: number;
  readonly snippet: string;
  readonly last_crawled_at: string;
}

export interface PaginatedResult<T> {
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
  readonly items: readonly T[];
}

export async function listDocuments(
  db: QueryExecutor,
  filters: {
    readonly site?: string | undefined;
    readonly status?: DocumentStatus | undefined;
    readonly page?: number;
    readonly pageSize?: number;
  } = {},
): Promise<PaginatedResult<DocumentSummaryRow>> {
  const page = Math.max(1, filters.page ?? 1);
  const pageSize = Math.min(100, Math.max(1, filters.pageSize ?? 20));
  const offset = (page - 1) * pageSize;

  const conditions: string[] = [];
  const params: unknown[] = [];

  if (filters.site) {
    params.push(filters.site);
    conditions.push(`site = $${params.length}`);
  }
  if (filters.status) {
    params.push(filters.status);
    conditions.push(`status = $${params.length}`);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const countResult = await db.query<{ total: string }>(
    `SELECT COUNT(*)::text AS total FROM documents ${whereClause}`,
    params,
  );
  const total = Number(countResult.rows[0]?.total ?? 0);

  const itemsParams = [...params, pageSize, offset];
  const limitPlaceholder = `$${params.length + 1}`;
  const offsetPlaceholder = `$${params.length + 2}`;

  const itemsResult = await db.query<DocumentSummaryRow>(
    `SELECT id, site, url, status, current_version, title, content_blocks, site_fields,
            content_hash, latest_raw_page_id, first_crawled_at, last_crawled_at
     FROM documents
     ${whereClause}
     ORDER BY last_crawled_at DESC
     LIMIT ${limitPlaceholder} OFFSET ${offsetPlaceholder}`,
    itemsParams,
  );

  return Object.freeze({
    total,
    page,
    pageSize,
    items: Object.freeze(itemsResult.rows),
  });
}

export async function getDocumentById(
  db: QueryExecutor,
  documentId: string,
): Promise<DocumentDetailRow | null> {
  const docResult = await db.query<DocumentSummaryRow>(
    `SELECT id, site, url, status, current_version, title, content_blocks, site_fields,
            content_hash, latest_raw_page_id, first_crawled_at, last_crawled_at
     FROM documents WHERE id = $1`,
    [documentId],
  );
  const doc = docResult.rows[0];
  if (!doc) {
    return null;
  }

  const linksResult = await db.query<{ target_url: string; link_text: string }>(
    `SELECT target_url, link_text FROM page_links
     WHERE source_document_id = $1
     ORDER BY target_url ASC`,
    [documentId],
  );

  return Object.freeze({
    ...doc,
    links: Object.freeze(linksResult.rows),
  });
}

export async function getDocumentVersions(
  db: QueryExecutor,
  documentId: string,
): Promise<readonly DocumentVersionRow[]> {
  const result = await db.query<DocumentVersionRow>(
    `SELECT id, document_id, version_number, crawl_id, raw_page_id,
            title, content_blocks, site_fields, content_hash, crawled_at
     FROM document_versions
     WHERE document_id = $1
     ORDER BY version_number DESC`,
    [documentId],
  );
  return Object.freeze(result.rows);
}

export async function getRawPageById(
  db: QueryExecutor,
  rawPageId: string,
): Promise<RawPageRow | null> {
  const result = await db.query<RawPageRow>(
    `SELECT id, crawl_id, site, url, status_code, raw_html, content_hash,
            etag, last_modified, fetched_at
     FROM raw_pages WHERE id = $1`,
    [rawPageId],
  );
  const row = result.rows[0];
  return row ? Object.freeze({ ...row }) : null;
}

export async function searchDocuments(
  db: QueryExecutor,
  input: {
    readonly query: string;
    readonly site?: string | undefined;
    readonly page?: number;
    readonly pageSize?: number;
  },
): Promise<readonly SearchResultRow[]> {
  const page = Math.max(1, input.page ?? 1);
  const pageSize = Math.min(100, Math.max(1, input.pageSize ?? 20));
  const offset = (page - 1) * pageSize;

  const params: unknown[] = [input.query];
  let siteFilter = '';
  if (input.site) {
    params.push(input.site);
    siteFilter = `AND site = $${params.length}`;
  }
  params.push(pageSize, offset);

  const limitParam = `$${params.length - 1}`;
  const offsetParam = `$${params.length}`;

  const result = await db.query<SearchResultRow>(
    `SELECT id, site, url, title, current_version, last_crawled_at,
            ts_rank(search_vector, plainto_tsquery('english', $1))::float AS rank,
            ts_headline(
              'english',
              coalesce(searchable_text, title),
              plainto_tsquery('english', $1),
              'StartSel=<mark>, StopSel=</mark>, MaxWords=35, MinWords=15'
            ) AS snippet
     FROM documents
     WHERE status = 'active'
       AND search_vector @@ plainto_tsquery('english', $1)
       ${siteFilter}
     ORDER BY rank DESC, last_crawled_at DESC
     LIMIT ${limitParam} OFFSET ${offsetParam}`,
    params,
  );

  return Object.freeze(result.rows);
}

export async function listCrawls(db: QueryExecutor, limit = 30): Promise<readonly CrawlRecord[]> {
  const result = await db.query<CrawlRecord>(
    'SELECT * FROM crawls ORDER BY started_at DESC LIMIT $1',
    [Math.min(100, Math.max(1, limit))],
  );
  return Object.freeze(result.rows);
}

export async function getCrawlById(
  db: QueryExecutor,
  crawlId: string,
): Promise<CrawlRecord | null> {
  const result = await db.query<CrawlRecord>('SELECT * FROM crawls WHERE id = $1', [crawlId]);
  const row = result.rows[0];
  return row ? Object.freeze({ ...row }) : null;
}

export async function listDlqJobs(
  db: QueryExecutor,
  status?: 'failed' | 'retried' | 'resolved',
): Promise<readonly DlqJobRecord[]> {
  const result = status
    ? await db.query<DlqJobRecord>(
        'SELECT * FROM dlq_jobs WHERE status = $1 ORDER BY failed_at DESC LIMIT 200',
        [status],
      )
    : await db.query<DlqJobRecord>('SELECT * FROM dlq_jobs ORDER BY failed_at DESC LIMIT 200');
  return Object.freeze(result.rows);
}

export async function getDlqJobById(
  db: QueryExecutor,
  dlqId: string,
): Promise<DlqJobRecord | null> {
  const result = await db.query<DlqJobRecord>('SELECT * FROM dlq_jobs WHERE id = $1', [dlqId]);
  const row = result.rows[0];
  return row ? Object.freeze({ ...row }) : null;
}
