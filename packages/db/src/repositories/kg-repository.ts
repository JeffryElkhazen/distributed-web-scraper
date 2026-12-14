import type { QueryExecutor } from '../client.js';
import { formatPgVector } from './chunk-repository.js';

export type KgNodeType = 'Book' | 'Author' | 'Narrator' | 'Genre' | 'Series' | 'Site';
export type KgEdgeType =
  | 'WROTE'
  | 'NARRATED'
  | 'IN_GENRE'
  | 'IN_SERIES'
  | 'FOLLOWS'
  | 'MENTIONS'
  | 'PUBLISHED_ON'
  | 'LINKS_TO';

export interface KgNodeRow {
  readonly id: string;
  readonly type: KgNodeType;
  readonly key: string;
  readonly name: string;
  readonly props: Readonly<Record<string, unknown>>;
  readonly created_at: string;
}

export interface UpsertKgNodeInput {
  readonly type: KgNodeType;
  readonly key: string;
  readonly name: string;
  readonly props?: Readonly<Record<string, unknown>> | undefined;
  readonly embedding?: readonly number[] | undefined;
}

export interface UpsertKgEdgeInput {
  readonly type: KgEdgeType;
  readonly srcId: string;
  readonly dstId: string;
  readonly props?: Readonly<Record<string, unknown>> | undefined;
}

export interface InsertKgEvidenceInput {
  readonly nodeId?: string | undefined;
  readonly edgeId?: string | undefined;
  readonly documentId: string;
  readonly documentVersion: number;
  readonly chunkId?: string | undefined;
  readonly sourceUrl: string;
  readonly span: string;
}

export interface RecordKgMergeAuditInput {
  readonly nodeId: string;
  readonly entityType: KgNodeType;
  readonly canonicalName: string;
  readonly mergedAlias: string;
  readonly ruleName: string;
  readonly sourceUrl: string;
  readonly confidence?: number | undefined;
}

export interface KgStats {
  readonly totalNodes: number;
  readonly totalEdges: number;
  readonly totalAliases: number;
  readonly totalEvidence: number;
  readonly totalMergeAudits: number;
  readonly nodesByType: Readonly<Record<string, number>>;
  readonly edgesByType: Readonly<Record<string, number>>;
}

/**
 * Idempotently upserts a canonical Knowledge Graph node by `(type, key)`,
 * merging JSONB properties and optionally storing a 768-dim embedding.
 */
export async function upsertKgNode(
  db: QueryExecutor,
  input: UpsertKgNodeInput,
): Promise<KgNodeRow> {
  const propsJson = JSON.stringify(input.props ?? {});
  const embeddingLiteral = input.embedding ? formatPgVector(input.embedding) : null;

  const result = await db.query<KgNodeRow>(
    `INSERT INTO kg_node (type, key, name, props, embedding)
     VALUES ($1, $2, $3, $4::jsonb, $5::vector)
     ON CONFLICT (type, key) DO UPDATE
     SET name = CASE WHEN length(EXCLUDED.name) >= length(kg_node.name) THEN EXCLUDED.name ELSE kg_node.name END,
         props = kg_node.props || EXCLUDED.props,
         embedding = COALESCE(EXCLUDED.embedding, kg_node.embedding)
     RETURNING id::text AS id, type, key, name, props, created_at`,
    [input.type, input.key, input.name, propsJson, embeddingLiteral],
  );

  const row = result.rows[0];
  if (!row) {
    throw new Error(`Failed to upsert kg_node (${input.type}, ${input.key})`);
  }
  return Object.freeze({
    ...row,
    props: Object.freeze({ ...(row.props ?? {}) }),
  });
}

export async function addKgAlias(
  db: QueryExecutor,
  input: {
    readonly nodeId: string;
    readonly alias: string;
    readonly normalizedAlias: string;
  },
): Promise<void> {
  await db.query(
    `INSERT INTO kg_alias (node_id, alias, normalized_alias)
     VALUES ($1::bigint, $2, $3)
     ON CONFLICT (node_id, alias) DO NOTHING`,
    [input.nodeId, input.alias, input.normalizedAlias],
  );
}

export async function upsertKgEdge(db: QueryExecutor, input: UpsertKgEdgeInput): Promise<string> {
  const propsJson = JSON.stringify(input.props ?? {});
  const result = await db.query<{ id: string }>(
    `INSERT INTO kg_edge (type, src_id, dst_id, props)
     VALUES ($1, $2::bigint, $3::bigint, $4::jsonb)
     ON CONFLICT (type, src_id, dst_id, props) DO UPDATE
     SET props = kg_edge.props
     RETURNING id::text AS id`,
    [input.type, input.srcId, input.dstId, propsJson],
  );

  const row = result.rows[0];
  if (!row) {
    throw new Error(`Failed to upsert kg_edge (${input.type}: ${input.srcId} -> ${input.dstId})`);
  }
  return row.id;
}

/**
 * Inserts provenance evidence for either a `kg_node` OR a `kg_edge` (strict XOR).
 */
export async function insertKgEvidence(
  db: QueryExecutor,
  input: InsertKgEvidenceInput,
): Promise<string> {
  const hasNode = input.nodeId !== undefined;
  const hasEdge = input.edgeId !== undefined;
  if (hasNode === hasEdge) {
    throw new Error('kg_evidence requires exactly one of nodeId or edgeId');
  }

  const result = await db.query<{ id: string }>(
    `INSERT INTO kg_evidence (
       node_id, edge_id, document_id, document_version, chunk_id, source_url, span
     )
     VALUES ($1::bigint, $2::bigint, $3::uuid, $4, $5::uuid, $6, $7)
     RETURNING id::text AS id`,
    [
      input.nodeId ?? null,
      input.edgeId ?? null,
      input.documentId,
      input.documentVersion,
      input.chunkId ?? null,
      input.sourceUrl,
      input.span,
    ],
  );

  const row = result.rows[0];
  if (!row) {
    throw new Error('Failed to insert kg_evidence row');
  }
  return row.id;
}

export async function recordKgMergeAudit(
  db: QueryExecutor,
  input: RecordKgMergeAuditInput,
): Promise<void> {
  await db.query(
    `INSERT INTO kg_merge_audit (
       node_id, entity_type, canonical_name, merged_alias, rule_name, source_url, confidence
     )
     VALUES ($1::bigint, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (node_id, merged_alias, rule_name) DO NOTHING`,
    [
      input.nodeId,
      input.entityType,
      input.canonicalName,
      input.mergedAlias,
      input.ruleName,
      input.sourceUrl,
      input.confidence ?? 1.0,
    ],
  );
}

export async function getKgStats(db: QueryExecutor): Promise<KgStats> {
  const [nodeRes, edgeRes, metaRes] = await Promise.all([
    db.query<{ type: string; count: string }>(
      'SELECT type, COUNT(*)::text AS count FROM kg_node GROUP BY type ORDER BY type ASC',
    ),
    db.query<{ type: string; count: string }>(
      'SELECT type, COUNT(*)::text AS count FROM kg_edge GROUP BY type ORDER BY type ASC',
    ),
    db.query<{
      alias_count: string;
      evidence_count: string;
      merge_audit_count: string;
    }>(
      `SELECT (SELECT COUNT(*)::text FROM kg_alias) AS alias_count,
              (SELECT COUNT(*)::text FROM kg_evidence) AS evidence_count,
              (SELECT COUNT(*)::text FROM kg_merge_audit) AS merge_audit_count`,
    ),
  ]);

  const nodesByType: Record<string, number> = {};
  let totalNodes = 0;
  for (const row of nodeRes.rows) {
    const count = Number(row.count);
    nodesByType[row.type] = count;
    totalNodes += count;
  }

  const edgesByType: Record<string, number> = {};
  let totalEdges = 0;
  for (const row of edgeRes.rows) {
    const count = Number(row.count);
    edgesByType[row.type] = count;
    totalEdges += count;
  }

  const meta = metaRes.rows[0];
  return Object.freeze({
    totalNodes,
    totalEdges,
    totalAliases: Number(meta?.alias_count ?? 0),
    totalEvidence: Number(meta?.evidence_count ?? 0),
    totalMergeAudits: Number(meta?.merge_audit_count ?? 0),
    nodesByType: Object.freeze(nodesByType),
    edgesByType: Object.freeze(edgesByType),
  });
}
