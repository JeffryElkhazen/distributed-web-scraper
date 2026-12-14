import type { QueryExecutor } from '../client.js';
import { formatPgVector } from './chunk-repository.js';
import type { ChunkCandidateRow } from './chunk-search-repository.js';
import type { KgEdgeType, KgNodeType } from './kg-repository.js';

export interface KgEdgeEvidenceRow {
  readonly documentId: string;
  readonly documentVersion: number;
  readonly chunkId: string | null;
  readonly sourceUrl: string;
  readonly span: string;
}

export interface KgSubgraphNode {
  readonly id: string;
  readonly type: KgNodeType;
  readonly key: string;
  readonly name: string;
  readonly props: Readonly<Record<string, unknown>>;
}

export interface KgSubgraphEdge {
  readonly id: string;
  readonly type: KgEdgeType;
  readonly srcId: string;
  readonly dstId: string;
  readonly props: Readonly<Record<string, unknown>>;
  readonly hop: number;
  readonly evidence: readonly KgEdgeEvidenceRow[];
}

export interface KgSubgraph {
  readonly seedNodeIds: readonly string[];
  readonly depth: number;
  readonly nodes: readonly KgSubgraphNode[];
  readonly edges: readonly KgSubgraphEdge[];
}

interface RawKgNodeRow {
  readonly id: string;
  readonly type: KgNodeType;
  readonly key: string;
  readonly name: string;
  readonly props: Readonly<Record<string, unknown>>;
}

function mapNodeRow(row: RawKgNodeRow): KgSubgraphNode {
  return Object.freeze({
    id: String(row.id),
    type: row.type,
    key: row.key,
    name: row.name,
    props: Object.freeze({ ...(row.props ?? {}) }),
  });
}

export async function searchKgNodes(
  db: QueryExecutor,
  input: {
    readonly query: string;
    readonly type?: KgNodeType | undefined;
    readonly limit?: number | undefined;
  },
): Promise<readonly KgSubgraphNode[]> {
  const trimmed = input.query.trim();
  if (!trimmed) {
    return Object.freeze([]);
  }

  const limit = Math.min(100, Math.max(1, input.limit ?? 20));
  const params: unknown[] = [`%${trimmed}%`];
  let typeFilter = '';
  if (input.type) {
    params.push(input.type);
    typeFilter = `AND n.type = $${params.length}`;
  }
  params.push(limit);
  const limitParam = `$${params.length}`;

  const result = await db.query<RawKgNodeRow>(
    `SELECT DISTINCT ON (n.id)
            n.id::text AS id, n.type, n.key, n.name, n.props
     FROM kg_node n
     LEFT JOIN kg_alias a ON a.node_id = n.id
     WHERE (n.name ILIKE $1 OR a.alias ILIKE $1)
       ${typeFilter}
     ORDER BY n.id ASC
     LIMIT ${limitParam}`,
    params,
  );

  return Object.freeze(result.rows.map(mapNodeRow));
}

/**
 * Matches entities mentioned in a question using `kg_alias.normalized_alias` substring
 * matching (prioritizing longer canonical mentions) plus optional `pgvector` node search.
 */
export async function findSeedNodesForQuestion(
  db: QueryExecutor,
  input: {
    readonly normalizedQuestion: string;
    readonly queryEmbedding?: readonly number[] | undefined;
    readonly limit?: number | undefined;
  },
): Promise<readonly KgSubgraphNode[]> {
  const limit = Math.min(25, Math.max(1, input.limit ?? 8));
  const normalized = input.normalizedQuestion.trim();
  const seen = new Map<string, KgSubgraphNode>();

  if (normalized) {
    const aliasResult = await db.query<RawKgNodeRow>(
      `SELECT DISTINCT ON (n.id)
              n.id::text AS id, n.type, n.key, n.name, n.props
       FROM kg_node n
       JOIN kg_alias a ON a.node_id = n.id
       WHERE length(a.normalized_alias) >= 3
         AND $1 LIKE '%' || a.normalized_alias || '%'
       ORDER BY n.id, length(a.normalized_alias) DESC`,
      [normalized],
    );

    const sortedByLength = [...aliasResult.rows].sort((a, b) => b.name.length - a.name.length);
    for (const row of sortedByLength) {
      if (seen.size >= limit) {
        break;
      }
      const mapped = mapNodeRow(row);
      seen.set(mapped.id, mapped);
    }
  }

  if (seen.size < limit && input.queryEmbedding && input.queryEmbedding.length > 0) {
    const vectorLiteral = formatPgVector(input.queryEmbedding);
    const vecResult = await db.query<RawKgNodeRow>(
      `SELECT id::text AS id, type, key, name, props
       FROM kg_node
       WHERE embedding IS NOT NULL
       ORDER BY embedding <=> $1::vector ASC
       LIMIT $2`,
      [vectorLiteral, limit],
    );
    for (const row of vecResult.rows) {
      if (seen.size >= limit) {
        break;
      }
      const id = String(row.id);
      if (!seen.has(id)) {
        seen.set(id, mapNodeRow(row));
      }
    }
  }

  return Object.freeze(Array.from(seen.values()));
}

/**
 * Traverses up to `maxDepth` hops (>= 2 by default) around `seedNodeIds` using a
 * cycle-safe PostgreSQL `WITH RECURSIVE` query and hydrates nodes, edges, and provenance.
 */
export async function traverseKgSubgraph(
  db: QueryExecutor,
  input: {
    readonly seedNodeIds: readonly string[];
    readonly maxDepth?: number | undefined;
    readonly includeLinkEdges?: boolean | undefined;
    readonly maxEdges?: number | undefined;
  },
): Promise<KgSubgraph> {
  const maxDepth = Math.min(6, Math.max(1, input.maxDepth ?? 2));
  const includeLinkEdges = input.includeLinkEdges ?? false;
  const maxEdges = Math.min(200, Math.max(1, input.maxEdges ?? 60));

  const uniqueSeeds = Array.from(
    new Set(input.seedNodeIds.map((id) => String(id).trim()).filter(Boolean)),
  );
  if (uniqueSeeds.length === 0) {
    return Object.freeze({
      seedNodeIds: Object.freeze([]),
      depth: maxDepth,
      nodes: Object.freeze([]),
      edges: Object.freeze([]),
    });
  }

  const linkFilter = includeLinkEdges ? '' : "AND e.type <> 'LINKS_TO'";

  const edgeRowsRes = await db.query<{
    edge_id: string;
    edge_type: KgEdgeType;
    src_id: string;
    dst_id: string;
    edge_props: Readonly<Record<string, unknown>>;
    hop: number;
  }>(
    `WITH RECURSIVE traversal AS (
       SELECT n.id AS node_id,
              0 AS depth,
              ARRAY[n.id]::bigint[] AS visited
       FROM kg_node n
       WHERE n.id = ANY($1::bigint[])

       UNION ALL

       SELECT CASE WHEN e.src_id = t.node_id THEN e.dst_id ELSE e.src_id END AS next_node_id,
              t.depth + 1 AS depth,
              t.visited || CASE WHEN e.src_id = t.node_id THEN e.dst_id ELSE e.src_id END
       FROM traversal t
       JOIN kg_edge e ON (e.src_id = t.node_id OR e.dst_id = t.node_id)
       WHERE t.depth < $2
         ${linkFilter}
         AND NOT (
           (CASE WHEN e.src_id = t.node_id THEN e.dst_id ELSE e.src_id END) = ANY(t.visited)
         )
     )
     SELECT DISTINCT ON (e.id)
            e.id::text AS edge_id,
            e.type AS edge_type,
            e.src_id::text AS src_id,
            e.dst_id::text AS dst_id,
            e.props AS edge_props,
            (t.depth + 1) AS hop
     FROM traversal t
     JOIN kg_edge e ON (e.src_id = t.node_id OR e.dst_id = t.node_id)
     WHERE t.depth < $2
       ${linkFilter}
     ORDER BY e.id ASC, hop ASC
     LIMIT $3`,
    [uniqueSeeds, maxDepth, maxEdges],
  );

  const nodeIdSet = new Set<string>(uniqueSeeds);
  const edgeIds: string[] = [];
  for (const row of edgeRowsRes.rows) {
    nodeIdSet.add(String(row.src_id));
    nodeIdSet.add(String(row.dst_id));
    edgeIds.push(String(row.edge_id));
  }

  const allNodeIds = Array.from(nodeIdSet);
  const nodesRes = await db.query<RawKgNodeRow>(
    `SELECT id::text AS id, type, key, name, props
     FROM kg_node
     WHERE id = ANY($1::bigint[])
     ORDER BY id ASC`,
    [allNodeIds],
  );

  const evidenceByEdgeId = new Map<string, KgEdgeEvidenceRow[]>();
  if (edgeIds.length > 0) {
    const evRes = await db.query<{
      edge_id: string;
      document_id: string;
      document_version: number;
      chunk_id: string | null;
      source_url: string;
      span: string;
    }>(
      `SELECT edge_id::text AS edge_id,
              document_id::text AS document_id,
              document_version,
              chunk_id::text AS chunk_id,
              source_url,
              span
       FROM kg_evidence
       WHERE edge_id = ANY($1::bigint[])
       ORDER BY id ASC`,
      [edgeIds],
    );

    for (const ev of evRes.rows) {
      const edgeId = String(ev.edge_id);
      const list = evidenceByEdgeId.get(edgeId) ?? [];
      list.push(
        Object.freeze({
          documentId: ev.document_id,
          documentVersion: Number(ev.document_version),
          chunkId: ev.chunk_id,
          sourceUrl: ev.source_url,
          span: ev.span,
        }),
      );
      evidenceByEdgeId.set(edgeId, list);
    }
  }

  const nodes = Object.freeze(nodesRes.rows.map(mapNodeRow));
  const edges = Object.freeze(
    edgeRowsRes.rows.map((row) =>
      Object.freeze({
        id: String(row.edge_id),
        type: row.edge_type,
        srcId: String(row.src_id),
        dstId: String(row.dst_id),
        props: Object.freeze({ ...(row.edge_props ?? {}) }),
        hop: Number(row.hop),
        evidence: Object.freeze([...(evidenceByEdgeId.get(String(row.edge_id)) ?? [])]),
      }),
    ),
  );

  return Object.freeze({
    seedNodeIds: Object.freeze(uniqueSeeds),
    depth: maxDepth,
    nodes,
    edges,
  });
}

/**
 * Hydrates active document chunks by UUID list for GraphRAG answer grounding.
 */
export async function getChunksByIds(
  db: QueryExecutor,
  chunkIds: readonly string[],
): Promise<readonly ChunkCandidateRow[]> {
  const uniqueIds = Array.from(new Set(chunkIds.map((id) => id.trim()).filter(Boolean)));
  if (uniqueIds.length === 0) {
    return Object.freeze([]);
  }

  const result = await db.query<{
    id: string;
    document_id: string;
    document_version: number;
    site: string;
    source_url: string;
    title: string;
    chunk_profile: 'compact' | 'broad';
    chunk_index: number;
    heading_path: readonly string[];
    block_types: readonly string[];
    content_text: string;
    token_count: number;
  }>(
    `SELECT id::text AS id, document_id::text AS document_id, document_version, site, source_url, title,
            chunk_profile, chunk_index, heading_path, block_types, content_text, token_count
     FROM document_chunks
     WHERE id = ANY($1::uuid[])
       AND is_active = TRUE
     ORDER BY chunk_index ASC`,
    [uniqueIds],
  );

  return Object.freeze(
    result.rows.map((row) =>
      Object.freeze({
        id: row.id,
        documentId: row.document_id,
        documentVersion: Number(row.document_version),
        site: row.site,
        sourceUrl: row.source_url,
        title: row.title,
        chunkProfile: row.chunk_profile,
        chunkIndex: Number(row.chunk_index),
        headingPath: Object.freeze([...(row.heading_path ?? [])]),
        blockTypes: Object.freeze([...(row.block_types ?? [])]),
        contentText: row.content_text,
        tokenCount: Number(row.token_count),
        score: 1,
        snippet: row.content_text.slice(0, 220),
      }),
    ),
  );
}
