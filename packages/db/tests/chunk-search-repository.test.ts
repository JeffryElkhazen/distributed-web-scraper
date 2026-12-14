import { describe, expect, it, vi } from 'vitest';
import type { QueryExecutor, QueryResult } from '../src/client.js';
import { searchChunksByKeyword, searchChunksByVector } from '../src/index.js';

function createExecutor(handler: (sql: string, params?: readonly unknown[]) => QueryResult): {
  db: QueryExecutor;
  queries: { sql: string; params?: readonly unknown[] }[];
} {
  const queries: { sql: string; params?: readonly unknown[] }[] = [];
  const db: QueryExecutor = {
    query: vi.fn(async <T>(sql: string, params?: readonly unknown[]) => {
      queries.push({ sql, params });
      return handler(sql, params) as QueryResult<T>;
    }),
  };
  return { db, queries };
}

describe('chunk-search-repository', () => {
  it('searches active chunks by keyword with OR-relaxed tsquery, optional site filter, and ts_headline', async () => {
    const { db, queries } = createExecutor(() => ({
      rows: [
        {
          id: 'chunk-1',
          document_id: 'doc-1',
          document_version: 2,
          site: 'librivox',
          source_url: 'https://librivox.org/pride-and-prejudice-by-jane-austen/',
          title: 'Pride and Prejudice',
          chunk_profile: 'compact',
          chunk_index: 0,
          heading_path: ['Pride and Prejudice', 'Metadata'],
          block_types: ['metadata'],
          content_text: 'author: Jane Austen | readers: Karen Savage',
          token_count: 14,
          score: 0.42,
          snippet: 'author: <mark>Jane</mark> <mark>Austen</mark>',
        },
      ],
      rowCount: 1,
    }));

    const results = await searchChunksByKeyword(db, {
      query: 'Jane Austen',
      chunkProfile: 'compact',
      site: 'librivox',
      limit: 10,
    });

    expect(Object.isFrozen(results)).toBe(true);
    expect(results).toHaveLength(1);
    expect(Object.isFrozen(results[0])).toBe(true);
    expect(results[0]?.score).toBe(0.42);
    expect(results[0]?.snippet).toContain('<mark>Jane</mark>');

    const sql = queries[0]?.sql ?? '';
    expect(sql).toContain('dc.is_active = TRUE');
    expect(sql).toContain('dc.chunk_profile =');
    expect(sql).toContain('dc.site =');
    expect(sql).toContain("plainto_tsquery('english', $1)");
    expect(sql).toContain('q.tsq IS NOT NULL');
    expect(sql).toContain('ts_headline(');
    expect(queries[0]?.params).toEqual(['Jane Austen', 'compact', 'librivox', 10]);

    // Blank query short-circuits without hitting PostgreSQL
    const empty = await searchChunksByKeyword(db, {
      query: '   ',
      chunkProfile: 'compact',
    });
    expect(empty).toEqual([]);
    expect(queries).toHaveLength(1);
  });

  it('searches active chunks by cosine similarity via pgvector <=> operator', async () => {
    const { db, queries } = createExecutor(() => ({
      rows: [
        {
          id: 'chunk-2',
          document_id: 'doc-2',
          document_version: 1,
          site: 'standardebooks',
          source_url: 'https://standardebooks.org/ebooks/jane-austen/pride-and-prejudice',
          title: 'Pride and Prejudice',
          chunk_profile: 'compact',
          chunk_index: 1,
          heading_path: ['Pride and Prejudice', 'Description'],
          block_types: ['paragraph'],
          content_text: 'Elizabeth Bennet navigates Regency society and misunderstandings.',
          token_count: 18,
          score: 0.91,
        },
      ],
      rowCount: 1,
    }));

    const results = await searchChunksByVector(db, {
      embedding: [0.1, 0.2, 0.3],
      chunkProfile: 'compact',
      limit: 5,
    });

    expect(Object.isFrozen(results)).toBe(true);
    expect(results).toHaveLength(1);
    expect(results[0]?.score).toBeCloseTo(0.91, 6);
    expect(results[0]?.snippet).toContain('Elizabeth Bennet');

    const sql = queries[0]?.sql ?? '';
    expect(sql).toContain('dc.is_active = TRUE');
    expect(sql).toContain('1 - (dc.embedding <=> $1::vector)');
    expect(sql).toContain('ORDER BY dc.embedding <=> $1::vector ASC');
    expect(queries[0]?.params).toEqual(['[0.1,0.2,0.3]', 'compact', 5]);
  });
});
