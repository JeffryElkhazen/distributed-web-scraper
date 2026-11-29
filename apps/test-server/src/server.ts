import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import { TestServerState } from './state.js';
import {
  renderBenchmarkBookPage,
  renderCatalogPage,
  renderMutableBookPage,
  renderMutableIndexPage,
  renderRobotsTxt,
} from './templates.js';

export interface TestServerOptions {
  readonly totalBooks?: number;
  readonly pageSize?: number;
  readonly defaultDelayMs?: number;
}

const delay = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

function parseNonNegativeInt(raw: string | null, fallback: number): number {
  if (!raw) {
    return fallback;
  }
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : fallback;
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(payload));
}

function sendHtml(
  res: ServerResponse,
  status: number,
  html: string,
  extraHeaders: Record<string, string> = {},
): void {
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', ...extraHeaders });
  res.end(html);
}

export function createTestServer(options: TestServerOptions = {}): http.Server {
  const totalBooks = options.totalBooks ?? 550;
  const pageSize = options.pageSize ?? 20;
  const defaultDelayMs = options.defaultDelayMs ?? 0;
  const state = new TestServerState();

  const handler = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const method = req.method ?? 'GET';
    const url = new URL(req.url ?? '/', 'http://localhost');
    const pathname = url.pathname;

    if (method === 'GET' && pathname === '/health') {
      sendJson(res, 200, { status: 'ok', service: 'test-server', totalBooks });
      return;
    }

    if (method === 'GET' && pathname === '/robots.txt') {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(renderRobotsTxt());
      return;
    }

    if (method === 'POST' && pathname === '/admin/reset') {
      state.reset();
      sendJson(res, 200, { ok: true });
      return;
    }

    // Benchmark paginated catalog
    if (method === 'GET' && pathname === '/catalog') {
      const page = Math.max(1, parseNonNegativeInt(url.searchParams.get('page'), 1));
      const delayMs = parseNonNegativeInt(url.searchParams.get('delayMs'), defaultDelayMs);
      const totalPages = Math.ceil(totalBooks / pageSize);
      if (page > totalPages) {
        sendJson(res, 404, { error: 'Page out of range' });
        return;
      }
      if (delayMs > 0) {
        await delay(delayMs);
      }
      sendHtml(res, 200, renderCatalogPage({ page, pageSize, totalBooks, delayMs }));
      return;
    }

    // Individual benchmark book page (/books/1 .. /books/550)
    const bookMatch = /^\/books\/(\d+)$/.exec(pathname);
    if (method === 'GET' && bookMatch) {
      const id = Number(bookMatch[1]);
      if (id < 1 || id > totalBooks) {
        sendJson(res, 404, { error: 'Book not found' });
        return;
      }
      const delayMs = parseNonNegativeInt(url.searchParams.get('delayMs'), defaultDelayMs);
      if (delayMs > 0) {
        await delay(delayMs);
      }
      sendHtml(res, 200, renderBenchmarkBookPage(id));
      return;
    }

    // Mutable pages for incremental re-crawl versioning & soft-removal demos
    if (method === 'GET' && pathname === '/mutable') {
      sendHtml(res, 200, renderMutableIndexPage(state.listActiveMutableBooks()));
      return;
    }

    const mutableMatch = /^\/mutable\/([a-z0-9-]+)$/.exec(pathname);
    if (method === 'GET' && mutableMatch) {
      const slug = mutableMatch[1] ?? '';
      const book = state.getMutableBook(slug);
      if (!book || book.removed) {
        sendJson(res, 404, { error: 'Mutable book not found' });
        return;
      }
      if (req.headers['if-none-match'] === book.etag) {
        res.writeHead(304, { ETag: book.etag, 'Last-Modified': book.updatedAt });
        res.end();
        return;
      }
      sendHtml(res, 200, renderMutableBookPage(book), {
        ETag: book.etag,
        'Last-Modified': book.updatedAt,
      });
      return;
    }

    const mutableActionMatch = /^\/admin\/mutable\/([a-z0-9-]+)\/(bump|remove|restore)$/.exec(
      pathname,
    );
    if (method === 'POST' && mutableActionMatch) {
      const slug = mutableActionMatch[1] ?? '';
      const action = mutableActionMatch[2];
      const updated =
        action === 'bump'
          ? state.bumpMutableBook(slug)
          : state.setMutableBookRemoved(slug, action === 'remove');

      if (!updated) {
        sendJson(res, 404, { error: 'Mutable book not found' });
        return;
      }
      sendJson(res, 200, updated);
      return;
    }

    // Fault injection endpoints for Task 3.2 video & integration tests
    if (method === 'GET' && pathname === '/fail/429') {
      const failCount = parseNonNegativeInt(url.searchParams.get('failCount'), 2);
      const retryAfter = parseNonNegativeInt(url.searchParams.get('retryAfter'), 2);
      const key = `429:${url.searchParams.get('key') ?? 'default'}`;
      const hit = state.incrementFailureCount(key);

      if (hit <= failCount) {
        res.writeHead(429, {
          'Content-Type': 'text/plain',
          'Retry-After': String(retryAfter),
        });
        res.end(`Too Many Requests (attempt ${hit}/${failCount})`);
        return;
      }

      sendHtml(
        res,
        200,
        '<html><head><title>429 Recovery</title></head><body><main><h1>Recovered after 429</h1><p>Backoff and Retry-After succeeded.</p></main></body></html>',
      );
      return;
    }

    if (method === 'GET' && pathname === '/fail/503') {
      const failCount = parseNonNegativeInt(url.searchParams.get('failCount'), 2);
      const key = `503:${url.searchParams.get('key') ?? 'default'}`;
      const hit = state.incrementFailureCount(key);

      if (hit <= failCount) {
        res.writeHead(503, { 'Content-Type': 'text/plain', 'Retry-After': '1' });
        res.end(`Service Unavailable (attempt ${hit}/${failCount})`);
        return;
      }

      sendHtml(
        res,
        200,
        '<html><head><title>503 Recovery</title></head><body><main><h1>Recovered after 503</h1><p>Retry succeeded.</p></main></body></html>',
      );
      return;
    }

    if (method === 'GET' && pathname === '/fail/timeout') {
      const failCount = parseNonNegativeInt(url.searchParams.get('failCount'), 1);
      const hangMs = parseNonNegativeInt(url.searchParams.get('hangMs'), 20_000);
      const key = `timeout:${url.searchParams.get('key') ?? 'default'}`;
      const hit = state.incrementFailureCount(key);

      if (hit <= failCount) {
        await delay(hangMs);
        res.writeHead(504, { 'Content-Type': 'text/plain' });
        res.end('Simulated Gateway Timeout');
        return;
      }

      sendHtml(
        res,
        200,
        '<html><head><title>Timeout Recovery</title></head><body><main><h1>Recovered after Timeout</h1><p>Retry succeeded after transient network timeout.</p></main></body></html>',
      );
      return;
    }

    if (method === 'GET' && pathname === '/fail/slow') {
      const delayMs = parseNonNegativeInt(url.searchParams.get('delayMs'), 4000);
      await delay(delayMs);
      sendHtml(
        res,
        200,
        `<html><head><title>Slow Page</title></head><body><main><h1>Slow Page Completed</h1><p>Finished after ${delayMs}ms.</p></main></body></html>`,
      );
      return;
    }

    if (method === 'GET' && pathname === '/fail/always') {
      res.writeHead(500, { 'Content-Type': 'text/plain' });
      res.end('Permanent failure for Dead-Letter Queue verification');
      return;
    }

    sendJson(res, 404, { error: 'Not Found' });
  };

  return http.createServer((req, res) => {
    void handler(req, res).catch((err: unknown) => {
      const message = err instanceof Error ? err.message : 'Internal Server Error';
      if (!res.headersSent) {
        sendJson(res, 500, { error: message });
      }
    });
  });
}
