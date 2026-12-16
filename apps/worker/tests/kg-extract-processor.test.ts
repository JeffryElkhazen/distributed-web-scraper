import { describe, expect, it, vi } from 'vitest';
import type { DocumentChunkRow, DocumentDetailRow } from '@scraper/db';
import type { ModelProvider } from '@scraper/llm';
import type { KgExtractJobPayload } from '@scraper/queue';
import {
  handleExhaustedKgExtractJob,
  processKgExtractJob,
  type KgExtractWorkerDeps,
} from '../src/kg-extract-processor.js';

function makeDoc(overrides: Partial<DocumentDetailRow> = {}): DocumentDetailRow {
  return {
    id: 'doc-1',
    site: 'librivox',
    url: 'https://librivox.org/pride-and-prejudice-by-jane-austen/',
    status: 'active',
    current_version: 2,
    title: 'Pride and Prejudice',
    content_blocks: [{ type: 'paragraph', text: 'Description' }],
    site_fields: {
      author: 'Jane Austen',
      readers: ['Karen Savage'],
      genre: 'Romance',
    },
    content_hash: 'a'.repeat(64),
    latest_raw_page_id: 'raw-1',
    first_crawled_at: '2026-12-14T10:00:00.000Z',
    last_crawled_at: '2026-12-14T12:00:00.000Z',
    links: [],
    ...overrides,
  };
}

function makeChunk(overrides: Partial<DocumentChunkRow> = {}): DocumentChunkRow {
  return {
    id: 'chunk-1',
    document_id: 'doc-1',
    document_version: 2,
    site: 'librivox',
    source_url: 'https://librivox.org/pride-and-prejudice-by-jane-austen/',
    title: 'Pride and Prejudice',
    chunk_profile: 'compact',
    chunk_index: 0,
    heading_path: ['Pride and Prejudice', 'Description'],
    block_types: ['paragraph'],
    content_text: 'Sequel to Sense and Sensibility in the Regency collection.',
    token_count: 14,
    content_hash: 'b'.repeat(64),
    embedding_model: 'nomic-embed-text',
    is_active: true,
    created_at: '2026-12-14T12:00:00.000Z',
    ...overrides,
  };
}

function createDeps(
  doc: DocumentDetailRow | null,
  chunks: readonly DocumentChunkRow[],
  chatJsonMock: ModelProvider['chatJson'] = vi.fn(),
): {
  deps: KgExtractWorkerDeps;
  upsertNodeSpy: ReturnType<typeof vi.fn>;
  upsertEdgeSpy: ReturnType<typeof vi.fn>;
  insertEvidenceSpy: ReturnType<typeof vi.fn>;
  dlqSpy: ReturnType<typeof vi.fn>;
} {
  let nodeSeq = 1;
  const upsertNodeSpy = vi.fn(async (input: { type: string; key: string; name: string }) => ({
    id: String(nodeSeq++),
    type: input.type as 'Book',
    key: input.key,
    name: input.name,
    props: {},
    created_at: '2026-12-14T12:00:00.000Z',
  }));
  const upsertEdgeSpy = vi.fn(async () => '100');
  const insertEvidenceSpy = vi.fn(async () => '500');
  const dlqSpy = vi.fn(async () => undefined);

  const deps: KgExtractWorkerDeps = {
    modelProvider: {
      name: 'ollama',
      llmModel: 'qwen2.5:7b',
      embeddingModel: 'nomic-embed-text',
      embeddingDimensions: 768,
      embed: vi.fn(),
      chatText: vi.fn(),
      chatJson: chatJsonMock,
    },
    dbOps: {
      getDocumentById: vi.fn(async () => doc),
      getActiveChunksForDocument: vi.fn(async () => chunks),
      upsertKgNode: upsertNodeSpy as KgExtractWorkerDeps['dbOps']['upsertKgNode'],
      addKgAlias: vi.fn(async () => undefined),
      upsertKgEdge: upsertEdgeSpy,
      insertKgEvidence: insertEvidenceSpy,
      upsertDlqJob: dlqSpy,
    },
    log: {
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    },
  };

  return { deps, upsertNodeSpy, upsertEdgeSpy, insertEvidenceSpy, dlqSpy };
}

const baseJob: KgExtractJobPayload = {
  documentId: 'doc-1',
  documentVersion: 2,
  chunkId: 'chunk-1',
  site: 'librivox',
  sourceUrl: 'https://librivox.org/pride-and-prejudice-by-jane-austen/',
  chunkProfile: 'compact',
};

describe('processKgExtractJob', () => {
  it('extracts metadata chunks deterministically with zero LLM calls and records provenance', async () => {
    const chatJson = vi.fn();
    const { deps, upsertNodeSpy, upsertEdgeSpy, insertEvidenceSpy } = createDeps(
      makeDoc(),
      [makeChunk({ block_types: ['metadata'] })],
      chatJson,
    );

    const outcome = await processKgExtractJob(baseJob, deps);
    expect(outcome.status).toBe('extracted_deterministic');
    expect(outcome.nodesPersisted).toBeGreaterThanOrEqual(4);
    expect(outcome.edgesPersisted).toBeGreaterThanOrEqual(3);
    expect(chatJson).not.toHaveBeenCalled();
    expect(upsertNodeSpy).toHaveBeenCalled();
    expect(upsertEdgeSpy).toHaveBeenCalled();
    expect(insertEvidenceSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        documentId: 'doc-1',
        documentVersion: 2,
        chunkId: 'chunk-1',
      }),
    );
  });

  it('skips table chunks cleanly without calling LLM', async () => {
    const chatJson = vi.fn();
    const { deps } = createDeps(makeDoc(), [makeChunk({ block_types: ['table'] })], chatJson);
    const outcome = await processKgExtractJob(baseJob, deps);

    expect(outcome.status).toBe('skipped_table_chunk');
    expect(chatJson).not.toHaveBeenCalled();
  });

  it('runs LLM ontology extraction on narrative chunks and rejects invalid relations cleanly', async () => {
    const validChatJson = vi.fn(async () =>
      Object.freeze({
        provider: 'ollama' as const,
        model: 'qwen2.5:7b',
        data: {
          nodes: [{ type: 'Series', name: 'Regency Collection', span: 'Regency collection' }],
          edges: [
            {
              type: 'IN_SERIES',
              from: { type: 'Book', name: 'Pride and Prejudice' },
              to: { type: 'Series', name: 'Regency Collection' },
              span: 'in the Regency collection',
            },
          ],
        },
        rawText: '{}',
        usage: Object.freeze({ promptTokens: 50, completionTokens: 20, totalTokens: 70 }),
        estimatedCostUsd: 0,
        cached: false,
        latencyMs: 12,
      }),
    ) as ModelProvider['chatJson'];

    const ok = createDeps(makeDoc(), [makeChunk({ block_types: ['paragraph'] })], validChatJson);
    const okOutcome = await processKgExtractJob(baseJob, ok.deps);
    expect(okOutcome.status).toBe('extracted_llm');
    expect(okOutcome.edgesPersisted).toBe(1);
    expect(ok.insertEvidenceSpy).toHaveBeenCalled();

    const invalidChatJson = vi.fn(async () =>
      Object.freeze({
        provider: 'ollama' as const,
        model: 'qwen2.5:7b',
        data: {
          nodes: [],
          edges: [
            {
              type: 'UNKNOWN_EDGE',
              from: { type: 'Book', name: 'A' },
              to: { type: 'Book', name: 'B' },
              span: 'invalid',
            },
          ],
        },
        rawText: '{}',
        usage: Object.freeze({ promptTokens: 40, completionTokens: 15, totalTokens: 55 }),
        estimatedCostUsd: 0,
        cached: false,
        latencyMs: 10,
      }),
    ) as ModelProvider['chatJson'];

    const bad = createDeps(makeDoc(), [makeChunk({ block_types: ['paragraph'] })], invalidChatJson);
    const badOutcome = await processKgExtractJob(baseJob, bad.deps);
    expect(badOutcome.status).toBe('rejected_invalid_ontology');
    expect(bad.upsertEdgeSpy).not.toHaveBeenCalled();
  });

  it('skips missing/removed/stale documents and writes exhausted jobs to DLQ', async () => {
    const missing = createDeps(null, []);
    expect((await processKgExtractJob(baseJob, missing.deps)).status).toBe('skipped_missing');

    const stale = createDeps(makeDoc({ current_version: 5 }), [makeChunk()]);
    expect((await processKgExtractJob(baseJob, stale.deps)).status).toBe('skipped_stale_version');

    await handleExhaustedKgExtractJob(baseJob, 4, 'timeout', stale.deps);
    expect(stale.dlqSpy).toHaveBeenCalledWith({
      site: 'librivox',
      url: baseJob.sourceUrl,
      depth: 0,
      attempts: 4,
      lastError: '[kg-extract:v2:chunk-1] timeout',
    });
  });

  it('skips non-compact chunk profiles to avoid duplicate KG extraction', async () => {
    const { deps, upsertNodeSpy, upsertEdgeSpy } = createDeps(makeDoc(), [makeChunk()]);
    const outcome = await processKgExtractJob({ ...baseJob, chunkProfile: 'broad' }, deps);
    expect(outcome.status).toBe('skipped_non_compact_profile');
    expect(upsertNodeSpy).not.toHaveBeenCalled();
    expect(upsertEdgeSpy).not.toHaveBeenCalled();
  });

  it('resolves Tier 1 surface forms and Tier 2 compatible initials and records merge audits', async () => {
    const recordKgMergeAudit = vi.fn(async () => undefined);
    const findKgNodesByTypeAndSurname = vi.fn(async () => [
      { id: '77', type: 'Author' as const, key: 'author:alexandre-dumas', name: 'Alexandre Dumas' },
    ]);

    const chatJson = vi.fn(async () =>
      Object.freeze({
        provider: 'ollama' as const,
        model: 'qwen2.5:7b',
        data: {
          nodes: [{ type: 'Author', name: 'A. Dumas', span: 'by A. Dumas' }],
          edges: [
            {
              type: 'WROTE',
              from: { type: 'Author', name: 'A. Dumas' },
              to: { type: 'Book', name: 'The Count of Monte Cristo (Version 4 Dramatic Reading)' },
              span: 'A. Dumas wrote The Count of Monte Cristo',
            },
          ],
        },
        rawText: '{}',
        usage: Object.freeze({ promptTokens: 40, completionTokens: 20, totalTokens: 60 }),
        estimatedCostUsd: 0,
        cached: false,
        latencyMs: 10,
      }),
    ) as ModelProvider['chatJson'];

    const { deps, upsertNodeSpy } = createDeps(
      makeDoc({
        title: 'The Count of Monte Cristo (Version 4 Dramatic Reading)',
        site_fields: { author: 'Alexandre Dumas (1802 - 1870)' },
      }),
      [makeChunk({ block_types: ['paragraph'] })],
      chatJson,
    );

    const outcome = await processKgExtractJob(baseJob, {
      ...deps,
      dbOps: {
        ...deps.dbOps,
        findKgNodesByTypeAndSurname,
        recordKgMergeAudit,
      },
    });

    expect(outcome.status).toBe('extracted_llm');
    expect(findKgNodesByTypeAndSurname).toHaveBeenCalledWith('Author', 'Dumas');
    expect(upsertNodeSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'Author',
        key: 'author:alexandre-dumas',
        name: 'Alexandre Dumas',
      }),
    );
    expect(upsertNodeSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'Book',
        key: 'book:the-count-of-monte-cristo',
        name: 'The Count of Monte Cristo',
      }),
    );
    expect(recordKgMergeAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        entityType: 'Author',
        canonicalName: 'Alexandre Dumas',
        mergedAlias: 'A. Dumas',
        ruleName: 'compatible_initial_surname',
      }),
    );
  });
});
