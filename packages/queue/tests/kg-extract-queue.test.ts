import { describe, expect, it, vi } from 'vitest';
import {
  KG_EXTRACT_QUEUE_NAME,
  buildKgExtractJobId,
  enqueueKgExtractJob,
  kgExtractJobPayloadSchema,
  type KgExtractJobPayload,
} from '../src/index.js';

describe('kg-extract-queue', () => {
  it('builds deterministic job IDs scoped to documentId, version, and chunkId', () => {
    expect(KG_EXTRACT_QUEUE_NAME).toBe('kg-extract-jobs');
    const id1 = buildKgExtractJobId('doc:1', 2, 'chunk-a');
    const id2 = buildKgExtractJobId('doc:1', 2, 'chunk-a');
    const id3 = buildKgExtractJobId('doc:1', 3, 'chunk-a');

    expect(id1).toBe('kg__doc_1__v2__chunk-a');
    expect(id1).toBe(id2);
    expect(id1).not.toBe(id3);
  });

  it('validates payloads and enqueues BullMQ kg-extract jobs with custom backoff', async () => {
    const add = vi.fn(async () => undefined);
    const payload: KgExtractJobPayload = {
      documentId: 'doc-1',
      documentVersion: 2,
      chunkId: 'chunk-1',
      site: 'librivox',
      sourceUrl: 'https://librivox.org/pride-and-prejudice-by-jane-austen/',
      chunkProfile: 'compact',
    };

    await enqueueKgExtractJob({ add }, payload, { attempts: 4 });
    expect(add).toHaveBeenCalledWith(
      'extract-kg-chunk',
      payload,
      expect.objectContaining({
        jobId: 'kg__doc-1__v2__chunk-1',
        attempts: 4,
        backoff: { type: 'custom' },
      }),
    );

    await enqueueKgExtractJob({ add }, payload, { forceUniqueId: true });
    const secondOpts = add.mock.calls[1]?.[2] as { jobId?: string } | undefined;
    expect(secondOpts?.jobId).toMatch(/^kg__doc-1__v2__chunk-1__retry_\d+$/);

    expect(() =>
      kgExtractJobPayloadSchema.parse({
        documentId: '',
        documentVersion: 0,
        chunkId: '',
        site: 'librivox',
        sourceUrl: 'bad-url',
      }),
    ).toThrow();
  });
});
