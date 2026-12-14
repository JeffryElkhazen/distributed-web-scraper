import { estimateTokens, sha256Hex } from '@scraper/llm';
import type { ContentBlock } from '@scraper/shared';
import { splitTableBlock } from './table-splitter.js';
import { formatSiteFieldsSummary, splitTextBySentences } from './text-splitter.js';
import {
  CHUNK_PROFILES,
  chunkConfigSchema,
  chunkProfileNameSchema,
  chunkableDocumentSchema,
  type ChunkConfig,
  type ChunkProfileName,
  type ChunkableDocument,
  type DocumentChunkDraft,
} from './types.js';

interface HeadingEntry {
  readonly level: number;
  readonly text: string;
}

interface PendingBuffer {
  headingPath: readonly string[];
  parts: string[];
  blockTypes: Set<string>;
}

export function getChunkConfig(
  profile: ChunkProfileName = 'compact',
  overrides?: Partial<Omit<ChunkConfig, 'profile'>>,
): ChunkConfig {
  const parsedProfile = chunkProfileNameSchema.parse(profile);
  const base = CHUNK_PROFILES[parsedProfile];
  const merged = chunkConfigSchema.parse({
    ...base,
    ...overrides,
    profile: parsedProfile,
  });
  return Object.freeze(merged);
}

function buildHeadingPrefix(title: string, headingPath: readonly string[]): string {
  const section = headingPath.length > 0 ? headingPath.join(' > ') : title;
  return `Title: ${title} | Section: ${section}`;
}

function formatChunkText(
  body: string,
  title: string,
  headingPath: readonly string[],
  includeHeadingPrefix: boolean,
): string {
  const trimmedBody = body.trim();
  if (!includeHeadingPrefix) {
    return trimmedBody;
  }
  return `${buildHeadingPrefix(title, headingPath)}\n${trimmedBody}`;
}

function splitListItems(
  items: readonly string[],
  ordered: boolean,
  maxTokens: number,
): readonly string[] {
  const formattedItems = items.map((item, idx) =>
    ordered ? `${idx + 1}. ${item.trim()}` : `- ${item.trim()}`,
  );

  const slices: string[] = [];
  let bucket: string[] = [];

  for (const itemLine of formattedItems) {
    const candidate = [...bucket, itemLine].join('\n');
    if (bucket.length > 0 && estimateTokens(candidate) > maxTokens) {
      slices.push(bucket.join('\n'));
      bucket = [itemLine];
    } else {
      bucket.push(itemLine);
    }
  }

  if (bucket.length > 0) {
    slices.push(bucket.join('\n'));
  }

  return Object.freeze(slices);
}

/**
 * Converts a structured Phase 1 document into immutable, provenance-rich chunks
 * respecting heading paths, sentence boundaries, and row-safe table splitting.
 */
export function chunkDocument(
  input: ChunkableDocument,
  options: {
    readonly profile?: ChunkProfileName | undefined;
    readonly config?: Partial<Omit<ChunkConfig, 'profile'>> | undefined;
  } = {},
): readonly DocumentChunkDraft[] {
  const doc = chunkableDocumentSchema.parse(input);
  const config = getChunkConfig(options.profile ?? 'compact', options.config);

  const emitted: DocumentChunkDraft[] = [];
  let headingStack: HeadingEntry[] = [];
  let buffer: PendingBuffer = {
    headingPath: Object.freeze([doc.title]),
    parts: [],
    blockTypes: new Set<string>(),
  };

  const currentHeadingPath = (): readonly string[] => {
    if (headingStack.length === 0) {
      return Object.freeze([doc.title]);
    }
    return Object.freeze(headingStack.map((h) => h.text));
  };

  const availableBodyTokens = (headingPath: readonly string[]): number => {
    if (!config.includeHeadingPrefix) {
      return config.maxTokens;
    }
    const prefixTokens = estimateTokens(buildHeadingPrefix(doc.title, headingPath));
    return Math.max(40, config.maxTokens - prefixTokens);
  };

  const pushChunk = (
    body: string,
    headingPath: readonly string[],
    blockTypes: readonly string[],
  ): void => {
    const text = formatChunkText(body, doc.title, headingPath, config.includeHeadingPrefix);
    if (!text) {
      return;
    }
    emitted.push(
      Object.freeze({
        documentId: doc.documentId,
        documentVersion: doc.documentVersion,
        site: doc.site,
        sourceUrl: doc.sourceUrl,
        title: doc.title,
        chunkProfile: config.profile,
        chunkIndex: emitted.length,
        headingPath: Object.freeze([...headingPath]),
        blockTypes: Object.freeze([...blockTypes]),
        text,
        tokenCount: estimateTokens(text),
        contentHash: sha256Hex(text),
      }),
    );
  };

  const flushBuffer = (): void => {
    if (buffer.parts.length === 0) {
      return;
    }
    const body = buffer.parts.join('\n\n').trim();
    if (body) {
      pushChunk(body, buffer.headingPath, Array.from(buffer.blockTypes));
    }
    buffer = {
      headingPath: currentHeadingPath(),
      parts: [],
      blockTypes: new Set<string>(),
    };
  };

  const appendTextSegment = (segment: string, blockType: ContentBlock['type']): void => {
    const headingPath = currentHeadingPath();
    const budget = availableBodyTokens(headingPath);

    if (buffer.parts.length === 0) {
      buffer.headingPath = headingPath;
    }

    const candidate = [...buffer.parts, segment].join('\n\n');
    if (buffer.parts.length > 0 && estimateTokens(candidate) <= budget) {
      buffer.parts.push(segment);
      buffer.blockTypes.add(blockType);
      return;
    }

    if (buffer.parts.length > 0) {
      flushBuffer();
      buffer.headingPath = headingPath;
    }

    if (estimateTokens(segment) <= budget) {
      buffer.parts.push(segment);
      buffer.blockTypes.add(blockType);
      return;
    }

    // Segment alone exceeds budget: split according to block type
    if (blockType === 'paragraph') {
      const slices = splitTextBySentences(segment, budget, config.overlapSentences);
      for (const slice of slices) {
        pushChunk(slice, headingPath, ['paragraph']);
      }
    } else {
      pushChunk(segment, headingPath, [blockType]);
    }
  };

  if (config.includeSiteFieldsSummary) {
    const summary = formatSiteFieldsSummary(doc.siteFields);
    if (summary) {
      const metaPath = Object.freeze([doc.title, 'Metadata']);
      const slices = splitTextBySentences(
        summary.replaceAll('\n', '. '),
        availableBodyTokens(metaPath),
        0,
      );
      if (estimateTokens(summary) <= availableBodyTokens(metaPath)) {
        pushChunk(summary, metaPath, ['metadata']);
      } else {
        for (const slice of slices) {
          pushChunk(slice, metaPath, ['metadata']);
        }
      }
    }
  }

  for (const block of doc.blocks) {
    if (block.type === 'heading') {
      if (config.splitOnHeadings || block.level <= 2) {
        flushBuffer();
      }
      headingStack = headingStack.filter((entry) => entry.level < block.level);
      headingStack.push({ level: block.level, text: block.text });
      if (buffer.parts.length === 0) {
        buffer.headingPath = currentHeadingPath();
      }
      continue;
    }

    if (block.type === 'table') {
      flushBuffer();
      const headingPath = currentHeadingPath();
      const tableSlices = splitTableBlock(block, availableBodyTokens(headingPath));
      for (const slice of tableSlices) {
        pushChunk(slice, headingPath, ['table']);
      }
      continue;
    }

    if (block.type === 'list') {
      const headingPath = currentHeadingPath();
      const budget = availableBodyTokens(headingPath);
      const listSlices = splitListItems(block.items, block.ordered, budget);
      if (listSlices.length === 1 && listSlices[0]) {
        appendTextSegment(listSlices[0], 'list');
      } else {
        flushBuffer();
        for (const slice of listSlices) {
          pushChunk(slice, headingPath, ['list']);
        }
      }
      continue;
    }

    appendTextSegment(block.text, 'paragraph');
  }

  flushBuffer();
  return Object.freeze(emitted);
}
