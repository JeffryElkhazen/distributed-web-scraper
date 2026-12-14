# Phase 2, Task 2.2 — Structure-Aware Chunker & Two-Setting Profiles (`packages/rag`)

## Goal

Build a pure, structure-aware document chunker (`@scraper/rag`) over Phase 1's `content_blocks` (`heading`, `paragraph`, `list`, `table`) and `siteFields` so every chunk preserves its heading context, table rows are never torn mid-row, and two named chunking presets (`compact` vs. `broad`) can be compared scientifically in Part B evaluation.

---

## Files Created & Modified

| Package / Path     | File                                       | Purpose                                                                                                                          |
| :----------------- | :----------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------- |
| **`packages/rag`** | `package.json`, `tsconfig.json`            | New `@scraper/rag` workspace package in strict ESM TypeScript                                                                    |
| **`packages/rag`** | `src/chunking/types.ts`                    | Zod schemas for `ChunkableDocument`, `ChunkConfig`, `CHUNK_PROFILES` (`compact`, `broad`), and `DocumentChunkDraft`              |
| **`packages/rag`** | `src/chunking/text-splitter.ts`            | Abbreviation-safe `splitIntoSentences()`, overlapping `splitTextBySentences()`, and deterministic `formatSiteFieldsSummary()`    |
| **`packages/rag`** | `src/chunking/table-splitter.ts`           | `formatMarkdownTableRow()` and row-boundary `splitTableBlock()` repeating headers on every slice                                 |
| **`packages/rag`** | `src/chunking/chunker.ts`                  | Heading-stack `chunkDocument()` pipeline with context breadcrumbs, provenance, and SHA-256 `contentHash`                         |
| **`packages/rag`** | `tests/chunker.test.ts`                    | 7 unit tests verifying abbreviations, table integrity, heading paths, sentence overlap, `compact` vs `broad`, and Zod validation |
| **Repo & CI**      | `package.json`, `.github/workflows/ci.yml` | Builds `@scraper/rag` right after `@scraper/llm`                                                                                 |

---

## Chunking Pipeline Diagram

```mermaid
flowchart LR
    Doc["Phase 1 Document (blocks[] + siteFields)"] --> Meta["Optional Metadata Chunk (Title > Metadata)"]
    Doc --> Walk["Walk blocks[] with Heading Stack (H1 > H2 > H3)"]
    Walk -->|heading| Stack["Flush buffer (if splitOnHeadings or H1/H2) + update stack"]
    Walk -->|table| Table["splitTableBlock(): pack complete rows + repeat header"]
    Walk -->|list| List["Pack or split on list-item boundaries"]
    Walk -->|paragraph| Para["Pack or splitTextBySentences() with overlap"]
    Meta & Stack & Table & List & Para --> Out["Frozen DocumentChunkDraft[] (docId, version, url, headingPath, contentHash)"]
```

---

## How It Works & Why Each Decision Was Made

### 1. Why Structure-Aware Chunking Instead of Fixed-Length Character Splits?

- **How:** Fixed-character splitters (e.g., slice every 1,000 characters) cut straight through table rows, headings, and sentences—turning `"| 03 | Chapter 3 | Karen Savage | 00:12"` into unreadable fragments. Instead, `chunkDocument()` walks Phase 1's typed `content_blocks` directly.
- **Why:** Each chunk stays semantically coherent, carries its exact `headingPath` (`Title: Pride and Prejudice | Section: Pride and Prejudice > Description > Themes`), and links back to `documentId`, `documentVersion`, and `sourceUrl`.

### 2. How Table-Safe Splitting Works (`splitTableBlock`)

- **How:** `splitTableBlock` converts headers into `| col1 | col2 |` + `| --- | --- |`, then greedily packs **complete** rows until the next row would exceed `maxTokens`. When a new slice starts, the Markdown header and separator are repeated at the top. If a single row exceeds `maxTokens` on its own, it stays whole in its own chunk.
- **Why:** Ensures 100% compliance with _"Never split a table mid-row"_ while keeping large LibriVox chapter tables (100+ rows) self-contained and readable for the LLM in every retrieved chunk.

### 3. Why Abbreviation-Safe Sentence Splitting (`splitIntoSentences`)?

- **How:** Instead of blindly splitting on `. `, `splitIntoSentences` inspects the token before `.` and skips abbreviations (`Mr.`, `Mrs.`, `Dr.`, `Prof.`, `St.`, `Vol.`, `No.`, `e.g.`, `i.e.`) and single-letter initials (`J.`).
- **Why:** Literary and catalog text is full of names like `"Dr. J. Okafor"` and `"Mr. Darcy"`—a naive regex splits `"Mr."` into its own meaningless chunk and ruins sentence overlap.

### 4. Why Two Named Profiles (`compact` vs. `broad`)?

- **How:**
  - `compact`: `maxTokens: 220`, `overlapSentences: 1`, `splitOnHeadings: true`
  - `broad`: `maxTokens: 550`, `overlapSentences: 2`, `splitOnHeadings: false`
- **Why:** Part A requires comparing two chunking settings using our Part B questions. Smaller heading-scoped chunks (`compact`) favor **single-fact precision**, while larger overlapping chunks (`broad`) give more **narrative/multi-sentence context** at the cost of coarser retrieval.

---

## Verification Results

- `npm run build`, `npm run typecheck`, `npm run lint`, and `npm run format:check` all passed
- `npm run test:coverage` passed across all 27 test files (133 tests total, including 7 new `@scraper/rag` tests) with 80%+ coverage

---

## Try It Yourself

```bash
# Run only the @scraper/rag unit tests
npx vitest run packages/rag/tests

# Typecheck just @scraper/rag
npm run typecheck --workspace=@scraper/rag
```
