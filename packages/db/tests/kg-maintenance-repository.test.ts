import { describe, expect, it, vi } from 'vitest';
import type { QueryExecutor, QueryResult, TransactionalPool } from '../src/client.js';
import {
  findKgNodesByTypeAndSurname,
  importPageLinksAsKgEdges,
  listKgMergeAudits,
  markKgMergeAuditChecked,
  pruneRemovedDocumentKgEvidence,
  pruneStaleDocumentKgEvidence,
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

describe('kg-maintenance-repository', () => {
  it('prunes stale document version evidence and orphan edges/nodes inside a transaction', async () => {
    const { pool, queries, released } = createFakePool((sql) => {
      if (sql.includes('DELETE FROM kg_evidence')) {
        return { rows: [], rowCount: 4 };
      }
      if (sql.includes('DELETE FROM kg_edge')) {
        return { rows: [], rowCount: 2 };
      }
      if (sql.includes('DELETE FROM kg_node')) {
        return { rows: [], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    });

    const res = await pruneStaleDocumentKgEvidence(pool, {
      documentId: 'doc-1',
      currentVersion: 4,
    });

    expect(Object.isFrozen(res)).toBe(true);
    expect(res).toEqual({
      evidenceDeleted: 4,
      edgesPruned: 2,
      nodesPruned: 1,
    });
    expect(queries[0]?.sql).toBe('BEGIN');
    expect(queries.some((q) => q.sql.includes('document_version < $2'))).toBe(true);
    expect(queries.some((q) => q.sql.includes('NOT EXISTS (SELECT 1 FROM kg_evidence'))).toBe(true);
    expect(queries[queries.length - 1]?.sql).toBe('COMMIT');
    expect(released()).toBe(1);
  });

  it('prunes all evidence for removed documents and rolls back on error', async () => {
    const ok = createFakePool(() => ({ rows: [], rowCount: 3 }));
    const res = await pruneRemovedDocumentKgEvidence(ok.pool, 'doc-removed');
    expect(res).toEqual({ evidenceDeleted: 3, edgesPruned: 3, nodesPruned: 3 });

    const failing = createFakePool((sql) => {
      if (sql.includes('DELETE FROM kg_edge')) {
        throw new Error('deadlock');
      }
      return { rows: [], rowCount: 0 };
    });
    await expect(
      pruneStaleDocumentKgEvidence(failing.pool, { documentId: 'doc-1', currentVersion: 2 }),
    ).rejects.toThrow(/deadlock/);
    expect(failing.queries.some((q) => q.sql === 'ROLLBACK')).toBe(true);
    expect(failing.released()).toBe(1);
  });

  it('queries surname candidates, lists merge audits, and updates hand-check status', async () => {
    const { pool, queries } = createFakePool((sql) => {
      if (sql.includes('FROM kg_node')) {
        return {
          rows: [{ id: '10', type: 'Author', key: 'author:jane-austen', name: 'Jane Austen' }],
          rowCount: 1,
        };
      }
      if (sql.includes('FROM kg_merge_audit')) {
        return {
          rows: [
            {
              id: '1',
              node_id: '10',
              entity_type: 'Author',
              canonical_name: 'Jane Austen',
              merged_alias: 'J. Austen',
              rule_name: 'compatible_initial_surname',
              source_url: 'https://librivox.org/pride',
              confidence: '0.850',
              hand_checked: false,
              is_correct: null,
              created_at: '2026-12-14T20:00:00.000Z',
            },
          ],
          rowCount: 1,
        };
      }
      return { rows: [], rowCount: 1 };
    });

    const candidates = await findKgNodesByTypeAndSurname(pool, 'Author', 'Austen');
    expect(Object.isFrozen(candidates)).toBe(true);
    expect(candidates[0]?.name).toBe('Jane Austen');

    const audits = await listKgMergeAudits(pool, 20);
    expect(audits).toHaveLength(1);
    expect(audits[0]?.confidence).toBe(0.85);

    await markKgMergeAuditChecked(pool, '1', true);
    expect(queries[queries.length - 1]?.sql).toContain('UPDATE kg_merge_audit');
    expect(queries[queries.length - 1]?.params).toEqual(['1', true]);
  });

  it('imports Phase 1 page_links between crawled books as bonus LINKS_TO edges with provenance', async () => {
    const { pool, queries } = createFakePool((sql) => {
      if (sql.includes('FROM page_links pl')) {
        return {
          rows: [
            {
              src_node_id: '101',
              dst_node_id: '102',
              document_id: 'doc-1',
              document_version: 2,
              source_url: 'https://books.toscrape.com/catalogue/a/index.html',
              link_text: 'Related Book',
            },
          ],
          rowCount: 1,
        };
      }
      if (sql.includes('INSERT INTO kg_edge')) {
        return { rows: [{ id: '888' }], rowCount: 1 };
      }
      return { rows: [], rowCount: 1 };
    });

    const result = await importPageLinksAsKgEdges(pool, 100);
    expect(Object.isFrozen(result)).toBe(true);
    expect(result).toEqual({ linksImported: 1 });
    expect(queries.some((q) => q.sql.includes("VALUES ('LINKS_TO'"))).toBe(true);
    expect(queries.some((q) => q.sql.includes('INSERT INTO kg_evidence'))).toBe(true);
  });
});
