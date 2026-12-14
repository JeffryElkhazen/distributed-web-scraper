import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { hashPassword } from '../src/auth/password.js';
import { buildApiApp, type ApiDeps } from '../src/app.js';

describe('Phase 2 REST API Endpoints (Hybrid Search, Ask, Graph, Index Stats & Reindex)', () => {
  let app: FastifyInstance;
  let adminToken = '';
  let viewerToken = '';

  const hybridSearch = vi.fn(async (input) => ({
    query: input.query,
    site: input.site,
    chunkProfile: input.chunkProfile ?? ('compact' as const),
    reranked: Boolean(input.rerank),
    results: [
      {
        id: 'chunk-1',
        documentId: 'doc-1',
        documentVersion: 2,
        site: 'books-toscrape',
        sourceUrl: 'https://books.toscrape.com/catalogue/sense-and-sensibility/index.html',
        title: 'Sense and Sensibility',
        chunkProfile: input.chunkProfile ?? ('compact' as const),
        chunkIndex: 0,
        headingPath: ['Overview'],
        blockTypes: ['paragraph'],
        contentText: 'Sense and Sensibility is a novel by Jane Austen.',
        snippet: 'Sense and Sensibility is a novel by <mark>Jane Austen</mark>.',
        tokenCount: 12,
        keywordRank: 1,
        keywordScore: 0.9,
        vectorRank: 1,
        vectorScore: 0.91,
        rrfScore: 0.032,
        rerankScore: input.rerank ? 0.98 : null,
        finalScore: input.rerank ? 0.98 : 0.032,
      },
    ],
  }));

  const askRag = vi.fn(async (input) => ({
    mode: 'rag' as const,
    question: input.question,
    answer: 'Sense and Sensibility was written by Jane Austen [1].',
    refused: false,
    citations: [
      {
        sourceIndex: 1,
        chunkId: 'chunk-1',
        documentId: 'doc-1',
        documentVersion: 2,
        site: 'books-toscrape',
        sourceUrl: 'https://books.toscrape.com/catalogue/sense-and-sensibility/index.html',
        title: 'Sense and Sensibility',
        snippet: 'Sense and Sensibility is a novel by Jane Austen.',
      },
    ],
    citedSites: ['books-toscrape'],
    retrievedChunks: [],
    removedInvalidCitations: 0,
    chunkProfile: input.chunkProfile ?? ('compact' as const),
    reranked: Boolean(input.rerank),
  }));

  const askGraph = vi.fn(async (input) => ({
    mode: 'graph' as const,
    question: input.question,
    answer: 'Jane Austen wrote Pride and Prejudice, narrated on LibriVox [1].',
    refused: false,
    citations: [
      {
        sourceIndex: 1,
        chunkId: 'chunk-2',
        documentId: 'doc-2',
        documentVersion: 1,
        site: 'librivox',
        sourceUrl: 'https://librivox.org/pride-and-prejudice-by-jane-austen/',
        title: 'Pride and Prejudice',
        snippet: 'Read by Karen Savage.',
      },
    ],
    citedSites: ['librivox'],
    subgraph: {
      seedNodeIds: ['10'],
      depth: input.depth ?? 2,
      nodes: [
        { id: '10', type: 'Author' as const, key: 'jane austen', name: 'Jane Austen', props: {} },
        {
          id: '20',
          type: 'Book' as const,
          key: 'pride and prejudice',
          name: 'Pride and Prejudice',
          props: {},
        },
      ],
      edges: [
        {
          id: '100',
          type: 'WROTE' as const,
          srcId: '10',
          dstId: '20',
          props: {},
          hop: 1,
          evidence: [
            {
              documentId: 'doc-2',
              documentVersion: 1,
              chunkId: 'chunk-2',
              sourceUrl: 'https://librivox.org/pride-and-prejudice-by-jane-austen/',
              span: 'Author: Jane Austen',
            },
          ],
        },
      ],
    },
    retrievedChunks: [],
    removedInvalidCitations: 0,
    chunkProfile: input.chunkProfile ?? ('compact' as const),
  }));

  const searchGraphNodes = vi.fn(async () => [
    { id: '10', type: 'Author' as const, key: 'jane austen', name: 'Jane Austen', props: {} },
  ]);

  const getGraphNeighbors = vi.fn(async (input) => {
    const seedId = input.seedNodeIds[0];
    if (seedId === '999') {
      return {
        seedNodeIds: ['999'],
        depth: input.maxDepth ?? 2,
        nodes: [],
        edges: [],
      };
    }

    return {
      seedNodeIds: input.seedNodeIds,
      depth: input.maxDepth ?? 2,
      nodes: [
        { id: '10', type: 'Author' as const, key: 'jane austen', name: 'Jane Austen', props: {} },
        {
          id: '20',
          type: 'Book' as const,
          key: 'pride and prejudice',
          name: 'Pride and Prejudice',
          props: {},
        },
      ],
      edges: [
        {
          id: '100',
          type: 'WROTE' as const,
          srcId: '10',
          dstId: '20',
          props: {},
          hop: 1,
          evidence: [
            {
              documentId: 'doc-2',
              documentVersion: 1,
              chunkId: 'chunk-2',
              sourceUrl: 'https://librivox.org/pride-and-prejudice-by-jane-austen/',
              span: 'Author: Jane Austen',
            },
          ],
        },
      ],
    };
  });

  const enqueueRagIndexJob = vi.fn(async () => undefined);
  const importPageLinksAsKgEdges = vi.fn(async () => ({ linksImported: 12 }));

  const listDocuments = vi.fn(async (filters: { page?: number }) => {
    if ((filters.page ?? 1) === 1) {
      return {
        total: 2,
        page: 1,
        pageSize: 100,
        items: [
          {
            id: 'doc-1',
            site: 'books-toscrape',
            url: 'https://books.toscrape.com/catalogue/book-1/index.html',
            status: 'active' as const,
            current_version: 2,
            title: 'Book 1',
            content_blocks: [],
            site_fields: {},
            content_hash: 'a'.repeat(64),
            latest_raw_page_id: 'raw-1',
            first_crawled_at: '2026-12-01T00:00:00.000Z',
            last_crawled_at: '2026-12-01T00:00:00.000Z',
          },
          {
            id: 'doc-2',
            site: 'books-toscrape',
            url: 'https://books.toscrape.com/catalogue/book-2/index.html',
            status: 'active' as const,
            current_version: 1,
            title: 'Book 2',
            content_blocks: [],
            site_fields: {},
            content_hash: 'b'.repeat(64),
            latest_raw_page_id: 'raw-2',
            first_crawled_at: '2026-12-01T00:00:00.000Z',
            last_crawled_at: '2026-12-01T00:00:00.000Z',
          },
        ],
      };
    }
    return { total: 2, page: 2, pageSize: 100, items: [] };
  });

  const getDocumentById = vi.fn(async (id: string) => {
    if (id === 'doc-1') {
      return {
        id: 'doc-1',
        site: 'books-toscrape',
        url: 'https://books.toscrape.com/catalogue/book-1/index.html',
        status: 'active' as const,
        current_version: 2,
        title: 'Book 1',
        content_blocks: [],
        site_fields: {},
        content_hash: 'a'.repeat(64),
        latest_raw_page_id: 'raw-1',
        first_crawled_at: '2026-12-01T00:00:00.000Z',
        last_crawled_at: '2026-12-01T00:00:00.000Z',
        links: [],
      };
    }
    if (id === 'doc-removed') {
      return {
        id: 'doc-removed',
        site: 'books-toscrape',
        url: 'https://books.toscrape.com/catalogue/removed/index.html',
        status: 'removed' as const,
        current_version: 1,
        title: 'Removed',
        content_blocks: [],
        site_fields: {},
        content_hash: 'c'.repeat(64),
        latest_raw_page_id: 'raw-3',
        first_crawled_at: '2026-12-01T00:00:00.000Z',
        last_crawled_at: '2026-12-01T00:00:00.000Z',
        links: [],
      };
    }
    return null;
  });

  function createBaseDeps(): ApiDeps {
    return {
      jwtSecret: 'test_jwt_secret_key_that_is_at_least_32_chars',
      jobMaxAttempts: 4,
      users: {
        findByEmail: vi.fn(async () => null),
      },
      crawls: {
        createCrawl: vi.fn(),
        listCrawls: vi.fn(async () => []),
        getCrawlById: vi.fn(async () => null),
        updateCrawlStatus: vi.fn(async () => undefined),
      },
      documents: {
        listDocuments,
        getDocumentById,
        getDocumentVersions: vi.fn(async () => []),
        getRawPageById: vi.fn(async () => null),
        searchDocuments: vi.fn(async () => []),
      },
      dlq: {
        listDlqJobs: vi.fn(async () => []),
        getDlqJobById: vi.fn(async () => null),
        markDlqJobRetried: vi.fn(async () => null),
      },
      queue: {
        enqueueCrawlJob: vi.fn(async () => undefined),
        markUrlSeen: vi.fn(async () => true),
        reservePageBudget: vi.fn(async () => true),
        adjustInFlight: vi.fn(async () => 0),
        markCrawlCancelled: vi.fn(async () => undefined),
        purgeCrawlJobs: vi.fn(async () => 0),
        getQueueMetrics: vi.fn(async () => ({
          waiting: 0,
          active: 0,
          delayed: 0,
          failed: 0,
          completed: 0,
        })),
        countActiveWorkers: vi.fn(async () => 1),
        pingDb: vi.fn(async () => true),
        pingRedis: vi.fn(async () => true),
      },
    };
  }

  beforeAll(async () => {
    const adminHash = await hashPassword('admin-pass-123');
    const viewerHash = await hashPassword('viewer-pass-123');

    const baseDeps = createBaseDeps();
    app = await buildApiApp({
      ...baseDeps,
      users: {
        findByEmail: vi.fn(async (email: string) => {
          if (email === 'admin@example.com') {
            return {
              id: 'u-admin',
              email: 'admin@example.com',
              password_hash: adminHash,
              role: 'admin' as const,
              created_at: '2026-12-01T00:00:00.000Z',
            };
          }
          if (email === 'viewer@example.com') {
            return {
              id: 'u-viewer',
              email: 'viewer@example.com',
              password_hash: viewerHash,
              role: 'viewer' as const,
              created_at: '2026-12-01T00:00:00.000Z',
            };
          }
          return null;
        }),
      },
      phase2: {
        defaultChunkProfile: 'compact',
        jobMaxAttempts: 4,
        hybridSearch,
        askRag,
        askGraph,
        searchGraphNodes,
        getGraphNeighbors,
        getChunkStats: vi.fn(async () => [
          {
            chunkProfile: 'compact' as const,
            activeChunks: 120,
            inactiveChunks: 5,
            activeDocuments: 40,
          },
        ]),
        getKgStats: vi.fn(async () => ({
          totalNodes: 80,
          totalEdges: 95,
          totalAliases: 110,
          totalEvidence: 160,
          totalMergeAudits: 24,
          nodesByType: { Book: 40, Author: 20 },
          edgesByType: { WROTE: 40 },
        })),
        getModelUsageSummary: vi.fn(async () => ({
          totalCalls: 50,
          cacheHits: 12,
          cacheMisses: 38,
          totalPromptTokens: 15000,
          totalCompletionTokens: 2000,
          totalEstimatedCostUsd: 0,
          totalHostedEquivalentCostUsd: 0.0125,
          byOperation: [],
        })),
        getRagQueueMetrics: vi.fn(async () => ({
          waiting: 0,
          active: 0,
          delayed: 0,
          failed: 0,
          completed: 40,
        })),
        getKgQueueMetrics: vi.fn(async () => ({
          waiting: 0,
          active: 0,
          delayed: 0,
          failed: 0,
          completed: 40,
        })),
        listRecentMergeAudits: vi.fn(async () => [
          {
            id: '1',
            nodeId: '10',
            entityType: 'Author' as const,
            canonicalName: 'Jane Austen',
            mergedAlias: 'Austen, Jane',
            ruleName: 'surname_first_initial_or_exact',
            sourceUrl: 'https://librivox.org/pride-and-prejudice-by-jane-austen/',
            confidence: 0.95,
            handChecked: true,
            isCorrect: true,
            createdAt: '2026-12-01T00:00:00.000Z',
          },
        ]),
        enqueueRagIndexJob,
        importPageLinksAsKgEdges,
      },
    });

    const adminLogin = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { email: 'admin@example.com', password: 'admin-pass-123' },
    });
    adminToken = (adminLogin.json() as { token: string }).token;

    const viewerLogin = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { email: 'viewer@example.com', password: 'viewer-pass-123' },
    });
    viewerToken = (viewerLogin.json() as { token: string }).token;
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('documents Phase 2 endpoints in OpenAPI /docs/json with version 2.0.0', async () => {
    const res = await app.inject({ method: 'GET', url: '/docs/json' });
    expect(res.statusCode).toBe(200);
    const spec = res.json() as {
      info: { version: string };
      paths: Record<string, unknown>;
    };
    expect(spec.info.version).toBe('2.0.0');
    expect(spec.paths).toHaveProperty('/search/hybrid');
    expect(spec.paths).toHaveProperty('/ask');
    expect(spec.paths).toHaveProperty('/graph/nodes');
    expect(spec.paths).toHaveProperty('/graph/nodes/{id}/neighbors');
    expect(spec.paths).toHaveProperty('/index/stats');
    expect(spec.paths).toHaveProperty('/index/reindex');
  });

  it('enforces JWT authentication (401) and admin RBAC (403 on reindex)', async () => {
    expect((await app.inject({ method: 'GET', url: '/search/hybrid?q=austen' })).statusCode).toBe(
      401,
    );
    expect(
      (await app.inject({ method: 'POST', url: '/ask', payload: { question: 'test' } })).statusCode,
    ).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/graph/nodes?q=austen' })).statusCode).toBe(
      401,
    );
    expect((await app.inject({ method: 'GET', url: '/graph/nodes/10/neighbors' })).statusCode).toBe(
      401,
    );
    expect((await app.inject({ method: 'GET', url: '/index/stats' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/index/reindex' })).statusCode).toBe(401);

    const viewerHeader = { authorization: `Bearer ${viewerToken}` };
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/index/reindex',
          headers: viewerHeader,
          payload: {},
        })
      ).statusCode,
    ).toBe(403);
  });

  it('GET /search/hybrid parses params cleanly (including rerank=false) and validates inputs', async () => {
    const authHeader = { authorization: `Bearer ${viewerToken}` };

    const resTrue = await app.inject({
      method: 'GET',
      url: '/search/hybrid?q=Jane%20Austen&site=books-toscrape&chunkProfile=broad&topK=8&rerank=true',
      headers: authHeader,
    });
    expect(resTrue.statusCode).toBe(200);
    expect(hybridSearch).toHaveBeenCalledWith({
      query: 'Jane Austen',
      site: 'books-toscrape',
      chunkProfile: 'broad',
      topK: 8,
      rerank: true,
    });
    expect((resTrue.json() as { reranked: boolean }).reranked).toBe(true);

    const resFalse = await app.inject({
      method: 'GET',
      url: '/search/hybrid?q=Jane%20Austen&rerank=false',
      headers: authHeader,
    });
    expect(resFalse.statusCode).toBe(200);
    expect(hybridSearch).toHaveBeenLastCalledWith({
      query: 'Jane Austen',
      site: undefined,
      chunkProfile: 'compact',
      topK: 5,
      rerank: false,
    });

    // Validation failures -> 400
    expect(
      (await app.inject({ method: 'GET', url: '/search/hybrid?q=', headers: authHeader }))
        .statusCode,
    ).toBe(400);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/search/hybrid?q=ok&site=invalid-site',
          headers: authHeader,
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/search/hybrid?q=ok&rerank=maybe',
          headers: authHeader,
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/search/hybrid?q=ok&topK=0',
          headers: authHeader,
        })
      ).statusCode,
    ).toBe(400);

    // Upstream failure -> 502
    hybridSearch.mockRejectedValueOnce(new Error('Ollama connection refused'));
    const upstreamErr = await app.inject({
      method: 'GET',
      url: '/search/hybrid?q=austen',
      headers: authHeader,
    });
    expect(upstreamErr.statusCode).toBe(502);
    expect(upstreamErr.json()).toMatchObject({
      error: 'Upstream model or retrieval error',
    });
  });

  it('POST /ask dispatches rag vs graph mode, handles refusals, validates input, and returns 502 on model errors', async () => {
    const authHeader = { authorization: `Bearer ${viewerToken}` };

    const defaultRag = await app.inject({
      method: 'POST',
      url: '/ask',
      headers: authHeader,
      payload: { question: 'Who wrote Sense and Sensibility?' },
    });
    expect(defaultRag.statusCode).toBe(200);
    expect(askRag).toHaveBeenCalledWith({
      question: 'Who wrote Sense and Sensibility?',
      site: undefined,
      chunkProfile: 'compact',
      topK: 6,
      rerank: false,
    });
    expect(defaultRag.json()).toMatchObject({
      mode: 'rag',
      refused: false,
      citedSites: ['books-toscrape'],
    });

    // Refusal pass-through
    askRag.mockResolvedValueOnce({
      mode: 'rag',
      question: 'Who won the 2026 World Series?',
      answer:
        'I cannot answer this question because the retrieved sources do not contain enough evidence.',
      refused: true,
      citations: [],
      citedSites: [],
      retrievedChunks: [],
      removedInvalidCitations: 0,
      chunkProfile: 'compact',
      reranked: false,
    });
    const refusalRes = await app.inject({
      method: 'POST',
      url: '/ask',
      headers: authHeader,
      payload: { question: 'Who won the 2026 World Series?', mode: 'rag' },
    });
    expect(refusalRes.statusCode).toBe(200);
    expect(refusalRes.json()).toMatchObject({ refused: true, citations: [] });

    // Graph mode
    const graphRes = await app.inject({
      method: 'POST',
      url: '/ask',
      headers: authHeader,
      payload: {
        question: 'Which LibriVox books were written by Jane Austen?',
        mode: 'graph',
        depth: 3,
        topK: 10,
        rerank: true,
        includeLinkEdges: true,
      },
    });
    expect(graphRes.statusCode).toBe(200);
    expect(askGraph).toHaveBeenCalledWith({
      question: 'Which LibriVox books were written by Jane Austen?',
      site: undefined,
      chunkProfile: 'compact',
      depth: 3,
      topK: 10,
      rerank: true,
      includeLinkEdges: true,
    });
    expect(graphRes.json()).toMatchObject({
      mode: 'graph',
      subgraph: { seedNodeIds: ['10'], depth: 3 },
    });

    // Validation failures -> 400
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/ask',
          headers: authHeader,
          payload: { question: '   ' },
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/ask',
          headers: authHeader,
          payload: { question: 'test', mode: 'sql' },
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/ask',
          headers: authHeader,
          payload: { question: 'test', mode: 'graph', depth: 9 },
        })
      ).statusCode,
    ).toBe(400);

    // Upstream failure -> 502
    askGraph.mockRejectedValueOnce(new Error('Model timeout'));
    const upstreamErr = await app.inject({
      method: 'POST',
      url: '/ask',
      headers: authHeader,
      payload: { question: 'test', mode: 'graph' },
    });
    expect(upstreamErr.statusCode).toBe(502);
  });

  it('GET /graph/nodes and GET /graph/nodes/:id/neighbors validate params and return 404 for unknown node', async () => {
    const authHeader = { authorization: `Bearer ${viewerToken}` };

    const nodesRes = await app.inject({
      method: 'GET',
      url: '/graph/nodes?q=Austen&type=Author&limit=10',
      headers: authHeader,
    });
    expect(nodesRes.statusCode).toBe(200);
    expect(searchGraphNodes).toHaveBeenCalledWith({
      query: 'Austen',
      type: 'Author',
      limit: 10,
    });
    expect(nodesRes.json()).toMatchObject({
      query: 'Austen',
      type: 'Author',
      items: [{ id: '10', name: 'Jane Austen' }],
    });

    expect(
      (await app.inject({ method: 'GET', url: '/graph/nodes?q=', headers: authHeader })).statusCode,
    ).toBe(400);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/graph/nodes?q=Austen&type=Alien',
          headers: authHeader,
        })
      ).statusCode,
    ).toBe(400);

    const neighborsTrue = await app.inject({
      method: 'GET',
      url: '/graph/nodes/10/neighbors?depth=2&includeLinkEdges=true',
      headers: authHeader,
    });
    expect(neighborsTrue.statusCode).toBe(200);
    expect(getGraphNeighbors).toHaveBeenCalledWith({
      seedNodeIds: ['10'],
      maxDepth: 2,
      includeLinkEdges: true,
      maxEdges: 80,
    });

    const neighborsFalse = await app.inject({
      method: 'GET',
      url: '/graph/nodes/10/neighbors?includeLinkEdges=false',
      headers: authHeader,
    });
    expect(neighborsFalse.statusCode).toBe(200);
    expect(getGraphNeighbors).toHaveBeenLastCalledWith({
      seedNodeIds: ['10'],
      maxDepth: 2,
      includeLinkEdges: false,
      maxEdges: 80,
    });

    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/graph/nodes/abc/neighbors',
          headers: authHeader,
        })
      ).statusCode,
    ).toBe(400);

    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/graph/nodes/999/neighbors',
          headers: authHeader,
        })
      ).statusCode,
    ).toBe(404);
  });

  it('GET /index/stats returns chunks, kg, usage, queue metrics, and recent merge audits', async () => {
    const authHeader = { authorization: `Bearer ${viewerToken}` };
    const res = await app.inject({
      method: 'GET',
      url: '/index/stats',
      headers: authHeader,
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      chunks: [{ chunkProfile: 'compact', activeChunks: 120 }],
      kg: { totalNodes: 80, totalEdges: 95 },
      usage: { totalCalls: 50, cacheHits: 12 },
      queues: {
        ragIndex: { completed: 40 },
        kgExtract: { completed: 40 },
      },
      recentMergeAudits: [{ id: '1', canonicalName: 'Jane Austen' }],
    });
  });

  it('POST /index/reindex enqueues single or paginated bulk jobs onto BullMQ and optionally imports page links', async () => {
    const adminHeader = { authorization: `Bearer ${adminToken}` };

    // Single document reindex
    const single = await app.inject({
      method: 'POST',
      url: '/index/reindex',
      headers: adminHeader,
      payload: { documentId: 'doc-1' },
    });
    expect(single.statusCode).toBe(202);
    expect(single.json()).toEqual({
      ok: true,
      chunkProfile: 'compact',
      enqueuedDocuments: 1,
      linksImported: 0,
    });
    expect(enqueueRagIndexJob).toHaveBeenCalledWith(
      {
        documentId: 'doc-1',
        documentVersion: 2,
        site: 'books-toscrape',
        sourceUrl: 'https://books.toscrape.com/catalogue/book-1/index.html',
        chunkProfile: 'compact',
        reason: 'manual_reindex',
      },
      { attempts: 4, forceUniqueId: false },
    );

    // Missing or removed single doc
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/index/reindex',
          headers: adminHeader,
          payload: { documentId: 'missing-doc' },
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/index/reindex',
          headers: adminHeader,
          payload: { documentId: 'doc-removed' },
        })
      ).statusCode,
    ).toBe(400);

    // Bulk reindex + importPageLinks + force
    vi.clearAllMocks();
    const bulk = await app.inject({
      method: 'POST',
      url: '/index/reindex',
      headers: adminHeader,
      payload: {
        site: 'books-toscrape',
        chunkProfile: 'broad',
        force: true,
        importPageLinks: true,
      },
    });
    expect(bulk.statusCode).toBe(202);
    expect(bulk.json()).toEqual({
      ok: true,
      chunkProfile: 'broad',
      enqueuedDocuments: 2,
      linksImported: 12,
    });
    expect(listDocuments).toHaveBeenCalledWith({
      site: 'books-toscrape',
      status: 'active',
      page: 1,
      pageSize: 100,
    });
    expect(enqueueRagIndexJob).toHaveBeenCalledTimes(2);
    expect(enqueueRagIndexJob).toHaveBeenCalledWith(
      expect.objectContaining({ chunkProfile: 'broad', reason: 'manual_reindex' }),
      { attempts: 4, forceUniqueId: true },
    );
    expect(importPageLinksAsKgEdges).toHaveBeenCalledTimes(1);
  });

  it('returns 503 on Phase 2 endpoints when phase2 dependencies are not configured', async () => {
    const baseDeps = createBaseDeps();
    const unconfiguredApp = await buildApiApp({
      ...baseDeps,
      users: {
        findByEmail: vi.fn(async () => ({
          id: 'u-admin',
          email: 'admin@example.com',
          password_hash: await hashPassword('admin-pass-123'),
          role: 'admin' as const,
          created_at: '2026-12-01T00:00:00.000Z',
        })),
      },
    });

    try {
      const login = await unconfiguredApp.inject({
        method: 'POST',
        url: '/auth/login',
        payload: { email: 'admin@example.com', password: 'admin-pass-123' },
      });
      const token = (login.json() as { token: string }).token;
      const headers = { authorization: `Bearer ${token}` };

      expect(
        (await unconfiguredApp.inject({ method: 'GET', url: '/search/hybrid?q=test', headers }))
          .statusCode,
      ).toBe(503);
      expect(
        (
          await unconfiguredApp.inject({
            method: 'POST',
            url: '/ask',
            headers,
            payload: { question: 'test' },
          })
        ).statusCode,
      ).toBe(503);
      expect(
        (await unconfiguredApp.inject({ method: 'GET', url: '/graph/nodes?q=test', headers }))
          .statusCode,
      ).toBe(503);
      expect(
        (
          await unconfiguredApp.inject({
            method: 'GET',
            url: '/graph/nodes/1/neighbors',
            headers,
          })
        ).statusCode,
      ).toBe(503);
      expect(
        (await unconfiguredApp.inject({ method: 'GET', url: '/index/stats', headers })).statusCode,
      ).toBe(503);
      expect(
        (
          await unconfiguredApp.inject({
            method: 'POST',
            url: '/index/reindex',
            headers,
            payload: {},
          })
        ).statusCode,
      ).toBe(503);
    } finally {
      await unconfiguredApp.close();
    }
  });
});
