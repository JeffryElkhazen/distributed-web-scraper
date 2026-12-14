import { describe, expect, it, vi } from 'vitest';
import {
  RAG_INDEX_QUEUE_NAME,
  buildRagIndexJobId,
  enqueueRagIndexJob,
  ragIndexJobPayloadSchema,
  type RagIndexJobPayload,
} from '../src/index.js';

describe('rag-index-queue', () => {
  it('builds deterministic, sanitized job IDs per documentId, version, and chunkProfile', () => {
    const id1 = buildRagIndexJobId('doc:123', 1, 'compact');
    const id2 = buildRagIndexJobId('doc:123', 1, 'compact');
    const id3 = buildRagIndexJobId('doc:123', 2, 'compact');
    const id4 = buildRagIndexJobId('doc:123', 1, 'broad');

    expect(id1).toBe(id2);
    expect(id1).toBe('rag__doc_123__v1__compact');
    expect(id1).not.toBe(id3);
    expect(id1).not.toBe(id4);
    expect(RAG_INDEX_QUEUE_NAME).toBe('rag-index-jobs');
  });

  it('validates payloads and enqueues BullMQ index jobs with custom backoff', async () => {
    const add = vi.fn(async () => undefined);
    const payload: RagIndexJobPayload = {
      documentId: 'doc-1',
      documentVersion: 2,
      site: 'librivox',
      sourceUrl: 'https://librivox.org/pride-and-prejudice-by-jane-austen/',
      chunkProfile: 'compact',
      reason: 'crawl_updated',
    };

    await enqueueRagIndexJob({ add }, payload, { attempts: 5 });

    expect(add).toHaveBeenCalledTimes(1);
    expect(add).toHaveBeenCalledWith(
      'index-document',
      payload,
      expect.objectContaining({
        jobId: 'rag__doc-1__v2__compact',
        attempts: 5,
        backoff: { type: 'custom' },
      }),
    );

    await enqueueRagIndexJob({ add }, payload, { forceUniqueId: true });
    const secondCallOptions = add.mock.calls[1]?.[2] as { jobId?: string } | undefined;
    expect(secondCallOptions?.jobId).toMatch(/^rag__doc-1__v2__compact__retry_\d+$/);
  });

  it('rejects invalid payloads (invalid URL or documentVersion < 1)', async () => {
    const add = vi.fn(async () => undefined);

    expect(() =>
      ragIndexJobPayloadSchema.parse({
        documentId: 'doc-1',
        documentVersion: 0,
        site: 'librivox',
        sourceUrl: 'not-a-url',
      }),
    ).toThrow();

    await expect(
      enqueueRagIndexJob(
        { add },
        {
          documentId: '',
          documentVersion: 1,
          site: 'librivox',
          sourceUrl: 'https://librivox.org/book',
          chunkProfile: 'compact',
          reason: 'manual_reindex',
        },
      ),
    ).rejects.toThrow();
    expect(add).not.toHaveBeenCalled();
  });
});
