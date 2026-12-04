# Distributed Web Scraper — Phase 1 Technical Report

**Stack:** Node.js (v22 LTS) + TypeScript · BullMQ + Redis · PostgreSQL 16 (GIN Full-Text Search) · Playwright + Cheerio · Fastify + OpenAPI · React + Vite · Docker Compose

---

## 1. Theme and Selected Websites

**Common Theme:** **Books & Literature Catalogs**

All three websites cover books and literary metadata so that **Phase 2** can answer cross-site queries combining information across sources (for example, matching classic works like _Pride and Prejudice_ or _Frankenstein_ across audiobook runtime/readers on LibriVox, ebook word count/subjects on Standard Ebooks, and catalog pricing/ratings on Books to Scrape).

| Slot       | Site                                       | Requirement Met                                              | Fetcher               | Structured Fields Extracted                                                                  |
| :--------- | :----------------------------------------- | :----------------------------------------------------------- | :-------------------- | :------------------------------------------------------------------------------------------- |
| **Site A** | `https://books.toscrape.com/`              | Mostly static HTML (1 allowed sandbox)                       | Plain HTTP (`fetch`)  | `price`, `currency`, `rating`, `inStock`, `stockCount`, `upc`, `category`, product `<table>` |
| **Site B** | `https://librivox.org/search`              | Content rendered by JavaScript                               | Playwright (Chromium) | `author`, `runtime`, `language`, `genre`, `chapterCount`, chapter `<table>`                  |
| **Site C** | `https://standardebooks.org/ebooks?page=1` | Pagination with 500+ pages (129 listing pages, 1,500+ books) | Plain HTTP (`fetch`)  | `author`, `subjects`, `wordCount`, `readingTime`                                             |

---

## 2. System Architecture & URL Lifecycle

### 2.1 Container Architecture

Workers are separate, stateless Docker containers sharing only **Redis** (BullMQ queue, atomic Lua rate-limit buckets, shared `seen` set, `robots.txt` cache, worker heartbeats) and **PostgreSQL** (raw HTML, versioned structured documents, link graph, DLQ, users).

```mermaid
flowchart LR
    UI["Web UI Container (React + Vite + Nginx :8080)"] -->|HTTP / JWT via /api| API["API Container (Fastify + Swagger :3000)"]
    API -->|Enqueue & Inspect| Redis["Redis 7 (BullMQ, Lua Rate Limiter, Seen Set, Robots Cache)"]
    API -->|Query, FTS & Manage| PG["PostgreSQL 16 (Raw HTML, Versioned Docs, Links, DLQ, GIN FTS)"]
    Redis <-->|Pop Jobs, Acquire Tokens, Heartbeat| W1["Worker 1 Container (HTTP + Playwright)"]
    Redis <-->|Pop Jobs, Acquire Tokens, Heartbeat| W2["Worker 2..N Containers (--scale worker=4)"]
    W1 -->|Idempotent Transactions| PG
    W2 -->|Idempotent Transactions| PG
    W1 -->|Polite Fetch| Sites["Sites A, B, C & Local Test Server"]
    W2 -->|Polite Fetch| Sites
    AS["Autoscaler Container (Bonus, Optional)"] -.->|Poll Queue & Scale via Docker Socket| W2
```

### 2.2 URL Lifecycle Flowchart (Including Retries & DLQ)

```mermaid
flowchart TD
    Seed["Admin POST /crawls"] --> Enqueue["Redis SADD seen + Lua Budget + BullMQ Enqueue"]
    Enqueue --> Pop["Stateless Worker Pops Job (30s Lock)"]
    Pop --> Robots{"robots.txt allowed?"}
    Robots -- No --> Skip["Log & Skip (No Retry)"]
    Robots -- Yes --> Rate["Acquire Atomic Redis Lua Token Bucket"]
    Rate --> Fetch["Fetch Page (Plain HTTP or Playwright)"]
    Fetch --> Transient{"429 / 503 / 5xx / Timeout?"}
    Transient -- Yes --> Attempts{"Attempt < Max?"}
    Attempts -- Yes --> Delay["BullMQ Delayed Retry (Honors Retry-After or Backoff + Jitter)"]
    Delay --> Pop
    Attempts -- No --> DLQ["Persist URL, Attempts & Error in PostgreSQL dlq_jobs"]
    Transient -- No --> Perm{"4xx Permanent Error?"}
    Perm -- Yes --> DLQ
    Perm -- No --> NotMod{"HTTP 304 Not Modified?"}
    NotMod -- Yes --> Touch["Touch Document Unchanged"]
    NotMod -- No --> Clean["Cheerio Clean + Zod Validate"]
    Clean --> Valid{"Schema Valid?"}
    Valid -- No --> Reject["Log Zod Reasons & Reject"]
    Valid -- Yes --> Store["Idempotent Upsert: raw_pages, documents + versions, page_links"]
    Store --> FanOut["Normalize In-Domain Links -> SADD seen -> Lua Budget -> Enqueue Children"]
    FanOut --> Final{"In-Flight Counter == 0?"}
    Final -- Yes --> Done["Mark Unseen Active Pages 'removed' & Crawl 'completed'"]
```

---

## 3. Sequence Diagram: Worker Crash Mid-Job & Recovery

When a worker is killed abruptly with `docker kill`, BullMQ's lock renewal stops. After lock expiration (`lockDuration: 30_000`, `stalledInterval: 5_000`), Redis marks the job stalled and re-delivers it to another healthy worker container. Idempotent database writes (`ON CONFLICT` and `SELECT ... FOR UPDATE` with `content_hash` comparison) guarantee zero lost jobs and zero duplicate versions.

```mermaid
sequenceDiagram
    participant Q as Redis / BullMQ
    participant W1 as Worker 1 Container
    participant W2 as Worker 2 Container
    participant PG as PostgreSQL 16

    W1->>Q: Pop Job (URL X) & Acquire 30s Lock
    W1->>W1: Begin fetching /fail/slow
    Note over W1: Operator executes `docker kill worker-1` (SIGKILL)
    W1--x Q: Lock renewals stop, heartbeat key expires (15s TTL)
    Q->>Q: Stalled-job scanner detects expired lock
    Q->>W2: Re-deliver Job (URL X) to Worker 2
    W2->>PG: BEGIN -> saveRawPage (ON CONFLICT) -> upsertVersionedDocument (FOR UPDATE) -> COMMIT
    W2->>Q: Acknowledge Job Complete
    Note over PG: Zero data loss, zero duplicate rows or versions!
```

---

## 4. Data Model & Versioning Strategy

```mermaid
erDiagram
    users ||--o{ crawls : initiates
    crawls ||--o{ raw_pages : captures
    crawls ||--o{ dlq_jobs : logs_failures
    documents ||--o{ document_versions : retains_history
    documents ||--o{ page_links : contains_links
    raw_pages ||--o{ document_versions : backs_snapshot

    users {
        uuid id PK
        text email UK
        text password_hash
        text role
    }
    crawls {
        uuid id PK
        text site
        text mode
        text status
        text seed_url
        int pages_fetched
        int pages_updated
        int pages_failed
        timestamptz started_at
        timestamptz finished_at
    }
    raw_pages {
        uuid id PK
        uuid crawl_id FK
        text url
        int status_code
        text raw_html
        char content_hash
        text etag
        text last_modified
        timestamptz fetched_at
    }
    documents {
        uuid id PK
        text site
        text url UK
        text status
        int current_version
        text title
        jsonb content_blocks
        jsonb site_fields
        char content_hash
        tsvector search_vector
        uuid latest_raw_page_id FK
        uuid last_seen_crawl_id FK
    }
    document_versions {
        uuid id PK
        uuid document_id FK
        int version_number
        uuid crawl_id FK
        uuid raw_page_id FK
        text title
        jsonb content_blocks
        char content_hash
        timestamptz crawled_at
    }
    page_links {
        uuid id PK
        uuid source_document_id FK
        text source_url
        text target_url
        text link_text
    }
    dlq_jobs {
        uuid id PK
        uuid crawl_id FK
        text site
        text url
        int attempts
        text last_error
        text status
    }
```

### Key Design Properties

- **Structure Preserved for Phase 2:** Cleaned documents store `content_blocks JSONB` containing an ordered array of typed blocks (`heading`, `paragraph`, `list`, and **`table`** with `headers: string[]` and `rows: string[][]`) alongside `site_fields JSONB` and `page_links (source_document_id, source_url, target_url, link_text)`.
- **Append-Only Versioning:** `documents` stores one row per unique URL representing the current state, while `document_versions` retains every historical version (`UNIQUE (document_id, version_number)`). On re-crawl, a new version is created **only** when the canonical SHA-256 `content_hash` changes (or after conditional `ETag`/`Last-Modified` detects a change).
- **Soft Removal:** At the end of a crawl, active documents for that site not seen in `last_seen_crawl_id` are updated to `status = 'removed'` rather than deleted, preserving history.
- **Built-In Full-Text Search:** `documents.search_vector` is a `GENERATED ALWAYS AS (... tsvector ...) STORED` column weighting `title` (`A`) over `searchable_text` (`B`), indexed with `USING GIN (search_vector)` and queried via `plainto_tsquery`, `ts_rank`, and `ts_headline`.

---

## 5. Technology Choices & Rejected Alternatives

| Component                  | Chosen Technology                         | Rejected Alternative                     | Justification                                                                                                                                                                                                                              |
| :------------------------- | :---------------------------------------- | :--------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Language**               | **Node.js (v22) + TypeScript**            | Python (Scrapy/Celery)                   | Non-blocking event loop excels at concurrent I/O; unified typed codebase across workers, Playwright, Fastify API, and React UI; strict TypeScript + Zod prevents service contract drift.                                                   |
| **Job Queue**              | **BullMQ (Redis-backed)**                 | RabbitMQ                                 | Native lock renewal, stalled-job recovery (`docker kill`), custom `Retry-After` delayed scheduling, and reuses the same Redis instance required for rate limiting and deduplication.                                                       |
| **Rate Limiter & Cache**   | **Redis (Atomic Lua Script)**             | Per-worker `setTimeout` / Postgres locks | A single atomic Lua token bucket guarantees N containers never exceed 1 req/s per domain with zero check-then-act race conditions; `SADD` and `PAGE_BUDGET_LUA` enforce global deduplication and page caps.                                |
| **Database & Search**      | **PostgreSQL 16 (JSONB + GIN FTS)**       | MongoDB + Elasticsearch                  | ACID transactions + `ON CONFLICT` guarantee idempotent writes; relational tables cleanly model versions & links; `JSONB` holds structured blocks; built-in `tsvector`/`GIN`/`ts_headline` delivers real FTS without running Elasticsearch. |
| **DB Access & Validation** | **`pg` (parameterized SQL) + Zod**        | Prisma / Mongoose                        | Full control over `tsvector`, `GIN`, `FOR UPDATE`, and `unnest()` batched upserts; Zod validates every cleaned document and rejects malformed output with logged reasons.                                                                  |
| **Scraping & Parsing**     | **Native `fetch` + Playwright + Cheerio** | Puppeteer / Regex                        | Plain HTTP keeps static sites lightweight; Playwright runs strictly for JS-rendered sites (`librivox`); Cheerio parses HTML reliably via DOM selectors instead of fragile regex.                                                           |
| **API Framework**          | **Fastify + `@fastify/swagger`**          | Express                                  | First-class TypeScript support, automatic OpenAPI 3.0 spec generation (`/docs`), built-in `app.inject()` integration testing, and clean JWT RBAC `preHandler` hooks.                                                                       |
| **Web UI**                 | **React + Vite (TypeScript) + Nginx**     | Server-rendered HTML templates           | Clean SPA separation, typed API client, XSS-safe `<mark>` snippet rendering, live 2.5s dashboard polling, and same-origin `/api` reverse-proxying in Nginx.                                                                                |

---

## 6. Fault Tolerance & Scaling Benchmark

### 6.1 Fault Tolerance Verification Matrix

| Scenario                                   | Test Mechanism (`apps/test-server`)                          | Verified System Behavior                                                                                                                                  |
| :----------------------------------------- | :----------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Worker killed mid-task (`docker kill`)** | Crawl `/fail/slow?delayMs=4000`, `docker kill` active worker | BullMQ detects expired lock (`stalledInterval=5s`), re-delivers to healthy worker; idempotent DB writes ensure zero loss/duplicates.                      |
| **Network timeout**                        | Crawl `/fail/timeout?hangMs=20000&failCount=1`               | `AbortSignal.timeout` triggers `RetryableFetchError`; retries with exponential backoff + jitter and succeeds on attempt 2.                                |
| **HTTP 429 throttling**                    | Crawl `/fail/429?failCount=2&retryAfter=3`                   | Worker encodes `[retryAfter=3]`; BullMQ custom backoff delays retry by exact 3s without blocking worker slot; succeeds on attempt 3.                      |
| **Always-failing URL**                     | Crawl `/fail/always` (always HTTP `500`)                     | Retries `JOB_MAX_ATTEMPTS` (4) times, then persists URL, attempt count, and last error to PostgreSQL `dlq_jobs`; admin retries via `POST /dlq/:id/retry`. |

### 6.2 Horizontal Scaling Benchmark (550+ Pages: 1, 2, 4 Workers)

Measured with `npm run benchmark:scaling` against `http://test-server:4000/catalog?page=1&delayMs=150` (`maxPages: 580`, `rateLimitRps: 100`, `WORKER_CONCURRENCY: 4`) across 1, 2, and 4 independent worker containers:

| Workers | Pages | Duration (s) | Throughput (pages/min) | Speedup vs 1 Worker | Scaling Efficiency |
| :-----: | :---: | :----------: | :--------------------: | :-----------------: | :----------------: |
|    1    |  580  |    15.47     |         2250.0         |         1x          |        100%        |
|    2    |  580  |     9.24     |         3765.8         |        1.67x        |       83.5%        |
|    4    |  580  |     6.47     |         5376.2         |        2.39x        |       59.8%        |

```mermaid
xychart-beta
    title "Horizontal Scaling Throughput (550 Pages)"
    x-axis ["1w", "2w", "4w"]
    y-axis "Pages per Minute" 0 --> 6200
    bar [2250, 3766, 5376]
    line [2250, 3766, 5376]
```

### 6.3 Why Speedup Stops Growing (Bottleneck Analysis)

By **Amdahl's Law**, horizontal worker scaling exhibits diminishing returns once non-parallelizable serial work dominates:

1. **Per-domain politeness rate limit:** On real sites (`1 req/s`), one worker saturates the domain ceiling; additional workers help primarily when crawling multiple domains concurrently or rendering heavy Playwright pages.
2. **PostgreSQL single-node write & index contention:** Concurrent workers write to `raw_pages`, lock rows (`FOR UPDATE`) in `documents`, update the `GIN` full-text index, and upsert `page_links` on one Postgres instance.
3. **Sequential pagination discovery:** Paginated indexes (`/catalog?page=1 -> page=2 -> ...`) discover pages linearly before child book URLs fan out across workers.
4. **Shared host hardware:** Running 4+ worker containers alongside Postgres, Redis, and Playwright on one local machine eventually saturates host CPU cores and disk I/O.

### 6.4 Bonus: Queue-Length Autoscaler (`apps/autoscaler`)

Enabled via `docker compose --profile autoscale up --build`, the autoscaler polls BullMQ queue length every 5 seconds and scales worker containers between `AUTOSCALE_MIN_WORKERS` (`1`) and `AUTOSCALE_MAX_WORKERS` (`6`) using the Docker Engine Unix socket API. A **hysteresis deadband** (`highWatermark=50`, `lowWatermark=5`), conservative `-1` scale-down, graceful `SIGTERM` (`t=15s`), and a `30s` cooldown prevent container thrashing.

---

## 7. Compliance Summary

Descriptive User-Agent sent on every request:
`DistributedScraperBot/1.0 (+mailto:jeffry_elkhazen@hotmail.com)`

| Site                 |    `robots.txt` Checked    | Disallowed Paths Honored                                                       | Terms / Restrictions                                         | Enforced Shared Rate Limit |
| :------------------- | :------------------------: | :----------------------------------------------------------------------------- | :----------------------------------------------------------- | :------------------------: |
| `books.toscrape.com` | Yes (`404` — open sandbox) | None                                                                           | Explicitly built for scraping practice (1 sandbox max)       |         `2 req/s`          |
| `librivox.org`       |        Yes (`200`)         | `/uploads/`, `/auth/`, `/librivox-validator-books/`, `/public_readers_iframe/` | Public-domain catalog; audio `.mp3`/`.zip` downloads skipped |         `1 req/s`          |
| `standardebooks.org` |        Yes (`200`)         | `/honeypot`                                                                    | Public-domain catalog; `.epub`/`.azw3` downloads skipped     |         `1 req/s`          |

**Candidates Audited & Rejected During Compliance Review:**

- `openlibrary.org` — `robots.txt` disallows `/search` and `/subjects`.
- `open.umn.edu/opentextbooks` — `robots.txt` specifies `Crawl-delay: 120` (2 minutes per request).
- `gutenberg.org` — Terms of service restrict automated scraping of the main website.
