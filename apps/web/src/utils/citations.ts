export type AnswerSegment =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'citation'; readonly sourceIndex: number; readonly raw: string };

const CITATION_TOKEN_PATTERN = /\[(\d+)\]/g;

/**
 * Splits an LLM answer into inert plain-text segments and verified `[N]` citation badges.
 * Unknown bracket numbers (not present in `validSourceIndices`) stay plain text.
 */
export function parseCitedAnswer(
  answer: string,
  validSourceIndices: ReadonlySet<number>,
): readonly AnswerSegment[] {
  if (!answer) {
    return [];
  }

  const segments: AnswerSegment[] = [];
  let cursor = 0;

  for (const match of answer.matchAll(CITATION_TOKEN_PATTERN)) {
    const matchIndex = match.index ?? 0;
    const raw = match[0];
    const sourceIndex = Number(match[1]);

    if (!validSourceIndices.has(sourceIndex)) {
      continue;
    }

    if (matchIndex > cursor) {
      segments.push({ type: 'text', text: answer.slice(cursor, matchIndex) });
    }
    segments.push({ type: 'citation', sourceIndex, raw });
    cursor = matchIndex + raw.length;
  }

  if (cursor < answer.length) {
    segments.push({ type: 'text', text: answer.slice(cursor) });
  }

  return segments;
}

/**
 * Formats a USD cost value cleanly to 4 decimal places.
 */
export function formatUsd(value: number): string {
  const safe = Number.isFinite(value) ? value : 0;
  return `$${safe.toFixed(4)}`;
}

/**
 * Formats model cache hit percentage safely, returning `0.0%` when no calls exist.
 */
export function formatCacheHitRate(cacheHits: number, totalCalls: number): string {
  if (!Number.isFinite(totalCalls) || totalCalls <= 0) {
    return '0.0%';
  }
  const rate = Math.max(0, Math.min(100, (cacheHits / totalCalls) * 100));
  return `${rate.toFixed(1)}%`;
}
