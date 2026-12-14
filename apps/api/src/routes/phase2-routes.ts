import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type {
  ChunkProfile,
  ChunkProfileStats,
  DocumentSummaryRow,
  DocumentDetailRow,
  ImportPageLinksResult,
  KgMergeAuditRow,
  KgNodeType,
  KgStats,
  KgSubgraph,
  KgSubgraphNode,
  PaginatedResult,
  PersistedUsageSummary,
} from '@scraper/db';
import type { QueueMetrics, RagIndexJobPayload } from '@scraper/queue';
import {
  chunkProfileNameSchema,
  kgNodeTypeSchema,
  type GraphAskInput,
  type GraphRagAnswerResult,
  type HybridSearchInput,
  type HybridSearchResponse,
  type RagAnswerResult,
  type RagAskInput,
} from '@scraper/rag';
import { siteIdSchema, type SiteId, type UserRole } from '@scraper/shared';

export interface Phase2ApiDeps {
  readonly defaultChunkProfile: ChunkProfile;
  readonly jobMaxAttempts: number;
  readonly hybridSearch: (input: HybridSearchInput) => Promise<HybridSearchResponse>;
  readonly askRag: (input: RagAskInput) => Promise<RagAnswerResult>;
  readonly askGraph: (input: GraphAskInput) => Promise<GraphRagAnswerResult>;
  readonly searchGraphNodes: (input: {
    readonly query: string;
    readonly type?: KgNodeType | undefined;
    readonly limit?: number | undefined;
  }) => Promise<readonly KgSubgraphNode[]>;
  readonly getGraphNeighbors: (input: {
    readonly seedNodeIds: readonly string[];
    readonly maxDepth?: number | undefined;
    readonly includeLinkEdges?: boolean | undefined;
    readonly maxEdges?: number | undefined;
  }) => Promise<KgSubgraph>;
  readonly getChunkStats: () => Promise<readonly ChunkProfileStats[]>;
  readonly getKgStats: () => Promise<KgStats>;
  readonly getModelUsageSummary: () => Promise<PersistedUsageSummary>;
  readonly getRagQueueMetrics: () => Promise<QueueMetrics>;
  readonly getKgQueueMetrics: () => Promise<QueueMetrics>;
  readonly listRecentMergeAudits: (limit?: number) => Promise<readonly KgMergeAuditRow[]>;
  readonly enqueueRagIndexJob: (
    payload: RagIndexJobPayload,
    options?: { readonly attempts?: number; readonly forceUniqueId?: boolean },
  ) => Promise<void>;
  readonly importPageLinksAsKgEdges: (limit?: number) => Promise<ImportPageLinksResult>;
}

export interface Phase2RoutesContext {
  readonly phase2?: Phase2ApiDeps | undefined;
  readonly documents: {
    listDocuments(filters: {
      readonly site?: string | undefined;
      readonly status?: 'active' | 'removed' | undefined;
      readonly page?: number;
      readonly pageSize?: number;
    }): Promise<PaginatedResult<DocumentSummaryRow>>;
    getDocumentById(id: string): Promise<DocumentDetailRow | null>;
  };
}

// URL query strings evaluate Boolean("false") === true in JS, so parse explicit literals instead.
const booleanQueryParamSchema = z
  .union([z.boolean(), z.enum(['true', 'false', '1', '0'])])
  .transform((value) => value === true || value === 'true' || value === '1');

const hybridSearchQuerySchema = z.object({
  q: z.string().trim().min(1, 'Search query q must not be empty'),
  site: siteIdSchema.optional(),
  chunkProfile: chunkProfileNameSchema.optional(),
  topK: z.coerce.number().int().min(1).max(50).default(5),
  rerank: booleanQueryParamSchema.default(false),
});

const askBodySchema = z.object({
  question: z.string().trim().min(1, 'question must not be empty'),
  mode: z.enum(['rag', 'graph']).default('rag'),
  site: siteIdSchema.optional(),
  chunkProfile: chunkProfileNameSchema.optional(),
  topK: z.coerce.number().int().min(1).max(20).optional(),
  depth: z.coerce.number().int().min(1).max(4).default(2),
  rerank: z.boolean().default(false),
  includeLinkEdges: z.boolean().default(false),
});

const graphNodesQuerySchema = z.object({
  q: z.string().trim().min(1, 'Search query q must not be empty'),
  type: kgNodeTypeSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

const graphNodeIdParamSchema = z.object({
  id: z.string().regex(/^\d+$/, 'Node id must be a positive integer'),
});

const graphNeighborsQuerySchema = z.object({
  depth: z.coerce.number().int().min(1).max(4).default(2),
  includeLinkEdges: booleanQueryParamSchema.default(false),
  maxEdges: z.coerce.number().int().min(1).max(200).default(80),
});

const reindexBodySchema = z.object({
  documentId: z.string().trim().min(1).optional(),
  site: siteIdSchema.optional(),
  chunkProfile: chunkProfileNameSchema.optional(),
  force: z.boolean().default(false),
  importPageLinks: z.boolean().default(false),
});

function sendNotConfigured(reply: FastifyReply): FastifyReply {
  return reply.code(503).send({
    error: 'Phase 2 RAG/GraphRAG services are not configured on this API instance',
  });
}

function sendValidationError(
  reply: FastifyReply,
  error: string,
  issues: readonly z.ZodIssue[],
): FastifyReply {
  return reply.code(400).send({
    error,
    details: issues.map((issue) =>
      issue.path.length > 0 ? `${issue.path.join('.')}: ${issue.message}` : issue.message,
    ),
  });
}

function sendUpstreamError(reply: FastifyReply, err: unknown): FastifyReply {
  const message = err instanceof Error ? err.message : 'Unexpected retrieval or model error';
  return reply.code(502).send({
    error: 'Upstream model or retrieval error',
    message,
  });
}

async function enqueueSingleDocumentReindex(
  doc: DocumentDetailRow,
  chunkProfile: ChunkProfile,
  force: boolean,
  phase2: Phase2ApiDeps,
): Promise<void> {
  await phase2.enqueueRagIndexJob(
    {
      documentId: doc.id,
      documentVersion: doc.current_version,
      site: doc.site as SiteId,
      sourceUrl: doc.url,
      chunkProfile,
      reason: 'manual_reindex',
    },
    { attempts: phase2.jobMaxAttempts, forceUniqueId: force },
  );
}

async function enqueueBulkDocumentsReindex(
  documents: Phase2RoutesContext['documents'],
  phase2: Phase2ApiDeps,
  options: {
    readonly site?: SiteId | undefined;
    readonly chunkProfile: ChunkProfile;
    readonly force: boolean;
  },
): Promise<number> {
  const pageSize = 100;
  let enqueuedDocuments = 0;

  for (let page = 1; page <= 100; page += 1) {
    const res = await documents.listDocuments({
      site: options.site,
      status: 'active',
      page,
      pageSize,
    });

    for (const doc of res.items) {
      await phase2.enqueueRagIndexJob(
        {
          documentId: doc.id,
          documentVersion: doc.current_version,
          site: doc.site as SiteId,
          sourceUrl: doc.url,
          chunkProfile: options.chunkProfile,
          reason: 'manual_reindex',
        },
        { attempts: phase2.jobMaxAttempts, forceUniqueId: options.force },
      );
      enqueuedDocuments += 1;
    }

    if (res.items.length === 0 || page * pageSize >= res.total) {
      break;
    }
  }

  return enqueuedDocuments;
}

/**
 * Registers Phase 2 RAG, GraphRAG, and Indexing REST endpoints onto the Fastify instance.
 */
export function registerPhase2Routes(
  app: FastifyInstance,
  deps: Phase2RoutesContext,
  requireRole: (
    requiredRole: UserRole,
  ) => (request: FastifyRequest, reply: FastifyReply) => Promise<void>,
): void {
  const bearerSecurity = [{ bearerAuth: [] }] as const;

  app.get(
    '/search/hybrid',
    {
      preHandler: requireRole('viewer'),
      schema: {
        summary: 'Hybrid keyword + pgvector semantic search with optional LLM re-ranking',
        description:
          'Combines PostgreSQL FTS and pgvector cosine search via Reciprocal Rank Fusion (RRF), optionally re-ranking candidates with the configured LLM.',
        tags: ['RAG Search'],
        security: bearerSecurity,
      },
    },
    async (request, reply) => {
      const phase2 = deps.phase2;
      if (!phase2) {
        return sendNotConfigured(reply);
      }

      const parsed = hybridSearchQuerySchema.safeParse(request.query);
      if (!parsed.success) {
        return sendValidationError(reply, 'Invalid hybrid search parameters', parsed.error.issues);
      }

      try {
        return await phase2.hybridSearch({
          query: parsed.data.q,
          site: parsed.data.site,
          chunkProfile: parsed.data.chunkProfile ?? phase2.defaultChunkProfile,
          topK: parsed.data.topK,
          rerank: parsed.data.rerank,
        });
      } catch (err: unknown) {
        return sendUpstreamError(reply, err);
      }
    },
  );

  app.post(
    '/ask',
    {
      preHandler: requireRole('viewer'),
      schema: {
        summary: 'Answer a natural-language question using Hybrid RAG or GraphRAG',
        description:
          'Dispatches to cited Hybrid RAG (`mode="rag"`) or multi-hop Knowledge Graph traversal (`mode="graph"`) with programmatic citation verification and refusal on insufficient evidence.',
        tags: ['RAG QA'],
        security: bearerSecurity,
      },
    },
    async (request, reply) => {
      const phase2 = deps.phase2;
      if (!phase2) {
        return sendNotConfigured(reply);
      }

      const parsed = askBodySchema.safeParse(request.body);
      if (!parsed.success) {
        return sendValidationError(reply, 'Invalid ask payload', parsed.error.issues);
      }

      const chunkProfile = parsed.data.chunkProfile ?? phase2.defaultChunkProfile;
      try {
        if (parsed.data.mode === 'graph') {
          return await phase2.askGraph({
            question: parsed.data.question,
            site: parsed.data.site,
            chunkProfile,
            depth: parsed.data.depth,
            topK: parsed.data.topK ?? 8,
            rerank: parsed.data.rerank,
            includeLinkEdges: parsed.data.includeLinkEdges,
          });
        }

        return await phase2.askRag({
          question: parsed.data.question,
          site: parsed.data.site,
          chunkProfile,
          topK: parsed.data.topK ?? 6,
          rerank: parsed.data.rerank,
        });
      } catch (err: unknown) {
        return sendUpstreamError(reply, err);
      }
    },
  );

  app.get(
    '/graph/nodes',
    {
      preHandler: requireRole('viewer'),
      schema: {
        summary: 'Search Knowledge Graph nodes by canonical name or alias',
        description:
          'Searches kg_node and kg_alias for Graph Explorer autocomplete and inspection.',
        tags: ['Knowledge Graph'],
        security: bearerSecurity,
      },
    },
    async (request, reply) => {
      const phase2 = deps.phase2;
      if (!phase2) {
        return sendNotConfigured(reply);
      }

      const parsed = graphNodesQuerySchema.safeParse(request.query);
      if (!parsed.success) {
        return sendValidationError(reply, 'Invalid graph search parameters', parsed.error.issues);
      }

      const items = await phase2.searchGraphNodes({
        query: parsed.data.q,
        type: parsed.data.type,
        limit: parsed.data.limit,
      });

      return {
        query: parsed.data.q,
        type: parsed.data.type ?? null,
        items,
      };
    },
  );

  app.get<{ Params: { id: string } }>(
    '/graph/nodes/:id/neighbors',
    {
      preHandler: requireRole('viewer'),
      schema: {
        summary: 'Traverse N-hop Knowledge Graph neighborhood around a node',
        description:
          'Executes a cycle-safe PostgreSQL WITH RECURSIVE traversal and returns nodes, edges, and supporting provenance spans/URLs.',
        tags: ['Knowledge Graph'],
        security: bearerSecurity,
      },
    },
    async (request, reply) => {
      const phase2 = deps.phase2;
      if (!phase2) {
        return sendNotConfigured(reply);
      }

      const paramParsed = graphNodeIdParamSchema.safeParse(request.params);
      if (!paramParsed.success) {
        return sendValidationError(reply, 'Invalid node id', paramParsed.error.issues);
      }

      const queryParsed = graphNeighborsQuerySchema.safeParse(request.query);
      if (!queryParsed.success) {
        return sendValidationError(
          reply,
          'Invalid graph traversal parameters',
          queryParsed.error.issues,
        );
      }

      const subgraph = await phase2.getGraphNeighbors({
        seedNodeIds: [paramParsed.data.id],
        maxDepth: queryParsed.data.depth,
        includeLinkEdges: queryParsed.data.includeLinkEdges,
        maxEdges: queryParsed.data.maxEdges,
      });

      const seedExists = subgraph.nodes.some((node) => node.id === paramParsed.data.id);
      if (!seedExists) {
        return reply.code(404).send({ error: 'Knowledge graph node not found' });
      }

      return subgraph;
    },
  );

  app.get(
    '/index/stats',
    {
      preHandler: requireRole('viewer'),
      schema: {
        summary: 'Get RAG chunk counts, KG stats, token usage/cost ledger, and queue metrics',
        description:
          'Aggregates document_chunks stats, Knowledge Graph counts, persisted model_usage_logs totals, BullMQ metrics, and recent entity-resolution merge audits.',
        tags: ['Indexing'],
        security: bearerSecurity,
      },
    },
    async (_request, reply) => {
      const phase2 = deps.phase2;
      if (!phase2) {
        return sendNotConfigured(reply);
      }

      const [chunks, kg, usage, ragIndex, kgExtract, recentMergeAudits] = await Promise.all([
        phase2.getChunkStats(),
        phase2.getKgStats(),
        phase2.getModelUsageSummary(),
        phase2.getRagQueueMetrics(),
        phase2.getKgQueueMetrics(),
        phase2.listRecentMergeAudits(25),
      ]);

      return {
        chunks,
        kg,
        usage,
        queues: {
          ragIndex,
          kgExtract,
        },
        recentMergeAudits,
      };
    },
  );

  app.post(
    '/index/reindex',
    {
      preHandler: requireRole('admin'),
      schema: {
        summary: 'Enqueue asynchronous RAG embedding and KG extraction jobs (admin only)',
        description:
          'Enqueues rag-index-jobs onto BullMQ for one active document or paginated active documents without running synchronous embeddings in the HTTP request.',
        tags: ['Indexing'],
        security: bearerSecurity,
      },
    },
    async (request, reply) => {
      const phase2 = deps.phase2;
      if (!phase2) {
        return sendNotConfigured(reply);
      }

      const parsed = reindexBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return sendValidationError(reply, 'Invalid reindex payload', parsed.error.issues);
      }

      const chunkProfile = parsed.data.chunkProfile ?? phase2.defaultChunkProfile;
      let enqueuedDocuments = 0;

      if (parsed.data.documentId) {
        const doc = await deps.documents.getDocumentById(parsed.data.documentId);
        if (!doc) {
          return reply.code(404).send({ error: 'Document not found' });
        }
        if (doc.status !== 'active') {
          return reply.code(400).send({ error: 'Cannot reindex a removed document' });
        }

        await enqueueSingleDocumentReindex(doc, chunkProfile, parsed.data.force, phase2);
        enqueuedDocuments = 1;
      } else {
        enqueuedDocuments = await enqueueBulkDocumentsReindex(deps.documents, phase2, {
          site: parsed.data.site,
          chunkProfile,
          force: parsed.data.force,
        });
      }

      const linksImported = parsed.data.importPageLinks
        ? (await phase2.importPageLinksAsKgEdges()).linksImported
        : 0;

      return reply.code(202).send({
        ok: true,
        chunkProfile,
        enqueuedDocuments,
        linksImported,
      });
    },
  );
}
