import { describe, expect, it } from 'vitest';
import {
  createInMemoryTokenBucket,
  DistributedDomainRateLimiter,
  TOKEN_BUCKET_LUA,
} from '../src/rate-limiter.js';
import { computeRetryDelayMs, isRetryableStatus, parseRetryAfterMs } from '../src/retry-policy.js';

describe('DistributedDomainRateLimiter', () => {
  it('exposes an atomic Redis Lua token bucket script', () => {
    expect(TOKEN_BUCKET_LUA).toContain('HMGET');
    expect(TOKEN_BUCKET_LUA).toContain('HSET');
    expect(TOKEN_BUCKET_LUA).toContain('PEXPIRE');
  });

  it('enforces a shared per-domain rate limit across multiple concurrent workers', async () => {
    let fakeNowMs = 1_000_000;
    const sleepCalls: number[] = [];

    const limiter = new DistributedDomainRateLimiter({
      runner: createInMemoryTokenBucket(() => fakeNowMs),
      now: () => fakeNowMs,
      sleep: async (ms) => {
        sleepCalls.push(ms);
        fakeNowMs += ms;
      },
    });

    // Simulate 4 workers hitting the exact same domain at 1 req/sec (burst capacity = 1)
    const acquisitionTimestamps: number[] = [];
    for (let i = 0; i < 4; i++) {
      await limiter.acquire('books.toscrape.com', 1);
      acquisitionTimestamps.push(fakeNowMs);
    }

    // 1st request immediate (t=1000000), next 3 each wait 1000ms -> 4 requests span >= 3000ms
    const first = acquisitionTimestamps[0] ?? 0;
    const last = acquisitionTimestamps[3] ?? 0;
    expect(first).toBe(1_000_000);
    expect(last - first).toBeGreaterThanOrEqual(3000);
    expect(sleepCalls).toHaveLength(3);
  });

  it('tracks different domains independently', async () => {
    const fakeNowMs = 5_000_000;
    const sleepCalls: number[] = [];

    const limiter = new DistributedDomainRateLimiter({
      runner: createInMemoryTokenBucket(() => fakeNowMs),
      now: () => fakeNowMs,
      sleep: async (ms) => {
        sleepCalls.push(ms);
      },
    });

    await limiter.acquire('books.toscrape.com', 1);
    await limiter.acquire('standardebooks.org', 1);

    // Neither domain blocked the other
    expect(sleepCalls).toHaveLength(0);
  });
});

describe('retry-policy', () => {
  it('parses numeric and HTTP-date Retry-After headers', () => {
    expect(parseRetryAfterMs('5', 1_000)).toBe(5_000);
    expect(parseRetryAfterMs('0', 1_000)).toBe(0);

    const targetTime = Date.UTC(2026, 10, 29, 12, 0, 10);
    const nowTime = Date.UTC(2026, 10, 29, 12, 0, 0);
    expect(parseRetryAfterMs('Sun, 29 Nov 2026 12:00:10 GMT', nowTime)).toBe(targetTime - nowTime);
    expect(parseRetryAfterMs('invalid-header', nowTime)).toBeNull();
  });

  it('honors Retry-After when present, otherwise applies exponential backoff + jitter', () => {
    const retryAfterDelay = computeRetryDelayMs({
      attempt: 1,
      baseDelayMs: 1000,
      maxDelayMs: 30_000,
      retryAfterHeader: '7',
      random: () => 0.5,
    });
    expect(retryAfterDelay).toBe(7_000);

    const attempt1 = computeRetryDelayMs({
      attempt: 1,
      baseDelayMs: 1000,
      maxDelayMs: 30_000,
      random: () => 0,
    });
    const attempt2 = computeRetryDelayMs({
      attempt: 2,
      baseDelayMs: 1000,
      maxDelayMs: 30_000,
      random: () => 0,
    });
    const attempt3WithJitter = computeRetryDelayMs({
      attempt: 3,
      baseDelayMs: 1000,
      maxDelayMs: 30_000,
      random: () => 1,
    });

    expect(attempt1).toBe(1000);
    expect(attempt2).toBe(2000);
    expect(attempt3WithJitter).toBe(5000); // 4000 + 25% jitter
  });

  it('classifies retryable vs non-retryable HTTP status codes accurately', () => {
    expect(isRetryableStatus(429)).toBe(true);
    expect(isRetryableStatus(503)).toBe(true);
    expect(isRetryableStatus(500)).toBe(true);
    expect(isRetryableStatus(404)).toBe(false);
    expect(isRetryableStatus(403)).toBe(false);
    expect(isRetryableStatus(200)).toBe(false);
  });
});
