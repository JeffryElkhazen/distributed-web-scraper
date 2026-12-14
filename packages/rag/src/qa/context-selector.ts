import type { HybridSearchResult } from '../retrieval/types.js';

/**
 * Selects up to `maxChunks` for LLM context while guaranteeing site diversity when
 * no single `siteFilter` is active—enabling multi-source answers across distinct sites.
 */
export function selectDiverseContextChunks(
  candidates: readonly HybridSearchResult[],
  maxChunks: number,
  options: { readonly siteFilter?: string | undefined } = {},
): readonly HybridSearchResult[] {
  const limit = Math.max(1, maxChunks);
  if (candidates.length <= limit || options.siteFilter) {
    return Object.freeze(candidates.slice(0, limit));
  }

  const selected: HybridSearchResult[] = [];
  const selectedIds = new Set<string>();
  const seenSites = new Set<string>();

  // First pass: pick the top-ranked chunk from each distinct site (up to limit)
  for (const candidate of candidates) {
    if (selected.length >= limit) {
      break;
    }
    if (!seenSites.has(candidate.site)) {
      seenSites.add(candidate.site);
      selected.push(candidate);
      selectedIds.add(candidate.id);
    }
  }

  // Second pass: fill remaining slots in ranked order
  for (const candidate of candidates) {
    if (selected.length >= limit) {
      break;
    }
    if (!selectedIds.has(candidate.id)) {
      selected.push(candidate);
      selectedIds.add(candidate.id);
    }
  }

  return Object.freeze(selected);
}

/**
 * Formats selected chunks into numbered `[1]..[N]` evidence passages for prompt injection.
 */
export function formatContextPassages(chunks: readonly HybridSearchResult[]): string {
  return chunks
    .map((chunk, idx) => {
      const section = chunk.headingPath.length > 0 ? chunk.headingPath.join(' > ') : chunk.title;
      return `[${idx + 1}] Site: ${chunk.site} | URL: ${chunk.sourceUrl} | Section: ${section}\n${chunk.contentText}`;
    })
    .join('\n\n');
}
