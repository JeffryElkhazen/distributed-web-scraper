import { z } from 'zod';
import {
  loadPromptTemplate,
  renderPrompt,
  type ModelProvider,
  type PromptTemplate,
} from '@scraper/llm';
import { siteIdSchema } from '@scraper/shared';
import { chunkProfileNameSchema, type ChunkProfileName } from '../chunking/types.js';
import { verifyAndNormalizeCitations } from '../qa/citation-verifier.js';
import { formatContextPassages, selectDiverseContextChunks } from '../qa/context-selector.js';
import {
  INSUFFICIENT_EVIDENCE_MESSAGE,
  rawRagLlmResponseSchema,
  type VerifiedCitation,
} from '../qa/types.js';
import type { HybridRetriever } from '../retrieval/hybrid-retriever.js';
import type { ChunkSearchCandidate, HybridSearchResult } from '../retrieval/types.js';
import type { KgEdgeType, KgNodeType } from './ontology.js';

export const graphAskInputSchema = z.object({
  question: z.string().trim().min(1, 'question must not be empty'),
  site: siteIdSchema.optional(),
  chunkProfile: chunkProfileNameSchema.default('compact'),
  depth: z.number().int().min(1).max(4).default(2),
  topK: z.number().int().min(1).max(20).default(8),
  rerank: z.boolean().default(false),
  includeLinkEdges: z.boolean().default(false),
});

export type GraphAskInput = z.input<typeof graphAskInputSchema>;

export interface GraphEdgeEvidence {
  readonly documentId: string;
  readonly documentVersion: number;
  readonly chunkId: string | null;
  readonly sourceUrl: string;
  readonly span: string;
}

export interface GraphSubgraphNode {
  readonly id: string;
  readonly type: KgNodeType;
  readonly key: string;
  readonly name: string;
  readonly props: Readonly<Record<string, unknown>>;
}

export interface GraphSubgraphEdge {
  readonly id: string;
  readonly type: KgEdgeType;
  readonly srcId: string;
  readonly dstId: string;
  readonly props: Readonly<Record<string, unknown>>;
  readonly hop: number;
  readonly evidence: readonly GraphEdgeEvidence[];
}

export interface GraphSubgraph {
  readonly seedNodeIds: readonly string[];
  readonly depth: number;
  readonly nodes: readonly GraphSubgraphNode[];
  readonly edges: readonly GraphSubgraphEdge[];
}

export interface GraphRagAnswerResult {
  readonly mode: 'graph';
  readonly question: string;
  readonly answer: string;
  readonly refused: boolean;
  readonly citations: readonly VerifiedCitation[];
  readonly citedSites: readonly string[];
  readonly subgraph: GraphSubgraph;
  readonly retrievedChunks: readonly HybridSearchResult[];
  readonly removedInvalidCitations: number;
  readonly chunkProfile: ChunkProfileName;
}

export interface GraphRagServiceDeps {
  readonly modelProvider: ModelProvider;
  readonly hybridRetriever: HybridRetriever;
  readonly findSeedNodes: (input: {
    readonly normalizedQuestion: string;
    readonly queryEmbedding?: readonly number[] | undefined;
    readonly limit?: number | undefined;
  }) => Promise<readonly GraphSubgraphNode[]>;
  readonly traverseSubgraph: (input: {
    readonly seedNodeIds: readonly string[];
    readonly maxDepth?: number | undefined;
    readonly includeLinkEdges?: boolean | undefined;
    readonly maxEdges?: number | undefined;
  }) => Promise<GraphSubgraph>;
  readonly getChunksByIds: (
    chunkIds: readonly string[],
  ) => Promise<readonly ChunkSearchCandidate[]>;
  readonly promptTemplate?: PromptTemplate | undefined;
}

export interface GraphRagService {
  ask(input: GraphAskInput): Promise<GraphRagAnswerResult>;
}

/**
 * Normalizes a natural-language question for substring matching against `kg_alias.normalized_alias`.
 */
export function normalizeQuestionForEntityLookup(question: string): string {
  return question
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9\s]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function candidateToHybridResult(candidate: ChunkSearchCandidate): HybridSearchResult {
  return Object.freeze({
    id: candidate.id,
    documentId: candidate.documentId,
    documentVersion: candidate.documentVersion,
    site: candidate.site,
    sourceUrl: candidate.sourceUrl,
    title: candidate.title,
    chunkProfile: candidate.chunkProfile,
    chunkIndex: candidate.chunkIndex,
    headingPath: Object.freeze([...candidate.headingPath]),
    blockTypes: Object.freeze([...candidate.blockTypes]),
    contentText: candidate.contentText,
    snippet: candidate.snippet,
    tokenCount: candidate.tokenCount,
    keywordRank: null,
    keywordScore: null,
    vectorRank: null,
    vectorScore: candidate.score,
    rrfScore: 0.05,
    rerankScore: null,
    finalScore: 0.05,
  });
}

function buildSyntheticEvidenceChunk(
  edge: GraphSubgraphEdge,
  ev: GraphEdgeEvidence,
  index: number,
): HybridSearchResult {
  return Object.freeze({
    id: `synthetic-${edge.id}-${index}`,
    documentId: ev.documentId,
    documentVersion: ev.documentVersion,
    site: inferSiteFromUrl(ev.sourceUrl),
    sourceUrl: ev.sourceUrl,
    title: `${edge.type} graph evidence`,
    chunkProfile: 'compact',
    chunkIndex: 0,
    headingPath: Object.freeze(['Knowledge Graph']),
    blockTypes: Object.freeze(['paragraph']),
    contentText: ev.span,
    snippet: ev.span,
    tokenCount: Math.ceil(ev.span.length / 4),
    keywordRank: null,
    keywordScore: null,
    vectorRank: null,
    vectorScore: 1,
    rrfScore: 0.05,
    rerankScore: null,
    finalScore: 0.05,
  });
}

function inferSiteFromUrl(sourceUrl: string): string {
  if (sourceUrl.includes('librivox.org')) {
    return 'librivox';
  }
  if (sourceUrl.includes('standardebooks.org')) {
    return 'standardebooks';
  }
  if (sourceUrl.includes('books.toscrape.com')) {
    return 'books-toscrape';
  }
  return 'external';
}

/**
 * Formats traversed graph triples paired with `[sourceIndex]` references into readable prompt lines.
 */
export function formatGraphFacts(
  subgraph: GraphSubgraph,
  chunkSourceIndexByChunkId: ReadonlyMap<string, number>,
  sourceIndexByUrl: ReadonlyMap<string, number>,
): string {
  if (subgraph.edges.length === 0) {
    return 'No matching knowledge graph edges were found.';
  }

  const nodeById = new Map(subgraph.nodes.map((n) => [n.id, n]));
  return subgraph.edges
    .map((edge) => {
      const src = nodeById.get(edge.srcId);
      const dst = nodeById.get(edge.dstId);
      const srcLabel = src ? `${src.type}(${src.name})` : edge.srcId;
      const dstLabel = dst ? `${dst.type}(${dst.name})` : edge.dstId;
      const propsEntries = Object.entries(edge.props).map(([k, v]) => `${k}=${String(v)}`);
      const propsLabel = propsEntries.length > 0 ? ` {${propsEntries.join(', ')}}` : '';

      const refs = new Set<number>();
      for (const ev of edge.evidence) {
        const byChunk = ev.chunkId ? chunkSourceIndexByChunkId.get(ev.chunkId) : undefined;
        const byUrl = sourceIndexByUrl.get(ev.sourceUrl);
        const idx = byChunk ?? byUrl;
        if (idx !== undefined) {
          refs.add(idx);
        }
      }
      const refStr =
        refs.size > 0
          ? ` ${Array.from(refs)
              .sort((a, b) => a - b)
              .map((i) => `[${i}]`)
              .join('')}`
          : '';

      return `- [hop ${edge.hop}] ${srcLabel} --${edge.type}${propsLabel}--> ${dstLabel}${refStr}`;
    })
    .join('\n');
}

/**
 * GraphRAG retrieval & grounded answer service:
 * 1) Matches seed entities by normalized alias + node embedding
 * 2) Traverses >= 2 hops in PostgreSQL via `WITH RECURSIVE`
 * 3) Hydrates supporting chunks + hybrid fallback chunks
 * 4) Synthesizes a cited answer and returns the traversed subgraph
 */
export function createGraphRagService(deps: GraphRagServiceDeps): GraphRagService {
  let cachedTemplate: PromptTemplate | undefined = deps.promptTemplate;

  return Object.freeze({
    async ask(rawInput: GraphAskInput): Promise<GraphRagAnswerResult> {
      const input = graphAskInputSchema.parse(rawInput);
      const normalizedQuestion = normalizeQuestionForEntityLookup(input.question);

      const queryEmbed = await deps.modelProvider.embed({
        text: input.question,
        jobType: 'graphrag-query-embed',
      });

      const seeds = await deps.findSeedNodes({
        normalizedQuestion,
        queryEmbedding: queryEmbed.vector,
        limit: 8,
      });

      const subgraph = await deps.traverseSubgraph({
        seedNodeIds: seeds.map((s) => s.id),
        maxDepth: input.depth,
        includeLinkEdges: input.includeLinkEdges,
        maxEdges: 60,
      });

      const evidenceChunkIds: string[] = [];
      for (const edge of subgraph.edges) {
        for (const ev of edge.evidence) {
          if (ev.chunkId) {
            evidenceChunkIds.push(ev.chunkId);
          }
        }
      }

      const [hydratedRaw, hybridRes] = await Promise.all([
        deps.getChunksByIds(evidenceChunkIds),
        deps.hybridRetriever.search({
          query: input.question,
          site: input.site,
          chunkProfile: input.chunkProfile,
          topK: input.topK,
          rerank: input.rerank,
        }),
      ]);

      const mergedById = new Map<string, HybridSearchResult>();
      for (const c of hydratedRaw) {
        if (input.site && c.site !== input.site) {
          continue;
        }
        mergedById.set(c.id, candidateToHybridResult(c));
      }

      // Add synthetic evidence passages when an edge has provenance without chunkId (e.g. LINKS_TO)
      let syntheticCounter = 0;
      for (const edge of subgraph.edges) {
        for (const ev of edge.evidence) {
          if (!ev.chunkId) {
            const syn = buildSyntheticEvidenceChunk(edge, ev, syntheticCounter++);
            if (!input.site || syn.site === input.site) {
              mergedById.set(syn.id, syn);
            }
          }
        }
      }

      for (const hr of hybridRes.results) {
        if (!mergedById.has(hr.id)) {
          mergedById.set(hr.id, hr);
        }
      }

      const contextChunks = selectDiverseContextChunks(
        Array.from(mergedById.values()),
        input.topK,
        { siteFilter: input.site },
      );

      if (subgraph.edges.length === 0 && contextChunks.length === 0) {
        return Object.freeze({
          mode: 'graph' as const,
          question: input.question,
          answer: INSUFFICIENT_EVIDENCE_MESSAGE,
          refused: true,
          citations: Object.freeze([]),
          citedSites: Object.freeze([]),
          subgraph,
          retrievedChunks: Object.freeze([]),
          removedInvalidCitations: 0,
          chunkProfile: input.chunkProfile,
        });
      }

      const chunkSourceIndexByChunkId = new Map<string, number>();
      const sourceIndexByUrl = new Map<string, number>();
      contextChunks.forEach((chunk, idx) => {
        const sourceNum = idx + 1;
        chunkSourceIndexByChunkId.set(chunk.id, sourceNum);
        if (!sourceIndexByUrl.has(chunk.sourceUrl)) {
          sourceIndexByUrl.set(chunk.sourceUrl, sourceNum);
        }
      });

      if (!cachedTemplate) {
        cachedTemplate = await loadPromptTemplate('graphrag-answer');
      }

      const prompt = renderPrompt(cachedTemplate, {
        question: input.question,
        graphFacts: formatGraphFacts(subgraph, chunkSourceIndexByChunkId, sourceIndexByUrl),
        context: formatContextPassages(contextChunks),
      });

      const llmRes = await deps.modelProvider.chatJson({
        messages: [{ role: 'user', content: prompt }],
        schema: rawRagLlmResponseSchema,
        temperature: 0,
        promptVersion: cachedTemplate.version,
        jobType: 'graphrag-answer',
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
        mode: 'graph' as const,
        question: input.question,
        answer: verified.answer,
        refused: verified.refused,
        citations: verified.citations,
        citedSites,
        subgraph,
        retrievedChunks: contextChunks,
        removedInvalidCitations: verified.removedInvalidCitations,
        chunkProfile: input.chunkProfile,
      });
    },
  });
}
