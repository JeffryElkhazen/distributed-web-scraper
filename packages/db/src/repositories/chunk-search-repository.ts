import type { QueryExecutor } from '../client.js';
import { formatPgVector, type ChunkProfile } from './chunk-repository.js';

export interface ChunkCandidateRow {
  readonly id: string;
  readonly documentId: string;
  readonly documentVersion: number;
  readonly site: string;
  readonly sourceUrl: string;
  readonly title: string;
  readonly chunkProfile: ChunkProfile;
  readonly chunkIndex: number;
  readonly headingPath: readonly string[];
  readonly blockTypes: readonly string[];
  readonly contentText: string;
  readonly tokenCount: number;
  readonly score: number;
  readonly snippet: string;
}

export interface ChunkKeywordSearchInput {
  readonly query: string;
  readonly chunkProfile: ChunkProfile;
  readonly site?: string | undefined;
  readonly limit?: number | undefined;
}

export interface ChunkVectorSearchInput {
  readonly embedding: readonly number[];
  readonly chunkProfile: ChunkProfile;
  readonly site?: string | undefined;
  readonly limit?: number | undefined;
}

interface RawChunkSearchRow {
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
  readonly score: number;
  readonly snippet?: string;
}

function buildExcerptSnippet(contentText: string, maxLength = 220): string {
  const clean = contentText.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLength) {
    return clean;
  }
  return `${clean.slice(0, maxLength - 3).trimEnd()}...`;
}

function mapCandidateRow(row: RawChunkSearchRow): ChunkCandidateRow {
  return Object.freeze({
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
    score: Number(row.score),
    snippet: row.snippet ?? buildExcerptSnippet(row.content_text),
  });
}

/**
 * Searches active chunks via PostgreSQL FTS using an OR-relaxed tsquery derived from
 * `plainto_tsquery('english', $1)` so multi-term natural language questions maintain high recall.
 */
export async function searchChunksByKeyword(
  db: QueryExecutor,
  input: ChunkKeywordSearchInput,
): Promise<readonly ChunkCandidateRow[]> {
  const trimmed = input.query.trim();
  if (!trimmed) {
    return Object.freeze([]);
  }

  const limit = Math.min(100, Math.max(1, input.limit ?? 20));
  const params: unknown[] = [trimmed, input.chunkProfile];

  let siteFilter = '';
  if (input.site) {
    params.push(input.site);
    siteFilter = `AND dc.site = $${params.length}`;
  }

  params.push(limit);
  const limitParam = `$${params.length}`;

  const result = await db.query<RawChunkSearchRow>(
    `WITH q AS (
       SELECT CASE
         WHEN plainto_tsquery('english', $1)::text = '' THEN NULL
         ELSE replace(plainto_tsquery('english', $1)::text, ' & ', ' | ')::tsquery
       END AS tsq
     )
     SELECT dc.id, dc.document_id, dc.document_version, dc.site, dc.source_url, dc.title,
            dc.chunk_profile, dc.chunk_index, dc.heading_path, dc.block_types,
            dc.content_text, dc.token_count,
            ts_rank(dc.search_vector, q.tsq)::float AS score,
            ts_headline(
              'english',
              dc.content_text,
              q.tsq,
              'StartSel=<mark>, StopSel=</mark>, MaxWords=35, MinWords=12'
            ) AS snippet
     FROM document_chunks dc
     CROSS JOIN q
     WHERE q.tsq IS NOT NULL
       AND dc.is_active = TRUE
       AND dc.chunk_profile = $2
       ${siteFilter}
       AND dc.search_vector @@ q.tsq
     ORDER BY score DESC, dc.chunk_index ASC
     LIMIT ${limitParam}`,
    params,
  );

  return Object.freeze(result.rows.map(mapCandidateRow));
}

/**
 * Searches active chunks by cosine similarity against `pgvector` HNSW index.
 */
export async function searchChunksByVector(
  db: QueryExecutor,
  input: ChunkVectorSearchInput,
): Promise<readonly ChunkCandidateRow[]> {
  const limit = Math.min(100, Math.max(1, input.limit ?? 20));
  const vectorLiteral = formatPgVector(input.embedding);
  const params: unknown[] = [vectorLiteral, input.chunkProfile];

  let siteFilter = '';
  if (input.site) {
    params.push(input.site);
    siteFilter = `AND dc.site = $${params.length}`;
  }

  params.push(limit);
  const limitParam = `$${params.length}`;

  const result = await db.query<RawChunkSearchRow>(
    `SELECT dc.id, dc.document_id, dc.document_version, dc.site, dc.source_url, dc.title,
            dc.chunk_profile, dc.chunk_index, dc.heading_path, dc.block_types,
            dc.content_text, dc.token_count,
            (1 - (dc.embedding <=> $1::vector))::float AS score
     FROM document_chunks dc
     WHERE dc.is_active = TRUE
       AND dc.chunk_profile = $2
       ${siteFilter}
     ORDER BY dc.embedding <=> $1::vector ASC
     LIMIT ${limitParam}`,
    params,
  );

  return Object.freeze(result.rows.map(mapCandidateRow));
}
