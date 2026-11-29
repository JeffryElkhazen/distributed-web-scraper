import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestServer } from '../src/server.js';

describe('Local Fault & Benchmark Test Server', () => {
  let baseUrl = '';
  let closeServer: () => Promise<void>;

  beforeAll(async () => {
    const server = createTestServer({ totalBooks: 550, defaultDelayMs: 0 });
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
    closeServer = () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
  });

  afterAll(async () => {
    await closeServer();
  });

  it('responds to /health and /robots.txt', async () => {
    const health = await fetch(`${baseUrl}/health`);
    expect(health.status).toBe(200);
    expect(await health.json()).toMatchObject({ status: 'ok', service: 'test-server' });

    const robots = await fetch(`${baseUrl}/robots.txt`);
    expect(robots.status).toBe(200);
    const robotsText = await robots.text();
    expect(robotsText).toContain('Disallow: /disallowed');
  });

  it('serves 550 paginated benchmark books with structured HTML tables and next-page links', async () => {
    const page1 = await fetch(`${baseUrl}/catalog?page=1`);
    expect(page1.status).toBe(200);
    const page1Html = await page1.text();
    expect(page1Html).toContain('/books/1');
    expect(page1Html).toContain('/catalog?page=2');

    const book550 = await fetch(`${baseUrl}/books/550`);
    expect(book550.status).toBe(200);
    const bookHtml = await book550.text();
    expect(bookHtml).toContain('<h1>');
    expect(bookHtml).toContain('<table>');
    expect(bookHtml).toContain('BOOK-0550');

    const missingBook = await fetch(`${baseUrl}/books/999`);
    expect(missingBook.status).toBe(404);
  });

  it('simulates 429 with Retry-After, 503, and always-500 DLQ routes', async () => {
    // Reset counters first
    const resetRes = await fetch(`${baseUrl}/admin/reset`, { method: 'POST' });
    expect(resetRes.status).toBe(200);

    // 429 fails twice with Retry-After, then succeeds on 3rd attempt
    const r1 = await fetch(`${baseUrl}/fail/429?failCount=2&retryAfter=3&key=t1`);
    expect(r1.status).toBe(429);
    expect(r1.headers.get('retry-after')).toBe('3');

    const r2 = await fetch(`${baseUrl}/fail/429?failCount=2&retryAfter=3&key=t1`);
    expect(r2.status).toBe(429);

    const r3 = await fetch(`${baseUrl}/fail/429?failCount=2&retryAfter=3&key=t1`);
    expect(r3.status).toBe(200);
    expect(await r3.text()).toContain('Recovered after 429');

    // 503 fails once then succeeds
    const s1 = await fetch(`${baseUrl}/fail/503?failCount=1&key=s1`);
    expect(s1.status).toBe(503);
    const s2 = await fetch(`${baseUrl}/fail/503?failCount=1&key=s1`);
    expect(s2.status).toBe(200);

    // always fails with 500
    const a1 = await fetch(`${baseUrl}/fail/always`);
    const a2 = await fetch(`${baseUrl}/fail/always`);
    expect(a1.status).toBe(500);
    expect(a2.status).toBe(500);
  });

  it('simulates timeout/slow endpoints and mutable versioned pages with ETag 304', async () => {
    // Slow endpoint responds after short delay
    const slow = await fetch(`${baseUrl}/fail/slow?delayMs=25`);
    expect(slow.status).toBe(200);

    // Timeout endpoint delays first hit then immediately succeeds on second hit
    const t1 = await fetch(`${baseUrl}/fail/timeout?hangMs=25&failCount=1&key=to1`);
    expect(t1.status).toBe(504);
    const t2 = await fetch(`${baseUrl}/fail/timeout?hangMs=25&failCount=1&key=to1`);
    expect(t2.status).toBe(200);

    // Mutable page supports ETag + 304 Not Modified + version bump + soft removal
    const m1 = await fetch(`${baseUrl}/mutable/book-1`);
    expect(m1.status).toBe(200);
    const etag1 = m1.headers.get('etag');
    expect(etag1).toBeTruthy();

    const mNotMod = await fetch(`${baseUrl}/mutable/book-1`, {
      headers: { 'If-None-Match': etag1 ?? '' },
    });
    expect(mNotMod.status).toBe(304);

    // Bump version -> new ETag and updated content
    const bump = await fetch(`${baseUrl}/admin/mutable/book-1/bump`, { method: 'POST' });
    expect(bump.status).toBe(200);
    const bumpedData = (await bump.json()) as { version: number; etag: string };
    expect(bumpedData.version).toBe(2);
    expect(bumpedData.etag).not.toBe(etag1);

    const m2 = await fetch(`${baseUrl}/mutable/book-1`, {
      headers: { 'If-None-Match': etag1 ?? '' },
    });
    expect(m2.status).toBe(200);
    expect(await m2.text()).toContain('Edition 2');

    // Remove and restore mutable page
    const removeRes = await fetch(`${baseUrl}/admin/mutable/book-1/remove`, { method: 'POST' });
    expect(removeRes.status).toBe(200);
    const mGone = await fetch(`${baseUrl}/mutable/book-1`);
    expect(mGone.status).toBe(404);

    const restoreRes = await fetch(`${baseUrl}/admin/mutable/book-1/restore`, { method: 'POST' });
    expect(restoreRes.status).toBe(200);
    const mRestored = await fetch(`${baseUrl}/mutable/book-1`);
    expect(mRestored.status).toBe(200);
  });

  it('serves /mutable index, handles delayMs query, and returns 404 for unknown routes/pages', async () => {
    const mutableIdx = await fetch(`${baseUrl}/mutable`);
    expect(mutableIdx.status).toBe(200);
    expect(await mutableIdx.text()).toContain('/mutable/book-1');

    const lastPage = await fetch(`${baseUrl}/catalog?page=28&delayMs=5`);
    expect(lastPage.status).toBe(200);
    expect(await lastPage.text()).not.toContain('Next Page');

    const delayedBook = await fetch(`${baseUrl}/books/1?delayMs=5`);
    expect(delayedBook.status).toBe(200);

    expect((await fetch(`${baseUrl}/catalog?page=999`)).status).toBe(404);
    expect(
      (await fetch(`${baseUrl}/admin/mutable/does-not-exist/bump`, { method: 'POST' })).status,
    ).toBe(404);
    expect(
      (await fetch(`${baseUrl}/admin/mutable/does-not-exist/remove`, { method: 'POST' })).status,
    ).toBe(404);
    expect((await fetch(`${baseUrl}/unknown-route`)).status).toBe(404);
  });
});
