# Task 5 — Distributed Queue, Stateless Workers & Fault Tolerance

## Goal

Wire up **BullMQ + Redis** and stateless worker containers (`apps/worker`) so crawl jobs distribute cleanly across `N` independent containers (`docker compose up --scale worker=4`), share one deduplication set & page budget, recover cleanly when a worker is killed mid-task (`docker kill`), retry transient errors with `Retry-After` / exponential backoff, and route permanently failed URLs to the Dead-Letter Queue (`dlq_jobs`).

---

## Files Created

| Package              | File                               | Purpose                                                                                                                                                                            |
| :------------------- | :--------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`packages/queue`** | `src/redis-coordination.ts`        | `RedisTokenBucketRunner` (Lua rate limit), `RedisRobotsCache`, and `RedisCrawlCoordinator` (shared `seen` set, atomic Lua `maxPages` budget, in-flight tracker, worker heartbeats) |
| **`packages/queue`** | `src/crawl-queue.ts`               | BullMQ `crawl-jobs` queue, deterministic `buildCrawlJobId()`, custom `Retry-After` backoff strategy, and queue metrics                                                             |
| **`packages/queue`** | `tests/queue-coordination.test.ts` | Unit tests for Redis coordination, Lua scripts, and custom backoff                                                                                                                 |
| **`apps/worker`**    | `src/errors.ts`                    | `RetryableFetchError` (carries `Retry-After`) vs. `PermanentFetchError` (maps to BullMQ `UnrecoverableError`)                                                                      |
| **`apps/worker`**    | `src/job-processor.ts`             | Core stateless URL pipeline (`processCrawlJob`) and final DLQ handler (`handleExhaustedJob`)                                                                                       |
| **`apps/worker`**    | `src/index.ts`                     | Stateless worker entrypoint: runs migrations, emits Redis heartbeats, consumes BullMQ jobs, shuts down gracefully on `SIGTERM`                                                     |
| **`apps/worker`**    | `Dockerfile`                       | Multi-stage build using `mcr.microsoft.com/playwright:v1.50.0-noble` runtime image (Chromium pre-installed)                                                                        |
| **`apps/worker`**    | `tests/job-processor.test.ts`      | Full unit tests covering happy path, Playwright routing, `robots.txt` skip, `304`, `429 Retry-After`, timeouts, `404`, schema rejection, soft-removal, and DLQ                     |

---

## URL Lifecycle Flowchart _(Reusable for Report Section 2)_

```mermaid
flowchart TD
    Q["BullMQ Queue (crawl-jobs)"] --> W["Stateless Worker Pops Job"]
    W --> R{"robots.txt allowed?"}
    R -- No --> Skip["Skip URL & Decrement In-Flight"]
    R -- Yes --> RL["Acquire Redis Lua Token Bucket (per domain)"]
    RL --> Fetch["Fetch Page (HTTP or Playwright)"]
    Fetch --> Err{"Transient Error (429 / 503 / Timeout)?"}
    Err -- Yes --> Retry{"Attempts < Max?"}
    Retry -- Yes --> Backoff["BullMQ Delayed Retry (Retry-After or Backoff + Jitter)"]
    Backoff --> Q
    Retry -- No --> DLQ["Persist to PostgreSQL dlq_jobs"]
    Err -- No --> Perm{"Permanent 4xx?"}
    Perm -- Yes --> DLQ
    Perm -- No --> NotMod{"304 Not Modified?"}
    NotMod -- Yes --> Touch["Touch Document Unchanged"]
    NotMod -- No --> Clean["Cheerio Clean + Zod Validate"]
    Clean --> Valid{"Schema Valid?"}
    Valid -- No --> Reject["Log Reasons & Reject"]
    Valid -- Yes --> DB["Idempotent Save: raw_pages, documents + versions, page_links"]
    DB --> FanOut["Discover In-Domain Links -> Redis SADD seen + Lua budget -> Enqueue Children"]
    FanOut --> Done{"In-Flight == 0?"}
    Done -- Yes --> Finish["Mark Vanished Pages 'removed' & Crawl 'completed'"]
```

---

## Sequence Diagram: Worker Killed Mid-Job (`docker kill`) _(Reusable for Report Section 3)_

```mermaid
sequenceDiagram
    participant Q as Redis / BullMQ
    participant W1 as Worker 1 Container
    participant W2 as Worker 2 Container
    participant PG as PostgreSQL

    W1->>Q: Pop Job (URL X) & acquire 30s Lock
    W1->>W1: Start fetching /fail/slow
    Note over W1: Admin runs `docker kill worker-1` (SIGKILL!)
    W1--xQ: Lock renewals stop & heartbeat expires (15s)
    Q->>Q: Stalled check detects expired lock (stalledInterval=5s)
    Q->>W2: Re-deliver Job (URL X) to Worker 2
    W2->>PG: Idempotent saveRawPage + upsertVersionedDocument (ON CONFLICT / FOR UPDATE)
    W2->>Q: Mark Job Completed
    Note over PG: Zero data lost, zero duplicate versions!
```

---

## How It Works & Why Each Decision Was Made

### 1. Why BullMQ Over RabbitMQ?

- **How:** BullMQ runs directly on Redis using sorted sets (delayed retries), lists/streams (queues), and lock keys (`lockDuration: 30_000`, `stalledInterval: 5_000`).
- **Why:** RabbitMQ requires a separate broker container and dead-letter exchange wiring for delayed retries and stalled-job detection. BullMQ gives us lock-based crash recovery, custom `Retry-After` delays, and live queue metrics on the **exact same Redis instance** we already run for distributed rate limiting and the shared `seen` set.

### 2. Why `PAGE_BUDGET_LUA` & `SADD` Live in Redis (Not Worker Memory)

- **How:** Before enqueuing a discovered link, a worker executes:
  1. `SADD crawl:<id>:seen <normalizedUrl>` — atomic across all containers; returns `1` only for the very first worker that sees the URL.
  2. `PAGE_BUDGET_LUA` — atomically checks `current < maxPages` and increments `crawl:<id>:budget` in one Redis operation.
- **Why:** Each worker is **100% stateless**. Keeping `seen` or `pageCount` in a JavaScript `Set` inside each container would fail completely when scaled to 4 containers (all 4 would crawl the same URLs and blow past `maxPages` by 4x).

### 3. Why We Increment `inFlight` BEFORE Decrementing the Parent Job

- **How:** In `apps/worker/src/job-processor.ts`, every discovered child link runs `adjustInFlight(crawlId, +1)` and `enqueueChildJob(...)` **before** the parent job calls `finalizeIfLastJob()` (`adjustInFlight(crawlId, -1)`).
- **Why:** If the parent decremented first on the seed page (`1 -> 0`), the crawl would prematurely mark itself `completed` and mark existing pages `removed` before any child jobs even started! Incrementing children first guarantees `inFlight` only hits `0` when the entire crawl graph is genuinely finished.

### 4. How `Retry-After` Reaches BullMQ Without Blocking the Worker

- **How:** When a site returns `429` with `Retry-After: 5`, `processCrawlJob` throws `RetryableFetchError` encoding `[retryAfter=5]`. BullMQ's `createCustomBackoffStrategy()` extracts `5`, computes `5000ms`, and moves the job to Redis's **delayed set** for 5 seconds.
- **Why:** Sleeping inside the worker process would freeze that worker slot for 5–60 seconds. Returning the job to BullMQ's delayed queue frees the worker immediately to crawl other domains while honoring `Retry-After` to the millisecond.

### 5. Why `apps/worker/Dockerfile` Uses `mcr.microsoft.com/playwright:v1.50.0-noble`

- **How:** Only the `worker` image uses Microsoft's official Playwright base image (which bundles Chromium and all Linux graphics libraries); `api`, `test-server`, and `web` stay on tiny `alpine` images.
- **Why:** Installing Chromium manually on `node:alpine` is fragile and slow, while keeping Playwright isolated to `worker` keeps the rest of the stack lightweight.

---

## Verification Results

- **72/72 tests passing** across 14 suites (`apps/worker/src`: **96.75% lines**, `redis-coordination.ts`: **100% lines**)
- **Global coverage:** 89.62% statements/lines, 82.67% branches, 84.40% functions
- **Quality gates:** `npm run build`, `npm run typecheck`, `npm run lint`, and `npm run format:check` all green

```powershell
npm run test:coverage
```
