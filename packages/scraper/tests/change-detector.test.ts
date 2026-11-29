import { describe, expect, it } from 'vitest';
import {
  buildConditionalHeaders,
  computeContentHash,
  detectPageChange,
} from '../src/change-detector.js';

describe('computeContentHash', () => {
  it('produces identical SHA-256 hashes for identical structured content regardless of key order', () => {
    const hashA = computeContentHash({
      title: 'A Light in the Attic',
      blocks: [{ type: 'paragraph', text: 'Poetry collection.' }],
      siteFields: { price: 51.77, rating: 3 },
    });
    const hashB = computeContentHash({
      title: 'A Light in the Attic',
      blocks: [{ type: 'paragraph', text: 'Poetry collection.' }],
      siteFields: { rating: 3, price: 51.77 },
    });

    expect(hashA).toMatch(/^[a-f0-9]{64}$/);
    expect(hashA).toBe(hashB);
  });

  it('produces different hashes when title, blocks, or siteFields change', () => {
    const base = computeContentHash({
      title: 'Book',
      blocks: [{ type: 'paragraph', text: 'Original' }],
      siteFields: { price: 10 },
    });
    const edited = computeContentHash({
      title: 'Book',
      blocks: [{ type: 'paragraph', text: 'Updated' }],
      siteFields: { price: 10 },
    });
    const priceChanged = computeContentHash({
      title: 'Book',
      blocks: [{ type: 'paragraph', text: 'Original' }],
      siteFields: { price: 12 },
    });

    expect(base).not.toBe(edited);
    expect(base).not.toBe(priceChanged);
  });
});

describe('detectPageChange and buildConditionalHeaders', () => {
  it('identifies 304 Not Modified, created, unchanged, and changed pages', () => {
    expect(detectPageChange({ httpStatus: 304, previousHash: 'abc', newHash: undefined })).toBe(
      'not_modified_304',
    );
    expect(detectPageChange({ httpStatus: 200, previousHash: undefined, newHash: 'abc' })).toBe(
      'created',
    );
    expect(detectPageChange({ httpStatus: 200, previousHash: 'abc', newHash: 'abc' })).toBe(
      'unchanged',
    );
    expect(detectPageChange({ httpStatus: 200, previousHash: 'abc', newHash: 'def' })).toBe(
      'changed',
    );
  });

  it('builds If-None-Match and If-Modified-Since headers only when values are present', () => {
    expect(
      buildConditionalHeaders({
        etag: '"abc123"',
        lastModified: 'Wed, 08 Feb 2023 21:02:32 GMT',
      }),
    ).toEqual({
      'If-None-Match': '"abc123"',
      'If-Modified-Since': 'Wed, 08 Feb 2023 21:02:32 GMT',
    });

    expect(buildConditionalHeaders({})).toEqual({});
  });
});
