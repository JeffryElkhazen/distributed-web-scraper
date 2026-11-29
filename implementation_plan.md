# Action Plan: Distributed Web Scraper — Phase 1 (Node.js + TypeScript)

> [!NOTE]
> **Plan Approved — All architectural decisions are locked in.** Implementation proceeds one task at a time with a **How & Why** learning debrief after each task.

---

## 1. Requirements Restatement

We are building a **distributed, fault-tolerant web scraper** in **Node.js + TypeScript** that crawls, cleans, versions, indexes, and serves structured data from **three themed websites** (**Books & Literature Catalogs**) via an authenticated REST API and basic Web UI.

### Core Constraints & Deliverables
- **One-Command Startup:** `docker compose up` launches all services from a clean checkout, and `docker compose up --scale worker=4` horizontally scales stateless worker containers (threads/processes in a single container do **not** count).
- **No AI/LLM Extraction:** Pure conventional parsing (Cheerio selectors, rules, Zod validation).
- **Preserve Structure for Phase 2:** Store structured blocks (`title`, `headings`, `paragraphs`, `lists`, `tables`), extracted links (`source`, `target`, `text`), and version history — never flatten into a single text blob.
- **3 Verified Websites — Theme: Books & Literature Catalogs:**
  - **Site A (Static HTML — 1 sandbox allowed):** `https://books.toscrape.com/` — 1,000 static book pages, sends `ETag` + `Last-Modified` (enables HTTP `304 Not Modified`), includes product **HTML `<table>`** on every book page.
  - **Site B (JS-Rendered — Playwright):** `https://librivox.org/search` — catalog results loaded dynamically via JavaScript, 20,000+ audiobook pages staying on `librivox.org`, includes chapter/runtime **HTML `<table>`s**.
  - **Site C (Pagination, 500+ pages):** `https://standardebooks.org/ebooks?page=1` — 129 paginated listing pages linking to 1,500+ individual ebook pages, clean semantic HTML, SHA-256 content-hash deduplication.
- **Compliance:** Strictly obey `robots.txt` & ToS, send a descriptive `User-Agent` with contact info, never crawl behind logins/paywalls/CAPTCHAs.
- **No Secrets in Git:** All config via environment variables + `.env.example`, meaningful Git commit history, and CI running linter, unit tests (on saved HTML fixtures), and Docker builds on every push.
- **Deliverables:** Passing repo + CI, `README.md`, sample export (100+ cleaned docs per site + multi-version doc), PDF Report (7 required sections), and <=10-minute narrated demo video.

---

## 2. Learning-First Workflow (How We Will Work Together)

Because your goal is to **learn deeply** as we build, every single task below will follow a strict **4-step loop**:

1. **Concept Kickoff:** Before writing code, I briefly explain the problem the task solves and the core engineering concept behind it.
2. **TDD Implementation:** We write tests first (RED), implement clean, modular, immutable code (GREEN), and refine (REFACTOR), making a clean conventional Git commit per task.
3. **Hands-On Verification:** We run the tests, linter, or live Docker commands to prove it works.
4. **"How & Why" Debrief:** After finishing each task, I pause and deliver a structured explanation covering:
   - **What changed** (files and responsibilities)
   - **How it works** (step-by-step execution trace)
   - **Why we chose this design** (trade-offs and rejected alternatives — directly reusable in your final Report!)
   - **Try it yourself** (1–2 quick commands/experiments so you can observe the behavior firsthand)

We will **not** jump ahead to the next task until you confirm you understand the current one and are ready to move on.

---

## 3. Proposed Architecture & Node.js Tech Stack

```mermaid
flowchart LR
    UI["Web UI Container (React/Vite + Nginx)"] -->|HTTP / JWT| API["API Container (Fastify + OpenAPI)"]
    API -->|Enqueue & Inspect| Redis["Redis (BullMQ Queue, Rate Limiter, Seen Set, Robots Cache)"]
    API -->|Query, FTS & Manage| PG["PostgreSQL (Raw HTML, Versioned Docs, Links, DLQ, FTS)"]
    Redis <-->|Pop Jobs, Acquire Tokens, Heartbeat| W1["Worker 1 (HTTP + Playwright)"]
    Redis <-->|Pop Jobs, Acquire Tokens, Heartbeat| W2["Worker 2..N (Scaled Containers)"]
    W1 -->|Idempotent Upserts| PG
    W2 -->|Idempotent Upserts| PG
    W1 -->|Polite Fetch| Sites["Sites A, B, C / Local Test Server"]
    W2 -->|Polite Fetch| Sites
    AS["Autoscaler (Bonus, Optional)"] -.->|Watch Queue Length & Scale| W2
```

### Technology Choices (with Rejected Alternatives for Your Report)

| Component | Selected Choice | Rejected Alternative | Why We Chose It |
| :--- | :--- | :--- | :--- |
| **Language** | **Node.js (v22 LTS) + TypeScript (Confirmed)** | Python (Scrapy/Celery) | Non-blocking event loop excels at high-concurrency I/O; single typed language across workers, Playwright, API, and UI; strict TypeScript + Zod catches schema and contract bugs at compile time and runtime. |
| **Job Queue** | **BullMQ (Redis-backed)** | RabbitMQ | Native lock renewal & stalled-job recovery (ideal for `docker kill` recovery), built-in delayed backoff retries, and reuses the Redis instance already needed for distributed rate limiting. |
| **Coordination / Cache** | **Redis** | In-memory / PostgreSQL advisory locks | Atomic Lua scripts enable an exact distributed per-domain token bucket across N containers, plus `O(1)` shared `seen` URL sets and `robots.txt` caching. |
| **Database** | **PostgreSQL 16** | MongoDB | ACID transactions + `ON CONFLICT` guarantee **idempotent** worker writes; relational tables cleanly model document versions and link graphs; `JSONB` stores structured content blocks; built-in **Full-Text Search** (`tsvector` + `GIN` + `ts_headline`) avoids needing Elasticsearch. |
| **DB Access & Validation** | **`pg` (parameterized SQL) + Zod** | Prisma / Mongoose | Zero-magic SQL gives full control over `tsvector`, `GIN`, `ts_headline`, and idempotent upserts (best for learning!). Zod validates every cleaned document & API input and infers TypeScript types via `z.infer`. |
| **Scraping & Parsing** | **Native `fetch` + Playwright + Cheerio** | Puppeteer / Regex | Plain HTTP for static sites keeps memory/CPU low; Playwright launches only for JS-rendered sites; Cheerio gives fast DOM selector extraction without fragile regex. |
| **API** | **Fastify + `@fastify/swagger`** | Express | First-class TypeScript & OpenAPI/Swagger schema integration, built-in structured logging (Pino), and clean plugin/hook lifecycle for JWT RBAC. |
| **Testing & Lint** | **Vitest + ESLint (`typescript-eslint`) + Prettier** | Jest | Native TypeScript/ESM support with zero Babel hacks, ultra-fast feedback loop, and built-in coverage reporting (targeting 80%+). |
| **Web UI** | **React + Vite (TypeScript) (Confirmed)** | Server-rendered templates | Clean separation from API, shared TypeScript response types from `packages/shared`, easy live polling for dashboard metrics. |

### TypeScript Architecture Conventions
- **Strict Mode Everywhere:** Shared `tsconfig.base.json` with `"strict": true`, `"noUncheckedIndexedAccess": true`, and `"exactOptionalPropertyTypes": true` to eliminate `undefined` runtime surprises.
- **Single Source of Truth (`packages/shared`):** Zod schemas define runtime validation and export inferred TypeScript types (`z.infer<typeof ...>`) shared by `apps/worker`, `apps/api`, and `apps/web`.
- **Clean Dev vs. Prod Execution:** `tsx` for fast local development; multi-stage Dockerfiles compile TypeScript (`tsc`) into lean `dist/` JS bundles so production containers stay fast and small.
- **Type Safety Gate in CI:** Every push runs `tsc --noEmit` alongside `eslint`, `vitest`, and Docker builds.

---

## 4. Step-by-Step Task Breakdown

The project is split into **10 modular tasks** organized by dependency order. Each task ends with a working checkpoint, Git commit, and a **How & Why** learning debrief.

### Task 0: Theme, Site Selection & Compliance Audit *(Completed)*
- **Status:** Completed — theme & 3 target sites live-verified against `robots.txt`, rendering mode, caching headers, and page counts.
- **Selected Theme:** **Books & Literature Catalogs** (strong cross-site overlap for Phase 2 — e.g., classic books & authors shared across `librivox.org` and `standardebooks.org`, enriched with retail/category metadata from `books.toscrape.com`).
- **Site & Compliance Matrix:**

| Slot | Site | Fetch Mode | `robots.txt` Compliance | Change Detection | Planned Rate Limit | Site-Specific Fields |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Site A (Static)** | `https://books.toscrape.com/` | Plain HTTP (`fetch`) | No `robots.txt` (scraping sandbox; max 1 allowed) | `ETag` + `Last-Modified` (`304`) & SHA-256 hash | `2 req/s` | `price`, `rating`, `category`, `availability`, `upc`, product `<table>` |
| **Site B (JS-Rendered)** | `https://librivox.org/search` | Playwright (headless browser) | Allows `/search` & catalog; disallows `/uploads/`, `/auth/`, `/librivox-validator-books/`, `/public_readers_iframe/` | SHA-256 content hash | `1 req/s` | `author`, `runtime`, `language`, `genre`, `reader`, chapter `<table>` |
| **Site C (Pagination 500+)** | `https://standardebooks.org/ebooks?page=1` | Plain HTTP (`fetch`) | Allows all except `/honeypot` | SHA-256 content hash | `1 req/s` | `author`, `subjects`, `wordCount`, `readingTime`, `publicationYear` |

- **Candidates Audited & Rejected (for Report Section 7):**
  - `openlibrary.org` — `robots.txt` disallows `/search` and `/subjects`.
  - `open.umn.edu/opentextbooks` — `robots.txt` mandates `Crawl-delay: 120` (2 minutes per request).
  - `gutenberg.org` — Terms restrict automated crawling of the main site.

### Task 1: Environment Setup, Docker Compose & CI Pipeline *(PDF Task 1)*
- **Goal:** Establish the clean Node.js + TypeScript monorepo scaffold, Dockerized services, and automated CI.
- **Activities:**
  - Initialize Git repo with `.gitignore`, `.env.example`, npm workspaces, strict `tsconfig.base.json`, ESLint (`typescript-eslint`) + Prettier, and Vitest.
  - Design modular workspace layout (`packages/shared`, `apps/worker`, `apps/api`, `apps/web`, `apps/test-server`) with shared TypeScript types & Zod contracts in `packages/shared`.
  - Create multi-stage TypeScript Dockerfiles (build stage runs `tsc`, runtime stage runs compiled `dist/` JS) and `docker-compose.yml` (`postgres`, `redis`, `api`, `worker`, `web`, `test-server`) supporting `docker compose up --scale worker=4`.
  - Create GitHub Actions workflow (`.github/workflows/ci.yml`) running `typecheck` (`tsc --noEmit`), `lint`, unit tests, and Docker image builds on every push.
- **Complexity:** Medium
- **What You'll Learn:** TypeScript monorepo project references/workspaces, multi-stage Docker builds for compiled TS, why scaling requires omitting `container_name` and host port collisions on workers, 12-factor env config, and CI pipelines.

### Task 2: Database Schema, Versioning & Zod Validation *(PDF Task 4 foundation)*
- **Goal:** Build the relational + JSONB data layer with idempotency, versioning, link storage, and real full-text search.
- **Activities:**
  - Write versioned SQL migrations for: `users`, `crawls`, `raw_pages`, `documents`, `document_versions`, `page_links`, and `dlq_jobs`.
  - Add PostgreSQL Full-Text Search (`search_vector tsvector` + `GIN` index) across title and structured content blocks.
  - Define immutable Zod schemas for cleaned documents (`id`, `url`, `site`, `title`, `blocks[]`, `siteFields`, `contentHash`, `crawledAt`, `version`), rejecting invalid documents with logged reasons.
  - Implement repository functions using parameterized SQL and idempotent upserts (`ON CONFLICT`), versioning rules (new version only when hash changes; mark missing pages `removed` instead of deleting).
  - Write unit & DB tests first (TDD).
- **Complexity:** Medium
- **What You'll Learn:** Database normalization vs. JSONB, why idempotent writes are mandatory in distributed systems (at-least-once delivery), soft-deletion & temporal versioning, and PostgreSQL inverted indexes (`GIN` / `tsvector`).

### Task 3: Scraping Engine, Politeness & Structured Cleaning *(PDF Task 2 & Task 4)*
- **Goal:** Build the core crawling, politeness, HTML cleaning, and deduplication modules — fully tested against saved HTML fixtures.
- **Activities:**
  - **URL Normalizer & Scope Guard:** Lowercase host, strip fragments & tracking params, sort query params, resolve relative links, enforce allowed domain, max depth, and max page count.
  - **Robots.txt Manager:** Fetch, parse (`robots-parser`), and cache per domain in Redis.
  - **Distributed Rate Limiter:** Atomic Redis **Lua script** implementing a shared per-domain token bucket (guarantees N workers never exceed the domain's req/s limit).
  - **Dual Fetcher:** Plain HTTP (`fetch` with `ETag`/`If-None-Match` and `Last-Modified`/`If-Modified-Since` conditional headers + descriptive `User-Agent`) and Playwright headless browser (chosen per site in config).
  - **Retry Policy:** Exponential backoff + jitter + `Retry-After` header parsing for `429`, `503`, and network/timeout errors.
  - **Cheerio Cleaner & Extractor:** Strip `<script>`, `<style>`, `<nav>`, `<footer>`, ads; extract structured blocks (`heading`, `paragraph`, `list`, **`table` with headers & rows**); extract links (`source`, `target`, `text`) and site-specific fields; compute SHA-256 content hash.
  - **Unit Tests (TDD):** Using saved HTML fixtures (no live internet needed!) covering URL normalization, `robots.txt`, change detection, and HTML cleaning.
- **Complexity:** High
- **What You'll Learn:** Why per-worker `setTimeout` fails in distributed systems and how atomic Redis Lua scripts solve race conditions; conditional HTTP caching (`304 Not Modified`); DOM traversal vs. regex; exponential backoff with jitter.

### Task 4: Local Fault & Benchmark Test Server *(PDF Task 2.3, 3.2, 3.3 helper)*
- **Goal:** Build a deterministic local HTTP container to safely reproduce all failure scenarios, page edits, and the 500+ page scaling benchmark.
- **Activities:**
  - Create `apps/test-server` serving:
    - 550+ paginated HTML pages with tables and cross-links (for scaling benchmarks).
    - Controllable failure routes: `/fail/429` (with `Retry-After`), `/fail/timeout` (hangs past timeout then succeeds or fails), `/fail/always` (always 500 -> DLQ), `/fail/slow` (simulated work delay to cleanly test `docker kill` mid-job!).
    - Mutable pages with toggleable content & `ETag`/`Last-Modified` headers (to reliably demo incremental re-crawl versioning).
- **Complexity:** Low
- **What You'll Learn:** Deterministic integration testing for distributed systems without hammering or getting banned by live websites.

### Task 5: Distributed Queue, Stateless Workers & Fault Tolerance *(PDF Task 3.1 & 3.2)*
- **Goal:** Wire up BullMQ and stateless worker containers with crash recovery, shared deduplication, and Dead-Letter Queue (DLQ).
- **Activities:**
  - Configure BullMQ `crawl-jobs` queue with lock duration, stalled-job interval, max attempts, and custom backoff honoring `Retry-After`.
  - Implement shared Redis `seen` set (`SADD` per crawl) + atomic page-budget counter so workers never duplicate work or exceed page limits.
  - Implement stateless `apps/worker` container with graceful shutdown (`SIGTERM`), worker heartbeats in Redis (for `active workers` count), and DLQ persistence when a job exhausts retries.
  - Handle incremental re-crawls: compare discovered URLs against previously crawled URLs and mark vanished pages as `removed`.
  - **Live Fault-Tolerance Drills:** Verify all 4 PDF scenarios:
    1. `docker kill` a worker mid-job -> another worker recovers it with zero loss/duplication.
    2. Network timeout -> backoff retry -> recovery or DLQ.
    3. `429` throttling -> `Retry-After` honored.
    4. Always-failing URL -> moves to DLQ with URL, last error, and attempt count.
- **Complexity:** High
- **What You'll Learn:** At-least-once delivery, BullMQ job locks & stalled-job recovery, distributed coordination via Redis atomic operations, and Dead-Letter Queue patterns.

### Task 6: Site Adapters (Sites A, B, C) & Sample Data Export *(PDF Sites & Deliverables)*
- **Goal:** Configure real crawling adapters for our 3 verified book sites and verify end-to-end crawls + data export.
- **Activities:**
  - Implement declarative site config & custom selector extractors for:
    - **Site A (`books.toscrape.com`):** Plain HTTP fetcher, pagination through `/catalogue/page-N.html`, extracting product `<table>` + `price`, `rating`, `category`, `availability`, `upc`, plus `ETag`/`Last-Modified` conditional re-crawls.
    - **Site B (`librivox.org/search`):** Playwright fetcher waiting for dynamic JS catalog rendering, crawling book detail pages, extracting chapter/runtime `<table>` + `author`, `runtime`, `language`, `genre`.
    - **Site C (`standardebooks.org/ebooks?page=1`):** Plain HTTP fetcher walking paginated listings (`?page=1..N`, 1,500+ books), extracting `author`, `subjects`, `wordCount`, `readingTime`, and structured book summaries.
  - Run crawls across all 3 sites, verifying politeness, `robots.txt` compliance, structured blocks (including tables), site-specific fields, and extracted links.
  - Create a data export script generating the required deliverable: **100+ cleaned documents per site** plus a document with multiple versions.
- **Complexity:** Medium
- **What You'll Learn:** Handling static vs. dynamic DOM hydration (Playwright wait strategies), pagination strategies, conditional HTTP `304` vs. content-hash deduplication, and site-adapter plugin design.

### Task 7: Authenticated REST API, RBAC & Full-Text Search *(PDF Task 5)*
- **Goal:** Build the Fastify REST API with OpenAPI/Swagger documentation, JWT RBAC (`admin` & `viewer`), and PostgreSQL full-text search.
- **Activities:**
  - Implement auth (`POST /auth/login`, JWT verification, `requireRole('admin' | 'viewer')` middleware; seeded demo users from env vars).
  - Implement all required endpoints with Zod validation & OpenAPI schemas (`/docs`):
    - `POST /crawls` *(admin)* — start `full` or `incremental` crawl
    - `GET /crawls/:id` *(viewer)* — progress, counts, and recent errors
    - `GET /pages/:id/raw` *(viewer)* — raw HTML, status code, fetch time
    - `GET /documents` & `GET /documents/:id` *(viewer)* — filterable & paginated cleaned docs
    - `GET /documents/:id/versions` *(viewer)* — full version history
    - `GET /search?q=` *(viewer)* — PostgreSQL FTS (`plainto_tsquery` + `ts_rank` + `ts_headline` snippets, optional `site` filter)
    - `GET /dlq` & `POST /dlq/:id/retry` *(admin)* — inspect and re-enqueue failed jobs
    - `GET /health` *(public)* — DB/Redis status, queue length, active workers
  - Write API integration tests covering auth, role enforcement (`401`/`403`), pagination, FTS, and DLQ retry.
- **Complexity:** Medium
- **What You'll Learn:** Stateless JWT authentication & RBAC, OpenAPI specification design, and real full-text ranking & snippet highlighting in PostgreSQL.

### Task 8: Web UI Dashboard *(PDF Task 6)*
- **Goal:** Build a clean, functional React + Vite frontend served via Nginx in Docker.
- **Activities:**
  - **Login View:** Role-aware sign-in (`admin` vs. `viewer`).
  - **Dashboard View:** Live polling (every 2–3s) showing crawl progress, queue length, active workers, and recent errors; admin-only controls to launch full/incremental crawls and retry DLQ jobs.
  - **Search View:** Keyword input, site filter dropdown, ranked results with highlighted snippets.
  - **Document Detail View:** Structured rendering of headings, paragraphs, lists, and HTML tables, plus source URL, site-specific fields, outgoing links, and version history selector.
- **Complexity:** Medium
- **What You'll Learn:** Polling vs. WebSockets trade-offs, role-based UI rendering, and proxying API calls through Nginx in Docker Compose.

### Task 9: Scaling Benchmark & Queue-Based Autoscaler *(PDF Task 3.3 + 5-pt Bonus)*
- **Goal:** Measure real horizontal scaling performance and (optionally) add automatic worker scaling based on queue length.
- **Activities:**
  - Run automated benchmark crawling the same 500+ pages against `test-server` with **1, 2, and 4 workers** (`docker compose up --scale worker=N`).
  - Record total time & pages/minute, generate chart data, and explain where speedup plateaus (Amdahl's Law: DB write contention, Redis/network overhead, per-domain rate-limit ceiling, Playwright CPU/RAM ceiling).
  - **(Bonus +5 pts):** Build `apps/autoscaler` container polling BullMQ waiting job count and scaling `worker` replicas up/down between `MIN_WORKERS` and `MAX_WORKERS` (with cooldown) via Docker Engine API.
- **Complexity:** Medium
- **What You'll Learn:** Benchmarking distributed throughput, Amdahl's Law & scaling bottlenecks, and control-loop autoscaling (hysteresis & cooldowns to prevent thrashing).

### Task 10: Final Report, README & Demo Video Script *(PDF Deliverables)*
- **Goal:** Polish documentation and assemble all artifacts needed for full marks.
- **Activities:**
  - Write thorough `README.md` (architecture, one-command start, scaling instructions, running tests, demo credentials).
  - Generate the Report source (ready to export to PDF) containing all 7 required sections: theme & 3 sites, architecture & URL lifecycle Mermaid diagrams, worker-crash recovery sequence diagram, ER/versioning data model, technology choices & rejected alternatives, fault tolerance & scaling benchmark charts, and compliance summary.
  - Create a timed <=10-minute narrated video walkthrough checklist covering every graded demo scenario.
- **Complexity:** Low
- **What You'll Learn:** Communicating system architecture clearly with diagrams and quantitative evidence.

---

## 5. Risks & Mitigations

| Risk | Severity | Mitigation |
| :--- | :--- | :--- |
| **Site B/C blocks crawlers or changes DOM** | **High** | Verify `robots.txt`, ToS, and HTML structure in Task 0; isolate selectors in per-site adapter files; save HTML fixtures for unit tests so CI never flakes. |
| **Playwright Docker image size & memory bloat** | **High** | Use official Playwright base image for `worker` only (not `api`/`web`); reuse a single browser instance with short-lived contexts; launch Playwright **only** for JS-configured sites. |
| **Rate limiter race condition across workers** | **High** | Implement token bucket as a single **atomic Redis Lua script** instead of read-modify-write in JS; add multi-worker concurrency test. |
| **Duplicate DB rows on `docker kill` recovery** | **Medium** | Enforce unique constraints (`url`, `(document_id, version_number)`, `(crawl_id, url, content_hash)`) and use transactional `ON CONFLICT` upserts. |
| **Playwright + 4 workers RAM pressure on local machine** | **Medium** | Concurrency cap per worker (`WORKER_CONCURRENCY`) via env var; run 500+ page benchmark against static/test-server pages so scaling bottlenecks are clean and measurable. |
| **Autoscaler container security (`/var/run/docker.sock`)** | **Low** | Keep autoscaler optional via Docker Compose `profiles: ["autoscale"]` or clearly documented local-only dev setup, with strict min/max replica bounds and cooldowns. |

---

## 6. Estimated Complexity & Effort

- **Overall Complexity:** **HIGH** (genuinely distributed architecture + Playwright + fault tolerance + FTS + UI + report/video)
- **Breakdown by Effort:**
  - Tasks 0–2 (Sites, Docker/CI, DB Schema): ~15%
  - Tasks 3–5 (Scraping Engine, Politeness, Workers, Fault Tolerance): ~40%
  - Tasks 6–8 (3 Real Sites, Auth API + FTS, Web UI): ~30%
  - Tasks 9–10 (Scaling Benchmark, Bonus Autoscaler, Report & Demo): ~15%

---

## 7. Confirmed Decisions & Status

- **Runtime & Language:** Node.js (v22 LTS) + **TypeScript** (strict mode, shared Zod + inferred types across all services)
- **Theme:** **Books & Literature Catalogs**
- **Target Sites:**
  - **Site A (Static HTML):** `https://books.toscrape.com/`
  - **Site B (JS-Rendered / Playwright):** `https://librivox.org/search`
  - **Site C (Pagination, 500+ pages):** `https://standardebooks.org/ebooks?page=1`
- **Web UI Framework:** **React + Vite (TypeScript)** served via Nginx container
- **Bonus (+5 points):** **Included** — Queue-length Autoscaler (`apps/autoscaler`) in Task 9

### Progress Tracker
- [x] **Task 0:** Theme, Site Selection & Compliance Audit
- [x] **Task 1:** Environment Setup, Docker Compose & CI Pipeline
- [x] **Task 2:** Database Schema, Versioning & Zod Validation
- [x] **Task 3:** Scraping Engine, Politeness & Structured Cleaning
- [x] **Task 4:** Local Fault & Benchmark Test Server
- [x] **Task 5:** Distributed Queue, Stateless Workers & Fault Tolerance
- [x] **Task 6:** Site Adapters (Sites A, B, C) & Sample Data Export
- [x] **Task 7:** Authenticated REST API, RBAC & Full-Text Search
- [x] **Task 8:** Web UI Dashboard (React + Vite)
- [x] **Task 9:** Scaling Benchmark & Queue-Length Autoscaler (Bonus)
- [x] **Task 10:** Final Report, README & Demo Video Script *(All Tasks Completed!)*
