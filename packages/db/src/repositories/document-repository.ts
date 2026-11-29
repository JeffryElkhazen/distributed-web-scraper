import {
  buildSearchableText,
  type CleanedDocumentInput,
  type ExtractedLink,
} from '@scraper/shared';
import type { QueryExecutor, TransactionalPool } from '../client.js';

export interface SaveRawPageInput {
  readonly crawlId: string;
  readonly site: string;
  readonly url: string;
  readonly statusCode: number;
  readonly rawHtml: string;
  readonly contentHash: string;
  readonly etag?: string | undefined;
  readonly lastModified?: string | undefined;
  readonly fetchedAt: string;
}

export interface UpsertDocumentInput {
  readonly crawlId: string;
  readonly rawPageId: string;
  readonly document: CleanedDocumentInput;
}

export interface UpsertDocumentResult {
  readonly documentId: string;
  readonly version: number;
  readonly action: 'created' | 'updated' | 'unchanged';
}

interface ExistingDocRow {
  readonly id: string;
  readonly current_version: number;
  readonly content_hash: string;
  readonly status: 'active' | 'removed';
}

export async function saveRawPage(db: QueryExecutor, input: SaveRawPageInput): Promise<string> {
  const result = await db.query<{ id: string }>(
    `INSERT INTO raw_pages (
       crawl_id, site, url, status_code, raw_html, content_hash, etag, last_modified, fetched_at
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     ON CONFLICT (crawl_id, url) DO UPDATE
       SET status_code = EXCLUDED.status_code,
           raw_html = EXCLUDED.raw_html,
           content_hash = EXCLUDED.content_hash,
           etag = EXCLUDED.etag,
           last_modified = EXCLUDED.last_modified,
           fetched_at = EXCLUDED.fetched_at
     RETURNING id`,
    [
      input.crawlId,
      input.site,
      input.url,
      input.statusCode,
      input.rawHtml,
      input.contentHash,
      input.etag ?? null,
      input.lastModified ?? null,
      input.fetchedAt,
    ],
  );

  const row = result.rows[0];
  if (!row) {
    throw new Error(`Failed to persist raw page for ${input.url}`);
  }
  return row.id;
}

export async function upsertVersionedDocument(
  pool: TransactionalPool,
  input: UpsertDocumentInput,
): Promise<UpsertDocumentResult> {
  const { crawlId, rawPageId, document } = input;
  const searchableText = buildSearchableText(document.blocks);
  const blocksJson = JSON.stringify(document.blocks);
  const siteFieldsJson = JSON.stringify(document.siteFields);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const existingResult = await client.query<ExistingDocRow>(
      `SELECT id, current_version, content_hash, status FROM documents
       WHERE url = $1
       FOR UPDATE`,
      [document.url],
    );

    const existing = existingResult.rows[0];

    if (!existing) {
      const inserted = await client.query<{ id: string }>(
        `INSERT INTO documents (
           site, url, status, current_version, title, content_blocks, site_fields,
           content_hash, etag, last_modified, searchable_text,
           latest_raw_page_id, last_seen_crawl_id, first_crawled_at, last_crawled_at
         )
         VALUES ($1, $2, 'active', 1, $3, $4::jsonb, $5::jsonb, $6, $7, $8, $9, $10, $11, $12, $12)
         RETURNING id`,
        [
          document.site,
          document.url,
          document.title,
          blocksJson,
          siteFieldsJson,
          document.contentHash,
          document.etag ?? null,
          document.lastModified ?? null,
          searchableText,
          rawPageId,
          crawlId,
          document.crawledAt,
        ],
      );

      const created = inserted.rows[0];
      if (!created) {
        throw new Error(`Failed to insert document for ${document.url}`);
      }

      await client.query(
        `INSERT INTO document_versions (
           document_id, version_number, crawl_id, raw_page_id,
           title, content_blocks, site_fields, content_hash, crawled_at
         )
         VALUES ($1, 1, $2, $3, $4, $5::jsonb, $6::jsonb, $7, $8)
         ON CONFLICT (document_id, version_number) DO NOTHING`,
        [
          created.id,
          crawlId,
          rawPageId,
          document.title,
          blocksJson,
          siteFieldsJson,
          document.contentHash,
          document.crawledAt,
        ],
      );

      await client.query('COMMIT');
      return Object.freeze({ documentId: created.id, version: 1, action: 'created' });
    }

    if (existing.content_hash.trim() === document.contentHash) {
      await client.query(
        `UPDATE documents
         SET status = 'active',
             etag = COALESCE($2, etag),
             last_modified = COALESCE($3, last_modified),
             latest_raw_page_id = $4,
             last_seen_crawl_id = $5,
             last_crawled_at = $6
         WHERE id = $1`,
        [
          existing.id,
          document.etag ?? null,
          document.lastModified ?? null,
          rawPageId,
          crawlId,
          document.crawledAt,
        ],
      );

      await client.query('COMMIT');
      return Object.freeze({
        documentId: existing.id,
        version: existing.current_version,
        action: 'unchanged',
      });
    }

    const nextVersion = existing.current_version + 1;

    await client.query(
      `UPDATE documents
       SET status = 'active',
           current_version = $2,
           title = $3,
           content_blocks = $4::jsonb,
           site_fields = $5::jsonb,
           content_hash = $6,
           etag = $7,
           last_modified = $8,
           searchable_text = $9,
           latest_raw_page_id = $10,
           last_seen_crawl_id = $11,
           last_crawled_at = $12
       WHERE id = $1`,
      [
        existing.id,
        nextVersion,
        document.title,
        blocksJson,
        siteFieldsJson,
        document.contentHash,
        document.etag ?? null,
        document.lastModified ?? null,
        searchableText,
        rawPageId,
        crawlId,
        document.crawledAt,
      ],
    );

    await client.query(
      `INSERT INTO document_versions (
         document_id, version_number, crawl_id, raw_page_id,
         title, content_blocks, site_fields, content_hash, crawled_at
       )
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8, $9)
       ON CONFLICT (document_id, version_number) DO NOTHING`,
      [
        existing.id,
        nextVersion,
        crawlId,
        rawPageId,
        document.title,
        blocksJson,
        siteFieldsJson,
        document.contentHash,
        document.crawledAt,
      ],
    );

    await client.query('COMMIT');
    return Object.freeze({
      documentId: existing.id,
      version: nextVersion,
      action: 'updated',
    });
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function getDocumentCacheHeaders(
  db: QueryExecutor,
  url: string,
): Promise<{
  readonly etag?: string | undefined;
  readonly lastModified?: string | undefined;
} | null> {
  const result = await db.query<{ etag: string | null; last_modified: string | null }>(
    'SELECT etag, last_modified FROM documents WHERE url = $1',
    [url],
  );
  const row = result.rows[0];
  if (!row) {
    return null;
  }
  return Object.freeze({
    etag: row.etag ?? undefined,
    lastModified: row.last_modified ?? undefined,
  });
}

export async function touchDocumentUnchanged(
  db: QueryExecutor,
  url: string,
  crawlId: string,
): Promise<void> {
  await db.query(
    `UPDATE documents
     SET status = 'active',
         last_seen_crawl_id = $2,
         last_crawled_at = NOW()
     WHERE url = $1`,
    [url, crawlId],
  );
}

export async function markMissingDocumentsRemoved(
  db: QueryExecutor,
  site: string,
  crawlId: string,
): Promise<number> {
  const result = await db.query(
    `UPDATE documents
     SET status = 'removed'
     WHERE site = $1
       AND status = 'active'
       AND (last_seen_crawl_id IS NULL OR last_seen_crawl_id <> $2)`,
    [site, crawlId],
  );
  return result.rowCount ?? 0;
}

export async function savePageLinks(
  db: QueryExecutor,
  input: {
    readonly sourceDocumentId: string;
    readonly sourceUrl: string;
    readonly crawlId: string;
    readonly links: readonly ExtractedLink[];
  },
): Promise<void> {
  if (input.links.length === 0) {
    return;
  }

  const deduped = new Map<string, string>();
  for (const link of input.links) {
    if (!deduped.has(link.targetUrl)) {
      deduped.set(link.targetUrl, link.linkText);
    }
  }

  const targetUrls = Array.from(deduped.keys());
  const linkTexts = Array.from(deduped.values());

  await db.query(
    `INSERT INTO page_links (source_document_id, source_url, target_url, link_text, crawl_id)
     SELECT $1, $2, u.target_url, u.link_text, $3
     FROM unnest($4::text[], $5::text[]) AS u(target_url, link_text)
     ON CONFLICT (source_document_id, target_url) DO UPDATE
       SET link_text = EXCLUDED.link_text,
           crawl_id = EXCLUDED.crawl_id,
           discovered_at = NOW()`,
    [input.sourceDocumentId, input.sourceUrl, input.crawlId, targetUrls, linkTexts],
  );
}
