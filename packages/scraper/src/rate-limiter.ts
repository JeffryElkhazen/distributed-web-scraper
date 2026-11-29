/**
 * Atomic Redis Lua token bucket script.
 * Executed atomically on Redis so N concurrent worker containers sharing
 * `ratelimit:<domain>` never exceed the configured requests-per-second limit.
 *
 * KEYS[1]: rate-limit hash key (e.g. "ratelimit:books.toscrape.com")
 * ARGV[1]: refill rate in tokens per second (float, e.g. "1")
 * ARGV[2]: bucket burst capacity (float, e.g. "1")
 * ARGV[3]: current timestamp in milliseconds
 * ARGV[4]: key TTL in milliseconds
 *
 * Returns: { allowed (1 or 0), waitMs (integer) }
 */
export const TOKEN_BUCKET_LUA = `
local key = KEYS[1]
local rate = tonumber(ARGV[1])
local capacity = tonumber(ARGV[2])
local now = tonumber(ARGV[3])
local ttlMs = tonumber(ARGV[4])

local data = redis.call('HMGET', key, 'tokens', 'last_refill')
local tokens = tonumber(data[1])
local last_refill = tonumber(data[2])

if tokens == nil or last_refill == nil then
  tokens = capacity
  last_refill = now
else
  local elapsed = math.max(0, now - last_refill)
  local refilled = (elapsed / 1000.0) * rate
  tokens = math.min(capacity, tokens + refilled)
  last_refill = now
end

if tokens >= 1.0 then
  tokens = tokens - 1.0
  redis.call('HSET', key, 'tokens', tostring(tokens), 'last_refill', tostring(last_refill))
  redis.call('PEXPIRE', key, ttlMs)
  return {1, 0}
else
  local needed = 1.0 - tokens
  local waitMs = math.ceil((needed / rate) * 1000.0)
  redis.call('HSET', key, 'tokens', tostring(tokens), 'last_refill', tostring(last_refill))
  redis.call('PEXPIRE', key, ttlMs)
  return {0, waitMs}
end
`.trim();

export interface TokenBucketOutcome {
  readonly allowed: boolean;
  readonly waitMs: number;
}

export interface TokenBucketRunner {
  tryConsume(input: {
    readonly key: string;
    readonly ratePerSecond: number;
    readonly capacity: number;
    readonly nowMs: number;
    readonly ttlMs: number;
  }): Promise<TokenBucketOutcome>;
}

export function createInMemoryTokenBucket(
  nowFn: () => number = () => Date.now(),
): TokenBucketRunner {
  const buckets = new Map<string, { tokens: number; lastRefillMs: number }>();

  return {
    async tryConsume({ key, ratePerSecond, capacity, nowMs }): Promise<TokenBucketOutcome> {
      const currentNow = nowMs ?? nowFn();
      const existing = buckets.get(key);

      let tokens: number;
      let lastRefillMs: number;

      if (!existing) {
        tokens = capacity;
        lastRefillMs = currentNow;
      } else {
        const elapsedMs = Math.max(0, currentNow - existing.lastRefillMs);
        tokens = Math.min(capacity, existing.tokens + (elapsedMs / 1000) * ratePerSecond);
        lastRefillMs = currentNow;
      }

      if (tokens >= 1) {
        buckets.set(key, { tokens: tokens - 1, lastRefillMs });
        return Object.freeze({ allowed: true, waitMs: 0 });
      }

      const waitMs = Math.ceil(((1 - tokens) / ratePerSecond) * 1000);
      buckets.set(key, { tokens, lastRefillMs });
      return Object.freeze({ allowed: false, waitMs });
    },
  };
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

export class DistributedDomainRateLimiter {
  private readonly runner: TokenBucketRunner;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(options: {
    readonly runner: TokenBucketRunner;
    readonly now?: () => number;
    readonly sleep?: (ms: number) => Promise<void>;
  }) {
    this.runner = options.runner;
    this.now = options.now ?? (() => Date.now());
    this.sleep = options.sleep ?? defaultSleep;
  }

  async acquire(domain: string, ratePerSecond: number, burstCapacity = 1): Promise<void> {
    if (ratePerSecond <= 0) {
      throw new Error(`ratePerSecond must be positive (received ${ratePerSecond})`);
    }

    const key = `ratelimit:${domain.toLowerCase()}`;
    const ttlMs = Math.max(60_000, Math.ceil((burstCapacity / ratePerSecond) * 1000 * 10));

    for (;;) {
      const outcome = await this.runner.tryConsume({
        key,
        ratePerSecond,
        capacity: burstCapacity,
        nowMs: this.now(),
        ttlMs,
      });

      if (outcome.allowed) {
        return;
      }

      await this.sleep(Math.max(10, outcome.waitMs));
    }
  }
}
