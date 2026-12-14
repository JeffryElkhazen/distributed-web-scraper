import type { ChunkSearchCandidate, HybridSearchResult } from './types.js';

export interface RrfOptions {
  readonly k?: number | undefined;
  readonly keywordWeight?: number | undefined;
  readonly vectorWeight?: number | undefined;
}

interface MutableFusionBucket {
  candidate: ChunkSearchCandidate;
  keywordRank: number | null;
  keywordScore: number | null;
  vectorRank: number | null;
  vectorScore: number | null;
  rrfScore: number;
}

/**
 * Fuses independent keyword (FTS) and vector (pgvector) ranked lists via
 * Reciprocal Rank Fusion: `sum(weight / (k + rank))`.
 */
export function reciprocalRankFusion(input: {
  readonly keywordResults: readonly ChunkSearchCandidate[];
  readonly vectorResults: readonly ChunkSearchCandidate[];
  readonly topK?: number | undefined;
  readonly k?: number | undefined;
  readonly keywordWeight?: number | undefined;
  readonly vectorWeight?: number | undefined;
}): readonly HybridSearchResult[] {
  const k = input.k ?? 60;
  const keywordWeight = input.keywordWeight ?? 1;
  const vectorWeight = input.vectorWeight ?? 1;
  const topK = Math.max(1, input.topK ?? 20);

  const merged = new Map<string, MutableFusionBucket>();

  input.keywordResults.forEach((candidate, idx) => {
    const rank = idx + 1;
    const contribution = keywordWeight / (k + rank);
    const existing = merged.get(candidate.id);
    if (existing) {
      existing.keywordRank = rank;
      existing.keywordScore = candidate.score;
      existing.rrfScore += contribution;
      if (candidate.snippet.includes('<mark>')) {
        existing.candidate = candidate;
      }
    } else {
      merged.set(candidate.id, {
        candidate,
        keywordRank: rank,
        keywordScore: candidate.score,
        vectorRank: null,
        vectorScore: null,
        rrfScore: contribution,
      });
    }
  });

  input.vectorResults.forEach((candidate, idx) => {
    const rank = idx + 1;
    const contribution = vectorWeight / (k + rank);
    const existing = merged.get(candidate.id);
    if (existing) {
      existing.vectorRank = rank;
      existing.vectorScore = candidate.score;
      existing.rrfScore += contribution;
    } else {
      merged.set(candidate.id, {
        candidate,
        keywordRank: null,
        keywordScore: null,
        vectorRank: rank,
        vectorScore: candidate.score,
        rrfScore: contribution,
      });
    }
  });

  const sorted = Array.from(merged.values()).sort((a, b) => {
    if (b.rrfScore !== a.rrfScore) {
      return b.rrfScore - a.rrfScore;
    }
    const aBest = Math.min(
      a.keywordRank ?? Number.MAX_SAFE_INTEGER,
      a.vectorRank ?? Number.MAX_SAFE_INTEGER,
    );
    const bBest = Math.min(
      b.keywordRank ?? Number.MAX_SAFE_INTEGER,
      b.vectorRank ?? Number.MAX_SAFE_INTEGER,
    );
    if (aBest !== bBest) {
      return aBest - bBest;
    }
    return a.candidate.id.localeCompare(b.candidate.id);
  });

  return Object.freeze(
    sorted.slice(0, topK).map((entry) =>
      Object.freeze({
        id: entry.candidate.id,
        documentId: entry.candidate.documentId,
        documentVersion: entry.candidate.documentVersion,
        site: entry.candidate.site,
        sourceUrl: entry.candidate.sourceUrl,
        title: entry.candidate.title,
        chunkProfile: entry.candidate.chunkProfile,
        chunkIndex: entry.candidate.chunkIndex,
        headingPath: Object.freeze([...entry.candidate.headingPath]),
        blockTypes: Object.freeze([...entry.candidate.blockTypes]),
        contentText: entry.candidate.contentText,
        snippet: entry.candidate.snippet,
        tokenCount: entry.candidate.tokenCount,
        keywordRank: entry.keywordRank,
        keywordScore: entry.keywordScore,
        vectorRank: entry.vectorRank,
        vectorScore: entry.vectorScore,
        rrfScore: Number(entry.rrfScore.toFixed(10)),
        rerankScore: null,
        finalScore: Number(entry.rrfScore.toFixed(10)),
      }),
    ),
  );
}
