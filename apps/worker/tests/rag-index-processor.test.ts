import { describe, expect, it, vi } from 'vitest';
import type { DocumentDetailRow } from '@scraper/db';
import {
  InMemoryModelCacheStore,
  ModelProviderError,
  createCachedModelProvider,
  type ModelProvider,
} from '@scraper/llm';
import type { RagIndexJobPayload } from '@scraper/queue';
import {
  handleExhaustedRagIndexJob,
  processRagIndexJob,
  type RagIndexWorkerDeps,
} from '../src/rag-index-processor.js';

function makeDoc(overrides: Partial<DocumentDetailRow> = {}): DocumentDetailRow {
  return {
    id: 'doc-1',
    site: 'librivox',
    url: 'https://librivox.org/pride-and-prejudice-by-jane-austen/',
    status: 'active',
    current_version: 2,
    title: 'Pride and Prejudice',
    content_blocks: [
      { type: 'heading', level: 1, text: 'Pride and Prejudice' },
      {
        type: 'paragraph',
        text: 'Elizabeth Bennet navigates society, manners, and love in Regency England.',
      },
    ],
    site_fields: {
      author: 'Jane Austen',
      readers: ['Karen Savage'],
    },
    content_hash: 'a'.repeat(64),
    latest_raw_page_id: 'raw-1',
    first_crawled_at: '2026-12-14T10:00:00.000Z',
    last_crawled_at: '2026-12-14T12:00:00.000Z',
    links: [],
    ...overrides,
  };
}

function createSpyModelProvider(): {
  provider: ModelProvider;
  embedSpy: ReturnType<typeof vi.fn>;
} {
  const embedSpy = vi.fn(async (input: { readonly text: string }) =>
    Object.freeze({
      provider: 'ollama' as const,
      model: 'nomic-embed-text',
      dimensions: 4,
      vector: Object.freeze([0.1, 0.2, 0.3, Math.min(1, input.text.length / 1000)]),
      usage: Object.freeze({ promptTokens: 20, completionTokens: 0, totalTokens: 20 }),
      estimatedCostUsd: 0,
      cached: false,
      latencyMs: 10,
    }),
  );

  const rawProvider: ModelProvider = {
    name: 'ollama',
    llmModel: 'qwen2.5:7b',
    embeddingModel: 'nomic-embed-text',
    embeddingDimensions: 4,
    embed: embedSpy as ModelProvider['embed'],
    chatText: vi.fn(),
    chatJson: vi.fn(),
  };

  return { provider: rawProvider, embedSpy };
}

function createDeps(
  doc: DocumentDetailRow | null,
  modelProvider: ModelProvider,
): {
  deps: RagIndexWorkerDeps;
  replaceSpy: ReturnType<typeof vi.fn>;
  deactivateSpy: ReturnType<typeof vi.fn>;
  dlqSpy: ReturnType<typeof vi.fn>;
} {
  const replaceSpy = vi.fn(async (input: { readonly chunks: readonly unknown[] }) =>
    Object.freeze({
      documentId: 'doc-1',
      documentVersion: 2,
      chunkProfile: 'compact' as const,
      chunksStored: input.chunks.length,
      chunksDeactivated: 1,
    }),
  );
  const deactivateSpy = vi.fn(async () => 3);
  const dlqSpy = vi.fn(async () => undefined);

  const deps: RagIndexWorkerDeps = {
    modelProvider,
    dbOps: {
      getDocumentById: vi.fn(async () => doc),
      replaceDocumentChunks: replaceSpy as RagIndexWorkerDeps['dbOps']['replaceDocumentChunks'],
      deactivateDocumentChunks: deactivateSpy,
      upsertDlqJob: dlqSpy,
    },
    log: {
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    },
  };

  return { deps, replaceSpy, deactivateSpy, dlqSpy };
}

const baseJob: RagIndexJobPayload = {
  documentId: 'doc-1',
  documentVersion: 2,
  site: 'librivox',
  sourceUrl: 'https://librivox.org/pride-and-prejudice-by-jane-austen/',
  chunkProfile: 'compact',
  reason: 'crawl_updated',
};

describe('processRagIndexJob', () => {
  it('chunks, embeds, persists atomically, and skips re-embedding identical chunks via cache', async () => {
    const { provider, embedSpy } = createSpyModelProvider();
    const cacheStore = new InMemoryModelCacheStore();
    const cachedProvider = createCachedModelProvider({ provider, cacheStore });

    const { deps, replaceSpy } = createDeps(makeDoc(), cachedProvider);

    const first = await processRagIndexJob(baseJob, deps);
    expect(Object.isFrozen(first)).toBe(true);
    expect(first.status).toBe('indexed');
    expect(first.chunksStored).toBeGreaterThanOrEqual(2);
    expect(first.freshEmbeddings).toBe(first.chunksStored);
    expect(first.cacheHits).toBe(0);
    expect(replaceSpy).toHaveBeenCalledTimes(1);
    expect(embedSpy).toHaveBeenCalledTimes(first.chunksStored);

    // Second run on version 3 with identical text hits content-hash cache on every chunk
    const { deps: depsV3 } = createDeps(makeDoc({ current_version: 3 }), cachedProvider);
    const second = await processRagIndexJob({ ...baseJob, documentVersion: 3 }, depsV3);

    expect(second.status).toBe('indexed');
    expect(second.cacheHits).toBe(second.chunksStored);
    expect(second.freshEmbeddings).toBe(0);
    expect(embedSpy).toHaveBeenCalledTimes(first.chunksStored);
  });

  it('skips stale versions, deactivates removed documents, and skips missing documents', async () => {
    const { provider, embedSpy } = createSpyModelProvider();

    const stale = await processRagIndexJob(
      { ...baseJob, documentVersion: 1 },
      createDeps(makeDoc({ current_version: 2 }), provider).deps,
    );
    expect(stale.status).toBe('skipped_stale_version');

    const removedDeps = createDeps(makeDoc({ status: 'removed' }), provider);
    const removed = await processRagIndexJob(baseJob, removedDeps.deps);
    expect(removed).toEqual({ status: 'deactivated_removed', chunksDeactivated: 3 });
    expect(removedDeps.deactivateSpy).toHaveBeenCalledWith('doc-1');

    const missing = await processRagIndexJob(baseJob, createDeps(null, provider).deps);
    expect(missing.status).toBe('skipped_missing');
    expect(embedSpy).not.toHaveBeenCalled();
  });

  it('propagates ModelProviderError for retry/unrecoverable handling and writes DLQ on exhaustion', async () => {
    const failingProvider: ModelProvider = {
      name: 'ollama',
      llmModel: 'qwen2.5:7b',
      embeddingModel: 'nomic-embed-text',
      embeddingDimensions: 4,
      embed: vi.fn(async () => {
        throw new ModelProviderError('ollama unavailable', {
          provider: 'ollama',
          retryable: true,
          statusCode: 503,
        });
      }),
      chatText: vi.fn(),
      chatJson: vi.fn(),
    };

    const { deps, dlqSpy } = createDeps(makeDoc(), failingProvider);
    await expect(processRagIndexJob(baseJob, deps)).rejects.toThrow(ModelProviderError);

    await handleExhaustedRagIndexJob(baseJob, 4, 'ollama unavailable', deps);
    expect(dlqSpy).toHaveBeenCalledWith({
      site: 'librivox',
      url: baseJob.sourceUrl,
      depth: 0,
      attempts: 4,
      lastError: '[rag-index:v2:compact] ollama unavailable',
    });
  });

  it('fans out one kg-extract job per active chunk when enqueueKgExtractJob is configured', async () => {
    const { provider } = createSpyModelProvider();
    const { deps } = createDeps(makeDoc(), provider);
    const enqueueKgExtractJob = vi.fn(async () => undefined);
    const getActiveChunksForDocument = vi.fn(async () => [
      {
        id: 'chunk-a',
        document_id: 'doc-1',
        document_version: 2,
        site: 'librivox',
        source_url: baseJob.sourceUrl,
        title: 'Pride and Prejudice',
        chunk_profile: 'compact' as const,
        chunk_index: 0,
        heading_path: ['Pride and Prejudice'],
        block_types: ['metadata'],
        content_text: 'author: Jane Austen',
        token_count: 5,
        content_hash: 'c'.repeat(64),
        embedding_model: 'nomic-embed-text',
        is_active: true,
        created_at: '2026-12-14T12:00:00.000Z',
      },
      {
        id: 'chunk-b',
        document_id: 'doc-1',
        document_version: 2,
        site: 'librivox',
        source_url: baseJob.sourceUrl,
        title: 'Pride and Prejudice',
        chunk_profile: 'compact' as const,
        chunk_index: 1,
        heading_path: ['Pride and Prejudice'],
        block_types: ['paragraph'],
        content_text: 'Body text',
        token_count: 5,
        content_hash: 'd'.repeat(64),
        embedding_model: 'nomic-embed-text',
        is_active: true,
        created_at: '2026-12-14T12:00:00.000Z',
      },
    ]);

    const outcome = await processRagIndexJob(baseJob, {
      ...deps,
      enqueueKgExtractJob,
      dbOps: {
        ...deps.dbOps,
        getActiveChunksForDocument,
      },
    });

    expect(outcome.status).toBe('indexed');
    expect(enqueueKgExtractJob).toHaveBeenCalledTimes(2);
    expect(enqueueKgExtractJob).toHaveBeenCalledWith({
      documentId: 'doc-1',
      documentVersion: 2,
      chunkId: 'chunk-a',
      site: 'librivox',
      sourceUrl: baseJob.sourceUrl,
      chunkProfile: 'compact',
    });
  });

  it('skips kg-extract fan-out when chunkProfile is broad to avoid duplicate KG extraction', async () => {
    const { provider } = createSpyModelProvider();
    const { deps } = createDeps(makeDoc(), provider);
    const enqueueKgExtractJob = vi.fn(async () => undefined);
    const getActiveChunksForDocument = vi.fn(async () => [
      {
        id: 'chunk-broad-1',
        document_id: 'doc-1',
        document_version: 2,
        site: 'librivox',
        source_url: baseJob.sourceUrl,
        title: 'Pride and Prejudice',
        chunk_profile: 'broad' as const,
        chunk_index: 0,
        heading_path: ['Pride and Prejudice'],
        block_types: ['metadata'],
        content_text: 'author: Jane Austen',
        token_count: 5,
        content_hash: 'e'.repeat(64),
        embedding_model: 'nomic-embed-text',
        is_active: true,
        created_at: '2026-12-14T12:00:00.000Z',
      },
    ]);

    const outcome = await processRagIndexJob(
      { ...baseJob, chunkProfile: 'broad' },
      {
        ...deps,
        enqueueKgExtractJob,
        dbOps: {
          ...deps.dbOps,
          getActiveChunksForDocument,
        },
      },
    );

    expect(outcome.status).toBe('indexed');
    expect(enqueueKgExtractJob).not.toHaveBeenCalled();
  });

  it('prunes stale KG evidence on version > 1 re-index and prunes removed document KG evidence', async () => {
    const { provider } = createSpyModelProvider();
    const pruneStaleDocumentKgEvidence = vi.fn(async () => ({
      evidenceDeleted: 3,
      edgesPruned: 1,
      nodesPruned: 0,
    }));
    const pruneRemovedDocumentKgEvidence = vi.fn(async () => ({
      evidenceDeleted: 5,
      edgesPruned: 2,
      nodesPruned: 1,
    }));

    const { deps } = createDeps(makeDoc({ current_version: 2 }), provider);
    await processRagIndexJob(baseJob, {
      ...deps,
      dbOps: {
        ...deps.dbOps,
        pruneStaleDocumentKgEvidence,
        pruneRemovedDocumentKgEvidence,
      },
    });
    expect(pruneStaleDocumentKgEvidence).toHaveBeenCalledWith({
      documentId: 'doc-1',
      currentVersion: 2,
    });

    const removedDeps = createDeps(makeDoc({ status: 'removed' }), provider);
    await processRagIndexJob(baseJob, {
      ...removedDeps.deps,
      dbOps: {
        ...removedDeps.deps.dbOps,
        pruneStaleDocumentKgEvidence,
        pruneRemovedDocumentKgEvidence,
      },
    });
    expect(pruneRemovedDocumentKgEvidence).toHaveBeenCalledWith('doc-1');
  });
});
