import type { HybridSearchResult } from '../retrieval/types.js';
import {
  INSUFFICIENT_EVIDENCE_MESSAGE,
  type CitationVerificationResult,
  type VerifiedCitation,
} from './types.js';

function buildFallbackSnippet(chunk: HybridSearchResult, maxLength = 180): string {
  const clean = chunk.contentText.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLength) {
    return clean;
  }
  return `${clean.slice(0, maxLength - 3).trimEnd()}...`;
}

/**
 * Verifies LLM citations strictly against the actually retrieved chunks.
 * Strips any citation indices (both in `citations[]` and inline `[N]` markers)
 * that were not retrieved, hydrates omitted inline valid markers, and enforces
 * refusal if no valid citations remain.
 */
export function verifyAndNormalizeCitations(input: {
  readonly answer: string;
  readonly refused: boolean;
  readonly rawCitations: readonly {
    readonly sourceIndex: number;
    readonly snippet?: string | undefined;
  }[];
  readonly retrievedChunks: readonly HybridSearchResult[];
}): CitationVerificationResult {
  const maxIndex = input.retrievedChunks.length;
  let removedInvalidCitations = 0;

  if (input.refused) {
    return Object.freeze({
      answer: input.answer.trim() || INSUFFICIENT_EVIDENCE_MESSAGE,
      refused: true,
      citations: Object.freeze([]),
      removedInvalidCitations: 0,
    });
  }

  const validByIndex = new Map<number, VerifiedCitation>();

  for (const raw of input.rawCitations) {
    const chunk =
      raw.sourceIndex >= 1 && raw.sourceIndex <= maxIndex
        ? input.retrievedChunks[raw.sourceIndex - 1]
        : undefined;
    if (!chunk) {
      removedInvalidCitations += 1;
      continue;
    }
    if (validByIndex.has(raw.sourceIndex)) {
      continue;
    }
    const snippet = raw.snippet?.trim() || buildFallbackSnippet(chunk);
    validByIndex.set(
      raw.sourceIndex,
      Object.freeze({
        sourceIndex: raw.sourceIndex,
        chunkId: chunk.id,
        documentId: chunk.documentId,
        documentVersion: chunk.documentVersion,
        site: chunk.site,
        sourceUrl: chunk.sourceUrl,
        title: chunk.title,
        snippet,
      }),
    );
  }

  // Validate inline `[N]` markers: strip out-of-range markers and hydrate valid ones
  const cleanedAnswer = input.answer
    .replace(/\[(\d+)\]/g, (fullMatch, numStr: string) => {
      const idx = Number(numStr);
      const chunk = idx >= 1 && idx <= maxIndex ? input.retrievedChunks[idx - 1] : undefined;
      if (!chunk) {
        removedInvalidCitations += 1;
        return '';
      }
      if (!validByIndex.has(idx)) {
        validByIndex.set(
          idx,
          Object.freeze({
            sourceIndex: idx,
            chunkId: chunk.id,
            documentId: chunk.documentId,
            documentVersion: chunk.documentVersion,
            site: chunk.site,
            sourceUrl: chunk.sourceUrl,
            title: chunk.title,
            snippet: buildFallbackSnippet(chunk),
          }),
        );
      }
      return fullMatch;
    })
    .replace(/ {2,}/g, ' ')
    .replace(/\s+([.,;:!?])/g, '$1')
    .trim();

  const citations = Object.freeze(
    Array.from(validByIndex.values()).sort((a, b) => a.sourceIndex - b.sourceIndex),
  );

  if (citations.length === 0) {
    return Object.freeze({
      answer: INSUFFICIENT_EVIDENCE_MESSAGE,
      refused: true,
      citations: Object.freeze([]),
      removedInvalidCitations,
    });
  }

  return Object.freeze({
    answer: cleanedAnswer || INSUFFICIENT_EVIDENCE_MESSAGE,
    refused: false,
    citations,
    removedInvalidCitations,
  });
}
