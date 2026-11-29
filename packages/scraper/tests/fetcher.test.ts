import { describe, expect, it, vi } from 'vitest';
import { HttpFetcher } from '../src/fetcher.js';

describe('HttpFetcher', () => {
  it('sends User-Agent and conditional headers and returns 200 HTML with ETag/Last-Modified', async () => {
    const mockFetch = vi.fn(async (_url: string | URL, _init?: RequestInit) => {
      return new Response('<html><body><h1>Hello</h1></body></html>', {
        status: 200,
        headers: {
          etag: '"v1"',
          'last-modified': 'Wed, 08 Feb 2023 21:02:32 GMT',
          'content-type': 'text/html; charset=utf-8',
        },
      });
    });

    const fetcher = new HttpFetcher({
      userAgent: 'DistributedScraperBot/1.0 (+mailto:test@example.com)',
      timeoutMs: 5000,
      fetchImpl: mockFetch as typeof fetch,
    });

    const result = await fetcher.fetchPage({
      url: 'https://books.toscrape.com/',
      etag: '"v0"',
    });

    expect(result.statusCode).toBe(200);
    expect(result.notModified).toBe(false);
    expect(result.etag).toBe('"v1"');
    expect(result.lastModified).toBe('Wed, 08 Feb 2023 21:02:32 GMT');
    expect(result.html).toContain('<h1>Hello</h1>');

    const [, init] = mockFetch.mock.calls[0] ?? [];
    const headers = init?.headers as Record<string, string>;
    expect(headers['User-Agent']).toContain('DistributedScraperBot/1.0');
    expect(headers['If-None-Match']).toBe('"v0"');
  });

  it('handles 304 Not Modified without reading an empty body as changed HTML', async () => {
    const mockFetch = vi.fn(async () => new Response(null, { status: 304 }));
    const fetcher = new HttpFetcher({
      userAgent: 'DistributedScraperBot/1.0',
      timeoutMs: 5000,
      fetchImpl: mockFetch as typeof fetch,
    });

    const result = await fetcher.fetchPage({
      url: 'https://books.toscrape.com/',
      etag: '"v1"',
    });

    expect(result.statusCode).toBe(304);
    expect(result.notModified).toBe(true);
    expect(result.html).toBe('');
  });

  it('captures Retry-After header on 429 responses', async () => {
    const mockFetch = vi.fn(
      async () =>
        new Response('Too Many Requests', {
          status: 429,
          headers: { 'retry-after': '12' },
        }),
    );
    const fetcher = new HttpFetcher({
      userAgent: 'DistributedScraperBot/1.0',
      timeoutMs: 5000,
      fetchImpl: mockFetch as typeof fetch,
    });

    const result = await fetcher.fetchPage({ url: 'http://test-server:4000/fail/429' });
    expect(result.statusCode).toBe(429);
    expect(result.retryAfter).toBe('12');
  });
});
