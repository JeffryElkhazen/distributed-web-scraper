import {
  loadPromptTemplate,
  renderPrompt,
  type ModelProvider,
  type PromptTemplate,
} from '@scraper/llm';
import type { HybridRetriever } from '../retrieval/hybrid-retriever.js';
import type { HybridSearchResult } from '../retrieval/types.js';
import { verifyAndNormalizeCitations } from './citation-verifier.js';
import { formatContextPassages, selectDiverseContextChunks } from './context-selector.js';
import {
  INSUFFICIENT_EVIDENCE_MESSAGE,
  ragAskInputSchema,
  rawRagLlmResponseSchema,
  type RagAnswerResult,
  type RagAskInput,
} from './types.js';

export interface RagAnswerServiceDeps {
  readonly retriever: HybridRetriever;
  readonly modelProvider: ModelProvider;
  readonly promptTemplate?: PromptTemplate | undefined;
  readonly minVectorScore?: number | undefined;
}

export interface RagAnswerService {
  ask(input: RagAskInput): Promise<RagAnswerResult>;
}

function hasSufficientEvidence(
  results: readonly HybridSearchResult[],
  minVectorScore: number,
): boolean {
  if (results.length === 0) {
    return false;
  }
  return results.some(
    (r) => r.keywordRank !== null || (r.vectorScore !== null && r.vectorScore >= minVectorScore),
  );
}

/**
 * End-to-end grounded RAG question-answering service:
 * retrieves hybrid candidates, ensures multi-source diversity, enforces pre/post
 * refusal guards, and strips any hallucinated/non-retrieved citations.
 */
export function createRagAnswerService(deps: RagAnswerServiceDeps): RagAnswerService {
  const minVectorScore = deps.minVectorScore ?? 0.25;
  let cachedTemplate: PromptTemplate | undefined = deps.promptTemplate;

  return Object.freeze({
    async ask(rawInput: RagAskInput): Promise<RagAnswerResult> {
      const input = ragAskInputSchema.parse(rawInput);

      const searchResponse = await deps.retriever.search({
        query: input.question,
        site: input.site,
        chunkProfile: input.chunkProfile,
        topK: Math.max(input.topK * 2, 10),
        candidateLimit: Math.max(input.topK * 3, 20),
        rerank: input.rerank,
      });

      const contextChunks = selectDiverseContextChunks(searchResponse.results, input.topK, {
        siteFilter: input.site,
      });

      if (!hasSufficientEvidence(contextChunks, minVectorScore)) {
        return Object.freeze({
          mode: 'rag' as const,
          question: input.question,
          answer: INSUFFICIENT_EVIDENCE_MESSAGE,
          refused: true,
          citations: Object.freeze([]),
          citedSites: Object.freeze([]),
          retrievedChunks: contextChunks,
          removedInvalidCitations: 0,
          chunkProfile: input.chunkProfile,
          reranked: searchResponse.reranked,
        });
      }

      if (!cachedTemplate) {
        cachedTemplate = await loadPromptTemplate('rag-answer');
      }

      const prompt = renderPrompt(cachedTemplate, {
        question: input.question,
        context: formatContextPassages(contextChunks),
      });

      const llmRes = await deps.modelProvider.chatJson({
        messages: [{ role: 'user', content: prompt }],
        schema: rawRagLlmResponseSchema,
        temperature: 0,
        promptVersion: cachedTemplate.version,
        jobType: 'rag-answer',
      });

      const verified = verifyAndNormalizeCitations({
        answer: llmRes.data.answer,
        refused: llmRes.data.refused ?? false,
        rawCitations: llmRes.data.citations ?? [],
        retrievedChunks: contextChunks,
      });

      const citedSites = verified.refused
        ? Object.freeze([])
        : Object.freeze(Array.from(new Set(verified.citations.map((c) => c.site))));

      return Object.freeze({
        mode: 'rag' as const,
        question: input.question,
        answer: verified.answer,
        refused: verified.refused,
        citations: verified.citations,
        citedSites,
        retrievedChunks: contextChunks,
        removedInvalidCitations: verified.removedInvalidCitations,
        chunkProfile: input.chunkProfile,
        reranked: searchResponse.reranked,
      });
    },
  });
}
