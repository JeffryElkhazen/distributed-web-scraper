# Task 7 — Authenticated REST API, RBAC & Full-Text Search

## Goal

Build the Fastify REST API (`apps/api`) documented with OpenAPI/Swagger (`/docs`), protected by stateless JWT authentication with two roles (`admin` and `viewer`), exposing crawl management, versioned structured documents, raw HTML inspection, DLQ retry, live health metrics, and real PostgreSQL Full-Text Search with highlighted snippets.

---

## Files Created

| Package           | File                                                                     | Purpose                                                                                                                                                                   |
| :---------------- | :----------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **`packages/db`** | `src/repositories/query-repository.ts`, `tests/query-repository.test.ts` | Parameterized SQL read & pagination queries + PostgreSQL Full-Text Search (`plainto_tsquery`, `ts_rank`, `ts_headline`)                                                   |
| **`apps/api`**    | `src/auth/password.ts`, `tests/password.test.ts`                         | Password hashing & verification via Node's native `crypto.scrypt` + per-user random salt + `timingSafeEqual`                                                              |
| **`apps/api`**    | `src/app.ts`, `tests/api.test.ts`                                        | Fastify app factory with `@fastify/cors`, `@fastify/jwt`, `@fastify/swagger`, `@fastify/swagger-ui`, `requireRole` RBAC guard, Zod validation, and all required endpoints |
| **`apps/api`**    | `src/index.ts`, `Dockerfile`                                             | Production entrypoint running migrations, seeding env-configured demo users, and wiring Postgres + Redis + BullMQ                                                         |

---

## API Endpoints & Access Matrix

| Endpoint                               | Role        | Purpose                                                                                       |
| :------------------------------------- | :---------- | :-------------------------------------------------------------------------------------------- |
| `GET /health`                          | **public**  | Database/Redis health, BullMQ `queueLength`, and live `activeWorkers`                         |
| `GET /docs`, `/docs/json`              | **public**  | Interactive Swagger UI and OpenAPI 3.0.3 JSON spec                                            |
| `POST /auth/login`                     | **public**  | Email/password login returning a signed 12h JWT                                               |
| `GET /sites`                           | **viewer+** | Lists configured target sites (`books-toscrape`, `librivox`, `standardebooks`, `test-server`) |
| `POST /crawls`                         | **admin**   | Starts a `full` or `incremental` crawl and enqueues its seed URL into BullMQ                  |
| `GET /crawls`, `GET /crawls/:id`       | **viewer+** | Lists recent crawls and shows crawl progress + associated DLQ errors                          |
| `GET /pages/:id/raw`                   | **viewer+** | Returns stored raw HTML, status code, `ETag`/`Last-Modified`, and fetch timestamp             |
| `GET /documents`, `GET /documents/:id` | **viewer+** | Paginated, filterable (`site`, `status`) cleaned documents + outgoing `links`                 |
| `GET /documents/:id/versions`          | **viewer+** | Ordered version history (`document_versions`) for a document                                  |
| `GET /search?q=`                       | **viewer+** | PostgreSQL Full-Text Search with optional `site` filter and `<mark>` highlighted snippets     |
| `GET /dlq`, `POST /dlq/:id/retry`      | **admin**   | Inspects failed DLQ jobs and re-enqueues a failed URL with a fresh retry job ID               |

---

## How It Works & Why Each Decision Was Made

### 1. Why Fastify Over Express?

- **How:** `apps/api/src/app.ts` registers `@fastify/swagger`, `@fastify/swagger-ui`, `@fastify/jwt`, and `@fastify/cors` as first-class plugins and exports a pure `buildApiApp(deps)` factory.
- **Why:** Fastify natively supports `app.inject()` (testing HTTP routes, headers, status codes, and JWT verification in memory without opening a TCP port), has modern async/await error handling out of the box, and generates OpenAPI 3.0 specs cleanly.

### 2. Why `crypto.scrypt` + `timingSafeEqual` Instead of `bcrypt`?

- **How:** `hashPassword()` generates a 16-byte random salt (`randomBytes(16)`) and derives a 64-byte key using `scrypt`, storing `salt:hash`. `verifyPassword()` compares keys with `crypto.timingSafeEqual`.
- **Why:** `scrypt` is memory-hard (resistant to GPU brute-forcing), ships inside Node.js with **zero native C++ compilation headaches** on Windows or Alpine Linux Docker images, and `timingSafeEqual` prevents timing side-channel attacks.

### 3. How Role-Based Access Control (`requireRole`) Works

- **How:** Every protected route attaches `preHandler: requireRole('viewer' | 'admin')`. First it calls `request.jwtVerify()` (returning `401 Unauthorized` if missing/invalid/expired). Then if `requiredRole === 'admin'` and `user.role !== 'admin'`, it returns `403 Forbidden`.
- **Why:** Clearly separates **authentication** (`401`: who are you?) from **authorization** (`403`: are you allowed to do this?), while automatically allowing `admin` to access every `viewer` endpoint too.

### 4. Real PostgreSQL Full-Text Search (Why Not `LIKE '%term%'`?)

- **How:** `packages/db/src/repositories/query-repository.ts` runs:
  - `search_vector @@ plainto_tsquery('english', $1)` — uses our `GIN` inverted index (sub-millisecond lookups + English stemming so _"books"_ matches _"book"_).
  - `ts_rank(...)` — scores title hits (`weight A`) above body hits (`weight B`).
  - `ts_headline(..., 'StartSel=<mark>, StopSel=</mark>, MaxWords=35, MinWords=15')` — extracts compact, highlighted excerpts automatically.
- **Why:** `LIKE '%term%'` forces a full-table sequential scan and cannot stem words or rank relevance. PostgreSQL's built-in FTS gives search-engine quality without operating a separate Elasticsearch cluster.

### 5. Why `forceUniqueId: true` on `POST /dlq/:id/retry`?

- **How:** Normal crawl jobs use a deterministic `jobId` (`crawlId__sha256(url)`) to prevent duplicate enqueues. When an admin manually retries a job from the DLQ, `enqueueCrawlJob(..., { forceUniqueId: true })` appends `__retry_<timestamp>`.
- **Why:** BullMQ silently ignores `.add()` if a failed job with the exact same `jobId` is still retained in Redis (`removeOnFail: { count: 1000 }`). Appending a retry suffix guarantees manual admin retries always run immediately.

---

## Verification Results

- **86/86 tests passing** across 19 suites (`apps/api/src/app.ts`: **98.10% lines**, `query-repository.ts`: **100% lines & branches**)
- **Global coverage:** 90.91% statements/lines, 82.94% branches, 85.92% functions
- **Quality gates:** `npm run build`, `npm run typecheck`, `npm run lint`, and `npm run format:check` all green

```powershell
npm run test:coverage
```
