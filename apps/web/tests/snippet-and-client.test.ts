import { describe, expect, it, vi } from 'vitest';
import { parseHighlightedSnippet } from '../src/utils/snippet.js';
import { ApiClient } from '../src/api/client.js';

describe('parseHighlightedSnippet (XSS-safe highlight parser)', () => {
  it('splits <mark>...</mark> segments cleanly without executing HTML tags', () => {
    const segments = parseHighlightedSnippet(
      'Follows <mark>Elizabeth</mark> Bennet and <mark>Darcy</mark> in England.',
    );

    expect(segments).toEqual([
      { text: 'Follows ', highlighted: false },
      { text: 'Elizabeth', highlighted: true },
      { text: ' Bennet and ', highlighted: false },
      { text: 'Darcy', highlighted: true },
      { text: ' in England.', highlighted: false },
    ]);
  });

  it('keeps arbitrary script tags as plain inert text segments', () => {
    const segments = parseHighlightedSnippet('<script>alert(1)</script> <mark>book</mark>');
    expect(segments[0]).toEqual({ text: '<script>alert(1)</script> ', highlighted: false });
    expect(segments[1]).toEqual({ text: 'book', highlighted: true });
  });
});

describe('ApiClient', () => {
  it('attaches Bearer token header on authenticated requests and surfaces API errors cleanly', async () => {
    const mockFetch = vi.fn(async (_url: string | URL, _init?: RequestInit) => {
      return new Response(
        JSON.stringify({
          status: 'ok',
          database: 'ok',
          redis: 'ok',
          queueLength: 3,
          activeWorkers: 2,
          queue: { waiting: 3, active: 1, delayed: 0, failed: 0, completed: 10 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    const client = new ApiClient('/api', 'jwt-token-123', mockFetch as typeof fetch);
    const health = await client.getHealth();
    expect(health.activeWorkers).toBe(2);

    const [calledUrl, init] = mockFetch.mock.calls[0] ?? [];
    expect(calledUrl).toBe('/api/health');
    expect((init?.headers as Record<string, string>)['Authorization']).toBe('Bearer jwt-token-123');

    mockFetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'Forbidden: admin role required' }), {
        status: 403,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    await expect(client.getDlq()).rejects.toThrow('Forbidden: admin role required');
  });

  it('invokes globalThis.fetch with globalThis as receiver to avoid browser Illegal invocation', async () => {
    const originalFetch = globalThis.fetch;
    const strictWindowFetch = vi.fn(function (
      this: unknown,
      _input: RequestInfo | URL,
      _init?: RequestInit,
    ) {
      if (this !== globalThis) {
        throw new TypeError("Failed to execute 'fetch' on 'Window': Illegal invocation");
      }
      return Promise.resolve(
        new Response(JSON.stringify({ items: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    });

    globalThis.fetch = strictWindowFetch as typeof fetch;
    try {
      const defaultClient = new ApiClient('/api', null);
      await expect(defaultClient.listCrawls()).resolves.toEqual({ items: [] });

      const explicitClient = new ApiClient('/api', null, globalThis.fetch);
      await expect(explicitClient.listCrawls()).resolves.toEqual({ items: [] });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('passes page, pageSize, and site query params for listDocuments and search', async () => {
    const mockFetch = vi.fn(async () => {
      return new Response(
        JSON.stringify({ total: 120, page: 2, pageSize: 50, items: [], results: [] }),
        {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        },
      );
    });

    const client = new ApiClient('/api', 'tok', mockFetch as typeof fetch);
    await client.listDocuments('standardebooks', 2, 50);
    await client.search('pride', 'librivox', 3, 25);
    await client.cancelCrawl('crawl-1');

    expect(mockFetch.mock.calls[0]?.[0]).toBe(
      '/api/documents?site=standardebooks&page=2&pageSize=50',
    );
    expect(mockFetch.mock.calls[1]?.[0]).toBe(
      '/api/search?q=pride&site=librivox&page=3&pageSize=25',
    );
    expect(mockFetch.mock.calls[2]?.[0]).toBe('/api/crawls/crawl-1/cancel');
  });
});
