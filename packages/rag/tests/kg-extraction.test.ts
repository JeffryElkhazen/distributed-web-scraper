import { describe, expect, it, vi } from 'vitest';
import type { ModelProvider } from '@scraper/llm';
import {
  extractDeterministicKgFromDocument,
  extractKgFromChunk,
  validateKgExtractionPayload,
} from '../src/index.js';

describe('extractDeterministicKgFromDocument', () => {
  it('reuses LibriVox Phase 1 selectors into valid ontology nodes and edges', () => {
    const payload = extractDeterministicKgFromDocument({
      site: 'librivox',
      sourceUrl: 'https://librivox.org/the-count-of-monte-cristo-by-alexandre-dumas-4',
      title: 'The Count of Monte Cristo (Version 4 Dramatic Reading)',
      siteFields: {
        author: 'Alexandre Dumas (1802 - 1870)',
        readers: ['Kristin G.', 'Group', 'Karen Savage'],
        genre: 'Dramatic Readings, Published 1800 -1900, Adventure',
        runtime: '49:39:51',
        language: 'English',
        chapterCount: 119,
      },
    });

    expect(Object.isFrozen(payload)).toBe(true);
    expect(validateKgExtractionPayload(payload).ok).toBe(true);

    const nodeTypes = payload.nodes.map((n) => `${n.type}:${n.name}`);
    expect(nodeTypes).toContain('Book:The Count of Monte Cristo (Version 4 Dramatic Reading)');
    expect(nodeTypes).toContain('Author:Alexandre Dumas (1802 - 1870)');
    expect(nodeTypes).toContain('Narrator:Kristin G.');
    expect(nodeTypes).toContain('Narrator:Karen Savage');
    expect(nodeTypes).not.toContain('Narrator:Group');
    expect(nodeTypes).toContain('Genre:Dramatic Readings');
    expect(nodeTypes).toContain('Genre:Adventure');
    expect(nodeTypes).not.toContain('Genre:Published 1800 -1900');
    expect(nodeTypes).toContain('Site:librivox');

    expect(payload.edges.some((e) => e.type === 'WROTE')).toBe(true);
    expect(payload.edges.filter((e) => e.type === 'NARRATED')).toHaveLength(2);
    expect(payload.edges.some((e) => e.type === 'PUBLISHED_ON')).toBe(true);
  });

  it('handles Standard Ebooks, Books to Scrape, and skips listing pages cleanly', () => {
    const sePayload = extractDeterministicKgFromDocument({
      site: 'standardebooks',
      sourceUrl: 'https://standardebooks.org/ebooks/herman-melville/moby-dick',
      title: 'Moby-Dick, by Herman Melville - Free ebook download - Standard Ebooks',
      siteFields: {
        author: 'Herman Melville',
        subjects: ['Fiction', 'Sea stories', 'This book at Wikipedia'],
        wordCount: 212000,
        readingTime: '14 hours',
      },
    });
    expect(sePayload.nodes.some((n) => n.type === 'Author' && n.name === 'Herman Melville')).toBe(
      true,
    );
    expect(sePayload.nodes.some((n) => n.name === 'This book at Wikipedia')).toBe(false);

    const btsListing = extractDeterministicKgFromDocument({
      site: 'books-toscrape',
      sourceUrl: 'https://books.toscrape.com/catalogue/page-1.html',
      title: 'All products',
      siteFields: { price: 51.77, rating: 3 },
    });
    expect(btsListing.nodes).toEqual([]);
    expect(btsListing.edges).toEqual([]);

    const btsBook = extractDeterministicKgFromDocument({
      site: 'books-toscrape',
      sourceUrl: 'https://books.toscrape.com/catalogue/a-light-in-the-attic_1000/index.html',
      title: 'A Light in the Attic',
      siteFields: {
        upc: 'a897fe39b1053632',
        price: 51.77,
        currency: 'GBP',
        rating: 3,
        category: 'Poetry',
      },
    });
    expect(btsBook.nodes.some((n) => n.type === 'Genre' && n.name === 'Poetry')).toBe(true);
    expect(btsBook.edges.some((e) => e.type === 'PUBLISHED_ON')).toBe(true);
  });
});

describe('extractKgFromChunk', () => {
  it('validates LLM JSON strictly against the ontology and rejects free-form relations', async () => {
    const validProvider: ModelProvider = {
      name: 'ollama',
      llmModel: 'qwen2.5:7b',
      embeddingModel: 'nomic-embed-text',
      embeddingDimensions: 768,
      embed: vi.fn(),
      chatText: vi.fn(),
      chatJson: vi.fn(async () =>
        Object.freeze({
          provider: 'ollama' as const,
          model: 'qwen2.5:7b',
          data: {
            nodes: [{ type: 'Book', name: 'Sense and Sensibility', span: 'Sense and Sensibility' }],
            edges: [
              {
                type: 'MENTIONS',
                from: { type: 'Book', name: 'Pride and Prejudice' },
                to: { type: 'Book', name: 'Sense and Sensibility' },
                props: { context: 'companion novel' },
                span: 'companion novel Sense and Sensibility',
              },
            ],
          },
          rawText: '{}',
          usage: Object.freeze({ promptTokens: 100, completionTokens: 40, totalTokens: 140 }),
          estimatedCostUsd: 0,
          cached: false,
          latencyMs: 50,
        }),
      ) as ModelProvider['chatJson'],
    };

    const okResult = await extractKgFromChunk({
      title: 'Pride and Prejudice',
      site: 'standardebooks',
      sourceUrl: 'https://standardebooks.org/ebooks/jane-austen/pride-and-prejudice',
      chunkText: 'Like her earlier companion novel Sense and Sensibility, this book...',
      modelProvider: validProvider,
    });

    expect(okResult.ok).toBe(true);
    if (okResult.ok) {
      expect(okResult.data.edges).toHaveLength(1);
      expect(okResult.data.edges[0]?.type).toBe('MENTIONS');
    }

    const warn = vi.fn();
    const invalidProvider: ModelProvider = {
      ...validProvider,
      chatJson: vi.fn(async () =>
        Object.freeze({
          provider: 'ollama' as const,
          model: 'qwen2.5:7b',
          data: {
            nodes: [],
            edges: [
              {
                type: 'COLLABORATED_WITH',
                from: { type: 'Author', name: 'Jane Austen' },
                to: { type: 'Author', name: 'Mary Shelley' },
                span: 'invalid free-form relation',
              },
            ],
          },
          rawText: '{}',
          usage: Object.freeze({ promptTokens: 80, completionTokens: 20, totalTokens: 100 }),
          estimatedCostUsd: 0,
          cached: true,
          latencyMs: 2,
        }),
      ) as ModelProvider['chatJson'],
    };

    const rejected = await extractKgFromChunk({
      title: 'Pride and Prejudice',
      site: 'standardebooks',
      sourceUrl: 'https://standardebooks.org/ebooks/jane-austen/pride-and-prejudice',
      chunkText: 'Passage text',
      modelProvider: invalidProvider,
      log: { warn },
    });

    expect(rejected.ok).toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);
    if (!rejected.ok) {
      expect(rejected.reasons.join(' ')).toContain('edges.0');
    }
  });
});
