import { describe, expect, it, vi } from 'vitest';
import {
  createCrawl,
  incrementCrawlCounters,
  markDlqJobResolved,
  markDlqJobRetried,
  updateCrawlStatus,
  upsertDlqJob,
} from '../src/repositories/crawl-dlq-repository.js';
import { findUserByEmail, upsertUser } from '../src/repositories/user-repository.js';
import type { QueryExecutor, QueryResult } from '../src/client.js';

function createFakeExecutor(handler: (sql: string, params?: readonly unknown[]) => QueryResult): {
  db: QueryExecutor;
  calls: { sql: string; params?: readonly unknown[] }[];
} {
  const calls: { sql: string; params?: readonly unknown[] }[] = [];
  const db: QueryExecutor = {
    query: vi.fn(async <T>(sql: string, params?: readonly unknown[]) => {
      calls.push({ sql, params });
      return handler(sql, params) as QueryResult<T>;
    }),
  };
  return { db, calls };
}

describe('crawl and DLQ repositories', () => {
  it('creates a crawl record and returns a frozen object', async () => {
    const { db } = createFakeExecutor(() => ({
      rows: [
        {
          id: 'crawl-1',
          site: 'books-toscrape',
          mode: 'full',
          status: 'running',
          seed_url: 'https://books.toscrape.com/',
          max_depth: 3,
          max_pages: 200,
          pages_fetched: 0,
          pages_unchanged: 0,
          pages_updated: 0,
          pages_failed: 0,
          started_at: '2026-11-29T12:00:00.000Z',
          finished_at: null,
        },
      ],
      rowCount: 1,
    }));

    const crawl = await createCrawl(db, {
      site: 'books-toscrape',
      mode: 'full',
      seedUrl: 'https://books.toscrape.com/',
      maxDepth: 3,
      maxPages: 200,
    });

    expect(crawl.id).toBe('crawl-1');
    expect(Object.isFrozen(crawl)).toBe(true);
  });

  it('updates crawl status and increments counters safely', async () => {
    const { db, calls } = createFakeExecutor(() => ({ rows: [], rowCount: 1 }));

    await incrementCrawlCounters(db, 'crawl-1', {
      fetched: 1,
      unchanged: 2,
      updated: 1,
      failed: 3,
    });
    await incrementCrawlCounters(db, 'crawl-1', {});
    await updateCrawlStatus(db, 'crawl-1', 'completed');
    await updateCrawlStatus(db, 'crawl-1', 'running');
    await updateCrawlStatus(db, 'crawl-1', 'cancelled');

    expect(calls[0]?.params).toEqual(['crawl-1', 1, 2, 1, 3]);
    expect(calls[1]?.params).toEqual(['crawl-1', 0, 0, 0, 0]);
    expect(calls[2]?.params).toEqual(['crawl-1', 'completed', true]);
    expect(calls[3]?.params).toEqual(['crawl-1', 'running', false]);
    expect(calls[4]?.params).toEqual(['crawl-1', 'cancelled', true]);
  });

  it('throws when createCrawl or upsertDlqJob returns no row, and returns null on missing DLQ retry', async () => {
    const { db } = createFakeExecutor(() => ({ rows: [], rowCount: 0 }));

    await expect(
      createCrawl(db, {
        site: 'books-toscrape',
        mode: 'full',
        seedUrl: 'https://books.toscrape.com/',
        maxDepth: 2,
        maxPages: 100,
        createdBy: 'user-1',
      }),
    ).rejects.toThrow(/Failed to create crawl/);

    await expect(
      upsertDlqJob(db, {
        site: 'test-server',
        url: 'http://test-server:4000/fail/always',
        depth: 0,
        attempts: 4,
        lastError: 'HTTP 500',
      }),
    ).rejects.toThrow(/Failed to persist DLQ job/);

    expect(await markDlqJobRetried(db, 'missing-id')).toBeNull();
  });

  it('upserts and marks DLQ jobs as retried', async () => {
    const { db, calls } = createFakeExecutor((sql) => {
      if (sql.includes('INSERT INTO dlq_jobs')) {
        return {
          rows: [
            {
              id: 'dlq-1',
              crawl_id: 'crawl-1',
              site: 'test-server',
              url: 'http://test-server:4000/fail/always',
              depth: 1,
              attempts: 4,
              last_error: 'HTTP 500',
              status: 'failed',
              failed_at: '2026-11-29T12:00:00.000Z',
              retried_at: null,
            },
          ],
          rowCount: 1,
        };
      }
      return {
        rows: [
          {
            id: 'dlq-1',
            status: 'retried',
            retried_at: '2026-11-29T12:05:00.000Z',
          },
        ],
        rowCount: 1,
      };
    });

    const dlq = await upsertDlqJob(db, {
      crawlId: 'crawl-1',
      site: 'test-server',
      url: 'http://test-server:4000/fail/always',
      depth: 1,
      attempts: 4,
      lastError: 'HTTP 500',
    });
    expect(dlq.status).toBe('failed');
    expect(calls[0]?.sql).toContain('ON CONFLICT (crawl_id, url) DO UPDATE');

    const retried = await markDlqJobRetried(db, 'dlq-1');
    expect(retried?.status).toBe('retried');

    const { db: resolveDb, calls: resolveCalls } = createFakeExecutor(() => ({
      rows: [],
      rowCount: 1,
    }));
    const resolvedCount = await markDlqJobResolved(
      resolveDb,
      'crawl-1',
      'http://test-server:4000/fail/always',
    );
    expect(resolvedCount).toBe(1);
    expect(resolveCalls[0]?.sql).toContain("SET status = 'resolved'");
    expect(resolveCalls[0]?.params).toEqual(['crawl-1', 'http://test-server:4000/fail/always']);
  });
});

describe('user repository', () => {
  it('normalizes email to lowercase on upsert and lookup', async () => {
    const { db, calls } = createFakeExecutor(() => ({
      rows: [
        {
          id: 'user-1',
          email: 'admin@example.com',
          password_hash: 'hashed',
          role: 'admin',
          created_at: '2026-11-29T12:00:00.000Z',
        },
      ],
      rowCount: 1,
    }));

    const user = await upsertUser(db, {
      email: ' Admin@Example.COM ',
      passwordHash: 'hashed',
      role: 'admin',
    });
    expect(user.email).toBe('admin@example.com');
    expect(calls[0]?.params?.[0]).toBe('admin@example.com');

    const found = await findUserByEmail(db, 'ADMIN@EXAMPLE.COM');
    expect(found?.role).toBe('admin');
    expect(calls[1]?.params).toEqual(['admin@example.com']);

    const { db: emptyDb } = createFakeExecutor(() => ({ rows: [], rowCount: 0 }));
    expect(await findUserByEmail(emptyDb, 'nobody@example.com')).toBeNull();
    await expect(
      upsertUser(emptyDb, { email: 'x@example.com', passwordHash: 'h', role: 'viewer' }),
    ).rejects.toThrow(/Failed to upsert user/);
  });
});
