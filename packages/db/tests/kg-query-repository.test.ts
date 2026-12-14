import { describe, expect, it, vi } from 'vitest';
import type { QueryExecutor, QueryResult } from '../src/client.js';
import {
  findSeedNodesForQuestion,
  getChunksByIds,
  searchKgNodes,
  traverseKgSubgraph,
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

describe('kg-query-repository', () => {
  it('searches kg_node by name and kg_alias with optional type filter', async () => {
    const { db, queries } = createExecutor(() => ({
      rows: [
        {
          id: '10',
          type: 'Author',
          key: 'author:jane-austen',
          name: 'Jane Austen',
          props: {},
        },
      ],
      rowCount: 1,
    }));

    const rows = await searchKgNodes(db, { query: 'Austen', type: 'Author', limit: 5 });
    expect(Object.isFrozen(rows)).toBe(true);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.name).toBe('Jane Austen');
    expect(queries[0]?.sql).toContain('FROM kg_node n');
    expect(queries[0]?.sql).toContain('n.type = $2');

    const empty = await searchKgNodes(db, { query: '   ' });
    expect(empty).toEqual([]);
  });

  it('finds seed nodes from question alias matches and optional pgvector embedding', async () => {
    const { db, queries } = createExecutor((sql) => {
      if (sql.includes('JOIN kg_alias a')) {
        return {
          rows: [
            { id: '10', type: 'Author', key: 'author:jane-austen', name: 'Jane Austen', props: {} },
          ],
          rowCount: 1,
        };
      }
      if (sql.includes('embedding <=>')) {
        return {
          rows: [
            { id: '10', type: 'Author', key: 'author:jane-austen', name: 'Jane Austen', props: {} },
            {
              id: '42',
              type: 'Book',
              key: 'book:pride-and-prejudice',
              name: 'Pride and Prejudice',
              props: {},
            },
          ],
          rowCount: 2,
        };
      }
      return { rows: [], rowCount: 0 };
    });

    const seeds = await findSeedNodesForQuestion(db, {
      normalizedQuestion: 'who narrated books written by jane austen',
      queryEmbedding: [0.1, 0.2, 0.3],
      limit: 5,
    });

    expect(Object.isFrozen(seeds)).toBe(true);
    expect(seeds.map((s) => s.id)).toEqual(['10', '42']);
    expect(queries).toHaveLength(2);
    expect(queries[0]?.sql).toContain('length(a.normalized_alias) DESC');
    expect(queries[1]?.sql).toContain('embedding <=> $1::vector');
  });

  it('traverses >= 2 hops using PostgreSQL WITH RECURSIVE, prevents cycles, and respects includeLinkEdges', async () => {
    const { db, queries } = createExecutor((sql) => {
      if (sql.includes('WITH RECURSIVE')) {
        return {
          rows: [
            {
              edge_id: '100',
              edge_type: 'WROTE',
              src_id: '10',
              dst_id: '42',
              edge_props: { role: 'author' },
              hop: 1,
            },
            {
              edge_id: '101',
              edge_type: 'NARRATED',
              src_id: '77',
              dst_id: '42',
              edge_props: { chapterCount: 61 },
              hop: 2,
            },
          ],
          rowCount: 2,
        };
      }
      if (sql.includes('FROM kg_node')) {
        return {
          rows: [
            { id: '10', type: 'Author', key: 'author:jane-austen', name: 'Jane Austen', props: {} },
            {
              id: '42',
              type: 'Book',
              key: 'book:pride-and-prejudice',
              name: 'Pride and Prejudice',
              props: {},
            },
            {
              id: '77',
              type: 'Narrator',
              key: 'narrator:karen-savage',
              name: 'Karen Savage',
              props: {},
            },
          ],
          rowCount: 3,
        };
      }
      if (sql.includes('FROM kg_evidence')) {
        return {
          rows: [
            {
              edge_id: '100',
              document_id: 'doc-1',
              document_version: 1,
              chunk_id: 'chunk-1',
              source_url: 'https://standardebooks.org/ebooks/jane-austen/pride-and-prejudice',
              span: 'by Jane Austen',
            },
            {
              edge_id: '101',
              document_id: 'doc-2',
              document_version: 1,
              chunk_id: 'chunk-2',
              source_url: 'https://librivox.org/pride-and-prejudice-by-jane-austen/',
              span: 'readers: Karen Savage',
            },
          ],
          rowCount: 2,
        };
      }
      return { rows: [], rowCount: 0 };
    });

    const empty = await traverseKgSubgraph(db, { seedNodeIds: [] });
    expect(empty.nodes).toEqual([]);
    expect(empty.edges).toEqual([]);
    expect(queries).toHaveLength(0);

    const subgraph = await traverseKgSubgraph(db, {
      seedNodeIds: ['10'],
      maxDepth: 2,
      includeLinkEdges: false,
      maxEdges: 40,
    });

    expect(Object.isFrozen(subgraph)).toBe(true);
    expect(subgraph.depth).toBe(2);
    expect(subgraph.nodes).toHaveLength(3);
    expect(subgraph.edges).toHaveLength(2);
    expect(subgraph.edges[0]?.evidence[0]?.sourceUrl).toContain('standardebooks.org');
    expect(subgraph.edges[1]?.evidence[0]?.chunkId).toBe('chunk-2');

    const recursiveSql = queries[0]?.sql ?? '';
    expect(recursiveSql).toContain('WITH RECURSIVE');
    expect(recursiveSql).toContain('ANY(t.visited)');
    expect(recursiveSql).toContain("e.type <> 'LINKS_TO'");

    await traverseKgSubgraph(db, { seedNodeIds: ['10'], includeLinkEdges: true });
    const withLinksSql = queries[3]?.sql ?? '';
    expect(withLinksSql).not.toContain("e.type <> 'LINKS_TO'");
  });

  it('hydrates chunks by IDs and short-circuits on empty input', async () => {
    const { db, queries } = createExecutor(() => ({
      rows: [
        {
          id: 'chunk-1',
          document_id: 'doc-1',
          document_version: 1,
          site: 'librivox',
          source_url: 'https://librivox.org/pride',
          title: 'Pride and Prejudice',
          chunk_profile: 'compact',
          chunk_index: 0,
          heading_path: ['Pride and Prejudice'],
          block_types: ['metadata'],
          content_text: 'author: Jane Austen | readers: Karen Savage',
          token_count: 10,
        },
      ],
      rowCount: 1,
    }));

    expect(await getChunksByIds(db, [])).toEqual([]);
    expect(queries).toHaveLength(0);

    const chunks = await getChunksByIds(db, ['chunk-1']);
    expect(Object.isFrozen(chunks)).toBe(true);
    expect(chunks).toHaveLength(1);
    expect(chunks[0]?.id).toBe('chunk-1');
    expect(chunks[0]?.score).toBe(1);
  });
});
