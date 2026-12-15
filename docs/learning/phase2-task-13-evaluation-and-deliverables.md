# Phase 2, Task 2.13 — Part B Evaluation, Comparisons, DB Dump, Report & Video Script

## Goal

Deliver a reproducible, schema-validated Part B evaluation harness (`30` ground-truth questions across `5` categories), automated seeding/evaluation/merge-audit/DB-dump CLI scripts, the Phase 2 technical report, and the `<= 10 min` narrated demo video script.

---

## Files Created & Modified

| Package / Path     | File                                                                        | Purpose                                                                                                                                     |
| :----------------- | :-------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------ |
| **`packages/rag`** | `src/eval/types.ts`                                                         | Zod schemas (`evalDatasetSchema`, `EXPECTED_CATEGORY_COUNTS`) and typed evaluation/agreement/merge-precision interfaces                     |
| **`packages/rag`** | `src/eval/metrics.ts`                                                       | Pure `Recall@5`, comma-normalized `scoreAnswerCorrectness()`, `aggregateEvalReport()`, `computeHumanAgreement()`, `computeMergePrecision()` |
| **`packages/rag`** | `src/index.ts`                                                              | Re-exports evaluation schemas and metric calculators from `@scraper/rag`                                                                    |
| **`packages/rag`** | `tests/eval-metrics.test.ts`                                                | Unit tests validating `eval/questions.json` plus all scoring, refusal, agreement, and merge-precision rules                                 |
| **`eval`**         | `questions.json`, `hand-checks.json`, `README.md`                           | 30 ground-truth questions verified against `exports/sample-export.json` (`10/6/8/2/4`), 10-question hand-check sheet, and rubric docs       |
| **`scripts`**      | `seed-from-export.ts`, `run-eval.ts`, `audit-merges.ts`, `dump-database.ts` | Reproducible CLI workflows (`seed:phase2`, `eval:phase2`, `audit:merges`, `dump:db`) registered in `package.json`                           |
| **`docs/report`**  | `phase2-report.md`, `phase2-demo-video-script.md`                           | Complete Phase 2 Technical Report (7 sections + 3 failure analyses) and timed `<= 10 min` demo video walkthrough script                     |
| **`root`**         | `package.json`, `README.md`, `phase2_implementation_plan.md`                | Registers Phase 2 CLI scripts and documents Ollama + Docker startup, endpoints, Web UI tabs, and evaluation commands                        |

---

## Evaluation Pipeline

```mermaid
flowchart LR
    Export["exports/sample-export.json"] -->|"npm run seed:phase2 -- --index"| PG["PostgreSQL + BullMQ Workers"]
    Questions["eval/questions.json (30 Qs)"] -->|"npm run eval:phase2"| API["POST /ask (4 Configs: compact, broad, rerank, graphrag)"]
    API --> Metrics["packages/rag/src/eval/metrics.ts"]
    Hand["eval/hand-checks.json (10 Qs)"] --> Metrics
    Metrics --> Summary["eval/results.json + eval/summary.md"]
    PG -->|"npm run audit:merges"| Audit["eval/merge-audit.json (20+ Merges)"]
    PG -->|"npm run dump:db"| Dump["exports/phase2-db-dump.sql"]
```

---

## How It Works & Why Each Decision Was Made

### 1. Ground-Truth Dataset Validated by Zod (`evalDatasetSchema`)

- **How:** Every question in `eval/questions.json` was verified directly against real records in `exports/sample-export.json` (`books-toscrape`, `librivox`, `standardebooks`). `evalDatasetSchema` enforces exact category counts (`10` `single_fact`, `6` `multi_source`, `8` `multi_hop`, `2` `listing`, `4` `unanswerable`), unique IDs, non-empty `expectedSourceUrls` on answerable questions, and `shouldRefuse: true` on all `unanswerable` traps.
- **Why:** Running automated schema validation inside Vitest (`eval-metrics.test.ts`) guarantees the evaluation benchmark cannot silently drift out of spec.

### 2. Number & URL Normalization in `metrics.ts`

- **How:** `normalizeTextForFactMatch()` removes thousand-separator commas inside numbers (`211,202` -> `211202`) and strips Unicode diacritics, while `normalizeUrlForEval()` lowercases hosts and removes trailing slashes before computing `Recall@5`.
- **Why:** LLMs naturally format large word counts with commas (`211,202`) even when raw metadata stores `211202`; normalizing both prevents false negatives in automated answer correctness scoring.

### 3. Zero-Fabrication Offline Readiness

- **How:** Because Docker Desktop and Ollama were stopped during implementation, live evaluation cells in `docs/report/phase2-report.md` are explicitly marked as pending `npm run eval:phase2` / `npm run audit:merges` / `npm run dump:db` rather than estimated.
- **Why:** Technical reports must contain strictly observed measurements. Once Docker + Ollama start, running the 4 scripted commands populates `eval/summary.md`, `eval/merge-audit.json`, and `exports/phase2-db-dump.sql` reproducibly.

---

## Verification Results

- `npm run format` / `npm run format:check`: passed
- `npm run build` / `npm run typecheck` / `npm run lint`: passed
- `npm run test:coverage`: **47/47 test files, 217/217 tests passed**

---

## Try It Yourself (Live Run Checklist)

```powershell
# 1. Start Ollama (with qwen2.5:7b + nomic-embed-text) and Docker stack
ollama pull qwen2.5:7b
ollama pull nomic-embed-text
docker compose up -d --build

# 2. Seed PostgreSQL and enqueue compact + broad RAG + KG indexing
npm run seed:phase2 -- --index

# 3. Once GET /index/stats shows waiting=0 & active=0, run all 4 eval configs
npm run eval:phase2

# 4. Export 20+ merge audits and full PostgreSQL database dump
npm run audit:merges
npm run dump:db
```
