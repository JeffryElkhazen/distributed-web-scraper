# Task 4 — Local Fault & Benchmark Test Server

## Goal

Build a deterministic local HTTP server container (`apps/test-server`) so we can reliably reproduce every failure scenario (`docker kill`, network timeouts, `429 Retry-After`, permanent DLQ errors), demonstrate incremental re-crawl versioning (`ETag` / `304` / `v1 -> v2` / soft-removal), and run the **500+ page horizontal scaling benchmark (1, 2, 4 workers)** without hammering or getting banned by live external websites.

---

## Files Created

| File                                    | Purpose                                                                                                                       |
| :-------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------- |
| `apps/test-server/src/state.ts`         | Immutable state container for failure counters and mutable versioned book pages (`book-1`..`book-3`)                          |
| `apps/test-server/src/templates.ts`     | HTML5 page renderers with XSS-safe `escapeHtml` for `/catalog`, `/books/:id`, `/mutable`, `/mutable/:slug`, and `/robots.txt` |
| `apps/test-server/src/server.ts`        | `createTestServer()` HTTP router supporting benchmark, versioning, and fault-injection endpoints                              |
| `apps/test-server/src/index.ts`         | Container entrypoint listening on `TEST_SERVER_PORT` with graceful `SIGTERM`/`SIGINT` shutdown                                |
| `apps/test-server/tests/server.test.ts` | Real HTTP integration tests binding to ephemeral port `0`                                                                     |

---

## Endpoints Reference

| Endpoint                                        | Behavior                                                                   | Used For                                         |
| :---------------------------------------------- | :------------------------------------------------------------------------- | :----------------------------------------------- |
| `GET /health`                                   | Returns `{ status: 'ok', service: 'test-server', totalBooks }`             | Docker healthcheck                               |
| `GET /robots.txt`                               | Allows `/`, disallows `/disallowed`                                        | Local `robots.txt` compliance tests              |
| `GET /catalog?page=1&delayMs=0`                 | 28 paginated listing pages (20 books/page = **550 books**)                 | Task 3.3 scaling benchmark (1 vs 2 vs 4 workers) |
| `GET /books/:id`                                | Book detail HTML with `<h1>`, `<p>`, and metadata `<table>`                | Structured extraction + benchmark                |
| `GET /mutable` & `GET /mutable/:slug`           | Serves editable books with `ETag`, `Last-Modified`, and `304 Not Modified` | Incremental re-crawl versioning demo             |
| `POST /admin/mutable/:slug/bump`                | Increments book edition, price, description, and `ETag`                    | Proving `v1 -> v2` version creation on re-crawl  |
| `POST /admin/mutable/:slug/remove` & `/restore` | Hides (`404`) or restores a mutable page                                   | Proving `status = 'removed'` soft-deletion       |
| `GET /fail/429?failCount=2&retryAfter=2`        | Returns `429` + `Retry-After` for N hits, then `200 OK`                    | Task 3.2 throttling recovery drill               |
| `GET /fail/503?failCount=2`                     | Returns `503` + `Retry-After: 1` for N hits, then `200 OK`                 | Transient server error retry drill               |
| `GET /fail/timeout?hangMs=20000&failCount=1`    | Hangs past worker timeout for N hits, then `200 OK`                        | Task 3.2 network timeout drill                   |
| `GET /fail/slow?delayMs=4000`                   | Sleeps `delayMs` before returning `200 OK`                                 | Gives clean window to run `docker kill` mid-job  |
| `GET /fail/always`                              | Always returns `500`                                                       | Task 3.2 Dead-Letter Queue (DLQ) drill           |
| `POST /admin/reset`                             | Resets all failure counters and mutable pages                              | Clean repeatability between demo runs            |

---

## How It Works & Why Each Decision Was Made

### 1. Why Build a Dedicated Test Server Instead of Testing Failures on Real Sites?

- **How:** `apps/test-server` runs inside the same Docker Compose network as `worker` (`http://test-server:4000`), serving 550 deterministic HTML pages and controllable error routes.
- **Why:** Real sites rarely change content during a demo, almost never trigger predictable `429`/`timeout`/`500` errors on demand, and rate-limiting them at 1 req/s makes a 500-page scaling benchmark take 8+ minutes per run regardless of worker count! With `test-server`, we can reproduce every graded scenario cleanly in seconds.

### 2. Why `createTestServer()` Is Separate from `index.ts` (Port `0` Testing)

- **How:** `server.ts` exports a pure `createTestServer(options)` factory without calling `.listen()`. In `apps/test-server/tests/server.test.ts`, Vitest binds to `server.listen(0, '127.0.0.1')` so the OS assigns a free ephemeral port automatically.
- **Why:** Prevents port-already-in-use flakiness in CI or local dev while letting our tests make **real HTTP requests** via `fetch()`—verifying actual HTTP status codes, `Retry-After`, `ETag`, and `304 Not Modified` headers end to end.

### 3. Stateful Failure Counters Keyed by `?key=`

- **How:** Routes like `/fail/429?failCount=2&key=demo1` track attempts per key inside `TestServerState`. The first 2 calls return `429` with `Retry-After`, and the 3rd call succeeds with `200 OK`.
- **Why:** Allows running independent retry tests concurrently or repeatedly without cross-test pollution, and `POST /admin/reset` resets everything cleanly before recording the demo video.

---

## Verification Results

- **58/58 tests passing** across 12 suites (`apps/test-server/src`: **98.88% lines, 87.73% branches, 100% functions**)
- **Global coverage:** 92.53% statements/lines, 82.47% branches, 87.01% functions
- **Quality gates:** `npm run build`, `npm run typecheck`, `npm run lint`, and `npm run format:check` all green

```powershell
npm run test:coverage
```
