import type {
  ChunkUpsertInput,
  DocumentChunkRow,
  DocumentDetailRow,
  KgPruneResult,
  ReplaceDocumentChunksInput,
  ReplaceDocumentChunksResult,
} from '@scraper/db';
import type { ModelProvider } from '@scraper/llm';
import type { KgExtractJobPayload, RagIndexJobPayload } from '@scraper/queue';
import { chunkDocument } from '@scraper/rag';
import type { SiteId } from '@scraper/shared';

export interface RagIndexWorkerLogger {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}

export interface RagIndexDbOps {
  getDocumentById(documentId: string): Promise<DocumentDetailRow | null>;
  replaceDocumentChunks(input: ReplaceDocumentChunksInput): Promise<ReplaceDocumentChunksResult>;
  deactivateDocumentChunks(documentId: string): Promise<number>;
  getActiveChunksForDocument?:
    | ((
        documentId: string,
        chunkProfile?: 'compact' | 'broad',
      ) => Promise<readonly DocumentChunkRow[]>)
    | undefined;
  pruneStaleDocumentKgEvidence?:
    | ((input: {
        readonly documentId: string;
        readonly currentVersion: number;
      }) => Promise<KgPruneResult>)
    | undefined;
  pruneRemovedDocumentKgEvidence?: ((documentId: string) => Promise<KgPruneResult>) | undefined;
  upsertDlqJob(input: {
    readonly crawlId?: string | undefined;
    readonly site: string;
    readonly url: string;
    readonly depth: number;
    readonly attempts: number;
    readonly lastError: string;
  }): Promise<unknown>;
}

export interface RagIndexWorkerDeps {
  readonly modelProvider: ModelProvider;
  readonly dbOps: RagIndexDbOps;
  readonly enqueueKgExtractJob?: ((payload: KgExtractJobPayload) => Promise<void>) | undefined;
  readonly log: RagIndexWorkerLogger;
}

export interface RagIndexJobOutcome {
  readonly status: 'indexed' | 'skipped_missing' | 'skipped_stale_version' | 'deactivated_removed';
  readonly chunksStored?: number;
  readonly chunksDeactivated?: number;
  readonly cacheHits?: number;
  readonly freshEmbeddings?: number;
}

/**
 * Chunks a single document version using structure-aware chunking, generates embeddings
 * through the cached ModelProvider, and atomically replaces active chunks in pgvector.
 */
export async function processRagIndexJob(
  job: RagIndexJobPayload,
  deps: RagIndexWorkerDeps,
): Promise<RagIndexJobOutcome> {
  const doc = await deps.dbOps.getDocumentById(job.documentId);
  if (!doc) {
    deps.log.warn(`[rag-index:${job.documentId}] document not found, skipping`);
    return Object.freeze({ status: 'skipped_missing' });
  }

  if (doc.status === 'removed') {
    const deactivated = await deps.dbOps.deactivateDocumentChunks(doc.id);
    await deps.dbOps.pruneRemovedDocumentKgEvidence?.(doc.id);
    deps.log.info(
      `[rag-index:${doc.id}] deactivated ${deactivated} chunks for removed document ${doc.url}`,
    );
    return Object.freeze({ status: 'deactivated_removed', chunksDeactivated: deactivated });
  }

  if (doc.current_version > job.documentVersion) {
    deps.log.info(
      `[rag-index:${doc.id}] skipping stale version v${job.documentVersion} (current=v${doc.current_version})`,
    );
    return Object.freeze({ status: 'skipped_stale_version' });
  }

  const drafts = chunkDocument(
    {
      documentId: doc.id,
      documentVersion: job.documentVersion,
      site: doc.site as SiteId,
      sourceUrl: doc.url,
      title: doc.title,
      blocks: [...doc.content_blocks],
      siteFields: { ...doc.site_fields },
    },
    { profile: job.chunkProfile },
  );

  let cacheHits = 0;
  let freshEmbeddings = 0;
  const embeddedChunks: ChunkUpsertInput[] = [];

  for (const draft of drafts) {
    const embeddingRes = await deps.modelProvider.embed({
      text: draft.text,
      jobType: 'rag-index',
    });
    if (embeddingRes.cached) {
      cacheHits += 1;
    } else {
      freshEmbeddings += 1;
    }

    embeddedChunks.push({
      chunkIndex: draft.chunkIndex,
      headingPath: draft.headingPath,
      blockTypes: draft.blockTypes,
      contentText: draft.text,
      tokenCount: draft.tokenCount,
      contentHash: draft.contentHash,
      embeddingModel: embeddingRes.model,
      embedding: embeddingRes.vector,
    });
  }

  const persisted = await deps.dbOps.replaceDocumentChunks({
    documentId: doc.id,
    documentVersion: job.documentVersion,
    site: doc.site,
    sourceUrl: doc.url,
    title: doc.title,
    chunkProfile: job.chunkProfile,
    chunks: embeddedChunks,
  });

  if (job.documentVersion > 1 && deps.dbOps.pruneStaleDocumentKgEvidence) {
    await deps.dbOps.pruneStaleDocumentKgEvidence({
      documentId: doc.id,
      currentVersion: job.documentVersion,
    });
  }

  if (
    job.chunkProfile === 'compact' &&
    deps.enqueueKgExtractJob &&
    deps.dbOps.getActiveChunksForDocument
  ) {
    const activeChunks = await deps.dbOps.getActiveChunksForDocument(doc.id, job.chunkProfile);
    for (const chunk of activeChunks) {
      await deps.enqueueKgExtractJob({
        documentId: doc.id,
        documentVersion: job.documentVersion,
        chunkId: chunk.id,
        site: doc.site as SiteId,
        sourceUrl: doc.url,
        chunkProfile: job.chunkProfile,
      });
    }
  }

  deps.log.info(
    `[rag-index:${doc.id}] indexed v${job.documentVersion} profile=${job.chunkProfile} stored=${persisted.chunksStored} deactivated=${persisted.chunksDeactivated} cacheHits=${cacheHits} fresh=${freshEmbeddings}`,
  );

  return Object.freeze({
    status: 'indexed',
    chunksStored: persisted.chunksStored,
    chunksDeactivated: persisted.chunksDeactivated,
    cacheHits,
    freshEmbeddings,
  });
}

export async function handleExhaustedRagIndexJob(
  job: RagIndexJobPayload,
  attempts: number,
  lastError: string,
  deps: RagIndexWorkerDeps,
): Promise<void> {
  const formattedError = `[rag-index:v${job.documentVersion}:${job.chunkProfile}] ${lastError}`;
  await deps.dbOps.upsertDlqJob({
    site: job.site,
    url: job.sourceUrl,
    depth: 0,
    attempts: Math.max(1, attempts),
    lastError: formattedError,
  });
  deps.log.error(
    `[rag-index:${job.documentId}] moved ${job.sourceUrl} to DLQ after ${attempts} attempts: ${lastError}`,
  );
}
