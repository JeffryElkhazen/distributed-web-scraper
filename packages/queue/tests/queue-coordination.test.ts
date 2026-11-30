import { describe, expect, it, vi } from 'vitest';
import {
  buildCrawlJobId,
  createCustomBackoffStrategy,
  crawlJobPayloadSchema,
  encodeRetryAfterError,
  extractRetryAfterFromError,
  purgeCrawlJobs,
} from '../src/crawl-queue.js';
import {
  PAGE_BUDGET_LUA,
  RedisCrawlCoordinator,
  RedisRobotsCache,
  RedisTokenBucketRunner,
  type RedisLike,
} from '../src/redis-coordination.js';

function createFakeRedis() {
  const kv = new Map<string, string>();
  const sets = new Map<string, Set<string>>();
  const counters = new Map<string, number>();

  const redis: RedisLike = {
    get: vi.fn(async (key: string) => kv.get(key) ?? null),
    setex: vi.fn(async (key: string, _ttl: number, value: string) => {
      kv.set(key, value);
      return 'OK';
    }),
    sadd: vi.fn(async (key: string, member: string) => {
      const set = sets.get(key) ?? new Set<string>();
      const existed = set.has(member);
      set.add(member);
      sets.set(key, set);
      return existed ? 0 : 1;
    }),
    incrby: vi.fn(async (key: string, delta: number) => {
      const next = (counters.get(key) ?? 0) + delta;
      counters.set(key, next);
      return next;
    }),
    expire: vi.fn(async () => 1),
    keys: vi.fn(async (pattern: string) => {
      const prefix = pattern.replace(/\*$/, '');
      return Array.from(kv.keys()).filter((k) => k.startsWith(prefix));
    }),
    eval: vi.fn(async (script: string, _numKeys: number, key: string, arg1: string) => {
      if (script === PAGE_BUDGET_LUA) {
        const max = Number(arg1);
        const current = counters.get(key) ?? 0;
        if (current >= max) {
          return 0;
        }
        counters.set(key, current + 1);
        return 1;
      }
      // Token bucket simulation: allow first, throttle second
      const calls = counters.get(`tb:${key}`) ?? 0;
      counters.set(`tb:${key}`, calls + 1);
      return calls === 0 ? [1, 0] : [0, 750];
    }),
  };

  return { redis, kv };
}

describe('crawl-queue helpers', () => {
  it('validates crawl job payloads and generates deterministic deduplicated job IDs', () => {
    const parsed = crawlJobPayloadSchema.parse({
      crawlId: 'crawl-1',
      site: 'books-toscrape',
      mode: 'full',
      url: 'https://books.toscrape.com/catalogue/page-1.html',
      depth: 0,
      maxDepth: 3,
      maxPages: 100,
      allowedDomain: 'books.toscrape.com',
      fetchMode: 'http',
      rateLimitRps: 2,
    });

    expect(parsed.fetchMode).toBe('http');

    const idA = buildCrawlJobId('crawl-1', parsed.url);
    const idB = buildCrawlJobId('crawl-1', parsed.url);
    const idC = buildCrawlJobId('crawl-2', parsed.url);
    expect(idA).toBe(idB);
    expect(idA).not.toBe(idC);
    expect(idA).not.toContain(':'); // BullMQ forbids colons in custom jobIds
  });

  it('encodes and honors Retry-After inside BullMQ custom backoff strategy', () => {
    const encoded = encodeRetryAfterError('HTTP 429 Too Many Requests', '6');
    expect(extractRetryAfterFromError(encoded)).toBe('6');
    expect(extractRetryAfterFromError('plain error')).toBeUndefined();

    const strategy = createCustomBackoffStrategy(() => 0);
    const retryAfterDelay = strategy(1, 'custom', new Error(encoded));
    expect(retryAfterDelay).toBe(6000);

    const normalBackoff = strategy(2, 'custom', new Error('Network timeout'));
    expect(normalBackoff).toBe(2000);
  });
});

describe('Redis coordination primitives', () => {
  it('deduplicates seen URLs, enforces atomic page budget, tracks in-flight jobs, and counts heartbeats', async () => {
    const { redis } = createFakeRedis();
    const coordinator = new RedisCrawlCoordinator(redis);

    expect(await coordinator.markUrlSeen('crawl-1', 'https://books.toscrape.com/a')).toBe(true);
    expect(await coordinator.markUrlSeen('crawl-1', 'https://books.toscrape.com/a')).toBe(false);

    expect(await coordinator.reservePageBudget('crawl-1', 2)).toBe(true);
    expect(await coordinator.reservePageBudget('crawl-1', 2)).toBe(true);
    expect(await coordinator.reservePageBudget('crawl-1', 2)).toBe(false);

    expect(await coordinator.adjustInFlight('crawl-1', 1)).toBe(1);
    expect(await coordinator.adjustInFlight('crawl-1', -1)).toBe(0);

    await coordinator.recordWorkerHeartbeat('worker-1', 15);
    await coordinator.recordWorkerHeartbeat('worker-2', 15);
    expect(await coordinator.countActiveWorkers()).toBe(2);

    expect(await coordinator.isCrawlCancelled('crawl-1')).toBe(false);
    await coordinator.markCrawlCancelled('crawl-1');
    expect(await coordinator.isCrawlCancelled('crawl-1')).toBe(true);
  });

  it('purges waiting/delayed jobs belonging to a cancelled crawl and ignores others or remove races', async () => {
    const removeC1A = vi.fn(async () => undefined);
    const removeC1B = vi.fn(async () => {
      throw new Error('Job locked by worker');
    });
    const removeC2 = vi.fn(async () => undefined);

    const fakeQueue = {
      getJobs: vi.fn(async () => [
        { data: { crawlId: 'crawl-1' }, remove: removeC1A },
        { data: { crawlId: 'crawl-1' }, remove: removeC1B },
        { data: { crawlId: 'crawl-2' }, remove: removeC2 },
      ]),
    };

    const removed = await purgeCrawlJobs(fakeQueue as never, 'crawl-1');
    expect(removed).toBe(1);
    expect(removeC1A).toHaveBeenCalledTimes(1);
    expect(removeC1B).toHaveBeenCalledTimes(1);
    expect(removeC2).not.toHaveBeenCalled();
  });

  it('caches robots.txt entries in Redis and runs the Lua token bucket', async () => {
    const { redis } = createFakeRedis();

    const robotsCache = new RedisRobotsCache(redis);
    expect(await robotsCache.get('https://books.toscrape.com')).toBeNull();
    await robotsCache.set('https://books.toscrape.com', { status: 200, body: 'User-agent: *' }, 60);
    expect(await robotsCache.get('https://books.toscrape.com')).toEqual({
      status: 200,
      body: 'User-agent: *',
    });

    const runner = new RedisTokenBucketRunner(redis);
    const first = await runner.tryConsume({
      key: 'ratelimit:books.toscrape.com',
      ratePerSecond: 1,
      capacity: 1,
      nowMs: 1000,
      ttlMs: 60_000,
    });
    const second = await runner.tryConsume({
      key: 'ratelimit:books.toscrape.com',
      ratePerSecond: 1,
      capacity: 1,
      nowMs: 1000,
      ttlMs: 60_000,
    });

    expect(first).toEqual({ allowed: true, waitMs: 0 });
    expect(second).toEqual({ allowed: false, waitMs: 750 });
  });
});
