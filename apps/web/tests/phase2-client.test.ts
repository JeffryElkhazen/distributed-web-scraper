import { describe, expect, it, vi } from 'vitest';
import { ApiClient } from '../src/api/client.js';

describe('ApiClient Phase 2 endpoints', () => {
  it('calls GET /search/hybrid with explicit rerank=false/true and optional filters', async () => {
    const mockFetch = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          query: 'pride',
          site: 'librivox',
          chunkProfile: 'compact',
          reranked: false,
          results: [],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    const client = new ApiClient('/api', 'jwt-123', mockFetch as typeof fetch);

    await client.hybridSearch({
      query: 'pride',
      site: 'librivox',
      chunkProfile: 'compact',
      topK: 10,
      rerank: false,
    });

    expect(mockFetch.mock.calls[0]?.[0]).toBe(
      '/api/search/hybrid?q=pride&site=librivox&chunkProfile=compact&topK=10&rerank=false',
    );
    const headers = mockFetch.mock.calls[0]?.[1]?.headers as Record<string, string>;
    expect(headers['Authorization']).toBe('Bearer jwt-123');

    await client.hybridSearch({ query: 'austen', rerank: true });
    expect(mockFetch.mock.calls[1]?.[0]).toBe('/api/search/hybrid?q=austen&rerank=true');
  });

  it('calls POST /ask for both rag and graph modes and surfaces upstream errors', async () => {
    const mockFetch = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          mode: 'rag',
          question: 'Who wrote Emma?',
          answer: 'Jane Austen wrote Emma [1].',
          refused: false,
          citations: [],
          citedSites: ['standardebooks'],
          retrievedChunks: [],
          removedInvalidCitations: 0,
          chunkProfile: 'compact',
          reranked: false,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    const client = new ApiClient('/api', 'tok', mockFetch as typeof fetch);
    const ragRes = await client.ask({
      question: 'Who wrote Emma?',
      mode: 'rag',
      site: 'standardebooks',
      chunkProfile: 'compact',
      topK: 6,
      rerank: false,
    });

    expect(ragRes.mode).toBe('rag');
    expect(mockFetch.mock.calls[0]?.[0]).toBe('/api/ask');
    expect(mockFetch.mock.calls[0]?.[1]?.method).toBe('POST');
    expect(JSON.parse(String(mockFetch.mock.calls[0]?.[1]?.body))).toEqual({
      question: 'Who wrote Emma?',
      mode: 'rag',
      site: 'standardebooks',
      chunkProfile: 'compact',
      topK: 6,
      rerank: false,
    });

    await client.ask({
      question: 'Which narrators read Jane Austen?',
      mode: 'graph',
      depth: 3,
      includeLinkEdges: true,
      rerank: true,
    });
    expect(JSON.parse(String(mockFetch.mock.calls[1]?.[1]?.body))).toEqual({
      question: 'Which narrators read Jane Austen?',
      mode: 'graph',
      depth: 3,
      includeLinkEdges: true,
      rerank: true,
    });

    mockFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: 'Upstream model or retrieval error',
          message: 'Ollama connection refused',
        }),
        { status: 502, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    await expect(client.ask({ question: 'test', mode: 'rag' })).rejects.toThrow(
      'Upstream model or retrieval error: Ollama connection refused',
    );
  });

  it('calls GET /graph/nodes and GET /graph/nodes/:id/neighbors with proper encoding', async () => {
    const mockFetch = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          query: 'Austen',
          type: 'Author',
          items: [],
          seedNodeIds: ['42'],
          depth: 2,
          nodes: [],
          edges: [],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    const client = new ApiClient('/api', 'tok', mockFetch as typeof fetch);

    await client.searchGraphNodes('Jane Austen', 'Author', 15);
    expect(mockFetch.mock.calls[0]?.[0]).toBe(
      '/api/graph/nodes?q=Jane+Austen&type=Author&limit=15',
    );

    await client.searchGraphNodes('Pride');
    expect(mockFetch.mock.calls[1]?.[0]).toBe('/api/graph/nodes?q=Pride');

    await client.getGraphNeighbors('42', {
      depth: 3,
      includeLinkEdges: true,
      maxEdges: 100,
    });
    expect(mockFetch.mock.calls[2]?.[0]).toBe(
      '/api/graph/nodes/42/neighbors?depth=3&includeLinkEdges=true&maxEdges=100',
    );

    await client.getGraphNeighbors('node/with space');
    expect(mockFetch.mock.calls[3]?.[0]).toBe('/api/graph/nodes/node%2Fwith%20space/neighbors');
  });

  it('calls GET /index/stats and POST /index/reindex with validation details on 400', async () => {
    const mockFetch = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          ok: true,
          chunkProfile: 'broad',
          enqueuedDocuments: 12,
          linksImported: 4,
          chunks: [],
          kg: {
            totalNodes: 0,
            totalEdges: 0,
            totalAliases: 0,
            totalEvidence: 0,
            totalMergeAudits: 0,
            nodesByType: {},
            edgesByType: {},
          },
          usage: {
            totalCalls: 0,
            cacheHits: 0,
            cacheMisses: 0,
            totalPromptTokens: 0,
            totalCompletionTokens: 0,
            totalEstimatedCostUsd: 0,
            totalHostedEquivalentCostUsd: 0,
            byOperation: [],
          },
          queues: {
            ragIndex: { waiting: 0, active: 0, delayed: 0, failed: 0, completed: 0 },
            kgExtract: { waiting: 0, active: 0, delayed: 0, failed: 0, completed: 0 },
          },
          recentMergeAudits: [],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    const client = new ApiClient('/api', 'admin-tok', mockFetch as typeof fetch);

    await client.getIndexStats();
    expect(mockFetch.mock.calls[0]?.[0]).toBe('/api/index/stats');

    const reindex = await client.triggerReindex({
      site: 'librivox',
      chunkProfile: 'broad',
      force: true,
      importPageLinks: true,
    });
    expect(reindex.enqueuedDocuments).toBe(12);
    expect(mockFetch.mock.calls[1]?.[0]).toBe('/api/index/reindex');
    expect(mockFetch.mock.calls[1]?.[1]?.method).toBe('POST');

    mockFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: 'Invalid reindex payload',
          details: ['site: Invalid enum value'],
        }),
        { status: 400, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    await expect(client.triggerReindex({ site: 'bad' })).rejects.toThrow(
      'Invalid reindex payload (site: Invalid enum value)',
    );
  });
});
