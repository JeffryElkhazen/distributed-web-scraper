import { z } from 'zod';
import {
  loadPromptTemplate,
  renderPrompt,
  type ModelProvider,
  type PromptTemplate,
} from '@scraper/llm';
import type { ChunkReranker, HybridSearchResult } from './types.js';

export const rerankResponseSchema = z.object({
  scores: z.array(
    z.object({
      index: z.number().int().min(0),
      score: z.number().min(0).max(1),
    }),
  ),
});

function formatCandidatesForRerank(candidates: readonly HybridSearchResult[]): string {
  return candidates
    .map((c, index) => {
      const compactText = c.contentText.replace(/\s+/g, ' ').trim().slice(0, 600);
      return `[${index}] (${c.site}) ${c.title} — ${compactText}`;
    })
    .join('\n');
}

/**
 * Second-stage LLM relevance re-ranker (+4 bonus).
 * Falls back transparently to the original RRF order if the model fails or returns bad JSON.
 */
export function createLlmReranker(deps: {
  readonly modelProvider: ModelProvider;
  readonly promptTemplate?: PromptTemplate | undefined;
}): ChunkReranker {
  let cachedTemplate: PromptTemplate | undefined = deps.promptTemplate;

  return Object.freeze({
    async rerank(
      query: string,
      candidates: readonly HybridSearchResult[],
      topK: number,
    ): Promise<readonly HybridSearchResult[]> {
      if (candidates.length <= 1) {
        return Object.freeze(candidates.slice(0, topK));
      }

      try {
        if (!cachedTemplate) {
          cachedTemplate = await loadPromptTemplate('rerank');
        }

        const prompt = renderPrompt(cachedTemplate, {
          query,
          candidates: formatCandidatesForRerank(candidates),
        });

        const response = await deps.modelProvider.chatJson({
          messages: [{ role: 'user', content: prompt }],
          schema: rerankResponseSchema,
          temperature: 0,
          promptVersion: cachedTemplate.version,
          jobType: 'rag-rerank',
        });

        const scoreByIndex = new Map<number, number>();
        for (const item of response.data.scores) {
          if (item.index >= 0 && item.index < candidates.length) {
            scoreByIndex.set(item.index, item.score);
          }
        }

        const reranked = candidates
          .map((candidate, idx) => {
            const rerankScore = scoreByIndex.get(idx) ?? 0;
            return Object.freeze({
              ...candidate,
              rerankScore,
              finalScore: rerankScore,
            });
          })
          .sort((a, b) => {
            if (b.finalScore !== a.finalScore) {
              return b.finalScore - a.finalScore;
            }
            return b.rrfScore - a.rrfScore;
          });

        return Object.freeze(reranked.slice(0, topK));
      } catch {
        return Object.freeze(candidates.slice(0, topK));
      }
    },
  });
}
