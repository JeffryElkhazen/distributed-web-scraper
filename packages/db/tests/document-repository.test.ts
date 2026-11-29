import { describe, expect, it, vi } from 'vitest';
import type { CleanedDocumentInput } from '@scraper/shared';
import {
  markMissingDocumentsRemoved,
  savePageLinks,
  saveRawPage,
  upsertVersionedDocument,
} from '../src/repositories/document-repository.js';
import type { QueryExecutor, QueryResult, TransactionalPool } from '../src/client.js';

const sampleDoc: CleanedDocumentInput = {
  url: 'https://books.toscrape.com/catalogue/a-light-in-the-attic_1000/index.html',
  site: 'books-toscrape',
  title: 'A Light in the Attic',
  blocks: [
    { type: 'heading', level: 1, text: 'A Light in the Attic' },
    { type: 'paragraph', text: 'Original description.' },
  ],
  siteFields: { price: 51.77 },
  contentHash: '1'.repeat(64),
  crawledAt: '2026-11-29T12:00:00.000Z',
  etag: '"v1"',
  links: [
    {
      targetUrl: 'https://books.toscrape.com/catalogue/category/books/poetry_23/index.html',
      linkText: 'Poetry',
    },
  ],
};

function createFakePool(handler: (sql: string, params?: readonly unknown[]) => QueryResult): {
  pool: TransactionalPool;
  queries: { sql: string; params?: readonly unknown[] }[];
} {
  const queries: { sql: string; params?: readonly unknown[] }[] = [];

  const client: QueryExecutor & { release: () => void } = {
    query: vi.fn(async <T>(sql: string, params?: readonly unknown[]) => {
      queries.push({ sql, params });
      return handler(sql, params) as QueryResult<T>;
    }),
    release: vi.fn(),
  };

  const pool: TransactionalPool = {
    query: client.query,
    connect: vi.fn(async () => client),
  };

  return { pool, queries };
}

describe('upsertVersionedDocument', () => {
  it('creates a new document and version 1 when the URL has never been seen', async () => {
    const { pool, queries } = createFakePool((sql) => {
      if (sql.includes('SELECT id, current_version, content_hash, status FROM documents')) {
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes('INSERT INTO documents')) {
        return { rows: [{ id: 'doc-1' }], rowCount: 1 };
      }
      return { rows: [], rowCount: 1 };
    });

    const result = await upsertVersionedDocument(pool, {
      crawlId: 'crawl-1',
      rawPageId: 'raw-1',
      document: sampleDoc,
    });

    expect(result).toEqual({
      documentId: 'doc-1',
      version: 1,
      action: 'created',
    });
    expect(queries.some((q) => q.sql.includes('INSERT INTO documents'))).toBe(true);
    expect(queries.some((q) => q.sql.includes('INSERT INTO document_versions'))).toBe(true);
    expect(queries.some((q) => q.sql === 'COMMIT')).toBe(true);
  });

  it('is idempotent and skips creating a new version when contentHash is unchanged', async () => {
    const { pool, queries } = createFakePool((sql) => {
      if (sql.includes('SELECT id, current_version, content_hash, status FROM documents')) {
        return {
          rows: [
            {
              id: 'doc-1',
              current_version: 1,
              content_hash: sampleDoc.contentHash,
              status: 'active',
            },
          ],
          rowCount: 1,
        };
      }
      return { rows: [], rowCount: 1 };
    });

    const result = await upsertVersionedDocument(pool, {
      crawlId: 'crawl-2',
      rawPageId: 'raw-2',
      document: sampleDoc,
    });

    expect(result).toEqual({
      documentId: 'doc-1',
      version: 1,
      action: 'unchanged',
    });
    expect(queries.some((q) => q.sql.includes('INSERT INTO document_versions'))).toBe(false);
    expect(queries.some((q) => q.sql.includes('UPDATE documents'))).toBe(true);
  });

  it('increments version and appends to document_versions when contentHash changes', async () => {
    const { pool, queries } = createFakePool((sql) => {
      if (sql.includes('SELECT id, current_version, content_hash, status FROM documents')) {
        return {
          rows: [
            {
              id: 'doc-1',
              current_version: 1,
              content_hash: '0'.repeat(64),
              status: 'removed',
            },
          ],
          rowCount: 1,
        };
      }
      return { rows: [], rowCount: 1 };
    });

    const result = await upsertVersionedDocument(pool, {
      crawlId: 'crawl-2',
      rawPageId: 'raw-2',
      document: sampleDoc,
    });

    expect(result).toEqual({
      documentId: 'doc-1',
      version: 2,
      action: 'updated',
    });

    const versionInsert = queries.find((q) => q.sql.includes('INSERT INTO document_versions'));
    expect(versionInsert).toBeDefined();
    expect(versionInsert?.params).toContain(2);

    const docUpdate = queries.find((q) => q.sql.includes('UPDATE documents'));
    expect(docUpdate?.sql).toContain("status = 'active'");
  });

  it('rolls back the transaction when a query fails', async () => {
    const { pool, queries } = createFakePool((sql) => {
      if (sql.includes('SELECT id, current_version')) {
        throw new Error('simulated DB connection error');
      }
      return { rows: [], rowCount: 0 };
    });

    await expect(
      upsertVersionedDocument(pool, {
        crawlId: 'crawl-1',
        rawPageId: 'raw-1',
        document: sampleDoc,
      }),
    ).rejects.toThrow('simulated DB connection error');

    expect(queries.some((q) => q.sql === 'ROLLBACK')).toBe(true);
  });
});

describe('markMissingDocumentsRemoved', () => {
  it('marks unseen active pages as removed instead of deleting them', async () => {
    const { pool, queries } = createFakePool(() => ({ rows: [], rowCount: 3 }));

    const count = await markMissingDocumentsRemoved(pool, 'books-toscrape', 'crawl-2');

    expect(count).toBe(3);
    expect(queries[0]?.sql).toContain("SET status = 'removed'");
    expect(queries[0]?.sql).not.toMatch(/\bDELETE\b/i);
    expect(queries[0]?.params).toEqual(['books-toscrape', 'crawl-2']);
  });

  it('returns 0 when rowCount is null', async () => {
    const { pool } = createFakePool(() => ({ rows: [], rowCount: null }));
    expect(await markMissingDocumentsRemoved(pool, 'books-toscrape', 'crawl-2')).toBe(0);
  });
});

describe('saveRawPage and savePageLinks', () => {
  it('saves raw page with ON CONFLICT idempotency and throws if no row returned', async () => {
    const { pool, queries } = createFakePool(() => ({
      rows: [{ id: 'raw-123' }],
      rowCount: 1,
    }));

    const id = await saveRawPage(pool, {
      crawlId: 'crawl-1',
      site: 'books-toscrape',
      url: sampleDoc.url,
      statusCode: 200,
      rawHtml: '<html><body>Hello</body></html>',
      contentHash: sampleDoc.contentHash,
      fetchedAt: '2026-11-29T12:00:00.000Z',
    });

    expect(id).toBe('raw-123');
    expect(queries[0]?.sql).toContain('ON CONFLICT (crawl_id, url) DO UPDATE');

    const { pool: emptyPool } = createFakePool(() => ({ rows: [], rowCount: 0 }));
    await expect(
      saveRawPage(emptyPool, {
        crawlId: 'crawl-1',
        site: 'books-toscrape',
        url: sampleDoc.url,
        statusCode: 200,
        rawHtml: '<html/>',
        contentHash: sampleDoc.contentHash,
        fetchedAt: '2026-11-29T12:00:00.000Z',
      }),
    ).rejects.toThrow(/Failed to persist raw page/);
  });

  it('skips querying when links array is empty and deduplicates links on upsert', async () => {
    const { pool, queries } = createFakePool(() => ({ rows: [], rowCount: 1 }));

    await savePageLinks(pool, {
      sourceDocumentId: 'doc-1',
      sourceUrl: sampleDoc.url,
      crawlId: 'crawl-1',
      links: [],
    });
    expect(queries).toHaveLength(0);

    await savePageLinks(pool, {
      sourceDocumentId: 'doc-1',
      sourceUrl: sampleDoc.url,
      crawlId: 'crawl-1',
      links: [...sampleDoc.links, ...sampleDoc.links],
    });
    expect(queries).toHaveLength(1);
    expect(queries[0]?.sql).toContain('ON CONFLICT (source_document_id, target_url) DO UPDATE');
    expect(queries[0]?.params?.[3]).toHaveLength(1);
  });
});
