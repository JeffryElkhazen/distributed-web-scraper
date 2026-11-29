import { describe, expect, it } from 'vitest';
import { isWithinCrawlScope, normalizeUrl } from '../src/url-normalizer.js';

describe('normalizeUrl', () => {
  it('resolves relative URLs, lowercases host, strips fragments and default ports', () => {
    const normalized = normalizeUrl(
      '../category/books/poetry_23/index.html#reviews',
      'HTTPS://Books.ToScrape.COM:443/catalogue/a-light-in-the-attic_1000/index.html',
    );

    expect(normalized).toBe(
      'https://books.toscrape.com/catalogue/category/books/poetry_23/index.html',
    );
  });

  it('removes tracking query parameters and sorts remaining query parameters', () => {
    const a = normalizeUrl(
      'https://standardebooks.org/ebooks?z=2&utm_source=twitter&page=3&fbclid=abc&a=1',
    );
    const b = normalizeUrl('https://standardebooks.org/ebooks?a=1&page=3&z=2&gclid=xyz');

    expect(a).toBe('https://standardebooks.org/ebooks?a=1&page=3&z=2');
    expect(a).toBe(b);
  });

  it('strips trailing slash on non-root paths while preserving root slash', () => {
    expect(normalizeUrl('https://books.toscrape.com/')).toBe('https://books.toscrape.com/');
    expect(normalizeUrl('https://books.toscrape.com/catalogue/')).toBe(
      'https://books.toscrape.com/catalogue',
    );
  });

  it('returns null for non-http(s) or malformed URLs', () => {
    expect(normalizeUrl('mailto:test@example.com', 'https://books.toscrape.com/')).toBeNull();
    expect(normalizeUrl('javascript:void(0)', 'https://books.toscrape.com/')).toBeNull();
    expect(normalizeUrl('tel:+1234567890', 'https://books.toscrape.com/')).toBeNull();
    expect(normalizeUrl('http://[::invalid')).toBeNull();
  });
});

describe('isWithinCrawlScope', () => {
  it('enforces allowed domain and maxDepth limits', () => {
    expect(
      isWithinCrawlScope({
        url: 'https://books.toscrape.com/catalogue/page-2.html',
        allowedDomain: 'books.toscrape.com',
        depth: 2,
        maxDepth: 3,
      }),
    ).toBe(true);

    expect(
      isWithinCrawlScope({
        url: 'https://evil.example.com/catalogue/page-2.html',
        allowedDomain: 'books.toscrape.com',
        depth: 1,
        maxDepth: 3,
      }),
    ).toBe(false);

    expect(
      isWithinCrawlScope({
        url: 'https://books.toscrape.com/catalogue/page-2.html',
        allowedDomain: 'books.toscrape.com',
        depth: 4,
        maxDepth: 3,
      }),
    ).toBe(false);
  });
});
