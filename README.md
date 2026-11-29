# Distributed Web Scraper — Phase 1

A genuinely distributed, fault-tolerant web crawler built with **Node.js (v22 LTS) + TypeScript**, **BullMQ + Redis**, **PostgreSQL 16 (with Full-Text Search)**, **Playwright + Cheerio**, **Fastify + OpenAPI**, and **React + Vite**.

---

## Target Theme & Websites (Books & Literature Catalogs)

| Slot                         | Website                                    | Fetch Mode            | Rate Limit | Key Structured Data                                                          |
| :--------------------------- | :----------------------------------------- | :-------------------- | :--------: | :--------------------------------------------------------------------------- |
| **Site A (Static HTML)**     | `https://books.toscrape.com/`              | Plain HTTP (`fetch`)  | `2 req/s`  | Price, rating, stock, UPC, product `<table>`, `ETag`/`Last-Modified` (`304`) |
| **Site B (JS-Rendered)**     | `https://librivox.org/search`              | Playwright (Chromium) | `1 req/s`  | Author, runtime, language, genre, chapter `<table>`                          |
| **Site C (Pagination 500+)** | `https://standardebooks.org/ebooks?page=1` | Plain HTTP (`fetch`)  | `1 req/s`  | Author, subjects, word count, reading time, SHA-256 content hash             |

---

## One-Command Startup

### Prerequisites

- **Docker Desktop** (with Docker Compose v2)
- **Node.js 22+** (only needed for running local unit tests or CLI benchmark/export scripts)

### Launch the Entire Stack

```bash
cp .env.example .env
docker compose up --build
```

Once healthy, access:

- **Web UI:** `http://localhost:8080`
- **REST API:** `http://localhost:3000`
- **OpenAPI / Swagger UI:** `http://localhost:3000/docs`
- **Public Health Check:** `http://localhost:3000/health`
- **Local Fault & Benchmark Test Server:** `http://localhost:4000/catalog?page=1`

Default demo accounts (configured in `.env.example` — change locally in `.env`):

- **Admin:** `admin@example.com` / `change_me_admin_password`
- **Viewer:** `viewer@example.com` / `change_me_viewer_password`

---

## Scaling Workers Horizontally

Workers are **stateless containers** sharing only Redis (BullMQ queue, atomic Lua per-domain rate limiter, shared `seen` set, `robots.txt` cache) and PostgreSQL. They have no fixed `container_name` or host port mappings:

```bash
# Scale manually to 4 independent worker containers:
docker compose up --build --scale worker=4
```

### Bonus: Automatic Queue-Length Autoscaling

Enable the `autoscaler` service (monitors BullMQ queue length every 5s and scales worker containers between `AUTOSCALE_MIN_WORKERS` and `AUTOSCALE_MAX_WORKERS` with hysteresis and cooldown):

```bash
docker compose --profile autoscale up --build
```

---

## Benchmarks, Exports & Quality Checks

```bash
# Install dependencies locally
npm install

# Build all workspaces, typecheck, lint, format check, and run tests with 80%+ coverage
npm run build
npm run typecheck
npm run lint
npm run format:check
npm run test:coverage

# Run the 550-page scaling benchmark across 1, 2, and 4 workers (requires Docker stack running)
npm run benchmark:scaling

# Export 100+ cleaned documents per site + multi-version history to exports/sample-export.json
npm run export:sample
```

---

## Monorepo Architecture

- `packages/shared` — Strict Zod schemas (`env`, structured `ContentBlock`s, `CleanedDocument`), domain types, and benchmark math
- `packages/db` — PostgreSQL 16 SQL migrations, `GIN` Full-Text Search index, idempotent versioned repositories, and sample data exporter
- `packages/scraper` — URL normalizer, `robots.txt` cache, atomic Redis Lua token-bucket rate limiter, retry policy (`Retry-After` + jitter), Cheerio structured cleaner, dual HTTP/Playwright fetcher, and site adapters
- `packages/queue` — BullMQ `crawl-jobs` queue, custom `Retry-After` backoff, and Redis coordination primitives
- `apps/worker` — Stateless crawler worker container (`mcr.microsoft.com/playwright:v1.50.0-noble`)
- `apps/api` — Fastify REST API with JWT RBAC (`admin`/`viewer`), OpenAPI/Swagger, and PostgreSQL FTS
- `apps/web` — React + Vite dashboard UI served via Nginx reverse proxy
- `apps/test-server` — Deterministic local server for 550-page benchmarks, mutable versioning, and fault injection
- `apps/autoscaler` — Queue-length worker autoscaler talking to Docker Engine API (Bonus)
- `docs/learning` — Task-by-task "How & Why" architectural study guides ([index](./docs/learning/README.md))
- `docs/report` — Final Phase 1 report source ([phase1-report.md](./docs/report/phase1-report.md)) and demo video script ([demo-video-script.md](./docs/report/demo-video-script.md))
