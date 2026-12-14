import { describe, expect, it, vi } from 'vitest';
import type { QueryExecutor, QueryResult } from '../src/client.js';
import {
  addKgAlias,
  getKgStats,
  insertKgEvidence,
  recordKgMergeAudit,
  upsertKgEdge,
  upsertKgNode,
} from '../src/index.js';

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

describe('kg-repository', () => {
  it('upserts kg_node with merged JSONB props and optional pgvector embedding', async () => {
    const { db, queries } = createExecutor(() => ({
      rows: [
        {
          id: '42',
          type: 'Book',
          key: 'book:pride-and-prejudice',
          name: 'Pride and Prejudice',
          props: { wordCount: 122189 },
          created_at: '2026-12-14T20:00:00.000Z',
        },
      ],
      rowCount: 1,
    }));

    const node = await upsertKgNode(db, {
      type: 'Book',
      key: 'book:pride-and-prejudice',
      name: 'Pride and Prejudice',
      props: { wordCount: 122189 },
      embedding: [0.1, 0.2, 0.3],
    });

    expect(Object.isFrozen(node)).toBe(true);
    expect(node.id).toBe('42');
    expect(queries[0]?.sql).toContain('ON CONFLICT (type, key) DO UPDATE');
    expect(queries[0]?.sql).toContain('kg_node.props || EXCLUDED.props');
    expect(queries[0]?.params?.[4]).toBe('[0.1,0.2,0.3]');
  });

  it('adds aliases, upserts edges, records merge audit, and enforces XOR target on kg_evidence', async () => {
    const { db, queries } = createExecutor((sql) => {
      if (sql.includes('INSERT INTO kg_edge')) {
        return { rows: [{ id: '99' }], rowCount: 1 };
      }
      if (sql.includes('INSERT INTO kg_evidence')) {
        return { rows: [{ id: '501' }], rowCount: 1 };
      }
      return { rows: [], rowCount: 1 };
    });

    await addKgAlias(db, {
      nodeId: '42',
      alias: 'Pride & Prejudice (Version 4)',
      normalizedAlias: 'pride and prejudice',
    });
    expect(queries[0]?.sql).toContain('INSERT INTO kg_alias');

    const edgeId = await upsertKgEdge(db, {
      type: 'WROTE',
      srcId: '10',
      dstId: '42',
      props: { role: 'author' },
    });
    expect(edgeId).toBe('99');
    expect(queries[1]?.sql).toContain('ON CONFLICT (type, src_id, dst_id, props) DO UPDATE');

    const nodeEvidenceId = await insertKgEvidence(db, {
      nodeId: '42',
      documentId: 'doc-1',
      documentVersion: 1,
      chunkId: 'chunk-1',
      sourceUrl: 'https://standardebooks.org/ebooks/jane-austen/pride-and-prejudice',
      span: 'Pride and Prejudice, by Jane Austen',
    });
    expect(nodeEvidenceId).toBe('501');

    const edgeEvidenceId = await insertKgEvidence(db, {
      edgeId: '99',
      documentId: 'doc-1',
      documentVersion: 1,
      sourceUrl: 'https://standardebooks.org/ebooks/jane-austen/pride-and-prejudice',
      span: 'by Jane Austen',
    });
    expect(edgeEvidenceId).toBe('501');

    await expect(
      insertKgEvidence(db, {
        documentId: 'doc-1',
        documentVersion: 1,
        sourceUrl: 'https://example.com',
        span: 'missing target',
      }),
    ).rejects.toThrow(/exactly one/i);

    await expect(
      insertKgEvidence(db, {
        nodeId: '42',
        edgeId: '99',
        documentId: 'doc-1',
        documentVersion: 1,
        sourceUrl: 'https://example.com',
        span: 'both targets',
      }),
    ).rejects.toThrow(/exactly one/i);

    await recordKgMergeAudit(db, {
      nodeId: '10',
      entityType: 'Author',
      canonicalName: 'Jane Austen',
      mergedAlias: 'J. Austen',
      ruleName: 'compatible_initial_shared_work',
      sourceUrl: 'https://librivox.org/pride-and-prejudice',
      confidence: 0.92,
    });
    expect(queries[queries.length - 1]?.sql).toContain('INSERT INTO kg_merge_audit');
  });

  it('aggregates KG node, edge, alias, evidence, and merge-audit counts', async () => {
    const { db } = createExecutor((sql) => {
      if (sql.includes('FROM kg_node')) {
        return {
          rows: [
            { type: 'Book', count: '12' },
            { type: 'Author', count: '5' },
          ],
          rowCount: 2,
        };
      }
      if (sql.includes('FROM kg_edge')) {
        return {
          rows: [
            { type: 'WROTE', count: '12' },
            { type: 'NARRATED', count: '8' },
          ],
          rowCount: 2,
        };
      }
      return {
        rows: [{ alias_count: '20', evidence_count: '45', merge_audit_count: '6' }],
        rowCount: 1,
      };
    });

    const stats = await getKgStats(db);
    expect(Object.isFrozen(stats)).toBe(true);
    expect(stats.totalNodes).toBe(17);
    expect(stats.totalEdges).toBe(20);
    expect(stats.nodesByType['Book']).toBe(12);
    expect(stats.edgesByType['WROTE']).toBe(12);
    expect(stats.totalAliases).toBe(20);
    expect(stats.totalEvidence).toBe(45);
    expect(stats.totalMergeAudits).toBe(6);
  });
});
