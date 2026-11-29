import { describe, expect, it, vi } from 'vitest';
import { buildSampleExport } from '../src/export.js';
import type { QueryExecutor, QueryResult } from '../src/client.js';

describe('buildSampleExport', () => {
  it('exports cleaned documents grouped by site alongside version history for multi-version docs', async () => {
    const db: QueryExecutor = {
      query: vi.fn(async <T>(sql: string) => {
        if (sql.includes('FROM documents')) {
          return {
            rows: [
              {
                id: 'doc-1',
                site: 'books-toscrape',
                url: 'https://books.toscrape.com/b1',
                status: 'active',
                current_version: 2,
                title: 'Book One',
                content_blocks: [{ type: 'paragraph', text: 'v2 text' }],
                site_fields: { price: 12.99 },
                content_hash: 'a'.repeat(64),
                last_crawled_at: '2026-11-29T12:00:00.000Z',
              },
              {
                id: 'doc-2',
                site: 'standardebooks',
                url: 'https://standardebooks.org/ebooks/jane-austen/pride-and-prejudice',
                status: 'active',
                current_version: 1,
                title: 'Pride and Prejudice',
                content_blocks: [{ type: 'paragraph', text: 'Classic novel' }],
                site_fields: { author: 'Jane Austen' },
                content_hash: 'b'.repeat(64),
                last_crawled_at: '2026-11-29T12:05:00.000Z',
              },
            ],
            rowCount: 2,
          } as QueryResult<T>;
        }
        return {
          rows: [
            {
              document_id: 'doc-1',
              version_number: 1,
              title: 'Book One',
              content_blocks: [{ type: 'paragraph', text: 'v1 text' }],
              site_fields: { price: 10.99 },
              content_hash: '0'.repeat(64),
              crawled_at: '2026-11-29T11:00:00.000Z',
            },
            {
              document_id: 'doc-1',
              version_number: 2,
              title: 'Book One',
              content_blocks: [{ type: 'paragraph', text: 'v2 text' }],
              site_fields: { price: 12.99 },
              content_hash: 'a'.repeat(64),
              crawled_at: '2026-11-29T12:00:00.000Z',
            },
          ],
          rowCount: 2,
        } as QueryResult<T>;
      }),
    };

    const exported = await buildSampleExport(db, { perSiteLimit: 120 });

    expect(exported.summary.totalDocuments).toBe(2);
    expect(exported.summary.countsBySite).toEqual({
      'books-toscrape': 1,
      standardebooks: 1,
    });
    expect(exported.summary.multiVersionDocumentCount).toBe(1);
    expect(exported.documents[0]?.versions).toHaveLength(2);
    expect(exported.documents[1]?.versions).toHaveLength(0);
  });
});
