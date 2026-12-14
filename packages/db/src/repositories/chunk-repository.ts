import type { QueryExecutor, TransactionalPool } from '../client.js';

export type ChunkProfile = 'compact' | 'broad';

export interface ChunkUpsertInput {
  readonly chunkIndex: number;
  readonly headingPath: readonly string[];
  readonly blockTypes: readonly string[];
  readonly contentText: string;
  readonly tokenCount: number;
  readonly contentHash: string;
  readonly embeddingModel: string;
  readonly embedding: readonly number[];
}

export interface ReplaceDocumentChunksInput {
  readonly documentId: string;
  readonly documentVersion: number;
  readonly site: string;
  readonly sourceUrl: string;
  readonly title: string;
  readonly chunkProfile: ChunkProfile;
  readonly chunks: readonly ChunkUpsertInput[];
}

export interface ReplaceDocumentChunksResult {
  readonly documentId: string;
  readonly documentVersion: number;
  readonly chunkProfile: ChunkProfile;
  readonly chunksStored: number;
  readonly chunksDeactivated: number;
}

export interface DocumentChunkRow {
  readonly id: string;
  readonly document_id: string;
  readonly document_version: number;
  readonly site: string;
  readonly source_url: string;
  readonly title: string;
  readonly chunk_profile: ChunkProfile;
  readonly chunk_index: number;
  readonly heading_path: readonly string[];
  readonly block_types: readonly string[];
  readonly content_text: string;
  readonly token_count: number;
  readonly content_hash: string;
  readonly embedding_model: string;
  readonly is_active: boolean;
  readonly created_at: string;
}

export interface ChunkProfileStats {
  readonly chunkProfile: ChunkProfile;
  readonly activeChunks: number;
  readonly inactiveChunks: number;
  readonly activeDocuments: number;
}

/**
 * Formats a numeric embedding into a pgvector literal (`[0.1,0.2,...]`), rejecting invalid values.
 */
export function formatPgVector(vector: readonly number[]): string {
  if (vector.length === 0) {
    throw new Error('Embedding vector must not be empty');
  }
  for (let i = 0; i < vector.length; i += 1) {
    const val = vector[i];
    if (typeof val !== 'number' || !Number.isFinite(val)) {
      throw new Error(`Embedding vector must contain only finite numbers (index ${i})`);
    }
  }
  return `[${vector.join(',')}]`;
}

/**
 * Parses a pgvector text literal or numeric array into an immutable number array.
 */
export function parsePgVector(value: string | readonly number[]): readonly number[] {
  if (Array.isArray(value)) {
    return Object.freeze(value.map((n) => Number(n)));
  }
  if (typeof value !== 'string') {
    throw new Error('pgvector value must be a string or number[]');
  }
  const trimmed = value.trim().replace(/^\[/, '').replace(/\]$/, '');
  if (!trimmed) {
    return Object.freeze([]);
  }
  const parsed = trimmed.split(',').map((part) => Number(part.trim()));
  for (const num of parsed) {
    if (!Number.isFinite(num)) {
      throw new Error(`Invalid number in pgvector literal: "${value}"`);
    }
  }
  return Object.freeze(parsed);
}

/**
 * Atomically indexes a document version's chunks, deactivating older versions for that
 * `(documentId, chunkProfile)` and removing any stale higher-index rows for the same version.
 */
export async function replaceDocumentChunks(
  pool: TransactionalPool,
  input: ReplaceDocumentChunksInput,
): Promise<ReplaceDocumentChunksResult> {
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const deactivatedRes = await client.query(
      `UPDATE document_chunks
       SET is_active = FALSE
       WHERE document_id = $1
         AND chunk_profile = $2
         AND document_version <> $3
         AND is_active = TRUE`,
      [input.documentId, input.chunkProfile, input.documentVersion],
    );

    const chunksDeactivated = deactivatedRes.rowCount ?? 0;

    for (const chunk of input.chunks) {
      await client.query(
        `INSERT INTO document_chunks (
           document_id, document_version, site, source_url, title,
           chunk_profile, chunk_index, heading_path, block_types,
           content_text, token_count, content_hash, embedding_model, embedding, is_active
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14::vector, TRUE)
         ON CONFLICT (document_id, document_version, chunk_profile, chunk_index) DO UPDATE
         SET site = EXCLUDED.site,
             source_url = EXCLUDED.source_url,
             title = EXCLUDED.title,
             heading_path = EXCLUDED.heading_path,
             block_types = EXCLUDED.block_types,
             content_text = EXCLUDED.content_text,
             token_count = EXCLUDED.token_count,
             content_hash = EXCLUDED.content_hash,
             embedding_model = EXCLUDED.embedding_model,
             embedding = EXCLUDED.embedding,
             is_active = TRUE`,
        [
          input.documentId,
          input.documentVersion,
          input.site,
          input.sourceUrl,
          input.title,
          input.chunkProfile,
          chunk.chunkIndex,
          [...chunk.headingPath],
          [...chunk.blockTypes],
          chunk.contentText,
          chunk.tokenCount,
          chunk.contentHash,
          chunk.embeddingModel,
          formatPgVector(chunk.embedding),
        ],
      );
    }

    await client.query(
      `DELETE FROM document_chunks
       WHERE document_id = $1
         AND document_version = $2
         AND chunk_profile = $3
         AND chunk_index >= $4`,
      [input.documentId, input.documentVersion, input.chunkProfile, input.chunks.length],
    );

    await client.query('COMMIT');

    return Object.freeze({
      documentId: input.documentId,
      documentVersion: input.documentVersion,
      chunkProfile: input.chunkProfile,
      chunksStored: input.chunks.length,
      chunksDeactivated,
    });
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Deactivates all active chunks for a specific document (e.g., when removed or re-queued).
 */
export async function deactivateDocumentChunks(
  db: QueryExecutor,
  documentId: string,
): Promise<number> {
  const result = await db.query(
    `UPDATE document_chunks
     SET is_active = FALSE
     WHERE document_id = $1 AND is_active = TRUE`,
    [documentId],
  );
  return result.rowCount ?? 0;
}

/**
 * Deactivates active chunks whose parent document has been soft-removed (`status = 'removed'`).
 */
export async function deactivateRemovedDocumentChunks(
  db: QueryExecutor,
  site?: string,
): Promise<number> {
  if (site) {
    const result = await db.query(
      `UPDATE document_chunks dc
       SET is_active = FALSE
       FROM documents d
       WHERE dc.document_id = d.id
         AND d.status = 'removed'
         AND d.site = $1
         AND dc.is_active = TRUE`,
      [site],
    );
    return result.rowCount ?? 0;
  }

  const result = await db.query(
    `UPDATE document_chunks dc
     SET is_active = FALSE
     FROM documents d
     WHERE dc.document_id = d.id
       AND d.status = 'removed'
       AND dc.is_active = TRUE`,
  );
  return result.rowCount ?? 0;
}

export async function getActiveChunksForDocument(
  db: QueryExecutor,
  documentId: string,
  chunkProfile?: ChunkProfile,
): Promise<readonly DocumentChunkRow[]> {
  const params: unknown[] = [documentId];
  let profileFilter = '';
  if (chunkProfile) {
    params.push(chunkProfile);
    profileFilter = `AND chunk_profile = $${params.length}`;
  }

  const result = await db.query<DocumentChunkRow>(
    `SELECT id, document_id, document_version, site, source_url, title,
            chunk_profile, chunk_index, heading_path, block_types, content_text,
            token_count, content_hash, embedding_model, is_active, created_at
     FROM document_chunks
     WHERE document_id = $1
       AND is_active = TRUE
       ${profileFilter}
     ORDER BY chunk_index ASC`,
    params,
  );

  return Object.freeze(result.rows.map((row) => Object.freeze({ ...row })));
}

export async function getChunkStats(db: QueryExecutor): Promise<readonly ChunkProfileStats[]> {
  const result = await db.query<{
    chunk_profile: ChunkProfile;
    active_chunks: string;
    inactive_chunks: string;
    active_documents: string;
  }>(
    `SELECT chunk_profile,
            COUNT(*) FILTER (WHERE is_active = TRUE)::text AS active_chunks,
            COUNT(*) FILTER (WHERE is_active = FALSE)::text AS inactive_chunks,
            COUNT(DISTINCT document_id) FILTER (WHERE is_active = TRUE)::text AS active_documents
     FROM document_chunks
     GROUP BY chunk_profile
     ORDER BY chunk_profile ASC`,
  );

  return Object.freeze(
    result.rows.map((row) =>
      Object.freeze({
        chunkProfile: row.chunk_profile,
        activeChunks: Number(row.active_chunks),
        inactiveChunks: Number(row.inactive_chunks),
        activeDocuments: Number(row.active_documents),
      }),
    ),
  );
}
