import type { QueryExecutor, TransactionalPool } from '../client.js';
import type { KgNodeType } from './kg-repository.js';

export interface KgPruneResult {
  readonly evidenceDeleted: number;
  readonly edgesPruned: number;
  readonly nodesPruned: number;
}

export interface KgCandidateNodeRow {
  readonly id: string;
  readonly type: KgNodeType;
  readonly key: string;
  readonly name: string;
}

export interface KgMergeAuditRow {
  readonly id: string;
  readonly nodeId: string;
  readonly entityType: KgNodeType;
  readonly canonicalName: string;
  readonly mergedAlias: string;
  readonly ruleName: string;
  readonly sourceUrl: string;
  readonly confidence: number;
  readonly handChecked: boolean;
  readonly isCorrect: boolean | null;
  readonly createdAt: string;
}

export interface ImportPageLinksResult {
  readonly linksImported: number;
}

async function pruneOrphanEdgesAndNodes(
  client: QueryExecutor,
): Promise<{ readonly edgesPruned: number; readonly nodesPruned: number }> {
  const edgeRes = await client.query(
    `DELETE FROM kg_edge e
     WHERE NOT EXISTS (SELECT 1 FROM kg_evidence v WHERE v.edge_id = e.id)`,
  );

  const nodeRes = await client.query(
    `DELETE FROM kg_node n
     WHERE NOT EXISTS (SELECT 1 FROM kg_evidence v WHERE v.node_id = n.id)
       AND NOT EXISTS (SELECT 1 FROM kg_edge e WHERE e.src_id = n.id OR e.dst_id = n.id)`,
  );

  return {
    edgesPruned: edgeRes.rowCount ?? 0,
    nodesPruned: nodeRes.rowCount ?? 0,
  };
}

/**
 * Deletes stale KG evidence for older document versions (`document_version < currentVersion`)
 * and removes any edges/nodes left with zero remaining supporting evidence.
 */
export async function pruneStaleDocumentKgEvidence(
  pool: TransactionalPool,
  input: { readonly documentId: string; readonly currentVersion: number },
): Promise<KgPruneResult> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const evRes = await client.query(
      `DELETE FROM kg_evidence
       WHERE document_id = $1::uuid
         AND document_version < $2`,
      [input.documentId, input.currentVersion],
    );
    const orphans = await pruneOrphanEdgesAndNodes(client);
    await client.query('COMMIT');
    return Object.freeze({
      evidenceDeleted: evRes.rowCount ?? 0,
      edgesPruned: orphans.edgesPruned,
      nodesPruned: orphans.nodesPruned,
    });
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Removes all KG evidence belonging to a soft-removed document and prunes orphaned edges/nodes.
 */
export async function pruneRemovedDocumentKgEvidence(
  pool: TransactionalPool,
  documentId: string,
): Promise<KgPruneResult> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const evRes = await client.query(
      `DELETE FROM kg_evidence
       WHERE document_id = $1::uuid`,
      [documentId],
    );
    const orphans = await pruneOrphanEdgesAndNodes(client);
    await client.query('COMMIT');
    return Object.freeze({
      evidenceDeleted: evRes.rowCount ?? 0,
      edgesPruned: orphans.edgesPruned,
      nodesPruned: orphans.nodesPruned,
    });
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function findKgNodesByTypeAndSurname(
  db: QueryExecutor,
  type: KgNodeType,
  surname: string,
): Promise<readonly KgCandidateNodeRow[]> {
  const trimmed = surname.trim();
  if (!trimmed) {
    return Object.freeze([]);
  }
  const result = await db.query<KgCandidateNodeRow>(
    `SELECT id::text AS id, type, key, name
     FROM kg_node
     WHERE type = $1
       AND name ILIKE $2
     LIMIT 25`,
    [type, `%${trimmed}%`],
  );
  return Object.freeze(result.rows.map((r) => Object.freeze({ ...r })));
}

export async function listKgMergeAudits(
  db: QueryExecutor,
  limit = 50,
): Promise<readonly KgMergeAuditRow[]> {
  const result = await db.query<{
    id: string;
    node_id: string;
    entity_type: KgNodeType;
    canonical_name: string;
    merged_alias: string;
    rule_name: string;
    source_url: string;
    confidence: string;
    hand_checked: boolean;
    is_correct: boolean | null;
    created_at: string;
  }>(
    `SELECT id::text AS id, node_id::text AS node_id, entity_type, canonical_name,
            merged_alias, rule_name, source_url, confidence::text AS confidence,
            hand_checked, is_correct, created_at
     FROM kg_merge_audit
     ORDER BY created_at DESC, id DESC
     LIMIT $1`,
    [Math.min(200, Math.max(1, limit))],
  );

  return Object.freeze(
    result.rows.map((r) =>
      Object.freeze({
        id: r.id,
        nodeId: r.node_id,
        entityType: r.entity_type,
        canonicalName: r.canonical_name,
        mergedAlias: r.merged_alias,
        ruleName: r.rule_name,
        sourceUrl: r.source_url,
        confidence: Number(r.confidence),
        handChecked: Boolean(r.hand_checked),
        isCorrect: r.is_correct,
        createdAt: r.created_at,
      }),
    ),
  );
}

export async function markKgMergeAuditChecked(
  db: QueryExecutor,
  auditId: string,
  isCorrect: boolean,
): Promise<void> {
  await db.query(
    `UPDATE kg_merge_audit
     SET hand_checked = TRUE,
         is_correct = $2
     WHERE id = $1::bigint`,
    [auditId, isCorrect],
  );
}

interface PageLinkGraphRow {
  readonly src_node_id: string;
  readonly dst_node_id: string;
  readonly document_id: string;
  readonly document_version: number;
  readonly source_url: string;
  readonly link_text: string;
}

/**
 * Bonus (+4 pts): Imports Phase 1 `page_links` between crawled documents whose
 * Book nodes exist in the KG as `LINKS_TO` edges with provenance in `kg_evidence`.
 */
export async function importPageLinksAsKgEdges(
  pool: TransactionalPool,
  limit = 2000,
): Promise<ImportPageLinksResult> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const linksRes = await client.query<PageLinkGraphRow>(
      `SELECT DISTINCT ON (src_ev.node_id, dst_ev.node_id)
              src_ev.node_id::text AS src_node_id,
              dst_ev.node_id::text AS dst_node_id,
              src_doc.id::text AS document_id,
              src_doc.current_version AS document_version,
              pl.source_url,
              pl.link_text
       FROM page_links pl
       JOIN documents src_doc ON src_doc.id = pl.source_document_id AND src_doc.status = 'active'
       JOIN documents dst_doc ON dst_doc.url = pl.target_url AND dst_doc.status = 'active'
       JOIN kg_evidence src_ev ON src_ev.document_id = src_doc.id AND src_ev.node_id IS NOT NULL
       JOIN kg_node src_n ON src_n.id = src_ev.node_id AND src_n.type = 'Book'
       JOIN kg_evidence dst_ev ON dst_ev.document_id = dst_doc.id AND dst_ev.node_id IS NOT NULL
       JOIN kg_node dst_n ON dst_n.id = dst_ev.node_id AND dst_n.type = 'Book'
       WHERE src_ev.node_id <> dst_ev.node_id
       LIMIT $1`,
      [Math.min(10000, Math.max(1, limit))],
    );

    let linksImported = 0;
    for (const row of linksRes.rows) {
      const propsJson = JSON.stringify(row.link_text ? { linkText: row.link_text } : {});
      const edgeRes = await client.query<{ id: string }>(
        `INSERT INTO kg_edge (type, src_id, dst_id, props)
         VALUES ('LINKS_TO', $1::bigint, $2::bigint, $3::jsonb)
         ON CONFLICT (type, src_id, dst_id, props) DO UPDATE
         SET props = kg_edge.props
         RETURNING id::text AS id`,
        [row.src_node_id, row.dst_node_id, propsJson],
      );

      const edgeId = edgeRes.rows[0]?.id;
      if (edgeId) {
        await client.query(
          `INSERT INTO kg_evidence (
             edge_id, document_id, document_version, source_url, span
           )
           SELECT $1::bigint, $2::uuid, $3, $4, $5
           WHERE NOT EXISTS (
             SELECT 1 FROM kg_evidence
             WHERE edge_id = $1::bigint AND document_id = $2::uuid AND document_version = $3
           )`,
          [
            edgeId,
            row.document_id,
            row.document_version,
            row.source_url,
            row.link_text ? `link: ${row.link_text}` : `page_link from ${row.source_url}`,
          ],
        );
        linksImported += 1;
      }
    }

    await client.query('COMMIT');
    return Object.freeze({ linksImported });
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
