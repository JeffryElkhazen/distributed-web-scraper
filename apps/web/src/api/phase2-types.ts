export type ChunkProfile = 'compact' | 'broad';

export type KgNodeType = 'Book' | 'Author' | 'Narrator' | 'Genre' | 'Series' | 'Site';

export type KgEdgeType =
  | 'WROTE'
  | 'NARRATED'
  | 'IN_GENRE'
  | 'IN_SERIES'
  | 'FOLLOWS'
  | 'MENTIONS'
  | 'PUBLISHED_ON'
  | 'LINKS_TO';

export interface HybridSearchResult {
  readonly id: string;
  readonly documentId: string;
  readonly documentVersion: number;
  readonly site: string;
  readonly sourceUrl: string;
  readonly title: string;
  readonly chunkProfile: ChunkProfile;
  readonly chunkIndex: number;
  readonly headingPath: readonly string[];
  readonly blockTypes: readonly string[];
  readonly contentText: string;
  readonly snippet: string;
  readonly tokenCount: number;
  readonly keywordRank: number | null;
  readonly keywordScore: number | null;
  readonly vectorRank: number | null;
  readonly vectorScore: number | null;
  readonly rrfScore: number;
  readonly rerankScore: number | null;
  readonly finalScore: number;
}

export interface HybridSearchResponse {
  readonly query: string;
  readonly site: string | undefined;
  readonly chunkProfile: ChunkProfile;
  readonly reranked: boolean;
  readonly results: readonly HybridSearchResult[];
}

export interface VerifiedCitation {
  readonly sourceIndex: number;
  readonly chunkId: string;
  readonly documentId: string;
  readonly documentVersion: number;
  readonly site: string;
  readonly sourceUrl: string;
  readonly title: string;
  readonly snippet: string;
}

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

export interface RagAnswerResult {
  readonly mode: 'rag';
  readonly question: string;
  readonly answer: string;
  readonly refused: boolean;
  readonly citations: readonly VerifiedCitation[];
  readonly citedSites: readonly string[];
  readonly retrievedChunks: readonly HybridSearchResult[];
  readonly removedInvalidCitations: number;
  readonly chunkProfile: ChunkProfile;
  readonly reranked: boolean;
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
  readonly chunkProfile: ChunkProfile;
}

export type AskResponse = RagAnswerResult | GraphRagAnswerResult;

export interface AskRequestPayload {
  readonly question: string;
  readonly mode: 'rag' | 'graph';
  readonly site?: string | undefined;
  readonly chunkProfile?: ChunkProfile | undefined;
  readonly topK?: number | undefined;
  readonly depth?: number | undefined;
  readonly rerank?: boolean | undefined;
  readonly includeLinkEdges?: boolean | undefined;
}

export interface GraphNodesSearchResponse {
  readonly query: string;
  readonly type: KgNodeType | null;
  readonly items: readonly GraphSubgraphNode[];
}

export interface ChunkProfileStats {
  readonly chunkProfile: ChunkProfile;
  readonly activeChunks: number;
  readonly inactiveChunks: number;
  readonly activeDocuments: number;
}

export interface KgStats {
  readonly totalNodes: number;
  readonly totalEdges: number;
  readonly totalAliases: number;
  readonly totalEvidence: number;
  readonly totalMergeAudits: number;
  readonly nodesByType: Readonly<Record<string, number>>;
  readonly edgesByType: Readonly<Record<string, number>>;
}

export interface PersistedUsageBucket {
  readonly operation: string;
  readonly model: string;
  readonly calls: number;
  readonly cacheHits: number;
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly estimatedCostUsd: number;
  readonly hostedEquivalentCostUsd: number;
}

export interface PersistedUsageSummary {
  readonly totalCalls: number;
  readonly cacheHits: number;
  readonly cacheMisses: number;
  readonly totalPromptTokens: number;
  readonly totalCompletionTokens: number;
  readonly totalEstimatedCostUsd: number;
  readonly totalHostedEquivalentCostUsd: number;
  readonly byOperation: readonly PersistedUsageBucket[];
}

export interface QueueMetrics {
  readonly waiting: number;
  readonly active: number;
  readonly delayed: number;
  readonly failed: number;
  readonly completed: number;
}

export interface KgMergeAuditItem {
  readonly id: string;
  readonly nodeId: string;
  readonly entityType: KgNodeType;
  readonly canonicalName: string;
  readonly mergedAlias: string;
  readonly ruleName: string;
  readonly sourceUrl: string;
  readonly confidence: number;
  readonly handChecked: boolean;
  readonly isCorrect: boolean | null;
  readonly createdAt: string;
}

export interface IndexStatsResponse {
  readonly chunks: readonly ChunkProfileStats[];
  readonly kg: KgStats;
  readonly usage: PersistedUsageSummary;
  readonly queues: {
    readonly ragIndex: QueueMetrics;
    readonly kgExtract: QueueMetrics;
  };
  readonly recentMergeAudits: readonly KgMergeAuditItem[];
}

export interface ReindexRequestPayload {
  readonly documentId?: string | undefined;
  readonly site?: string | undefined;
  readonly chunkProfile?: ChunkProfile | undefined;
  readonly force?: boolean | undefined;
  readonly importPageLinks?: boolean | undefined;
}

export interface ReindexResponse {
  readonly ok: boolean;
  readonly chunkProfile: ChunkProfile;
  readonly enqueuedDocuments: number;
  readonly linksImported: number;
}
