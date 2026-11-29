import { describe, expect, it } from 'vitest';
import {
  buildSearchableText,
  validateCleanedDocument,
  type ContentBlock,
} from '../src/schemas/document.js';
import { crawlModeSchema, siteIdSchema, userRoleSchema } from '../src/schemas/crawl.js';

const validHash = 'a'.repeat(64);

const sampleBlocks: readonly ContentBlock[] = [
  { type: 'heading', level: 1, text: 'A Light in the Attic' },
  { type: 'paragraph', text: 'A classic collection of humorous poetry.' },
  { type: 'list', ordered: false, items: ['Poetry', 'Classics'] },
  {
    type: 'table',
    headers: ['Field', 'Value'],
    rows: [
      ['UPC', 'a897fe39b1053632'],
      ['Price', '£51.77'],
    ],
  },
];

describe('validateCleanedDocument', () => {
  it('accepts a valid structured document with tables, siteFields, and links', () => {
    const input = {
      url: 'https://books.toscrape.com/catalogue/a-light-in-the-attic_1000/index.html',
      site: 'books-toscrape',
      title: 'A Light in the Attic',
      blocks: sampleBlocks,
      siteFields: { price: 51.77, currency: 'GBP', rating: 3, inStock: true },
      contentHash: validHash,
      crawledAt: '2026-11-29T12:00:00.000Z',
      etag: 'W/"63e40de8-243f"',
      lastModified: 'Wed, 08 Feb 2023 21:02:32 GMT',
      links: [
        {
          targetUrl: 'https://books.toscrape.com/catalogue/category/books/poetry_23/index.html',
          linkText: 'Poetry',
        },
      ],
    };

    const result = validateCleanedDocument(input);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.title).toBe('A Light in the Attic');
      expect(result.data.blocks).toHaveLength(4);
      expect(result.data.blocks[3]?.type).toBe('table');
      expect(result.data.links).toHaveLength(1);
    }
  });

  it('rejects a document with an empty title and empty blocks with logged reasons', () => {
    const result = validateCleanedDocument({
      url: 'https://books.toscrape.com/page',
      site: 'books-toscrape',
      title: '   ',
      blocks: [],
      siteFields: {},
      contentHash: validHash,
      crawledAt: '2026-11-29T12:00:00.000Z',
      links: [],
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reasons.some((r) => r.includes('title'))).toBe(true);
      expect(result.reasons.some((r) => r.includes('blocks'))).toBe(true);
    }
  });

  it('rejects an invalid contentHash (not 64-char hex SHA-256)', () => {
    const result = validateCleanedDocument({
      url: 'https://books.toscrape.com/page',
      site: 'books-toscrape',
      title: 'Valid Title',
      blocks: [{ type: 'paragraph', text: 'Hello world' }],
      siteFields: {},
      contentHash: 'not-a-sha256-hash',
      crawledAt: '2026-11-29T12:00:00.000Z',
      links: [],
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reasons.some((r) => r.includes('contentHash'))).toBe(true);
    }
  });

  it('rejects non-http(s) URLs in document url or links', () => {
    const result = validateCleanedDocument({
      url: 'javascript:alert(1)',
      site: 'books-toscrape',
      title: 'Valid Title',
      blocks: [{ type: 'paragraph', text: 'Hello' }],
      siteFields: {},
      contentHash: validHash,
      crawledAt: '2026-11-29T12:00:00.000Z',
      links: [{ targetUrl: 'mailto:test@example.com', linkText: 'Email' }],
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reasons.some((r) => r.includes('url'))).toBe(true);
      expect(result.reasons.some((r) => r.includes('links'))).toBe(true);
    }
  });
});

describe('buildSearchableText', () => {
  it('flattens headings, paragraphs, lists, and table cells without mutating blocks', () => {
    const copy = structuredClone(sampleBlocks);
    const text = buildSearchableText(sampleBlocks);

    expect(text).toContain('A Light in the Attic');
    expect(text).toContain('humorous poetry');
    expect(text).toContain('Poetry');
    expect(text).toContain('UPC');
    expect(text).toContain('a897fe39b1053632');
    expect(text).toContain('£51.77');
    expect(sampleBlocks).toEqual(copy);
  });

  it('handles tables without headers cleanly', () => {
    const text = buildSearchableText([{ type: 'table', headers: [], rows: [['A', 'B']] }]);
    expect(text).toBe('A B');
  });
});

describe('crawl and role schemas', () => {
  it('validates allowed site IDs, crawl modes, and user roles', () => {
    expect(siteIdSchema.parse('books-toscrape')).toBe('books-toscrape');
    expect(siteIdSchema.parse('librivox')).toBe('librivox');
    expect(siteIdSchema.parse('standardebooks')).toBe('standardebooks');
    expect(crawlModeSchema.parse('incremental')).toBe('incremental');
    expect(userRoleSchema.parse('admin')).toBe('admin');
    expect(userRoleSchema.safeParse('superadmin').success).toBe(false);
  });
});
