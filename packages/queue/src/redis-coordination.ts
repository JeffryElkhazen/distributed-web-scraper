import {
  TOKEN_BUCKET_LUA,
  type RobotsCache,
  type RobotsCacheEntry,
  type TokenBucketOutcome,
  type TokenBucketRunner,
} from '@scraper/scraper';

/**
 * Atomic Lua script to enforce a strict crawl-wide page budget across N workers.
 * KEYS[1]: budget key (e.g. "crawl:<id>:budget")
 * ARGV[1]: maxPages integer
 * ARGV[2]: TTL in seconds
 * Returns 1 if budget reserved, 0 if maxPages already reached.
 */
export const PAGE_BUDGET_LUA = `
local key = KEYS[1]
local maxPages = tonumber(ARGV[1])
local ttlSeconds = tonumber(ARGV[2])
local current = tonumber(redis.call('GET', key) or '0')
if current >= maxPages then
  return 0
end
redis.call('INCR', key)
redis.call('EXPIRE', key, ttlSeconds)
return 1
`.trim();

export interface RedisLike {
  get(key: string): Promise<string | null>;
  setex(key: string, seconds: number, value: string): Promise<unknown>;
  sadd(key: string, member: string): Promise<number>;
  incrby(key: string, delta: number): Promise<number>;
  expire(key: string, seconds: number): Promise<number>;
  keys(pattern: string): Promise<string[]>;
  eval(script: string, numKeys: number, ...args: (string | number)[]): Promise<unknown>;
}

const CRAWL_KEY_TTL_SECONDS = 24 * 60 * 60;

export class RedisTokenBucketRunner implements TokenBucketRunner {
  constructor(private readonly redis: RedisLike) {}

  async tryConsume(input: {
    readonly key: string;
    readonly ratePerSecond: number;
    readonly capacity: number;
    readonly nowMs: number;
    readonly ttlMs: number;
  }): Promise<TokenBucketOutcome> {
    const raw = (await this.redis.eval(
      TOKEN_BUCKET_LUA,
      1,
      input.key,
      String(input.ratePerSecond),
      String(input.capacity),
      String(input.nowMs),
      String(input.ttlMs),
    )) as [number, number];

    return Object.freeze({
      allowed: Number(raw[0]) === 1,
      waitMs: Number(raw[1] ?? 0),
    });
  }
}

export class RedisRobotsCache implements RobotsCache {
  constructor(private readonly redis: RedisLike) {}

  async get(origin: string): Promise<RobotsCacheEntry | null> {
    const raw = await this.redis.get(`robots:${origin}`);
    if (!raw) {
      return null;
    }
    return JSON.parse(raw) as RobotsCacheEntry;
  }

  async set(origin: string, entry: RobotsCacheEntry, ttlSeconds: number): Promise<void> {
    await this.redis.setex(`robots:${origin}`, ttlSeconds, JSON.stringify(entry));
  }
}

export class RedisCrawlCoordinator {
  constructor(private readonly redis: RedisLike) {}

  async markUrlSeen(crawlId: string, normalizedUrl: string): Promise<boolean> {
    const key = `crawl:${crawlId}:seen`;
    const added = await this.redis.sadd(key, normalizedUrl);
    await this.redis.expire(key, CRAWL_KEY_TTL_SECONDS);
    return added === 1;
  }

  async reservePageBudget(crawlId: string, maxPages: number): Promise<boolean> {
    const key = `crawl:${crawlId}:budget`;
    const reserved = await this.redis.eval(
      PAGE_BUDGET_LUA,
      1,
      key,
      String(maxPages),
      String(CRAWL_KEY_TTL_SECONDS),
    );
    return Number(reserved) === 1;
  }

  async adjustInFlight(crawlId: string, delta: number): Promise<number> {
    const key = `crawl:${crawlId}:inflight`;
    const remaining = await this.redis.incrby(key, delta);
    await this.redis.expire(key, CRAWL_KEY_TTL_SECONDS);
    return remaining;
  }

  async markCrawlCancelled(crawlId: string): Promise<void> {
    await this.redis.setex(`crawl:${crawlId}:cancelled`, CRAWL_KEY_TTL_SECONDS, '1');
  }

  async isCrawlCancelled(crawlId: string): Promise<boolean> {
    return (await this.redis.get(`crawl:${crawlId}:cancelled`)) === '1';
  }

  async recordWorkerHeartbeat(workerId: string, ttlSeconds = 15): Promise<void> {
    await this.redis.setex(`worker:heartbeat:${workerId}`, ttlSeconds, String(Date.now()));
  }

  async countActiveWorkers(): Promise<number> {
    const keys = await this.redis.keys('worker:heartbeat:*');
    return keys.length;
  }
}
