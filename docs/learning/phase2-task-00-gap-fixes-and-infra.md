# Phase 2, Task 2.0 — Phase 1 Gap Fixes, Track Declaration & `pgvector` + Ollama Infra

## Goal

Audit the Phase 1 corpus (`exports/sample-export.json`) and site adapters for gaps that would weaken Phase 2 RAG and GraphRAG, declare **Part C, Track 1 — GraphRAG** in `README.md`, lock in the Phase 2 architecture plan (`phase2_implementation_plan.md`), upgrade PostgreSQL to `pgvector`, and add typed Phase 2 environment configuration (`packages/shared`).

---

## Files Created & Modified

| File                                           | Purpose                                                                                                                                                                                   |
| :--------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `phase2_implementation_plan.md`                | Full Phase 2 action plan (Track 1 GraphRAG, Ollama + `pgvector`, 14 gated micro-tasks, architecture diagram)                                                                              |
| `README.md`                                    | Declares **Part C, Track 1 — GraphRAG** and both bonuses (Re-ranking + Phase 1 `page_links` edges)                                                                                        |
| `docker-compose.yml`                           | Switches Postgres to `pgvector/pgvector:pg16`, exposes `host.docker.internal` + Phase 2 env vars to `api`/`worker`, and adds optional `ollama` profile                                    |
| `.env.example`                                 | Documents Phase 2 LLM, embedding, and chunking environment variables                                                                                                                      |
| `packages/shared/src/config/env.ts`            | Adds Zod validation for `LLM_PROVIDER`, `OLLAMA_BASE_URL`, `LLM_MODEL`, `EMBEDDING_MODEL`, `EMBEDDING_DIMENSIONS`, `LLM_TIMEOUT_MS`, `CHUNK_PROFILE`, `OPENAI_BASE_URL`, `OPENAI_API_KEY` |
| `packages/shared/tests/env.test.ts`            | TDD tests covering Phase 2 env defaults, blank key normalization, coercion, and validation errors                                                                                         |
| `packages/scraper/src/sites/librivox.ts`       | Extracts deduplicated `readers` from `table.chapter-download` (`Reader` / `Narrator` column)                                                                                              |
| `packages/scraper/src/sites/standardebooks.ts` | Blocks `/feeds` and `/downloads` collection pages; adds `<meta name="author">`, schema property, and `<title>` fallback author extraction                                                 |
| `packages/scraper/tests/site-adapters.test.ts` | TDD tests for LibriVox `readers` deduplication and Standard Ebooks `/feeds`/`/downloads` filtering + author fallbacks                                                                     |

---

## How It Works & Why Each Decision Was Made

### 1. Why Audit & Fix Phase 1 Gaps Before Building RAG?

- **What we found in `exports/sample-export.json`:**
  1. **Standard Ebooks `/feeds` and `/downloads` noise:** 13 of 120 exported Standard Ebooks pages were `/feeds` or `/downloads` navigation pages rather than book pages—wasting embedding budget and polluting retrieval with generic feed links.
  2. **Missing `author` on Standard Ebooks pages:** Pages whose DOM lacked `.author` (e.g., `Short Fiction, by Herman Melville - Free ebook download...`) stored no `site_fields.author`, even though the author was present in `<meta name="author">` or `<title>`.
  3. **Unparsed LibriVox narrators:** Phase 1 stored the LibriVox chapter table as a structured `table` block, but did not extract the `Reader` column into `siteFields.readers`.
- **Why fix deterministically first:** The Phase 2 spec explicitly requires reusing fields Phase 1 already extracted with selectors instead of paying LLM latency/tokens to re-discover them. Clean selectors give 100% precision at zero LLM cost.

### 2. Why `pgvector/pgvector:pg16` Instead of a Separate Vector Database (Qdrant)?

- **How:** Swapping `postgres:16-alpine` to `pgvector/pgvector:pg16` keeps the exact PostgreSQL 16 engine and volume format while enabling `CREATE EXTENSION vector;`.
- **Why:** Our Phase 1 `documents`, `document_versions`, `page_links`, and `GIN` full-text indexes already live in PostgreSQL. Using `pgvector` keeps documents, chunks, HNSW vector indexes, and Track 1 GraphRAG tables in **one ACID database**—so re-indexing a page to `v2` atomically deactivates `v1` chunks in the same transaction with zero cross-database sync drift.

### 3. Why Support Both Host Ollama (`host.docker.internal`) and `--profile ollama`?

- **How:** `api` and `worker` receive `extra_hosts: ['host.docker.internal:host-gateway']` and default `OLLAMA_BASE_URL=http://host.docker.internal:11434`, while an optional `ollama` container exists under `profiles: ['ollama']`.
- **Why:** On Windows/macOS, running Ollama directly on the host uses local GPU acceleration automatically, whereas CI or Linux servers without host Ollama can opt into the containerized service without changing application code.

### 4. Handling `OPENAI_API_KEY: ${OPENAI_API_KEY:-}` Safely in Zod

- **How:** Docker Compose substitutes unset `${OPENAI_API_KEY:-}` as an empty string `""`. In `packages/shared/src/config/env.ts`, `z.preprocess` converts blank strings to `undefined` before `z.string().trim().min(1).optional()`, and `.superRefine` enforces a non-empty key only when `LLM_PROVIDER === 'openai'`.
- **Why:** Prevents containers from crashing at startup under `LLM_PROVIDER=ollama`, while still failing fast if someone switches to `openai` without setting an API key.

---

## Verification Results

- `npm run build`, `npm run typecheck`, `npm run lint`, `npm run format:check` all green
- `npm run test:coverage` passing with 80%+ coverage across all packages
- `docker compose config --quiet` and `docker compose --profile ollama config --quiet` valid

---

## Try It Yourself

```bash
# Inspect the validated Docker Compose config with the pgvector image and Ollama env vars
docker compose config | Select-String -Pattern "pgvector|OLLAMA_BASE_URL|LLM_PROVIDER"

# Run the unit tests for Phase 2 env validation and Phase 1 gap fixes
npx vitest run packages/shared/tests/env.test.ts packages/scraper/tests/site-adapters.test.ts
```
