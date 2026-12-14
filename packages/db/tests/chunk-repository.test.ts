import { describe, expect, it, vi } from 'vitest';
import type { QueryExecutor, QueryResult, TransactionalPool } from '../src/client.js';
import {
  deactivateDocumentChunks,
  deactivateRemovedDocumentChunks,
  formatPgVector,
  getActiveChunksForDocument,
  getChunkStats,
  parsePgVector,
  replaceDocumentChunks,
  type ChunkUpsertInput,
} from '../src/index.js';

function createFakePool(handler: (sql: string, params?: readonly unknown[]) => QueryResult): {
  pool: TransactionalPool;
  queries: { sql: string; params?: readonly unknown[] }[];
  released: () => number;
} {
  const queries: { sql: string; params?: readonly unknown[] }[] = [];
  let releaseCount = 0;

  const client: QueryExecutor & { release: () => void } = {
    query: vi.fn(async <T>(sql: string, params?: readonly unknown[]) => {
      queries.push({ sql, params });
      return handler(sql, params) as QueryResult<T>;
    }),
    release: vi.fn(() => {
      releaseCount += 1;
    }),
  };

  const pool: TransactionalPool = {
    query: client.query,
    connect: vi.fn(async () => client),
  };

  return { pool, queries, released: () => releaseCount };
}

function makeSampleChunk(index: number): ChunkUpsertInput {
  return {
    chunkIndex: index,
    headingPath: ['Pride and Prejudice', 'Description'],
    blockTypes: ['paragraph'],
    contentText: `Chunk body ${index}`,
    tokenCount: 12,
    contentHash: String(index).repeat(64).slice(0, 64),
    embeddingModel: 'nomic-embed-text',
    embedding: [0.1, 0.2, 0.3],
  };
}

describe('pgvector helpers', () => {
  it('formats and parses pgvector literals immutably and rejects invalid vectors', () => {
    expect(formatPgVector([0.1, -0.25, 3])).toBe('[0.1,-0.25,3]');
    expect(() => formatPgVector([])).toThrow(/empty/i);
    expect(() => formatPgVector([0.1, Number.NaN])).toThrow(/finite/i);
    expect(() => formatPgVector([Number.POSITIVE_INFINITY])).toThrow(/finite/i);

    const parsedFromString = parsePgVector('[0.1, -0.25, 3]');
    expect(parsedFromString).toEqual([0.1, -0.25, 3]);
    expect(Object.isFrozen(parsedFromString)).toBe(true);

    const parsedFromArray = parsePgVector([0.5, 0.6]);
    expect(parsedFromArray).toEqual([0.5, 0.6]);
    expect(Object.isFrozen(parsedFromArray)).toBe(true);
  });
});

describe('chunk-repository', () => {
  it('replaces document chunks atomically, deactivates prior versions, and prunes stale indices', async () => {
    const { pool, queries, released } = createFakePool((sql) => {
      if (sql.includes('UPDATE document_chunks') && sql.includes('document_version <> $3')) {
        return { rows: [], rowCount: 3 };
      }
      return { rows: [], rowCount: 1 };
    });

    const result = await replaceDocumentChunks(pool, {
      documentId: 'doc-1',
      documentVersion: 2,
      site: 'librivox',
      sourceUrl: 'https://librivox.org/pride-and-prejudice-by-jane-austen/',
      title: 'Pride and Prejudice',
      chunkProfile: 'compact',
      chunks: [makeSampleChunk(0), makeSampleChunk(1)],
    });

    expect(Object.isFrozen(result)).toBe(true);
    expect(result).toEqual({
      documentId: 'doc-1',
      documentVersion: 2,
      chunkProfile: 'compact',
      chunksStored: 2,
      chunksDeactivated: 3,
    });

    expect(queries[0]?.sql).toBe('BEGIN');
    expect(
      queries.some(
        (q) =>
          q.sql.includes('UPDATE document_chunks') &&
          q.sql.includes('SET is_active = FALSE') &&
          q.sql.includes('document_version <> $3'),
      ),
    ).toBe(true);
    expect(
      queries.some(
        (q) =>
          q.sql.includes('INSERT INTO document_chunks') &&
          q.sql.includes('ON CONFLICT (document_id, document_version, chunk_profile, chunk_index)'),
      ),
    ).toBe(true);
    expect(
      queries.some(
        (q) => q.sql.includes('DELETE FROM document_chunks') && q.sql.includes('chunk_index >= $4'),
      ),
    ).toBe(true);
    expect(queries[queries.length - 1]?.sql).toBe('COMMIT');
    expect(released()).toBe(1);
  });

  it('deactivates prior chunks cleanly even when new chunk list is empty, and rolls back on error', async () => {
    const emptyRes = createFakePool((sql) => {
      if (sql.includes('UPDATE document_chunks')) {
        return { rows: [], rowCount: 2 };
      }
      return { rows: [], rowCount: 0 };
    });

    const emptyOutcome = await replaceDocumentChunks(emptyRes.pool, {
      documentId: 'doc-1',
      documentVersion: 3,
      site: 'librivox',
      sourceUrl: 'https://librivox.org/book',
      title: 'Empty',
      chunkProfile: 'broad',
      chunks: [],
    });

    expect(emptyOutcome.chunksStored).toBe(0);
    expect(emptyOutcome.chunksDeactivated).toBe(2);
    expect(emptyRes.queries.some((q) => q.sql.includes('INSERT INTO document_chunks'))).toBe(false);

    const failing = createFakePool((sql) => {
      if (sql.includes('INSERT INTO document_chunks')) {
        throw new Error('vector dimension mismatch');
      }
      return { rows: [], rowCount: 0 };
    });

    await expect(
      replaceDocumentChunks(failing.pool, {
        documentId: 'doc-1',
        documentVersion: 2,
        site: 'librivox',
        sourceUrl: 'https://librivox.org/book',
        title: 'Fail',
        chunkProfile: 'compact',
        chunks: [makeSampleChunk(0)],
      }),
    ).rejects.toThrow(/vector dimension mismatch/);

    expect(failing.queries.some((q) => q.sql === 'ROLLBACK')).toBe(true);
    expect(failing.released()).toBe(1);
  });

  it('deactivates chunks for a single document or removed documents and reads active chunks & stats', async () => {
    const { pool, queries } = createFakePool((sql) => {
      if (sql.includes('UPDATE document_chunks dc')) {
        return { rows: [], rowCount: 5 };
      }
      if (sql.includes('UPDATE document_chunks')) {
        return { rows: [], rowCount: 2 };
      }
      if (sql.includes('FROM document_chunks') && sql.includes('WHERE document_id = $1')) {
        return {
          rows: [
            {
              id: 'chunk-1',
              document_id: 'doc-1',
              document_version: 2,
              site: 'librivox',
              source_url: 'https://librivox.org/book',
              title: 'Book',
              chunk_profile: 'compact',
              chunk_index: 0,
              heading_path: ['Book'],
              block_types: ['paragraph'],
              content_text: 'Hello',
              token_count: 2,
              content_hash: 'a'.repeat(64),
              embedding_model: 'nomic-embed-text',
              is_active: true,
              created_at: '2026-12-14T19:00:00.000Z',
            },
          ],
          rowCount: 1,
        };
      }
      if (sql.includes('GROUP BY chunk_profile')) {
        return {
          rows: [
            {
              chunk_profile: 'compact',
              active_chunks: '12',
              inactive_chunks: '3',
              active_documents: '4',
            },
          ],
          rowCount: 1,
        };
      }
      return { rows: [], rowCount: 0 };
    });

    expect(await deactivateDocumentChunks(pool, 'doc-1')).toBe(2);
    expect(await deactivateRemovedDocumentChunks(pool)).toBe(5);
    expect(await deactivateRemovedDocumentChunks(pool, 'librivox')).toBe(5);
    expect(queries.some((q) => q.params?.includes('librivox'))).toBe(true);

    const active = await getActiveChunksForDocument(pool, 'doc-1', 'compact');
    expect(Object.isFrozen(active)).toBe(true);
    expect(active).toHaveLength(1);
    expect(active[0]?.chunk_index).toBe(0);

    const stats = await getChunkStats(pool);
    expect(Object.isFrozen(stats)).toBe(true);
    expect(stats).toEqual([
      {
        chunkProfile: 'compact',
        activeChunks: 12,
        inactiveChunks: 3,
        activeDocuments: 4,
      },
    ]);
  });
});
