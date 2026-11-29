import { describe, expect, it, vi } from 'vitest';
import { createInMemoryRobotsCache, RobotsService } from '../src/robots.js';

describe('RobotsService', () => {
  it('fetches, caches, and enforces Disallow rules and Crawl-delay from robots.txt', async () => {
    const robotsTxt = [
      'User-agent: *',
      'Disallow: /honeypot',
      'Disallow: /auth/',
      'Crawl-delay: 2',
    ].join('\n');

    const fetcher = vi.fn(async () => ({ status: 200, body: robotsTxt }));
    const service = new RobotsService({
      cache: createInMemoryRobotsCache(),
      fetchRobotsTxt: fetcher,
      userAgent: 'DistributedScraperBot/1.0 (+mailto:student@example.com)',
    });

    const allowed = await service.checkUrl('https://standardebooks.org/ebooks?page=1');
    const disallowed = await service.checkUrl('https://standardebooks.org/honeypot');
    const disallowedAuth = await service.checkUrl('https://standardebooks.org/auth/login');

    expect(allowed.allowed).toBe(true);
    expect(allowed.crawlDelaySeconds).toBe(2);
    expect(disallowed.allowed).toBe(false);
    expect(disallowedAuth.allowed).toBe(false);
    // Cached per origin — fetched only ONCE across 3 checks!
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('allows crawling when robots.txt returns 404 (e.g. books.toscrape.com)', async () => {
    const fetcher = vi.fn(async () => ({ status: 404, body: '' }));
    const service = new RobotsService({
      cache: createInMemoryRobotsCache(),
      fetchRobotsTxt: fetcher,
      userAgent: 'DistributedScraperBot/1.0',
    });

    const result = await service.checkUrl('https://books.toscrape.com/catalogue/page-1.html');
    expect(result.allowed).toBe(true);
    expect(result.crawlDelaySeconds).toBeUndefined();
  });

  it('disallows crawling when robots.txt returns 403 Forbidden', async () => {
    const fetcher = vi.fn(async () => ({ status: 403, body: 'Forbidden' }));
    const service = new RobotsService({
      cache: createInMemoryRobotsCache(),
      fetchRobotsTxt: fetcher,
      userAgent: 'DistributedScraperBot/1.0',
    });

    const result = await service.checkUrl('https://restricted.example.com/page');
    expect(result.allowed).toBe(false);
  });
});
