# Distributed Web Scraper — Phase 1 & Phase 2

A genuinely distributed, fault-tolerant web crawler built with **Node.js (v22 LTS) + TypeScript**, **BullMQ + Redis**, **PostgreSQL 16 + `pgvector` (with GIN Full-Text Search)**, **Playwright + Cheerio**, **Fastify + OpenAPI**, and **React + Vite**.

## Phase 2 Track Declaration

> **Declared Track: Part C, Track 1 — GraphRAG** (plus both bonuses: **Re-ranking** and **Phase 1 `page_links` graph edges**).
>
> - **Vector Store:** PostgreSQL 16 + `pgvector` (`pgvector/pgvector:pg16`, HNSW index)
> - **Models:** Local Ollama (`qwen2.5:7b` for extraction/QA + `nomic-embed-text` 768-dim for embeddings) behind a swappable `ModelProvider` interface
> - **Plan:** [`phase2_implementation_plan.md`](./phase2_implementation_plan.md)

---

## Quick Start (One Command from a Clean Checkout)

### Prerequisites

- **Docker Desktop** (with Docker Compose v2)
- **Node.js 22+** _(optional — only needed to run unit tests or CLI benchmark/export scripts locally)_

### Start the Full Stack

`docker-compose.yml` includes safe development defaults, so the stack starts immediately from a clean checkout (or copy `.env.example` to `.env` first if you want to customize settings):

```bash
# Optional: customize environment variables locally (never commit .env)
cp .env.example .env

# Start Ollama locally (or run `docker compose --profile ollama up -d`) and pull models:
ollama pull qwen2.5:7b
ollama pull nomic-embed-text

# Build and start PostgreSQL (pgvector), Redis, Test Server, API, Worker, and Web UI
docker compose up --build
```

### Service URLs

| Service                                 | URL                                    |                   Auth Required                   |
| :-------------------------------------- | :------------------------------------- | :-----------------------------------------------: |
| **Web UI**                              | `http://localhost:8080`                |                   Login via UI                    |
| **REST API**                            | `http://localhost:3000`                |                 JWT Bearer (RBAC)                 |
| **OpenAPI / Swagger UI**                | `http://localhost:3000/docs`           |        Public docs (`Authorize` with JWT)         |
| **Health Check**                        | `http://localhost:3000/health`         | Public (`status`, `queueLength`, `activeWorkers`) |
| **Local Fault & Benchmark Test Server** | `http://localhost:4000/catalog?page=1` |                      Public                       |

---

## Default Login Credentials

Two RBAC accounts are automatically seeded on API startup (configured in `.env.example` / `docker-compose.yml`):

| Role       | Email                | Password                    | Permissions                                                                                                      |
| :--------- | :------------------- | :-------------------------- | :--------------------------------------------------------------------------------------------------------------- |
| **Admin**  | `admin@example.com`  | `change_me_admin_password`  | Full access: start & cancel crawls, view & retry DLQ jobs, plus all viewer actions                               |
| **Viewer** | `viewer@example.com` | `change_me_viewer_password` | Read-only: view dashboard, crawl progress, documents, raw HTML, versions, and FTS search (`403` on admin routes) |

---

## Instructor Testing Guide

### 1. Verify Health & API Documentation

1. Open `http://localhost:3000/health` to confirm `status: "ok"`, `database: "ok"`, `redis: "ok"`, `queueLength`, and `activeWorkers`.
2. Open `http://localhost:3000/docs` to inspect all OpenAPI 3.0 endpoints (`POST /crawls`, `POST /crawls/:id/cancel`, `GET /crawls`, `GET /crawls/:id`, `GET /documents`, `GET /documents/:id`, `GET /documents/:id/versions`, `GET /pages/:id/raw`, `GET /search?q=`, `GET /dlq`, `POST /dlq/:id/retry`, `GET /health`).

### 2. Test the Web UI (`http://localhost:8080`)

1. **Admin Flow:**
   - Sign in with `admin@example.com` / `change_me_admin_password`.
   - On the **Dashboard**, select a site (`books-toscrape`, `librivox`, `standardebooks`, or `test-server`), choose `Full Crawl` or `Incremental Re-crawl`, set `Max Pages` / `Max Depth`, and click **Start Crawl**.
   - Watch **Active Workers**, **Queue Length**, **Fetched**, **Updated**, **Unchanged**, and **Failed** counters update live (2.5s polling). Use **Stop** to cancel a running crawl, or **Retry** in the **Dead-Letter Queue** panel to re-enqueue failed jobs.
2. **Full-Text Search & Document Viewer:**
   - Open **Search & Browse** to filter paginated cleaned documents by site or run a keyword query (powered by PostgreSQL `tsvector` + `GIN` with `<mark>` highlighted snippets).
   - Click any document title to inspect its **source URL**, **SHA-256 content hash**, **extracted site fields**, **version history (`v1`, `v2`, ...)**, **cleaned structured blocks & tables**, **outgoing links**, and **stored Raw HTML**.
3. **Viewer RBAC Flow:**
   - Click **Sign Out** and sign back in with `viewer@example.com` / `change_me_viewer_password`.
   - Confirm the Viewer can inspect Dashboard progress, Search, and Document pages, while Admin controls (`Start New Crawl`, `Stop`, and `Dead-Letter Queue`) are hidden and Admin API calls return `403 Forbidden`.

### 3. Scale Workers Horizontally (Separate Containers)

Workers are **stateless containers** sharing only Redis (BullMQ queue, atomic Lua per-domain rate limiter, shared `seen` set, `robots.txt` cache) and PostgreSQL:

```bash
# Scale to 4 independent worker containers while the stack is running
docker compose up -d --scale worker=4 --no-recreate

# Verify 4 separate worker containers are running
docker compose ps
```

Check `http://localhost:3000/health` or the Web UI Dashboard to confirm `activeWorkers: 4`.

### 4. Bonus: Queue-Length Autoscaler (+5 pts)

Enable the `autoscaler` service (polls BullMQ queue length every 5s and scales worker containers between `AUTOSCALE_MIN_WORKERS=1` and `AUTOSCALE_MAX_WORKERS=6` via Docker Engine API with hysteresis and cooldown):

```bash
docker compose --profile autoscale up -d --build
```

### 5. Quick API Verification (`curl`)

```bash
# 1. Authenticate as Admin and capture JWT token
TOKEN=$(curl -s -X POST http://localhost:3000/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"admin@example.com","password":"change_me_admin_password"}' \
  | node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8'));console.log(d.token)")

# 2. Start a crawl on Site A (books-toscrape)
curl -X POST http://localhost:3000/crawls \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"site":"books-toscrape","mode":"full","maxPages":20,"maxDepth":2}'

# 3. Full-text search
curl -H "Authorization: Bearer $TOKEN" "http://localhost:3000/search?q=attic"

# 4. Inspect Dead-Letter Queue (admin only)
curl -H "Authorization: Bearer $TOKEN" http://localhost:3000/dlq
```

### 6. Clean Teardown / Reset

```bash
docker compose down -v
```

---

## Target Theme & Websites (Books & Literature Catalogs)

| Slot                         | Website                                    | Fetch Mode            | Rate Limit | Key Structured Data                                                                    |
| :--------------------------- | :----------------------------------------- | :-------------------- | :--------: | :------------------------------------------------------------------------------------- |
| **Site A (Static HTML)**     | `https://books.toscrape.com/`              | Plain HTTP (`fetch`)  | `2 req/s`  | Price, currency, rating, stock, UPC, product `<table>`, `ETag`/`Last-Modified` (`304`) |
| **Site B (JS-Rendered)**     | `https://librivox.org/search`              | Playwright (Chromium) | `1 req/s`  | Author, runtime, language, genre, chapter `<table>`                                    |
| **Site C (Pagination 500+)** | `https://standardebooks.org/ebooks?page=1` | Plain HTTP (`fetch`)  | `1 req/s`  | Author, subjects, word count, reading time, SHA-256 content hash                       |

---

## Deliverables, Benchmarks & Quality Checks

### Graded Artifacts Included in Repo

- **Phase 2 Technical Report:** [`docs/report/phase2-report.md`](./docs/report/phase2-report.md) _(Phase 1: [`phase1-report.pdf`](./docs/report/phase1-report.pdf) / [`phase1-report.md`](./docs/report/phase1-report.md))_
- **Phase 2 Evaluation Suite (30 Questions):** [`eval/questions.json`](./eval/questions.json), [`eval/hand-checks.json`](./eval/hand-checks.json), and [`eval/README.md`](./eval/README.md)
- **Knowledge Graph Ontology & Prompts:** [`graph/ontology.md`](./graph/ontology.md) & [`prompts/README.md`](./prompts/README.md)
- **Sample Data Export:** [`exports/sample-export.json`](./exports/sample-export.json) _(120 cleaned documents per site + multi-version history)_
- **Scaling Benchmark Results:** [`exports/benchmark-report.md`](./exports/benchmark-report.md) & [`exports/benchmark-results.json`](./exports/benchmark-results.json)
- **Demo Video Walkthrough Scripts:** [`docs/report/phase2-demo-video-script.md`](./docs/report/phase2-demo-video-script.md) & [`docs/report/demo-video-script.md`](./docs/report/demo-video-script.md)

### Phase 2 Endpoints & Web UI Tabs

- **API (`http://localhost:3000/docs`):** `GET /search/hybrid`, `POST /ask` (`mode: "rag" | "graph"`), `GET /graph/nodes`, `GET /graph/nodes/:id/neighbors?depth=`, `GET /index/stats`, `POST /index/reindex` (`admin` only, `202 Accepted`)
- **Web UI (`http://localhost:8080`):** **Dashboard** (Phase 2 chunk/KG/cache/cost/queue telemetry + admin re-index), **Search & Browse** (`Full-Text` / `Hybrid FTS + Vector` toggle), **Ask (RAG / GraphRAG)** (inline `[N]` citations, refusal detection, subgraph preview), and **Graph Explorer** (interactive Cytoscape.js canvas + edge provenance)

### Local Build, Lint, Tests & Phase 2 Scripts

```bash
# Install dependencies locally
npm install

# Build all workspaces, typecheck, lint, format check, and run tests with coverage
npm run build
npm run typecheck
npm run lint
npm run format:check
npm run test:coverage

# Seed PostgreSQL from exports/sample-export.json and enqueue compact + broad RAG & KG indexing
npm run seed:phase2 -- --index

# Run the 30-question Part B evaluation across compact, broad, rerank, and GraphRAG
npm run eval:phase2

# Export 20+ entity-resolution merge audits and full PostgreSQL database dump
npm run audit:merges
npm run dump:db

# Run the 550-page scaling benchmark across 1, 2, and 4 workers (requires Docker stack running)
npm run benchmark:scaling

# Export 100+ cleaned documents per site + multi-version history to exports/sample-export.json
npm run export:sample
```

---

## Monorepo Architecture

- `packages/shared` — Strict Zod schemas (`env`, structured `ContentBlock`s, `CleanedDocument`), domain types, and benchmark math
- `packages/llm` — Swappable `ModelProvider` (`ollama` / `openai`), prompt template loader, SHA-256 cache wrapper, and USD/hosted-equivalent cost accounting
- `packages/rag` — Structure-aware chunking (`compact`/`broad`, table-safe), hybrid FTS+`pgvector` RRF retrieval, LLM re-ranker, citation verification, hybrid KG extraction, two-tier entity resolution, `GraphRagService`, and Part B evaluation metrics
- `packages/db` — PostgreSQL 16 + `pgvector` SQL migrations, `GIN` Full-Text Search index, `document_chunks`, Knowledge Graph (`kg_node`, `kg_alias`, `kg_edge`, `kg_evidence`, `kg_merge_audit`), model cache/usage ledger, and sample data exporter
- `packages/scraper` — URL normalizer, `robots.txt` cache, atomic Redis Lua token-bucket rate limiter, retry policy (`Retry-After` + jitter), Cheerio structured cleaner, dual HTTP/Playwright fetcher, and site adapters
- `packages/queue` — BullMQ `crawl-jobs` queue, custom `Retry-After` backoff, and Redis coordination primitives
- `apps/worker` — Stateless crawler worker container (`mcr.microsoft.com/playwright:v1.50.0-noble`)
- `apps/api` — Fastify REST API with JWT RBAC (`admin`/`viewer`), OpenAPI/Swagger, and PostgreSQL FTS
- `apps/web` — React + Vite dashboard UI served via Nginx reverse proxy
- `apps/test-server` — Deterministic local server for 550-page benchmarks, mutable versioning, and fault injection
- `apps/autoscaler` — Queue-length worker autoscaler talking to Docker Engine API (Bonus)
- `docs/learning` — Task-by-task architectural study guides ([index](./docs/learning/README.md))
- `docs/report` — Final Phase 1 report ([PDF](./docs/report/phase1-report.pdf) / [Markdown](./docs/report/phase1-report.md)) and demo video script ([demo-video-script.md](./docs/report/demo-video-script.md))
