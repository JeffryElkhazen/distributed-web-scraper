# Task 2 — Database Schema, Versioning & Zod Validation

## Goal

Design and build the persistent data layer (`packages/db`) and shared document contracts (`packages/shared`) so crawled pages preserve their full HTML structure (including tables and links), support append-only version history, survive duplicate worker retries without corrupting data (idempotency), and support real PostgreSQL Full-Text Search.

---

## Files Created

| Package               | Key Files                                                                                                         | Purpose                                                                                                                                                                    |
| :-------------------- | :---------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`packages/shared`** | `src/schemas/document.ts`, `src/schemas/crawl.ts`, `tests/document-schema.test.ts`                                | Zod schemas for structured blocks (`heading`, `paragraph`, `list`, `table`), SHA-256 hashes, `http(s)`-only URLs, `validateCleanedDocument()`, and `buildSearchableText()` |
| **`packages/db`**     | `migrations/001_initial_schema.sql`                                                                               | PostgreSQL 16 schema with 7 tables, uniqueness constraints, and `GIN` Full-Text Search index                                                                               |
| **`packages/db`**     | `src/client.ts`, `src/migrate.ts`, `tests/migrations.test.ts`                                                     | `pg.Pool` factory, `QueryExecutor` abstraction, and transactional SQL migration runner                                                                                     |
| **`packages/db`**     | `src/repositories/document-repository.ts`, `tests/document-repository.test.ts`                                    | Idempotent `saveRawPage`, transactional `upsertVersionedDocument`, soft-delete `markMissingDocumentsRemoved`, and batched `savePageLinks`                                  |
| **`packages/db`**     | `src/repositories/crawl-dlq-repository.ts`, `src/repositories/user-repository.ts`, `tests/crawl-dlq-user.test.ts` | Crawl progress tracking, Dead-Letter Queue persistence/retry, and RBAC user storage                                                                                        |

---

## Data Model Overview

```mermaid
erDiagram
    users ||--o{ crawls : starts
    crawls ||--o{ raw_pages : fetches
    crawls ||--o{ dlq_jobs : records_failures
    documents ||--o{ document_versions : has_history
    documents ||--o{ page_links : links_from
    raw_pages ||--o{ document_versions : source_snapshot
```

---

## How It Works & Why Each Decision Was Made

### 1. Why a Dedicated `@scraper/db` Package?

- **How:** Database migrations, the `pg` connection pool, and SQL repositories live in `packages/db`, imported by both `apps/worker` (writes) and `apps/api` (reads/writes).
- **Why:** Avoids duplicating SQL queries across `worker` and `api`, while keeping `packages/shared` free of Node/DB dependencies so the React frontend (`apps/web`) can safely import shared schemas and types.

### 2. Why Split `documents` and `document_versions` Into Two Tables?

- **How:**
  - `documents` stores **one row per unique URL** representing the _current_ state (`status`, `current_version`, latest `content_blocks`, `etag`, `last_modified`, `search_vector`).
  - `document_versions` is an **append-only history table** storing every version (`v1`, `v2`, `v3`...) linked to the `crawl_id` and `raw_page_id` that produced it.
- **Why:** Everyday API queries (`GET /documents`, `GET /search`) scan only the latest document per URL and stay fast, while `GET /documents/:id/versions` returns the complete change history without duplicating index overhead.

### 3. How Idempotent Versioning Works (`upsertVersionedDocument`)

Distributed queues like BullMQ provide **at-least-once delivery**: if Worker 1 is killed with `docker kill` mid-job, Worker 2 will pick up and re-run the same URL. Running a job twice must produce the **exact same database state** as running it once.

- **How:** Inside a PostgreSQL transaction (`BEGIN ... COMMIT`):
  1. Lock the target URL row with `SELECT id, current_version, content_hash, status FROM documents WHERE url = $1 FOR UPDATE`.
  2. **Brand-new URL:** Insert into `documents` (`version = 1`) and `document_versions` (`version_number = 1`) -> returns `{ action: 'created', version: 1 }`.
  3. **Same `content_hash`:** Either a duplicate retry or an unchanged page on re-crawl. Update only `last_crawled_at`, `etag`, `last_modified`, `last_seen_crawl_id`, and `status = 'active'` — **do not insert a new version** -> returns `{ action: 'unchanged', version }`.
  4. **Different `content_hash`:** Page content genuinely changed. Increment `current_version`, update `documents`, and append a new row to `document_versions` -> returns `{ action: 'updated', version: nextVersion }`.
  5. If any query throws, `ROLLBACK` undoes everything cleanly.
- **Supporting constraints:** `raw_pages` uses `UNIQUE (crawl_id, url)` + `ON CONFLICT DO UPDATE`, `page_links` uses `UNIQUE (source_document_id, target_url)`, and `dlq_jobs` uses `UNIQUE (crawl_id, url)`.

### 4. Preserving Structure AND Enabling Real Full-Text Search

- **How:**
  - `content_blocks` is stored as structured `JSONB` (validated by a Zod discriminated union: `heading`, `paragraph`, `list`, and `table` with `headers` + `rows`).
  - Separately, `buildSearchableText(blocks)` produces plain text for `searchable_text`, which feeds a PostgreSQL generated column:
    ```sql
    search_vector tsvector GENERATED ALWAYS AS (
      setweight(to_tsvector('english', coalesce(title, '')), 'A') ||
      setweight(to_tsvector('english', coalesce(searchable_text, '')), 'B')
    ) STORED
    ```
    indexed via `CREATE INDEX idx_documents_search_vector ON documents USING GIN (search_vector);`.
- **Why:**
  - Phase 2 still gets rich structured JSON blocks (headings, tables, links) instead of one flat text blob.
  - `GET /search?q=` uses a real inverted index (`GIN` + `tsvector`) with English stemming and weighted ranking (title matches rank higher than body matches), plus `ts_headline()` for highlighted snippets—without needing a separate Elasticsearch cluster.

### 5. Soft Removal Instead of Deletion (`markMissingDocumentsRemoved`)

- **How:** After a re-crawl finishes, any `active` document for that `site` whose `last_seen_crawl_id <> crawlId` is updated with `SET status = 'removed'`.
- **Why:** Satisfies the requirement that disappeared pages are marked removed rather than deleted, keeps historical versions intact, and automatically restores `status = 'active'` if the page returns in a future crawl.

### 6. Parameterized SQL & Single-Round-Trip Link Upserts (`unnest`)

- **How:** Every query uses positional parameters (`$1`, `$2`, ...). `savePageLinks` deduplicates outgoing links in memory and inserts all of them in **one SQL statement** using PostgreSQL `unnest($4::text[], $5::text[])`.
- **Why:** Eliminates SQL injection vulnerabilities completely and avoids the N+1 query bottleneck of looping over 50–100 links per page.

### 7. Dependency Injection via `QueryExecutor` for Fast TDD

- **How:** Repositories depend on a tiny `QueryExecutor` / `TransactionalPool` interface instead of a concrete `pg.Pool` instance.
- **Why:** Real `pg.Pool` satisfies this interface directly in production, while unit tests can pass a fake executor to test transactions, rollbacks, idempotency, and SQL constraints in ~1 second—even before Docker/Postgres is running.

---

## Verification Results

- **29/29 unit tests passing** across 5 test suites (`packages/shared` + `packages/db`)
- **Coverage:** 96.85% statements/lines, 85.00% branches, 94.73% functions (all above the 80% threshold)
- **Quality gates:** `npm run build`, `npm run typecheck`, `npm run lint`, and `npm run format:check` all green
