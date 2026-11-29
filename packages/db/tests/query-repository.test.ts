import { describe, expect, it, vi } from 'vitest';
import {
  getCrawlById,
  getDlqJobById,
  getDocumentById,
  getDocumentVersions,
  getRawPageById,
  listCrawls,
  listDlqJobs,
  listDocuments,
  searchDocuments,
} from '../src/repositories/query-repository.js';
import type { QueryExecutor, QueryResult } from '../src/client.js';

function createFakeDb(handler: (sql: string, params?: readonly unknown[]) => QueryResult) {
  const calls: { sql: string; params?: readonly unknown[] }[] = [];
  const db: QueryExecutor = {
    query: vi.fn(async <T>(sql: string, params?: readonly unknown[]) => {
      calls.push({ sql, params });
      return handler(sql, params) as QueryResult<T>;
    }),
  };
  return { db, calls };
}

describe('query-repository', () => {
  it('lists documents with site/status filters and pagination', async () => {
    const { db, calls } = createFakeDb((sql) => {
      if (sql.includes('COUNT(*)')) {
        return { rows: [{ total: '25' }], rowCount: 1 };
      }
      return {
        rows: [{ id: 'doc-1', site: 'books-toscrape', title: 'Book 1' }],
        rowCount: 1,
      };
    });

    const page = await listDocuments(db, {
      site: 'books-toscrape',
      status: 'active',
      page: 2,
      pageSize: 10,
    });

    expect(page.total).toBe(25);
    expect(page.page).toBe(2);
    expect(page.pageSize).toBe(10);
    expect(page.items).toHaveLength(1);
    expect(calls[1]?.params).toEqual(['books-toscrape', 'active', 10, 10]);
  });

  it('uses PostgreSQL full-text search (plainto_tsquery, ts_rank, ts_headline) instead of LIKE', async () => {
    const { db, calls } = createFakeDb(() => ({
      rows: [
        {
          id: 'doc-1',
          site: 'standardebooks',
          url: 'https://standardebooks.org/ebooks/jane-austen/pride-and-prejudice',
          title: 'Pride and Prejudice',
          current_version: 1,
          rank: 0.85,
          snippet: '<mark>Pride</mark> and <mark>Prejudice</mark> follows Elizabeth Bennet.',
          last_crawled_at: '2026-11-29T12:00:00.000Z',
        },
      ],
      rowCount: 1,
    }));

    const results = await searchDocuments(db, {
      query: 'pride prejudice',
      site: 'standardebooks',
      page: 1,
      pageSize: 10,
    });

    expect(results).toHaveLength(1);
    expect(results[0]?.snippet).toContain('<mark>');

    const sql = calls[0]?.sql ?? '';
    expect(sql).toContain("plainto_tsquery('english'");
    expect(sql).toContain('ts_rank(');
    expect(sql).toContain('ts_headline(');
    expect(sql).not.toMatch(/\bILIKE\b|\bLIKE\b/i);
  });

  it('retrieves document details with links, versions, raw page, crawls, and DLQ jobs', async () => {
    const { db } = createFakeDb((sql) => {
      if (sql.includes('FROM page_links')) {
        return {
          rows: [{ target_url: 'https://books.toscrape.com/next', link_text: 'Next' }],
          rowCount: 1,
        };
      }
      if (sql.includes('FROM documents WHERE id')) {
        return { rows: [{ id: 'doc-1', title: 'Book 1' }], rowCount: 1 };
      }
      if (sql.includes('FROM document_versions')) {
        return { rows: [{ version_number: 1 }, { version_number: 2 }], rowCount: 2 };
      }
      if (sql.includes('FROM raw_pages')) {
        return { rows: [{ id: 'raw-1', status_code: 200, raw_html: '<html/>' }], rowCount: 1 };
      }
      if (sql.includes('FROM crawls WHERE id')) {
        return { rows: [{ id: 'crawl-1', status: 'running' }], rowCount: 1 };
      }
      if (sql.includes('FROM crawls')) {
        return { rows: [{ id: 'crawl-1' }], rowCount: 1 };
      }
      if (sql.includes('FROM dlq_jobs WHERE id')) {
        return { rows: [{ id: 'dlq-1', status: 'failed' }], rowCount: 1 };
      }
      return { rows: [{ id: 'dlq-1', status: 'failed' }], rowCount: 1 };
    });

    const doc = await getDocumentById(db, 'doc-1');
    expect(doc?.links).toHaveLength(1);
    expect(await getDocumentVersions(db, 'doc-1')).toHaveLength(2);
    expect((await getRawPageById(db, 'raw-1'))?.status_code).toBe(200);
    expect((await getCrawlById(db, 'crawl-1'))?.status).toBe('running');
    expect(await listCrawls(db)).toHaveLength(1);
    expect(await listDlqJobs(db, 'failed')).toHaveLength(1);
    expect(await listDlqJobs(db)).toHaveLength(1);
    expect((await getDlqJobById(db, 'dlq-1'))?.id).toBe('dlq-1');
  });

  it('handles unfiltered queries and missing rows cleanly', async () => {
    const { db } = createFakeDb(() => ({ rows: [], rowCount: 0 }));

    const page = await listDocuments(db);
    expect(page.total).toBe(0);
    expect(page.items).toEqual([]);

    expect(await searchDocuments(db, { query: 'test' })).toEqual([]);
    expect(await getDocumentById(db, 'missing')).toBeNull();
    expect(await getRawPageById(db, 'missing')).toBeNull();
    expect(await getCrawlById(db, 'missing')).toBeNull();
    expect(await getDlqJobById(db, 'missing')).toBeNull();
  });
});
