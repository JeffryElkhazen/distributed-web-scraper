import { describe, expect, it } from 'vitest';
import type { ContentBlock } from '@scraper/shared';
import {
  CHUNK_PROFILES,
  chunkDocument,
  formatMarkdownTableRow,
  getChunkConfig,
  splitIntoSentences,
  splitTableBlock,
  type ChunkableDocument,
} from '../src/index.js';

function makeSampleBookDoc(overrides: Partial<ChunkableDocument> = {}): ChunkableDocument {
  return {
    documentId: 'doc-123',
    documentVersion: 3,
    site: 'librivox',
    sourceUrl: 'https://librivox.org/pride-and-prejudice-by-jane-austen/',
    title: 'Pride and Prejudice',
    siteFields: {
      author: 'Jane Austen (1775 - 1817)',
      language: 'English',
      genre: 'Romance',
      readers: ['Karen Savage'],
      chapterCount: 61,
    },
    blocks: [
      { type: 'heading', level: 1, text: 'Pride and Prejudice' },
      { type: 'heading', level: 2, text: 'Description' },
      {
        type: 'paragraph',
        text: 'Published in 1813, Pride and Prejudice follows Elizabeth Bennet in Regency England. Mr. Darcy and Dr. J. Bingley arrive in Hertfordshire during autumn. Their manners and misunderstandings shape the central romance across multiple estates, e.g. Pemberley and Netherfield.',
      },
      { type: 'heading', level: 3, text: 'Themes' },
      {
        type: 'list',
        ordered: false,
        items: [
          'First impressions and social prejudice in early nineteenth-century England',
          'Marriage, economic security, and personal autonomy among landed families',
          'Satire of class etiquette and provincial expectations',
        ],
      },
      { type: 'heading', level: 2, text: 'Publication' },
      {
        type: 'paragraph',
        text: 'Originally drafted under the title First Impressions in 1797 before its revised release.',
      },
    ],
    ...overrides,
  };
}

describe('splitIntoSentences', () => {
  it('splits sentences while preserving abbreviations and initials', () => {
    const sentences = splitIntoSentences(
      'Dr. J. Okafor met Prof. Maria Rivera at St. Jude Hall. Mr. Darcy visited Vol. 2, No. 4 (e.g. Chapter 1). Was Mrs. Bennet pleased? Yes!',
    );

    expect(sentences).toEqual([
      'Dr. J. Okafor met Prof. Maria Rivera at St. Jude Hall.',
      'Mr. Darcy visited Vol. 2, No. 4 (e.g. Chapter 1).',
      'Was Mrs. Bennet pleased?',
      'Yes!',
    ]);
  });
});

describe('table splitting', () => {
  it('never splits a table mid-row and repeats markdown headers across chunks', () => {
    const rows = Array.from({ length: 25 }, (_, i) => [
      String(i + 1).padStart(2, '0'),
      `Chapter ${i + 1}: The Long Journey Through Pemberley`,
      i % 2 === 0 ? 'Karen Savage' : 'Kristin G.',
      `00:${String(10 + (i % 45)).padStart(2, '0')}:15`,
    ]);

    const tableBlock: Extract<ContentBlock, { type: 'table' }> = {
      type: 'table',
      headers: ['Section', 'Chapter', 'Reader', 'Time'],
      rows,
    };

    const chunks = splitTableBlock(tableBlock, 180);
    expect(chunks.length).toBeGreaterThan(1);

    const expectedHeader = formatMarkdownTableRow(['Section', 'Chapter', 'Reader', 'Time']);
    const collectedRows: string[] = [];

    for (const chunk of chunks) {
      const lines = chunk.split('\n');
      expect(lines[0]).toBe(expectedHeader);
      expect(lines[1]).toBe('| --- | --- | --- | --- |');
      const dataLines = lines.slice(2);
      expect(dataLines.length).toBeGreaterThanOrEqual(1);
      for (const line of dataLines) {
        expect(line.startsWith('| ')).toBe(true);
        expect(line.endsWith(' |')).toBe(true);
        collectedRows.push(line);
      }
    }

    expect(collectedRows).toHaveLength(25);
    expect(collectedRows).toEqual(rows.map((r) => formatMarkdownTableRow(r)));
  });

  it('keeps an oversized single row intact and handles tables without headers', () => {
    const longText = 'A very detailed synopsis cell '.repeat(35).trim();
    const tableBlock: Extract<ContentBlock, { type: 'table' }> = {
      type: 'table',
      headers: [],
      rows: [
        [longText, 'Row 1 Col 2'],
        ['Short|Cell', 'Row 2 Col 2'],
      ],
    };

    const chunks = splitTableBlock(tableBlock, 50);
    expect(chunks.length).toBe(2);
    expect(chunks[0]).toContain(longText);
    expect(chunks[1]).toBe('| Short\\|Cell | Row 2 Col 2 |');
  });
});

describe('chunkDocument structure-aware behavior', () => {
  it('tracks nested headingPath, attaches provenance, freezes output, and keeps inputs immutable', () => {
    const doc = makeSampleBookDoc();
    const snapshot = JSON.stringify(doc);

    const chunks = chunkDocument(doc, { profile: 'compact' });
    expect(chunks.length).toBeGreaterThanOrEqual(4);
    expect(JSON.stringify(doc)).toBe(snapshot);
    expect(Object.isFrozen(chunks)).toBe(true);

    const metadataChunk = chunks.find((c) => c.headingPath.includes('Metadata'));
    expect(metadataChunk).toBeDefined();
    expect(metadataChunk?.text).toContain('author: Jane Austen (1775 - 1817)');
    expect(metadataChunk?.text).toContain('readers: Karen Savage');

    const themesChunk = chunks.find((c) => c.headingPath.includes('Themes'));
    expect(themesChunk?.headingPath).toEqual(['Pride and Prejudice', 'Description', 'Themes']);
    expect(themesChunk?.text).toContain(
      'Title: Pride and Prejudice | Section: Pride and Prejudice > Description > Themes',
    );

    const pubChunk = chunks.find((c) => c.headingPath.includes('Publication'));
    expect(pubChunk?.headingPath).toEqual(['Pride and Prejudice', 'Publication']);

    chunks.forEach((chunk, index) => {
      expect(Object.isFrozen(chunk)).toBe(true);
      expect(Object.isFrozen(chunk.headingPath)).toBe(true);
      expect(Object.isFrozen(chunk.blockTypes)).toBe(true);
      expect(chunk.chunkIndex).toBe(index);
      expect(chunk.documentId).toBe('doc-123');
      expect(chunk.documentVersion).toBe(3);
      expect(chunk.site).toBe('librivox');
      expect(chunk.sourceUrl).toBe('https://librivox.org/pride-and-prejudice-by-jane-austen/');
      expect(chunk.chunkProfile).toBe('compact');
      expect(chunk.tokenCount).toBeGreaterThan(0);
      expect(chunk.contentHash).toMatch(/^[a-f0-9]{64}$/);
    });
  });

  it('splits long paragraphs with sentence overlap and splits long lists on item boundaries', () => {
    const sentences = Array.from(
      { length: 12 },
      (_, i) => `Sentence number ${i + 1} explores the literary motif of chapter ${i + 1}.`,
    );
    const listItems = Array.from(
      { length: 14 },
      (_, i) => `Catalog item ${i + 1}: unabridged edition recorded in studio ${i + 1}`,
    );

    const doc = makeSampleBookDoc({
      siteFields: {},
      blocks: [
        { type: 'heading', level: 1, text: 'Long Work' },
        { type: 'paragraph', text: sentences.join(' ') },
        { type: 'list', ordered: true, items: listItems },
      ],
    });

    const chunks = chunkDocument(doc, {
      profile: 'compact',
      config: { maxTokens: 90, overlapSentences: 1, includeSiteFieldsSummary: false },
    });

    const paraChunks = chunks.filter((c) => c.blockTypes.includes('paragraph'));
    expect(paraChunks.length).toBeGreaterThan(1);

    // Last sentence of paragraph chunk 0 should overlap into paragraph chunk 1
    const chunk0Lines = paraChunks[0]?.text.split('\n') ?? [];
    const chunk0Body = chunk0Lines.slice(1).join(' ');
    const chunk0Sentences = splitIntoSentences(chunk0Body);
    const lastSentence = chunk0Sentences[chunk0Sentences.length - 1] ?? '';
    expect(lastSentence.length).toBeGreaterThan(0);
    expect(paraChunks[1]?.text).toContain(lastSentence);

    const listChunks = chunks.filter((c) => c.blockTypes.includes('list'));
    expect(listChunks.length).toBeGreaterThan(1);
    for (const item of listItems) {
      expect(listChunks.some((c) => c.text.includes(item))).toBe(true);
    }
  });

  it('produces distinct compact vs broad chunking profiles for Part B comparison', () => {
    const rows = Array.from({ length: 16 }, (_, i) => [
      String(i + 1),
      `Chapter ${i + 1}`,
      'Karen Savage',
      '00:12:00',
    ]);
    const doc = makeSampleBookDoc({
      blocks: [
        ...makeSampleBookDoc().blocks,
        { type: 'heading', level: 2, text: 'Chapters' },
        { type: 'table', headers: ['Section', 'Chapter', 'Reader', 'Time'], rows },
      ],
    });

    const compactConfig = getChunkConfig('compact');
    const broadConfig = getChunkConfig('broad');
    expect(compactConfig.maxTokens).toBeLessThan(broadConfig.maxTokens);
    expect(CHUNK_PROFILES.compact.splitOnHeadings).toBe(true);
    expect(CHUNK_PROFILES.broad.splitOnHeadings).toBe(false);

    const compactChunks = chunkDocument(doc, { profile: 'compact' });
    const broadChunks = chunkDocument(doc, { profile: 'broad' });

    expect(compactChunks.length).toBeGreaterThan(broadChunks.length);
    expect(compactChunks.every((c) => c.chunkProfile === 'compact')).toBe(true);
    expect(broadChunks.every((c) => c.chunkProfile === 'broad')).toBe(true);

    // Every chapter row must remain intact in both profiles
    for (let i = 1; i <= 16; i += 1) {
      const marker = `| ${i} | Chapter ${i} | Karen Savage | 00:12:00 |`;
      expect(compactChunks.some((c) => c.text.includes(marker))).toBe(true);
      expect(broadChunks.some((c) => c.text.includes(marker))).toBe(true);
    }
  });

  it('validates ChunkableDocument inputs with Zod', () => {
    expect(() =>
      chunkDocument(
        makeSampleBookDoc({
          documentId: '',
          documentVersion: 0,
          sourceUrl: 'not-a-url',
        }),
      ),
    ).toThrow(/documentId|documentVersion|sourceUrl/);
  });
});
